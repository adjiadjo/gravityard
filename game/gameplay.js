// gameplay.js — GRAVITYARD game wiring (integration layer).
//
// Wraps the gameplay layer (structures.js, vehicles.js, contracts.js,
// levels.js) into the createGame(world, hooks) interface the presentation
// layer (index.html / toolbar.js) expects, and wires it to the engine
// adapter (engine.js).
//
// Coordinate space: the design arenas in levels.js are 960 x 540 with
// groundY 460; the game renders at 1280 x 720 with the ground line at
// 648. Arenas are rescaled here: x * 4/3, and y measured up from the
// ground line (y' = 648 - (460 - y) * 4/3). Two logical lines differ
// from the visual ground on purpose:
//   * the runner's groundY is 640 (8px above the visual ground), so an
//     egg resting on the ground (y = 644) trips the "egg hit the ground"
//     loss;
//   * the span-gap pit floor is 600 — a crate below the deck line has
//     fallen off the bridge, even though it physically rests on the
//     ground at 648.
//
// The engine owns thruster and balloon forces (applied from the part
// state each step); the vehicle kit's update() therefore only burns
// fuel, tracks flame state, and picks up pop events. This file syncs
// the kit's thruster state onto the world thruster objects (.on /
// .power) before each step, so the renderer shows the flame and the
// engine pushes the rover.

import { createStructure, partCost, MATERIALS, GRID, MAX_BEAM_LENGTH, MAX_ROPE_LENGTH } from './structures.js';
import { createVehicleKit, VEHICLE_PARTS } from './vehicles.js';
import { createContractRunner, getContractDef } from './contracts.js';
import { LEVELS, getLevel } from './levels.js';
import { bestStars, saveBestStars, saveBestBuild } from './storage.js';

const GROUND_Y = 648;
const LOGICAL_GROUND_Y = 640;
const PIT_FLOOR_Y = 600; // span-gap: a crate below the deck line has fallen
const SCALE = 4 / 3;

const MAT_UPPER = { wood: 'WOOD', steel: 'STEEL', rope: 'ROPE' };

// Rescale a design-space arena (960 x 540) into presentation space.
function transformArena(arena) {
  const tx = (x) => Math.round(x * SCALE);
  const ty = (y) => Math.round(GROUND_Y - (460 - y) * SCALE);
  const out = {
    ...arena,
    width: 1280,
    height: 720,
    groundY: LOGICAL_GROUND_Y,
    ground: (arena.ground || []).map((s) => ({ x0: tx(s.x0), x1: tx(s.x1), y: GROUND_Y })),
    gap: arena.gap
      ? { x0: tx(arena.gap.x0), x1: tx(arena.gap.x1), floorY: PIT_FLOOR_Y }
      : null,
    anchors: (arena.anchors || []).map((a) => ({ x: tx(a.x), y: ty(a.y) })),
    crates: (arena.crates || []).map((c) => ({ x: tx(c.x), y: ty(c.y) })),
    start: arena.start ? { x: tx(arena.start.x), y: ty(arena.start.y) } : undefined,
    flag: arena.flag
      ? { x: tx(arena.flag.x), y: ty(arena.flag.y), radius: Math.round(arena.flag.radius * SCALE) }
      : undefined,
    killY: arena.killY !== undefined ? Math.round(GROUND_Y + (arena.killY - 460) * SCALE) : undefined,
    egg: arena.egg ? { x: tx(arena.egg.x), y: ty(arena.egg.y) } : undefined,
    cannon: arena.cannon ? { x: tx(arena.cannon.x), y: ty(arena.cannon.y) } : undefined,
    quake: arena.quake,
    wind: arena.wind,
    budget: arena.budget,
  };
  return out;
}

