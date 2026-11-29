// contracts.js — GRAVITYARD goals with stars.
//
// A contract is a goal the player builds toward. The runner watches simulation
// events only (beam breaks, point positions, timers) — no DOM, no rendering —
// so the same code drives the game, the screenshots, and the tests.
//
// Every contract definition carries: name, description, budget, par, win
// condition, star rules, and a failure autopsy. The autopsy names the first
// part that snapped, its load against its material rating, and a concrete fix
// ("swap WOOD BEAM 22 for STEEL").
//
// PhysicsPort additions used here (see structures.js for the base interface):
//   addPoint(x, y, { pinned, mass, label, vx, vy }) -> pointId
//   getPoint(id) -> { x, y, vx, vy, pinned } | undefined
//   drainEvents() -> [{ type, ... }]  // 'beam-break' { beamId, strain, material },
//                                     // 'rope-break' { ropeId },
//                                     // 'egg-break' { pointId }

import { MATERIALS } from './structures.js';

// Suggested upgrade when a material fails: the next stronger material, or a
// structural fix when the strongest already broke.
const UPGRADE = { WOOD: 'STEEL', ROPE: 'STEEL', STEEL: null };

export const CONTRACT_DEFS = [
  {
    id: 'span-gap',
    name: 'Span the Gap',
    description: 'Bridge the 400px gap and hold 3 crates on the deck for 10 seconds.',
    budget: 4400,
    par: 10, // seconds the crates must be held
    arenaId: 'span-gap',
    starRules: '3 stars: held, no breaks, cost at or under budget. '
      + '2 stars: held, no breaks, over budget. '
      + '1 star: held with repairs (a beam or rope broke).',
  },
  {
    id: 'rover-run',
    name: 'Rover Run',
    description: 'Build a wheeled rover with thrusters and drive it to the far flag.',
    budget: 3600,
    par: 25, // seconds to the flag for 3 stars
    arenaId: 'rover-run',
    starRules: '3 stars: flag reached in par (25s). '
      + '2 stars: flag reached within 40s. 1 star: flag reached.',
  },
  {
    id: 'quake-tower',
    name: 'Quake Tower',
    description: 'Build a tower that survives a magnitude-7 quake.',
    budget: 5000,
    par: 12, // seconds the quake lasts
    arenaId: 'quake-tower',
    starRules: '3 stars: survived with no breaks. '
      + '2 stars: survived with at most 3 breaks. '
      + '1 star: survived with more breaks.',
  },
  {
    id: 'egg-drop',
    name: 'Egg Drop',
    description: 'Protect the egg while the cannon fires 8 shots at your structure.',
    budget: 4200,
    par: 8, // cannon shots to survive
    arenaId: 'egg-drop',
    starRules: '3 stars: egg intact, no breaks. '
      + '2 stars: egg intact, at most 2 breaks. '
      + '1 star: egg intact, more breaks.',
  },
];

// Build a failure autopsy from the first break event the runner saw.
// Returns { beamId, label, material, load, rating, suggestion } or null when
// nothing broke. load is the strain multiple at the break; rating is the
// material's strength multiplier.
export function buildAutopsy(firstBreak) {
  if (!firstBreak) return null;
  const material = firstBreak.material ?? 'WOOD';
  const mat = MATERIALS[material] ?? MATERIALS.WOOD;
  const load = firstBreak.strain ?? 1.0;
  const next = UPGRADE[material];
  const label = mat.kind === 'rope'
    ? `ROPE ${firstBreak.beamId ?? ''}`.trim()
    : `${material} BEAM ${firstBreak.beamId ?? ''}`.trim();
  const suggestion = next
    ? `swap ${label} for ${next}`
    : `brace ${label} — add a second beam in parallel or triangulate the joint`;
  return {
    beamId: firstBreak.beamId ?? null,
    label,
    material,
    load: Number(load.toFixed(2)),
    rating: mat.strength,
    suggestion,
  };
}

