// structures.js — GRAVITYARD build-mode model.
//
// The build model: nodes snapped to a grid, beams and ropes between nodes, cost
// accounting per material, undo/redo, and save/load. It never touches the DOM and
// never simulates physics itself — it records the player's structure in a world
// object supplied by the caller and lets the engine own the simulation.
//
// PhysicsPort (the `world` object the caller passes in) must provide:
//   addPoint(x, y, { pinned, mass, label }) -> pointId
//   addBeam(a, b, { material }) -> beamId
//   addRope(a, b, { material }) -> ropeId
//   removePart(id) -> boolean
//   getPoint(id) -> { x, y, vx, vy, pinned } | undefined
//   getBeam(id) -> { a, b, material, strain, broken } | undefined
//   step(dt) -> void
//   drainEvents() -> [{ type, ... }]  // 'beam-break' { beamId, strain, material },
//                                     // 'rope-break' { ropeId }, 'balloon-pop', ...
//   queryStrain(beamId) -> number     // 0..1+, 1.0 = breaking point
//   applyForce(pointId, fx, fy) -> void
//   setWind(vx) -> void
//   setQuake(magnitude, seconds) -> void   (optional; guard with typeof check)
//
// Structure ids ('n1', 'b3', ...) are stable and owned by this module; the world
// assigns its own ids, stored separately as `worldId` on each part.

export const GRID = 20;
export const MAX_BEAM_LENGTH = 180;
export const MAX_ROPE_LENGTH = 320;

// Cost is per beam/rope: baseCost + costPerPx * lengthPx, rounded to whole $.
// strength is a multiplier on the engine's break threshold (WOOD = 1.0 baseline).
export const MATERIALS = {
  WOOD: {
    id: 'WOOD', name: 'Wood Beam', kind: 'beam',
    baseCost: 5, costPerPx: 0.55, strength: 1.0, weight: 1.0,
  },
  STEEL: {
    id: 'STEEL', name: 'Steel Beam', kind: 'beam',
    baseCost: 15, costPerPx: 1.6, strength: 2.6, weight: 1.8,
  },
  ROPE: {
    id: 'ROPE', name: 'Rope', kind: 'rope',
    baseCost: 2, costPerPx: 0.25, strength: 0.6, weight: 0.3,
  },
};

// Cost of one beam or rope of the given material and length (whole dollars).
export function partCost(materialId, lengthPx) {
  const mat = MATERIALS[materialId];
  if (!mat) throw new Error(`unknown material: ${materialId}`);
  return Math.round(mat.baseCost + mat.costPerPx * lengthPx);
}

// Snap a coordinate to the build grid (default 20px).
export function snapToGrid(value, grid = GRID) {
  return Math.round(value / grid) * grid;
}