export function createGame(world, hooks = {}) {
  const game = {
    contract: { kicker: '', title: '', goal: '', progress: 0, done: false },
    budget: { spent: 0, limit: 400 },
    stars: 0,
    mode: 'build', // 'build' | 'test' | 'paused'
    tool: 'beam',
    material: 'wood',
    slowMo: false,
    levels: LEVELS,
    levelIndex: 0,
    ghost: null,
    lastAutopsy: null,
    runner: null,
  };

  let structure = null;
  let kit = null;
  let arena = null; // transformed arena for the current level
  let testSnapshot = null;
  let debris = []; // world ids spawned during a test (cannonballs, props)
  let dragStart = null;
  let grabbed = null;

  // --- level setup ----------------------------------------------------------
  game.loadLevel = function (i) {
    const idx = ((i % LEVELS.length) + LEVELS.length) % LEVELS.length;
    game.levelIndex = idx;
    const level = LEVELS[idx];
    const found = getLevel(level.arenaId);
    arena = transformArena(found.arena);
    const def = found.contract;

    world.clear();
    structure = createStructure(world);
    kit = createVehicleKit(world, structure);
    game.runner = null;
    testSnapshot = null;
    debris = [];
    dragStart = null;
    grabbed = null;
    game.ghost = null;
    game.mode = 'build';
    game.tool = 'beam';
    game.material = 'wood';
    game.slowMo = false;
    game.lastAutopsy = null;

    // Physics ground from the arena segments; the pit floor is the bottom
    // of the canvas (a crate that falls into the gap keeps falling past
    // the contract's 600px loss line).
    world.groundSegments = arena.ground;
    world.pitFloorY = 720;
    world.setWind(arena.wind ? arena.wind.speed : 0);

    // Arena anchors are pinned structure nodes; the renderer draws them
    // as pins.
    for (const a of arena.anchors) {
      const nodeId = structure.anchorNode(a.x, a.y);
      const node = structure.getNode(nodeId);
      if (node && !world.pins.includes(node.worldId)) world.pins.push(node.worldId);
    }
    if (arena.flag) world.addFlag(arena.flag.x, arena.flag.y, 'FLAG');

    if (def) {
      game.contract = {
        kicker: `Contract ${idx + 1} — ${def.name}`,
        title: def.name,
        goal: def.description,
        progress: 0,
        done: false,
      };
      game.budget = { spent: 0, limit: def.budget };
      game.stars = bestStars(def.id);
    } else {
      game.contract = {
        kicker: 'Free Play',
        title: 'The Yard is Yours',
        goal: 'Build anything. Break everything. No budget, no timer.',
        progress: 0,
        done: false,
      };
      game.budget = { spent: 0, limit: 99999 };
      game.stars = 0;
    }
    game._refreshBudget();
  };

  game.nextLevel = function () {
    game.loadLevel(game.levelIndex + 1);
  };

  // --- per-step wiring --------------------------------------------------------
  // The bootstrap calls world.step(dt) in test mode. Wrap it once so the
  // kit and the contract runner run around the physics step. In shot mode
  // there is no runner, so the wrap is a no-op and scenes stay frozen.
  const rawStep = world.step.bind(world);
  world.step = function (dt) {
    if (game.runner && game.mode === 'test') {
      kit.update(dt);
      game._syncThrusters();
    }
    rawStep(dt);
    if (game.runner && game.mode === 'test') {
      const res = game.runner.update(dt);
      for (const shot of res.shotsDue || []) {
        const p = world.addPoint(shot.x, shot.y, {
          mass: shot.mass ?? 6,
          vx: shot.vx, vy: shot.vy,
          label: shot.label || 'cannonball',
          tag: 'cannonball',
          radius: 12,
        });
        if (p) debris.push(p.id);
      }
      game._updateProgress();
      if (res.stateChanged) game._finishRun();
      game._refreshBudget();
    }
  };

  // The kit burns fuel and tracks flame; the engine pushes from the world
  // thruster's .on / .power, which the renderer also reads for the flame.
  game._syncThrusters = function () {
    if (!kit) return;
    for (const t of kit.thrusters.values()) {
      const wt = t.worldId;
      if (wt && typeof wt === 'object') {
        wt.on = t.fuelLeft > 0 && t.throttle > 0;
        wt.power = t.throttle;
      }
    }
  };

  game._updateProgress = function () {
    const r = game.runner;
    if (!r || !game.contract) return;
    let p = 0;
    if (r.def.id === 'span-gap') p = Math.min(1, r.holdTime / r.def.par);
    else if (r.def.id === 'rover-run') {
      const flag = arena.flag;
      const root = r.roverRootId ? world.getPoint(r.roverRootId) : null;
      if (root && flag) {
        const start = arena.start || { x: 107, y: 621 };
        const total = Math.hypot(flag.x - start.x, flag.y - start.y) || 1;
        const left = Math.hypot(flag.x - root.x, flag.y - root.y);
        p = Math.min(1, Math.max(0, 1 - left / total));
      }
    } else if (r.def.id === 'quake-tower') p = Math.min(1, r.elapsed / (2 + r.def.par));
    else if (r.def.id === 'egg-drop') p = Math.min(1, r.shotsFired / r.def.par);
    game.contract.progress = p;
  };

  game._finishRun = function () {
    const r = game.runner;
    if (!r || !r.result) return;
    const result = r.result;
    game.stars = result.stars;
    game.contract.done = result.state === 'won';
    game.contract.progress = result.state === 'won' ? 1 : game.contract.progress;
    if (result.state === 'won') {
      const level = LEVELS[game.levelIndex];
      if (level.contractId) {
        saveBestStars(level.contractId, result.stars);
        saveBestBuild(level.contractId, {
          structure: structure.serialize(),
          kit: kit.serialize(),
        });
      }
      if (hooks.onLevelComplete) hooks.onLevelComplete(result.stars);
    } else {
      game.lastAutopsy = result.autopsy;
      const a = result.autopsy;
      if (a && hooks.onToast) {
        const load = a.load !== null && a.load !== undefined ? `${a.load} vs ${a.rating} rating` : 'overloaded';
        hooks.onToast(`SNAPPED · ${a.label} — ${load}. Fix: ${a.suggestion}`, 5200);
      } else if (hooks.onToast) {
        hooks.onToast(result.loseReason || 'Contract failed — rebuild and try again.', 4200);
      }
    }
  };

  game._refreshBudget = function () {
    if (!structure || !kit) return;
    game.budget.spent = structure.cost() + kit.cost();
  };

  // --- test control -----------------------------------------------------------
  game.startTest = function () {
    if (game.mode === 'test') return;
    if (!structure) return;
    const counts = structure.counts();
    if (counts.beams + counts.ropes === 0 && kit.counts().wheels === 0) {
      if (hooks.onToast) hooks.onToast('Build something first — a beam, a rope, a wheel.', 2600);
      return;
    }
    testSnapshot = { structure: structure.serialize(), kit: kit.serialize() };
    const level = LEVELS[game.levelIndex];
    if (level.contractId) {
      game.runner = createContractRunner(level.contractId, world, structure, arena, {});
      // The runner spawns its props (crates, egg); track them as debris
      // so stopTest can clean them up.
      debris = [...(game.runner.cratePoints || [])];
      if (game.runner.eggPointId) debris.push(game.runner.eggPointId);
    } else {
      game.runner = null;
    }
    game.mode = 'test';
    game.contract.progress = 0;
    game.contract.done = false;
    game.lastAutopsy = null;
  };

  game.stopTest = function () {
    if (game.mode !== 'test' && game.mode !== 'paused') return;
    game.mode = 'build';
    game.runner = null;
    // Remove test debris: cannonballs and the runner's props. A debris
    // point that belongs to a crate removes the whole crate. Debris ids
    // may be point objects (the runner's cratePoints are the crates'
    // top-left corner points) or numbers — normalize to the numeric id
    // before the crate lookup, or the lookup misses and only the one
    // corner point is removed, leaking the rest of the crate.
    for (const id of debris) {
      const num = typeof id === 'object' ? id.id : id;
      const crate = world._crateByPointId ? world._crateByPointId.get(num) : null;
      if (crate) world.removePart(crate.id);
      else world.removePart(num);
    }
    debris = [];
    // Restore the pre-test build (broken beams come back whole).
    if (testSnapshot) {
      structure.rebuildFrom(testSnapshot.structure);
      kit.rebuildFrom(testSnapshot.kit);
      testSnapshot = null;
    }
    // Refresh the pin markers (rebuild mints fresh point objects).
    world.pins.length = 0;
    for (const node of structure.nodes.values()) {
      if (node.pinned) world.pins.push(node.worldId);
    }
    game._refreshBudget();
  };

  game.togglePause = function () {
    if (game.mode === 'test') game.mode = 'paused';
    else if (game.mode === 'paused') game.mode = 'test';
  };

  game.setSlowMo = function (b) {
    game.slowMo = !!b;
  };

  game.setTool = function (t) {
    game.tool = t;
  };

  game.setMaterial = function (m) {
    game.material = m;
  };

  // --- building ---------------------------------------------------------------
  function nodeAt(x, y) {
    const sx = Math.round(x / GRID) * GRID;
    const sy = Math.round(y / GRID) * GRID;
    for (const node of structure.nodes.values()) {
      if (node.x === sx && node.y === sy) return node.id;
    }
    return structure.addNode(sx, sy, {});
  }

  game.place = function (kind, material, a, b) {
    if (!structure || !kit || game.mode !== 'build') return false;
    const matUpper = MAT_UPPER[material] || 'WOOD';
    let ok = false;
    if (kind === 'beam' || kind === 'rope') {
      if (!a || !b) return false;
      const na = nodeAt(a.x, a.y);
      const nb = nodeAt(b.x, b.y);
      if (!na || !nb || na === nb) return false;
      ok = kind === 'beam'
        ? !!structure.addBeam(na, nb, matUpper)
        : !!structure.addRope(na, nb, matUpper);
    } else if (kind === 'wheel' || kind === 'thruster' || kind === 'balloon') {
      if (!a) return false;
      const nodeId = nodeAt(a.x, a.y);
      if (!nodeId) return false;
      if (kind === 'wheel') ok = !!kit.attachWheel(nodeId, {});
      else if (kind === 'thruster') ok = !!kit.attachThruster(nodeId, { angle: -Math.PI / 2 });
      else ok = !!kit.attachBalloon(nodeId, {});
    }
    if (ok) {
      game._refreshBudget();
      world._emit('place');
    }
    return ok;
  };

  game.eraseAt = function (x, y) {
    if (!structure || !kit) return false;
    let best = null;
    let bestDist = 22;
    const consider = (px, py, id, remove) => {
      const d = Math.hypot(px - x, py - y);
      if (d < bestDist) { bestDist = d; best = { id, remove }; }
    };
    for (const beam of structure.beams.values()) {
      const a = structure.nodePosition(beam.a);
      const b = structure.nodePosition(beam.b);
      if (!a || !b) continue;
      consider((a.x + b.x) / 2, (a.y + b.y) / 2, beam.id, () => structure.removePart(beam.id));
    }
    for (const rope of structure.ropes.values()) {
      const a = structure.nodePosition(rope.a);
      const b = structure.nodePosition(rope.b);
      if (!a || !b) continue;
      consider((a.x + b.x) / 2, (a.y + b.y) / 2, rope.id, () => structure.removePart(rope.id));
    }
    for (const w of kit.wheels.values()) {
      const node = structure.getNode(w.nodeId);
      if (node) consider(node.x, node.y, w.id, () => kit.removePart(w.id));
    }
    for (const t of kit.thrusters.values()) {
      const node = structure.getNode(t.nodeId);
      if (node) consider(node.x, node.y, t.id, () => kit.removePart(t.id));
    }
    for (const l of kit.balloons.values()) {
      const node = structure.getNode(l.nodeId);
      if (node) consider(node.x, node.y, l.id, () => kit.removePart(l.id));
    }
    if (best) {
      best.remove();
      game._refreshBudget();
      return true;
    }
    return false;
  };

  function nearestPoint(x, y, maxDist) {
    let best = null;
    let bestDist = maxDist;
    for (const p of world.points) {
      if (p.pinned) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    return best;
  }

  game.grabAt = function (x, y) {
    grabbed = nearestPoint(x, y, 26);
    return !!grabbed;
  };

  game.grabMove = function (x, y) {
    if (!grabbed) return;
    grabbed.x = x;
    grabbed.y = y;
    grabbed.px = x;
    grabbed.py = y;
  };

  game.grabEnd = function () {
    grabbed = null;
  };

  game.pinAt = function (x, y) {
    let best = null;
    let bestDist = 26;
    for (const p of world.points) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    if (!best) return false;
    best.pinned = true;
    best.invMass = 0;
    if (!world.pins.includes(best)) world.pins.push(best);
    return true;
  };

  game.undo = function () {
    if (!structure || !kit) return false;
    const ok = structure.undo();
    if (ok) {
      // Prune kit parts whose node vanished with the undo.
      kit.rebuildFrom(kit.serialize());
      game._refreshBudget();
    }
    return ok;
  };

  game.clearBuild = function () {
    if (!structure || !kit) return;
    const anchors = [...structure.nodes.values()]
      .filter((n) => n.pinned)
      .map((n) => ({ id: n.id, x: n.x, y: n.y, pinned: true }));
    structure.rebuildFrom({ version: 1, grid: GRID, nodes: anchors, beams: [], ropes: [] });
    kit.rebuildFrom({ version: 1, wheels: [], thrusters: [], balloons: [] });
    game._refreshBudget();
  };

  // --- ghost preview + economy --------------------------------------------------
  game.updateGhost = function (x, y) {
    if (x === null || x === undefined || y === null || y === undefined) {
      game.ghost = null;
      dragStart = null;
      return;
    }
    const sx = Math.round(x / GRID) * GRID;
    const sy = Math.round(y / GRID) * GRID;
    if (!game.ghost || !dragStart) {
      dragStart = { x: sx, y: sy };
      game.ghost = { a: { x: sx, y: sy }, b: { x: sx, y: sy }, valid: false, cost: 0 };
      return;
    }
    const len = Math.hypot(sx - dragStart.x, sy - dragStart.y);
    const maxLen = game.tool === 'rope' ? MAX_ROPE_LENGTH : MAX_BEAM_LENGTH;
    const matUpper = MAT_UPPER[game.material] || 'WOOD';
    const valid = len >= GRID && len <= maxLen;
    game.ghost = {
      a: { x: dragStart.x, y: dragStart.y },
      b: { x: sx, y: sy },
      valid,
      cost: valid ? partCost(matUpper, len) : 0,
    };
  };

  game.costOf = function (kind, material) {
    if (kind === 'wheel') return VEHICLE_PARTS.WHEEL.cost;
    if (kind === 'thruster') return VEHICLE_PARTS.THRUSTER.cost;
    if (kind === 'balloon') return VEHICLE_PARTS.BALLOON.cost;
    const matUpper = MAT_UPPER[material] || 'WOOD';
    return partCost(matUpper, 100); // representative 100px beam/rope
  };

  game.canAfford = function (kind, material) {
    if (!game.budget) return true;
    return game.budget.spent + game.costOf(kind, material) <= game.budget.limit;
  };

  game.maxStrain = function () {
    let worst = 0;
    for (const beam of world.beams || []) {
      if (beam && !beam.broken) worst = Math.max(worst, Math.abs(beam.strain || 0));
    }
    for (const rope of world.ropes || []) {
      if (rope && !rope.broken) worst = Math.max(worst, Math.abs(rope.strain || 0));
    }
    return worst;
  };

  return game;
}