export function getContractDef(id) {
  return CONTRACT_DEFS.find((c) => c.id === id);
}

// A runner drives one contract to a win or a loss. Construct it with the
// world, the player's structure, and the arena; it spawns the contract's
// props (crates, egg) itself. Call update(dt) every simulation step; it
// returns { shotsDue, stateChanged } — shotsDue lists cannon shots the game
// should fire this frame (egg-drop only).
export class ContractRunner {
  constructor(contractId, world, structure, arena, opts = {}) {
    const def = getContractDef(contractId);
    if (!def) throw new Error(`unknown contract: ${contractId}`);
    this.def = def;
    this.world = world;
    this.structure = structure;
    this.arena = arena;
    this.state = 'playing'; // 'playing' | 'won' | 'lost'
    this.elapsed = 0;
    this.breaks = 0;
    this.firstBreak = null;
    this.holdTime = 0;
    this.stars = 0;
    this.result = null;
    this.quakeStarted = false;
    this.quakeEndsAt = null;
    this.crownStartHeight = null;
    this.shotsFired = 0;
    this.nextShotAt = null;
    this.cratePoints = [];
    this.eggPointId = null;
    this.roverRootId = opts.roverRootId ?? null;
    this.eggPointId = opts.eggPointId ?? null;
    this.setupProps(opts);
  }

  // Spawn the contract's props into the world (crates, egg, rover anchor).
  setupProps(opts) {
    const arena = this.arena;
    if (this.def.id === 'span-gap') {
      for (const crate of arena.crates ?? []) {
        const id = this.world.addPoint(crate.x, crate.y, {
          mass: 8, label: 'crate',
        });
        this.cratePoints.push(id);
      }
    }
    if (this.def.id === 'egg-drop') {
      const egg = arena.egg ?? { x: 480, y: 420 };
      this.eggPointId = opts.eggPointId ?? this.world.addPoint(egg.x, egg.y, {
        mass: 1, label: 'egg',
      });
      this.nextShotAt = 5;
    }
    if (this.def.id === 'rover-run') {
      // The rover's root is the structure node nearest the arena start; the
      // caller may pass an explicit node id instead.
      if (!this.roverRootId && this.structure) {
        const start = arena.start ?? { x: 80, y: 440 };
        let best = null;
        let bestDist = Infinity;
        for (const node of this.structure.nodes.values()) {
          const d = Math.hypot(node.x - start.x, node.y - start.y);
          if (d < bestDist) { bestDist = d; best = node; }
        }
        if (best) this.roverRootId = best.worldId;
      }
    }
    if (this.def.id === 'quake-tower') {
      // The crown is the highest structure node at the start of the test.
      let crown = null;
      for (const node of this.structure.nodes.values()) {
        if (!crown || node.y < crown.y) crown = node;
      }
      if (crown) {
        this.crownStartHeight = (this.arena.groundY ?? 460) - crown.y;
        this.crownNodeId = crown.worldId;
      }
    }
  }

  // Advance the contract by dt seconds. Returns { shotsDue, stateChanged }.
  update(dt) {
    if (this.state !== 'playing') return { shotsDue: [], stateChanged: false };
    this.elapsed += dt;
    const before = this.state;
    this.consumeEvents();
    const shotsDue = this.contractTick(dt);
    if (this.state !== before) this.finish();
    return { shotsDue, stateChanged: this.state !== before };
  }

  // Drain world events: count breaks and remember the first one for the
  // autopsy, and watch for the egg breaking. World beam ids are mapped back
  // to structure beam ids so the autopsy names the player's own part.
  consumeEvents() {
    for (const event of this.world.drainEvents()) {
      if (event.type === 'beam-break' || event.type === 'rope-break') {
        this.breaks += 1;
        if (!this.firstBreak) {
          const part = this.findStructurePart(event.beamId ?? event.ropeId);
          this.firstBreak = {
            beamId: part ? part.id : (event.beamId ?? event.ropeId ?? null),
            strain: event.strain ?? 1.0,
            material: part ? part.material : (event.material ?? 'WOOD'),
          };
        }
      }
      if (event.type === 'egg-break' && this.def.id === 'egg-drop') {
        this.lose('the egg broke');
      }
    }
  }