function distance(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

function beamKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export class Structure {
  constructor(world, opts = {}) {
    this.world = world;
    this.grid = opts.grid ?? GRID;
    this.nodes = new Map(); // id -> { id, x, y, pinned, worldId }
    this.beams = new Map(); // id -> { id, a, b, material, length, cost, worldId }
    this.ropes = new Map(); // id -> { id, a, b, material, length, cost, worldId }
    this.undoStack = [];
    this.redoStack = [];
    this.nextNode = 1;
    this.nextBeam = 1;
    this.nextRope = 1;
  }

  // -- nodes ---------------------------------------------------------------

  // Add a node snapped to the grid. A node within half a cell of an existing
  // node merges with it and returns the existing id (no duplicate nodes).
  addNode(x, y, { pinned = false, label = undefined } = {}) {
    const sx = snapToGrid(x, this.grid);
    const sy = snapToGrid(y, this.grid);
    for (const node of this.nodes.values()) {
      if (node.x === sx && node.y === sy) return node.id;
    }
    this.pushUndo();
    const id = `n${this.nextNode++}`;
    const worldId = this.world.addPoint(sx, sy, { pinned, label });
    this.nodes.set(id, { id, x: sx, y: sy, pinned, worldId });
    return id;
  }

  // Add a pinned anchor node (an arena anchor the player builds from).
  anchorNode(x, y) {
    return this.addNode(x, y, { pinned: true });
  }

  getNode(id) {
    return this.nodes.get(id);
  }

  // Live position of a node from the engine (null when the node is gone).
  nodePosition(id) {
    const node = this.nodes.get(id);
    if (!node) return null;
    const p = this.world.getPoint(node.worldId);
    return p ? { x: p.x, y: p.y, vx: p.vx, vy: p.vy } : null;
  }

  // -- beams and ropes -----------------------------------------------------

  // Add a beam between two nodes. Returns the beam id, or null when invalid:
  // unknown node, same node twice, a duplicate pair, or over the max length.
  addBeam(a, b, material = 'WOOD') {
    const problem = this.beamProblem(a, b, material, 'beam');
    if (problem) return null;
    this.pushUndo();
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    const length = distance(na.x, na.y, nb.x, nb.y);
    const worldId = this.world.addBeam(na.worldId, nb.worldId, { material });
    const id = `b${this.nextBeam++}`;
    this.beams.set(id, {
      id, a, b, material, length,
      cost: partCost(material, length), worldId,
    });
    return id;
  }

  // Add a rope between two nodes (tension only, no compression). Same
  // validation as beams, with the rope max length.
  addRope(a, b, material = 'ROPE') {
    const problem = this.beamProblem(a, b, material, 'rope');
    if (problem) return null;
    this.pushUndo();
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    const length = distance(na.x, na.y, nb.x, nb.y);
    const worldId = this.world.addRope(na.worldId, nb.worldId, { material });
    const id = `r${this.nextRope++}`;
    this.ropes.set(id, {
      id, a, b, material, length,
      cost: partCost(material, length), worldId,
    });
    return id;
  }

  // Why a beam/rope cannot be added; null when it is fine.
  beamProblem(a, b, material, kind) {
    const mat = MATERIALS[material];
    if (!mat) return `unknown material ${material}`;
    if (mat.kind !== kind) return `${material} is a ${mat.kind}, not a ${kind}`;
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (!na || !nb) return 'beam needs two existing nodes';
    if (a === b) return 'beam needs two different nodes';
    const max = kind === 'rope' ? MAX_ROPE_LENGTH : MAX_BEAM_LENGTH;
    if (distance(na.x, na.y, nb.x, nb.y) > max) return `over max ${kind} length ${max}px`;
    const key = beamKey(a, b);
    for (const beam of this.beams.values()) {
      if (beamKey(beam.a, beam.b) === key) return 'a beam already joins those nodes';
    }
    for (const rope of this.ropes.values()) {
      if (beamKey(rope.a, rope.b) === key) return 'a rope already joins those nodes';
    }
    return null;
  }

  // -- removal -------------------------------------------------------------

  // Remove a node, beam, or rope by id. Removing a node cascades to every
  // beam and rope attached to it. Returns true when something was removed.
  removePart(id) {
    if (this.beams.has(id)) {
      this.pushUndo();
      this.dropBeam(id);
      return true;
    }
    if (this.ropes.has(id)) {
      this.pushUndo();
      this.dropRope(id);
      return true;
    }
    if (this.nodes.has(id)) {
      this.pushUndo();
      for (const beam of [...this.beams.values()]) {
        if (beam.a === id || beam.b === id) this.dropBeam(beam.id);
      }
      for (const rope of [...this.ropes.values()]) {
        if (rope.a === id || rope.b === id) this.dropRope(rope.id);
      }
      this.dropNode(id);
      return true;
    }
    return false;
  }

  dropBeam(id) {
    const beam = this.beams.get(id);
    if (!beam) return;
    this.world.removePart(beam.worldId);
    this.beams.delete(id);
  }

  dropRope(id) {
    const rope = this.ropes.get(id);
    if (!rope) return;
    this.world.removePart(rope.worldId);
    this.ropes.delete(id);
  }

  dropNode(id) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.world.removePart(node.worldId);
    this.nodes.delete(id);
  }

  // -- cost and counts ------------------------------------------------------

  // Total build cost in dollars.
  cost() {
    let total = 0;
    for (const beam of this.beams.values()) total += beam.cost;
    for (const rope of this.ropes.values()) total += rope.cost;
    return total;
  }

  counts() {
    return { nodes: this.nodes.size, beams: this.beams.size, ropes: this.ropes.size };
  }

  // -- validation -----------------------------------------------------------

  // Structural issues the player should fix before testing: a beam whose
  // node is gone, a free node with no parts attached (and not pinned), or a
  // beam past the max length. Returns an array of issue strings (empty = ok).
  validate() {
    const issues = [];
    for (const beam of this.beams.values()) {
      if (!this.nodes.has(beam.a) || !this.nodes.has(beam.b)) {
        issues.push(`beam ${beam.id} has a missing node`);
      }
      if (beam.length > MAX_BEAM_LENGTH) issues.push(`beam ${beam.id} is over length`);
    }
    for (const rope of this.ropes.values()) {
      if (!this.nodes.has(rope.a) || !this.nodes.has(rope.b)) {
        issues.push(`rope ${rope.id} has a missing node`);
      }
    }
    const attached = new Set();
    for (const beam of this.beams.values()) { attached.add(beam.a); attached.add(beam.b); }
    for (const rope of this.ropes.values()) { attached.add(rope.a); attached.add(rope.b); }
    for (const node of this.nodes.values()) {
      if (!attached.has(node.id) && !node.pinned) {
        issues.push(`node ${node.id} is floating with nothing attached`);
      }
    }
    return issues;
  }

  // -- undo / redo ----------------------------------------------------------

  // Snapshot-based history: every mutation pushes a plain-JSON snapshot, so
  // undo is a rebuild from the last snapshot (cheap at game scale).
  pushUndo() {
    this.undoStack.push(this.serialize());
    this.redoStack.length = 0;
  }

  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(this.serialize());
    this.rebuildFrom(this.undoStack.pop());
    return true;
  }

  redo() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(this.serialize());
    this.rebuildFrom(this.redoStack.pop());
    return true;
  }

  // -- save / load ----------------------------------------------------------

  serialize() {
    return {
      version: 1,
      grid: this.grid,
      nodes: [...this.nodes.values()].map((n) => ({
        id: n.id, x: n.x, y: n.y, pinned: n.pinned,
      })),
      beams: [...this.beams.values()].map((b) => ({
        id: b.id, a: b.a, b: b.b, material: b.material,
      })),
      ropes: [...this.ropes.values()].map((r) => ({
        id: r.id, a: r.a, b: r.b, material: r.material,
      })),
    };
  }

  // Rebuild this structure (and the matching world parts) from a snapshot.
  rebuildFrom(data) {
    for (const beam of [...this.beams.values()]) this.dropBeam(beam.id);
    for (const rope of [...this.ropes.values()]) this.dropRope(rope.id);
    for (const node of [...this.nodes.values()]) this.dropNode(node.id);
    this.nextNode = 1;
    this.nextBeam = 1;
    this.nextRope = 1;
    for (const n of data.nodes) {
      const worldId = this.world.addPoint(n.x, n.y, { pinned: n.pinned });
      this.nodes.set(n.id, { id: n.id, x: n.x, y: n.y, pinned: n.pinned, worldId });
      const num = Number(n.id.slice(1));
      if (Number.isFinite(num)) this.nextNode = Math.max(this.nextNode, num + 1);
    }
    for (const b of data.beams) {
      const na = this.nodes.get(b.a);
      const nb = this.nodes.get(b.b);
      if (!na || !nb) continue;
      const length = distance(na.x, na.y, nb.x, nb.y);
      const worldId = this.world.addBeam(na.worldId, nb.worldId, { material: b.material });
      this.beams.set(b.id, {
        id: b.id, a: b.a, b: b.b, material: b.material, length,
        cost: partCost(b.material, length), worldId,
      });
      const num = Number(b.id.slice(1));
      if (Number.isFinite(num)) this.nextBeam = Math.max(this.nextBeam, num + 1);
    }
    for (const r of data.ropes) {
      const na = this.nodes.get(r.a);
      const nb = this.nodes.get(r.b);
      if (!na || !nb) continue;
      const length = distance(na.x, na.y, nb.x, nb.y);
      const worldId = this.world.addRope(na.worldId, nb.worldId, { material: r.material });
      this.ropes.set(r.id, {
        id: r.id, a: r.a, b: r.b, material: r.material, length,
        cost: partCost(r.material, length), worldId,
      });
      const num = Number(r.id.slice(1));
      if (Number.isFinite(num)) this.nextRope = Math.max(this.nextRope, num + 1);
    }
  }

  // Build a fresh structure in a world from a saved snapshot.
  static deserialize(world, data) {
    const structure = new Structure(world, { grid: data.grid ?? GRID });
    structure.rebuildFrom(data);
    return structure;
  }
}

// Convenience factory used by the game wiring.
export function createStructure(world, opts = {}) {
  return new Structure(world, opts);
}