  // Find the structure beam or rope behind a world part id.
  findStructurePart(worldId) {
    if (!this.structure || !worldId) return null;
    for (const beam of this.structure.beams.values()) {
      if (beam.worldId === worldId) return beam;
    }
    for (const rope of this.structure.ropes.values()) {
      if (rope.worldId === worldId) return rope;
    }
    return null;
  }

  // Per-contract tick. Returns cannon shots due this frame (egg-drop only).
  contractTick(dt) {
    const shotsDue = [];
    if (this.def.id === 'span-gap') this.tickSpanGap(dt);
    if (this.def.id === 'rover-run') this.tickRoverRun(dt);
    if (this.def.id === 'quake-tower') this.tickQuakeTower(dt);
    if (this.def.id === 'egg-drop') {
      while (this.nextShotAt !== null && this.elapsed >= this.nextShotAt) {
        shotsDue.push(this.cannonShot(this.shotsFired));
        this.shotsFired += 1;
        this.nextShotAt = this.shotsFired < this.def.par ? 5 + this.shotsFired * 5 : null;
      }
      this.tickEggDrop(dt);
    }
    return shotsDue;
  }

  // Span the Gap: the hold timer runs while every crate is still above the
  // pit floor. A crate below the floor line has fallen into the gap: loss.
  tickSpanGap(dt) {
    const gap = this.arena.gap;
    let allSupported = this.cratePoints.length > 0;
    for (const crateId of this.cratePoints) {
      const p = this.world.getPoint(crateId);
      if (!p || p.y >= gap.floorY || p.x < -50 || p.x > (this.arena.width ?? 960) + 50) {
        allSupported = false;
        if (p && p.y >= gap.floorY) this.lose('a crate fell into the gap');
        break;
      }
    }
    if (this.state !== 'playing') return;
    if (allSupported) {
      this.holdTime += dt;
      if (this.holdTime >= this.def.par) this.win();
    } else {
      this.holdTime = 0;
    }
  }

  // Rover Run: win when the rover root reaches the flag; lose on the clock
  // (twice par) or when the rover falls out of the arena.
  tickRoverRun(dt) {
    const flag = this.arena.flag;
    if (this.roverRootId) {
      const p = this.world.getPoint(this.roverRootId);
      if (!p) { this.lose('the rover fell apart'); return; }
      if (p.y > (this.arena.killY ?? 620)) { this.lose('the rover fell off the world'); return; }
      if (Math.hypot(p.x - flag.x, p.y - flag.y) <= flag.radius) {
        this.win();
        return;
      }
    }
    if (this.elapsed >= this.def.par * 2 + 10) this.lose('out of time');
  }

  // Quake Tower: the quake starts at 2s and runs for `par` seconds. Win when
  // the quake ends with the crown still above 70% of its start height; lose
  // at once when the crown drops below 30%.
  tickQuakeTower(dt) {
    if (!this.quakeStarted && this.elapsed >= 2) {
      this.quakeStarted = true;
      this.quakeEndsAt = this.elapsed + this.def.par;
      if (typeof this.world.setQuake === 'function') {
        this.world.setQuake(7, this.def.par);
      }
    }
    if (!this.quakeStarted || !this.crownNodeId || !this.crownStartHeight) return;
    const crown = this.world.getPoint(this.crownNodeId);
    if (!crown) { this.lose('the tower collapsed'); return; }
    const height = (this.arena.groundY ?? 460) - crown.y;
    const ratio = this.crownStartHeight > 0 ? height / this.crownStartHeight : 0;
    if (ratio < 0.3) { this.lose('the tower collapsed'); return; }
    if (this.elapsed >= this.quakeEndsAt && ratio >= 0.7) this.win();
  }

  // Egg Drop: win when all cannon shots are fired and the egg is still
  // intact; lose when the egg touches the ground.
  tickEggDrop(dt) {
    const egg = this.eggPointId ? this.world.getPoint(this.eggPointId) : null;
    if (!egg) { this.lose('the egg is gone'); return; }
    if (egg.y >= (this.arena.groundY ?? 460)) { this.lose('the egg hit the ground'); return; }
    if (this.shotsFired >= this.def.par && this.elapsed >= 5 + this.def.par * 5 + 2) {
      this.win();
    }
  }

  // One cannon shot: fires from the arena cannon toward the egg's nest.
  cannonShot(index) {
    const cannon = this.arena.cannon ?? { x: 0, y: 300 };
    const target = this.arena.egg ?? { x: 480, y: 420 };
    const dx = target.x - cannon.x;
    const dy = target.y - cannon.y;
    const dist = Math.hypot(dx, dy) || 1;
    const speed = 520;
    return {
      index,
      x: cannon.x, y: cannon.y,
      vx: (dx / dist) * speed,
      vy: (dy / dist) * speed,
      mass: 6, label: 'cannonball',
    };
  }

  win() {
    this.state = 'won';
  }

  lose(reason) {
    if (this.state !== 'playing') return;
    this.state = 'lost';
    this.loseReason = reason;
  }

  // Stars for the finished run, per the contract's star rules.
  computeStars() {
    if (this.state !== 'won') return 0;
    const cost = this.structure ? this.structure.cost() : 0;
    if (this.def.id === 'span-gap') {
      if (this.breaks === 0 && cost <= this.def.budget) return 3;
      if (this.breaks === 0) return 2;
      return 1;
    }
    if (this.def.id === 'rover-run') {
      if (this.elapsed <= this.def.par) return 3;
      if (this.elapsed <= 40) return 2;
      return 1;
    }
    if (this.def.id === 'quake-tower') {
      if (this.breaks === 0) return 3;
      if (this.breaks <= 3) return 2;
      return 1;
    }
    if (this.def.id === 'egg-drop') {
      if (this.breaks === 0) return 3;
      if (this.breaks <= 2) return 2;
      return 1;
    }
    return 1;
  }

  // Seal the result when the run ends: stars, elapsed time, breaks, cost,
  // and the failure autopsy when the run was lost.
  finish() {
    this.stars = this.computeStars();
    this.result = {
      contractId: this.def.id,
      name: this.def.name,
      state: this.state,
      stars: this.stars,
      elapsed: Number(this.elapsed.toFixed(2)),
      breaks: this.breaks,
      cost: this.structure ? this.structure.cost() : 0,
      budget: this.def.budget,
      loseReason: this.loseReason ?? null,
      autopsy: this.state === 'lost'
        ? (buildAutopsy(this.firstBreak) ?? this.strainAutopsy())
        : null,
    };
  }

  // When the run was lost without a break (a sag, a fall), blame the most
  // strained beam still standing, or fall back to a structural suggestion.
  strainAutopsy() {
    if (!this.structure) return null;
    let worst = null;
    let worstStrain = 0;
    for (const beam of this.structure.beams.values()) {
      const strain = typeof this.world.queryStrain === 'function'
        ? this.world.queryStrain(beam.worldId) : 0;
      if (strain > worstStrain) { worstStrain = strain; worst = beam; }
    }
    if (worst && worstStrain > 0.5) {
      return buildAutopsy({ beamId: worst.id, strain: worstStrain, material: worst.material });
    }
    return {
      beamId: null, label: 'deck', material: null, load: null, rating: null,
      suggestion: 'the structure sagged without breaking — add triangulation or more anchors',
    };
  }
}

// Convenience factory used by the game wiring.
export function createContractRunner(contractId, world, structure, arena, opts = {}) {
  return new ContractRunner(contractId, world, structure, arena, opts);
}
