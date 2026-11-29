// engine.js — GRAVITYARD physics adapter.
//
// This is the integration layer between the verlet engine (verlet.js,
// forces.js, stress.js, materials.js) and the two layers that use it:
//   * the gameplay layer (structures.js / vehicles.js / contracts.js / levels.js)
//     talks to the world through the PhysicsPort: addPoint/addBeam/addRope
//     return numeric ids, getPoint/getBeam/queryStrain/drainEvents/applyForce,
//     setWind/setQuake, addWheel/addThruster/addBalloon.
//   * the presentation layer (index.html / renderer.js / toolbar.js / shots.js)
//     reads the world arrays (points/beams/ropes/wheels/balloons/thrusters/
//     crates/flags/pins) and calls addPoint/addBeam/addRope/addWheel/
//     addBalloon/addThruster/addCrate/addFlag with point objects,
//     world.step(dt), world.quake/gust/cannon/wreckingBall, world.on(...).
//
// Both callers are served by one world object. Where the two conventions
// differ, this file resolves them:
//   * ids: one unified id space for every world object (points, beams,
//     ropes, wheels, thrusters, balloons, crates, flags). addPoint returns
//     the point object (which carries .id); addBeam/addRope return the
//     numeric id; addWheel/addThruster/addBalloon/addCrate/addFlag return
//     the part object (which carries .id). getPoint/getBeam/removePart
//     accept either a number or the object itself.
//   * materials: gameplay passes UPPERCASE ('WOOD'/'STEEL'/'ROPE'),
//     presentation passes lowercase ('wood'/'steel'/'rope'); both map to
//     the engine's material table (wood 0.06, steel 0.12, rope 0.15).
//   * strain: the engine computes raw signed strain; this file exposes it
//     NORMALIZED so 1.0 = breaking point (compression tolerates 1.6x).
//   * events: drainEvents() returns the events accumulated by the last
//     step, cleared at the start of the NEXT step — so the vehicle kit
//     (which drains before the step) and the contract runner (which drains
//     after it) both see each step's events exactly once.
//   * ground: the verlet world's flat floor is disabled; this file does
//     segmented ground collision (arena ground segments + a pit floor),
//     so crates can fall into a gap.
//   * balloons: lift is applied to the balloon's string target (and, for
//     presentation balloons, to the envelope point). Assigning
//     balloon.point retargets the string — the lift follows the target.
//   * thrusters: the angle stored on a thruster is the FLAME direction
//     (what the renderer draws). The kit passes a thrust direction, so
//     the gameplay form flips it by PI at creation. Force is applied
//     opposite the flame angle while the thruster is on.

import {
  createWorld as createVerletWorld,
  addPoint as verletAddPoint,
  addBeam as verletAddBeam,
  addRope as verletAddRope,
  step as verletStep,
  pointVelocity,
  FIXED_DT,
} from './verlet.js';
import { applyWind, applyQuake, spawnCannonBall } from './forces.js';
import { updateStress, COMPRESSION_FACTOR } from './stress.js';
import { material as engineMaterial } from './materials.js';

const WORLD_W = 1280;
const WORLD_H = 720;
const GROUND_Y = 648;
const DEFAULT_RADIUS = 4; // every joint gets a small collision radius so
// crates rest on deck points instead of falling through them
const QUAKE_SCALE = 120; // contract magnitude 7 -> 840 px/s^2 of shake accel
const THRUST_ACCEL = 900; // px/s^2 per unit of thruster power
const WHEEL_DRIVE = 400; // px/s^2 of forward accel from a motor wheel
const BALLOON_LIFT_ACCEL = 980 * 1.6; // presentation balloons (lift = 1)

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function resolvePoint(world, p) {
  if (p && typeof p === 'object') return p;
  return world._pointsById.get(p) || null;
}

export function createWorld(opts = {}) {
  const vw = createVerletWorld({
    gravity: opts.gravity ?? 980,
    groundY: Infinity, // segmented ground is handled by this adapter
    wallLeft: 0,
    wallRight: WORLD_W,
  });
  const seed = opts.seed ?? 1337;

  const world = {
    seed,
    // --- presentation arrays (renderer reads these) ---
    ropes: [],
    wheels: [],
    balloons: [],
    thrusters: [],
    crates: [],
    flags: [],
    pins: [],
    // --- segmented ground: [{x0,x1,y}] + pit floor; gameplay sets these ---
    groundSegments: [{ x0: -1000, x1: WORLD_W + 1000, y: GROUND_Y }],
    pitFloorY: GROUND_Y,
    // --- private state ---
    _vw: vw,
    _nextId: 1,
    _pointsById: new Map(),
    _beamsById: new Map(),
    _ropesById: new Map(),
    _wheelsById: new Map(),
    _balloonsById: new Map(),
    _thrustersById: new Map(),
    _cratesById: new Map(),
    _flagsById: new Map(),
    _crateByPointId: new Map(), // point id -> crate (for balloon lift)
    _listeners: new Map(),
    _events: [],
    _baseWind: 0,
    _windBoost: 0,
    _windEff: 0,
    _quake: null, // { magnitude, durationTicks, startTick }
    _shake: 0,
  };

  // points/beams delegate to the verlet world (updateStress reassigns its
  // arrays, so a getter never goes stale); ropes are presentation objects.
  Object.defineProperty(world, 'points', { get() { return vw.points; } });
  Object.defineProperty(world, 'beams', { get() { return vw.beams; } });
  Object.defineProperty(world, 'time', { get() { return vw.time; } });
  Object.defineProperty(world, 'tick', { get() { return vw.tick; } });
  Object.defineProperty(world, 'wind', {
    get() { return world._windEff || world._baseWind; },
    set(v) { world._baseWind = clamp(Number(v) || 0, -1, 1); },
  });
  Object.defineProperty(world, 'shake', {
    get() { return world._shake; },
    set(v) { world._shake = clamp(Number(v) || 0, 0, 1); },
  });

  // --- helpers ------------------------------------------------------------
  world._mintId = function () { return world._nextId++; };

  world._emit = function (event, ...args) {
    const listeners = world._listeners.get(event);
    if (!listeners) return;
    for (const cb of listeners) {
      try { cb(...args); } catch (_e) { /* a listener must never break the sim */ }
    }
  };

  world.groundHeightAt = function (x) {
    for (const seg of world.groundSegments) {
      if (x >= seg.x0 && x <= seg.x1) return seg.y;
    }
    return world.pitFloorY;
  };

  // --- events -------------------------------------------------------------
  world.on = function (event, cb) {
    if (!world._listeners.has(event)) world._listeners.set(event, []);
    world._listeners.get(event).push(cb);
    return world;
  };

  // Events accumulated by the last step; cleared at the start of the next
  // step, so kit (drains before step) and runner (drains after) both see
  // each step's events exactly once.
  world.drainEvents = function () {
    return [...world._events];
  };

  // --- points ---------------------------------------------------------------
  world.addPoint = function (x, y, opts = {}) {
    // The contract runner spawns its span-gap crates as plain points
    // (label 'crate'); give them a real visible crate body and track the
    // top-left corner as the runner's crate point.
    if (opts.label === 'crate') {
      const crate = world.addCrate(x, y, 36, 36);
      return crate.points[0];
    }
    const p = verletAddPoint(vw, x, y, {
      pinned: opts.pinned,
      mass: opts.mass,
      label: opts.label,
      tag: opts.tag,
      vx: opts.vx,
      vy: opts.vy,
      radius: opts.radius ?? DEFAULT_RADIUS,
      restitution: opts.restitution,
    });
    p.id = world._mintId();
    world._pointsById.set(p.id, p);
    return p;
  };

  world.getPoint = function (id) {
    const p = resolvePoint(world, id);
    if (!p) return undefined;
    const v = pointVelocity(p);
    return { x: p.x, y: p.y, vx: v.vx, vy: v.vy, pinned: !!p.pinned };
  };

  world.setVelocity = function (point, vx, vy) {
    const p = resolvePoint(world, point);
    if (!p) return;
    const dt = FIXED_DT / vw.substeps;
    p.px = p.x - (vx || 0) * dt;
    p.py = p.y - (vy || 0) * dt;
  };

  world.applyForce = function (pointId, fx, fy) {
    const p = resolvePoint(world, pointId);
    if (!p || p.invMass === 0) return;
    p.fx += fx || 0;
    p.fy += fy || 0;
  };

  // --- beams and ropes ------------------------------------------------------
  function normalizeMaterial(mat) {
    const lower = String(mat || 'wood').toLowerCase();
    return engineMaterial(lower).id;
  }

  world.addBeam = function (a, b, opts = {}) {
    const pa = resolvePoint(world, a);
    const pb = resolvePoint(world, b);
    if (!pa || !pb) return null;
    const mat = normalizeMaterial(opts.material);
    const beam = verletAddBeam(vw, pa, pb, {
      material: mat,
      stiffness: engineMaterial(mat).stiffness,
      breakStrain: opts.breakStrain ?? engineMaterial(mat).breakStrain,
      label: opts.label,
    });
    beam.id = world._mintId();
    world._beamsById.set(beam.id, beam);
    return beam.id;
  };

  world.getBeam = function (id) {
    const beam = typeof id === 'object' ? id : world._beamsById.get(id);
    if (!beam || beam.broken) return undefined;
    return {
      a: beam.a.id, b: beam.b.id,
      material: beam.material,
      strain: world.queryStrain(beam.id),
      broken: !!beam.broken,
    };
  };

  world.addRope = function (a, b, opts = {}) {
    const pa = resolvePoint(world, a);
    const pb = resolvePoint(world, b);
    if (!pa || !pb) return null;
    const segments = Math.max(1, opts.segments ?? 1);
    const rope = {
      id: world._mintId(),
      points: [pa],
      links: [],
      strain: 0,
      broken: false,
      material: 'rope',
    };
    let prev = pa;
    for (let i = 1; i < segments; i++) {
      const t = i / segments;
      const mid = verletAddPoint(vw, pa.x + (pb.x - pa.x) * t, pa.y + (pb.y - pa.y) * t, {
        mass: 0.4, radius: 2, label: 'rope', tag: 'rope',
      });
      mid.id = world._mintId();
      world._pointsById.set(mid.id, mid);
      rope.points.push(mid);
      prev = mid;
    }
    rope.points.push(pb);
    for (let i = 0; i < rope.points.length - 1; i++) {
      const link = verletAddRope(vw, rope.points[i], rope.points[i + 1], {
        stiffness: 1.0,
        breakStrain: opts.breakStrain ?? engineMaterial('rope').breakStrain,
      });
      link.id = world._mintId();
      rope.links.push(link);
    }
    world.ropes.push(rope);
    world._ropesById.set(rope.id, rope);
    return rope.id;
  };

  world.removeBeam = function (beam) {
    const id = typeof beam === 'object' ? beam.id : beam;
    const b = world._beamsById.get(id);
    if (!b) return false;
    const idx = vw.beams.indexOf(b);
    if (idx >= 0) vw.beams.splice(idx, 1);
    world._beamsById.delete(id);
    return true;
  };

  world.removePoint = function (point) {
    const p = resolvePoint(world, point);
    if (!p) return false;
    // Drop every link attached to this point first.
    for (const beam of [...vw.beams]) {
      if (beam.a === p || beam.b === p) world.removeBeam(beam.id);
    }
    for (const rope of [...world.ropes]) {
      if (rope.points.includes(p)) world._removeRope(rope.id);
    }
    const idx = vw.points.indexOf(p);
    if (idx >= 0) vw.points.splice(idx, 1);
    world._pointsById.delete(p.id);
    const pinIdx = world.pins.indexOf(p);
    if (pinIdx >= 0) world.pins.splice(pinIdx, 1);
    return true;
  };

  world._removeRope = function (id) {
    const rope = world._ropesById.get(id);
    if (!rope) return false;
    for (const link of rope.links) {
      const idx = vw.ropes.indexOf(link);
      if (idx >= 0) vw.ropes.splice(idx, 1);
    }
    const idx = world.ropes.indexOf(rope);
    if (idx >= 0) world.ropes.splice(idx, 1);
    world._ropesById.delete(id);
    return true;
  };

  // Remove any world object by id (number) or by the object itself:
  // points (with their links), beams, ropes, wheels, thrusters, balloons,
  // crates, flags.
  world.removePart = function (id) {
    const num = typeof id === 'object' ? id.id : id;
    if (world._pointsById.has(num)) return world.removePoint(num);
    if (world._beamsById.has(num)) return world.removeBeam(num);
    if (world._ropesById.has(num)) return world._removeRope(num);
    if (world._wheelsById.has(num)) return world._removeWheel(num);
    if (world._thrustersById.has(num)) return world._removeThruster(num);
    if (world._balloonsById.has(num)) return world._removeBalloon(num);
    if (world._cratesById.has(num)) return world._removeCrate(num);
    if (world._flagsById.has(num)) {
      const f = world._flagsById.get(num);
      const idx = world.flags.indexOf(f);
      if (idx >= 0) world.flags.splice(idx, 1);
      world._flagsById.delete(num);
      return true;
    }
    return false;
  };

  world.queryStrain = function (beamId) {
    const num = typeof beamId === 'object' ? beamId.id : beamId;
    const beam = world._beamsById.get(num);
    if (beam) return Math.abs(beam.strain || 0);
    const rope = world._ropesById.get(num);
    if (rope) return Math.abs(rope.strain || 0);
    return 0;
  };

  // --- wheels ---------------------------------------------------------------
  world.addWheel = function (x, y, r, opts = {}) {
    const axle = opts.axlePointId !== undefined
      ? resolvePoint(world, opts.axlePointId)
      : (opts.axle || null);
    const center = axle || verletAddPoint(vw, x, y, {
      mass: 2, radius: r, label: 'wheel', tag: 'wheel',
    });
    if (!axle) {
      center.id = world._mintId();
      world._pointsById.set(center.id, center);
    }
    const rim = [];
    const beams = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const rp = verletAddPoint(vw, center.x + Math.cos(a) * r, center.y + Math.sin(a) * r, {
        mass: 0.5, radius: 4, label: 'wheel-rim', tag: 'wheel',
      });
      rp.id = world._mintId();
      world._pointsById.set(rp.id, rp);
      rim.push(rp);
    }
    for (let i = 0; i < 4; i++) {
      const spoke = verletAddBeam(vw, center, rim[i], {
        material: 'steel', stiffness: 1.0, breakStrain: 0.5,
      });
      spoke.id = world._mintId();
      world._beamsById.set(spoke.id, spoke);
      beams.push(spoke);
      const next = rim[(i + 1) % 4];
      const rimBeam = verletAddBeam(vw, rim[i], next, {
        material: 'steel', stiffness: 1.0, breakStrain: 0.5,
      });
      rimBeam.id = world._mintId();
      world._beamsById.set(rimBeam.id, rimBeam);
      beams.push(rimBeam);
    }
    const wheel = {
      id: world._mintId(),
      x: center.x, y: center.y, r,
      angle: 0, av: 0, vx: 0, vy: 0,
      points: [center, ...rim],
      beams,
      axle: center,
      motor: opts.motor !== false,
      torque: opts.torque ?? 1.0,
    };
    world.wheels.push(wheel);
    world._wheelsById.set(wheel.id, wheel);
    return wheel;
  };

  world.getWheel = function (id) {
    const w = typeof id === 'object' ? id : world._wheelsById.get(id);
    if (!w) return undefined;
    return { x: w.x, y: w.y, radius: w.r, spinning: Math.abs(w.av) > 0.1 };
  };

  world._removeWheel = function (id) {
    const num = typeof id === 'object' ? id.id : id;
    const w = world._wheelsById.get(num);
    if (!w) return false;
    for (const b of [...w.beams]) world.removeBeam(b.id);
    for (const p of [...w.points]) {
      // The axle point belongs to the structure, not the wheel — keep it.
      if (p !== w.axle) world.removePoint(p.id);
    }
    const idx = world.wheels.indexOf(w);
    if (idx >= 0) world.wheels.splice(idx, 1);
    world._wheelsById.delete(num);
    return true;
  };

  // --- thrusters --------------------------------------------------------------
  // Presentation form: addThruster(x, y, angle, { power }) — angle is the
  // FLAME direction. Gameplay form: addThruster(pointId, { angle, thrust,
  // fuel }) — angle is the THRUST direction, flipped to flame direction here.
  world.addThruster = function (a, b, c, d) {
    let point;
    let angle;
    let opts = {};
    if (typeof a === 'object' || (typeof a === 'number' && typeof b === 'object')) {
      // Gameplay form: (point, { angle, thrust, fuel }).
      point = resolvePoint(world, a);
      opts = b || {};
      angle = (opts.angle ?? -Math.PI / 2) + Math.PI; // thrust -> flame
    } else {
      // Presentation form: (x, y, angle, { power }).
      point = verletAddPoint(vw, a, b, { mass: 1.5, radius: 4, label: 'thruster', tag: 'thruster' });
      point.id = world._mintId();
      world._pointsById.set(point.id, point);
      angle = c ?? 0;
      opts = d || {};
    }
    if (!point) return null;
    const thruster = {
      id: world._mintId(),
      x: point.x, y: point.y,
      angle,
      power: opts.power ?? 1,
      on: false,
      point,
      fuel: opts.fuel ?? Infinity,
      fuelLeft: opts.fuel ?? Infinity,
      throttle: 1,
      kitDriven: typeof a === 'object' || (typeof a === 'number' && typeof b === 'object'),
    };
    world.thrusters.push(thruster);
    world._thrustersById.set(thruster.id, thruster);
    return thruster;
  };

  world._removeThruster = function (id) {
    const num = typeof id === 'object' ? id.id : id;
    const t = world._thrustersById.get(num);
    if (!t) return false;
    // The thruster point belongs to the structure when kit-driven; only
    // remove it when this thruster owns it (presentation form).
    if (!t.kitDriven) world.removePoint(t.point.id);
    const idx = world.thrusters.indexOf(t);
    if (idx >= 0) world.thrusters.splice(idx, 1);
    world._thrustersById.delete(num);
    return true;
  };

  // --- balloons ---------------------------------------------------------------
  // Presentation form: addBalloon(x, y, r, lift) — lift is a multiplier
  // (1 = full lift). Gameplay form: addBalloon(pointId, { lift }) — lift
  // is an accel in px/s^2 (the kit's BALLOON_LIFT, 700).
  world.addBalloon = function (a, b, c, d) {
    let envelope = null;
    let target = null;
    let liftAccel;
    let r = 30;
    if (typeof a === 'object' || (typeof a === 'number' && typeof b === 'object')) {
      // Gameplay form: the balloon is tied to a structure node; it draws
      // above the node and lifts it.
      target = resolvePoint(world, a);
      const opts = b || {};
      liftAccel = opts.lift ?? 700;
      r = 26;
    } else {
      // Presentation form: a free envelope point plus a string target.
      envelope = verletAddPoint(vw, a, b, { mass: 0.5, radius: 0, label: 'balloon', tag: 'balloon' });
      envelope.id = world._mintId();
      world._pointsById.set(envelope.id, envelope);
      target = verletAddPoint(vw, a, b, { mass: 0.2, radius: 0, label: 'balloon-string', tag: 'balloon-target' });
      target.id = world._mintId();
      target._balloonTarget = true;
      world._pointsById.set(target.id, target);
      liftAccel = (c === undefined ? 1 : c) * BALLOON_LIFT_ACCEL;
      // NOTE: the presentation call is addBalloon(x, y, r, lift) — the
      // third argument is the radius, the fourth the lift multiplier.
      r = typeof c === 'number' ? c : 30;
      liftAccel = (typeof d === 'number' ? d : 1) * BALLOON_LIFT_ACCEL;
    }
    if (!target) return null;
    const balloon = {
      id: world._mintId(),
      x: envelope ? envelope.x : target.x,
      y: envelope ? envelope.y : target.y - 60,
      r,
      lift: liftAccel,
      liftAccel,
      envelope,
      _point: target,
      vx: 0, vy: 0,
    };
    // Retargeting the string moves the lift to the new target; a
    // balloon-owned string target left behind is removed from the world.
    Object.defineProperty(balloon, 'point', {
      get() { return balloon._point; },
      set(p) {
        const old = balloon._point;
        if (old && old._balloonTarget && old !== p) world.removePoint(old.id);
        balloon._point = p;
      },
      enumerable: true,
      configurable: true,
    });
    world.balloons.push(balloon);
    world._balloonsById.set(balloon.id, balloon);
    return balloon;
  };

  world.getBalloon = function (id) {
    const b = typeof id === 'object' ? id : world._balloonsById.get(id);
    if (!b) return undefined;
    return { lift: b.liftAccel, popped: !!b.popped, x: b.x, y: b.y };
  };

  world._removeBalloon = function (id) {
    const num = typeof id === 'object' ? id.id : id;
    const b = world._balloonsById.get(num);
    if (!b) return false;
    if (b.envelope) world.removePoint(b.envelope.id);
    if (b._point && b._point._balloonTarget) world.removePoint(b._point.id);
    const idx = world.balloons.indexOf(b);
    if (idx >= 0) world.balloons.splice(idx, 1);
    world._balloonsById.delete(num);
    return true;
  };

  // --- crates -----------------------------------------------------------------
  world.addCrate = function (x, y, w, h) {
    const hw = w / 2, hh = h / 2;
    const corners = [
      verletAddPoint(vw, x - hw, y - hh, { mass: 2, radius: 6, restitution: 0.1, label: 'crate', tag: 'crate' }),
      verletAddPoint(vw, x + hw, y - hh, { mass: 2, radius: 6, restitution: 0.1, label: 'crate', tag: 'crate' }),
      verletAddPoint(vw, x + hw, y + hh, { mass: 2, radius: 6, restitution: 0.1, label: 'crate', tag: 'crate' }),
      verletAddPoint(vw, x - hw, y + hh, { mass: 2, radius: 6, restitution: 0.1, label: 'crate', tag: 'crate' }),
    ];
    for (const p of corners) {
      p.id = world._mintId();
      world._pointsById.set(p.id, p);
    }
    const beams = [];
    const pairs = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]];
    for (const [i, j] of pairs) {
      const beam = verletAddBeam(vw, corners[i], corners[j], {
        material: 'steel', stiffness: 1.0, breakStrain: 0.5,
      });
      beam.id = world._mintId();
      world._beamsById.set(beam.id, beam);
      beams.push(beam);
    }
    const crate = {
      id: world._mintId(),
      x, y, w, h, angle: 0, vx: 0, vy: 0,
      points: corners,
      beams,
    };
    for (const p of corners) world._crateByPointId.set(p.id, crate);
    world.crates.push(crate);
    world._cratesById.set(crate.id, crate);
    return crate;
  };

  world._removeCrate = function (id) {
    const num = typeof id === 'object' ? id.id : id;
    const c = world._cratesById.get(num);
    if (!c) return false;
    for (const b of [...c.beams]) world.removeBeam(b.id);
    for (const p of [...c.points]) {
      world._crateByPointId.delete(p.id);
      world.removePoint(p.id);
    }
    const idx = world.crates.indexOf(c);
    if (idx >= 0) world.crates.splice(idx, 1);
    world._cratesById.delete(num);
    return true;
  };

  // --- flags ------------------------------------------------------------------
  world.addFlag = function (x, y, label) {
    const flag = { id: world._mintId(), x, y, label: label || 'GOAL', reached: false };
    world.flags.push(flag);
    world._flagsById.set(flag.id, flag);
    return flag;
  };

  // --- wind / quake / cannon / wrecking ball ----------------------------------
  world.setWind = function (v) {
    world._baseWind = clamp((Number(v) || 0) / 100, -1, 1);
  };

  world.setQuake = function (magnitude, seconds) {
    world._quake = {
      magnitude: (magnitude || 0) * QUAKE_SCALE,
      durationTicks: Math.max(1, Math.round((seconds || 1) * 60)),
      startTick: vw.tick,
    };
  };

  world.quake = function (strength) {
    world.setQuake(strength || 1, 1.5);
    world._shake = Math.min(1, world._shake + 0.5);
  };

  world.gust = function (strength) {
    world._windBoost = clamp(strength || 0, -1, 1);
  };

  world.cannon = function (x, y, angle, power) {
    const speed = power ?? 520;
    return world.addPoint(x, y, {
      mass: 12, radius: 12,
      vx: Math.cos(angle || 0) * speed,
      vy: Math.sin(angle || 0) * speed,
      label: 'cannonball', tag: 'cannonball',
    });
  };

  world.wreckingBall = function (x, y) {
    const anchor = world.addPoint(x, y, { pinned: true, label: 'crane' });
    world.pins.push(anchor);
    let prev = anchor;
    const segments = 6;
    const segLen = 200 / segments;
    for (let i = 1; i <= segments; i++) {
      const last = i === segments;
      const p = world.addPoint(x, y + segLen * i, {
        mass: last ? 14 : 0.4,
        label: last ? 'wrecking-ball' : 'chain',
        tag: last ? 'wrecking-ball' : 'chain',
        radius: last ? 18 : 3,
      });
      world.addRope(prev, p, {});
      prev = p;
    }
    return { anchor, ball: prev };
  };

  // --- reset ------------------------------------------------------------------
  world.clear = function () {
    vw.points.length = 0;
    vw.beams.length = 0;
    vw.ropes.length = 0;
    vw.tick = 0;
    vw.time = 0;
    vw.snapped = [];
    vw.firstSnap = null;
    vw.nextPointId = 1;
    vw.nextBeamId = 1;
    world.ropes.length = 0;
    world.wheels.length = 0;
    world.balloons.length = 0;
    world.thrusters.length = 0;
    world.crates.length = 0;
    world.flags.length = 0;
    world.pins.length = 0;
    world._pointsById.clear();
    world._beamsById.clear();
    world._ropesById.clear();
    world._wheelsById.clear();
    world._balloonsById.clear();
    world._thrustersById.clear();
    world._cratesById.clear();
    world._flagsById.clear();
    world._crateByPointId.clear();
    world._events = [];
    world._nextId = 1;
    world._baseWind = 0;
    world._windBoost = 0;
    world._windEff = 0;
    world._quake = null;
    world._shake = 0;
    world.groundSegments = [{ x0: -1000, x1: WORLD_W + 1000, y: GROUND_Y }];
    world.pitFloorY = GROUND_Y;
  };

  // --- the step -----------------------------------------------------------------
  const rawStep = function (dt = FIXED_DT) {
    // A new step clears the previous step's events (see drainEvents).
    world._events = [];

    // Wind: steady base + a decaying gust.
    const effWind = clamp(world._baseWind + world._windBoost, -1, 1);
    world._windEff = effWind;
    world._windBoost *= 0.95;
    if (Math.abs(effWind) > 0.01) {
      applyWind(vw, { angle: 0, strength: effWind * 400 });
    }

    // Quake: scaled shake accel while the quake window is open.
    if (world._quake) {
      applyQuake(vw, {
        magnitude: world._quake.magnitude,
        durationTicks: world._quake.durationTicks,
        startTick: world._quake.startTick,
      });
      if (vw.tick - world._quake.startTick >= world._quake.durationTicks) {
        world._quake = null;
      }
    }

    // Balloon lift: the envelope and the string target both rise. A target
    // that belongs to a crate lifts the whole crate, level.
    for (const b of world.balloons) {
      if (b.popped) continue;
      const liftTargets = new Set();
      if (b.envelope) liftTargets.add(b.envelope);
      if (b._point) {
        const crate = world._crateByPointId.get(b._point.id);
        if (crate) for (const p of crate.points) liftTargets.add(p);
        else liftTargets.add(b._point);
      }
      for (const p of liftTargets) {
        if (p.invMass === 0) continue;
        p.fy -= b.liftAccel * p.mass;
      }
    }

    // Thruster force: opposite the flame angle, while on.
    for (const t of world.thrusters) {
      if (!t.on) continue;
      const p = t.point;
      if (!p || p.invMass === 0) continue;
      const a = t.angle + Math.PI;
      const f = THRUST_ACCEL * (t.power || 1) * p.mass;
      p.fx += Math.cos(a) * f;
      p.fy += Math.sin(a) * f;
    }

    // Motor wheels drive forward when they touch the ground.
    for (const w of world.wheels) {
      if (!w.motor) continue;
      const c = w.points[0];
      if (!c || c.invMass === 0) continue;
      if (c.y + w.r >= world.groundHeightAt(c.x) - 4) {
        c.fx += WHEEL_DRIVE * (w.torque || 1) * c.mass;
      }
    }

    verletStep(vw, dt);

    // Segmented ground collision (the verlet flat floor is disabled).
    const subDt = FIXED_DT / vw.substeps;
    for (const p of vw.points) {
      if (p.invMass === 0) continue;
      const gh = world.groundHeightAt(p.x);
      if (p.y + p.radius > gh) {
        const disp = p.y - p.py; // per-substep displacement
        const vy = disp / subDt;
        p.y = gh - p.radius;
        p.py = p.y + disp * p.restitution;
        if (vy > 250) {
          const strength = Math.min(1, vy / 800);
          world._emit('impact', p.x, gh, strength);
          world._shake = Math.min(1, world._shake + strength * 0.3);
        }
      }
    }

    // Strain + breaking, then normalize strain to 0..1 (1.0 = breaking).
    const brokenNow = updateStress(vw);
    for (const link of brokenNow) {
      const limit = link.strain < 0
        ? link.breakStrain * COMPRESSION_FACTOR
        : link.breakStrain;
      const norm = Math.abs(link.strain) / limit;
      // A solver link that belongs to a presentation rope is reported
      // under the rope's id, so the autopsy names the player's own part.
      let ropeOwner = null;
      for (const rope of world.ropes) {
        if (rope.links.includes(link)) { ropeOwner = rope; break; }
      }
      if (ropeOwner) {
        world._events.push({
          type: 'rope-break',
          beamId: ropeOwner.id,
          ropeId: ropeOwner.id,
          strain: norm,
          material: 'rope',
        });
      } else {
        world._events.push({
          type: 'beam-break',
          beamId: link.id,
          ropeId: link.id,
          strain: norm,
          material: link.material,
        });
      }
      world._emit('break', link, (link.a.x + link.b.x) / 2, (link.a.y + link.b.y) / 2);
      world._shake = Math.min(1, world._shake + 0.45);
      world._beamsById.delete(link.id);
    }
    // Drop broken presentation ropes (any link snapped) and mark them.
    for (const rope of [...world.ropes]) {
      const anyBroken = rope.links.some((l) => l.broken);
      if (anyBroken) {
        rope.broken = true;
        world._removeRope(rope.id);
      }
    }
    for (const beam of vw.beams) {
      const limit = beam.strain < 0
        ? beam.breakStrain * COMPRESSION_FACTOR
        : beam.breakStrain;
      beam.strain = Math.abs(beam.strain) / limit;
    }
    for (const rope of world.ropes) {
      let worst = 0;
      for (const link of rope.links) {
        const limit = link.strain < 0
          ? link.breakStrain * COMPRESSION_FACTOR
          : link.breakStrain;
        worst = Math.max(worst, Math.abs(link.strain) / limit);
      }
      rope.strain = worst;
    }

    // Sync derived objects for the renderer.
    for (const crate of world.crates) {
      let cx = 0, cy = 0, cvx = 0, cvy = 0;
      for (const p of crate.points) {
        cx += p.x; cy += p.y;
        const v = pointVelocity(p);
        cvx += v.vx; cvy += v.vy;
      }
      const n = crate.points.length;
      crate.x = cx / n;
      crate.y = cy / n;
      crate.vx = cvx / n;
      crate.vy = cvy / n;
      const [a, b] = crate.points;
      crate.angle = Math.atan2(b.y - a.y, b.x - a.x);
    }
    for (const w of world.wheels) {
      const c = w.points[0];
      const rim0 = w.points[1];
      const prevAngle = w.angle;
      w.x = c.x;
      w.y = c.y;
      w.angle = Math.atan2(rim0.y - c.y, rim0.x - c.x);
      let d = w.angle - prevAngle;
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      w.av = d / FIXED_DT;
      const v = pointVelocity(c);
      w.vx = v.vx;
      w.vy = v.vy;
    }
    for (const b of world.balloons) {
      if (b.envelope) {
        b.x = b.envelope.x;
        b.y = b.envelope.y;
        const v = pointVelocity(b.envelope);
        b.vx = v.vx;
        b.vy = v.vy;
      } else if (b._point) {
        b.x = b._point.x;
        b.y = b._point.y - 60;
        const v = pointVelocity(b._point);
        b.vx = v.vx;
        b.vy = v.vy;
      }
    }
    for (const t of world.thrusters) {
      if (t.point) {
        t.x = t.point.x;
        t.y = t.point.y;
        const v = pointVelocity(t.point);
        t.vx = v.vx;
        t.vy = v.vy;
      }
    }

    world._shake *= 0.9;
  };

  world.step = rawStep;
  world._rawStep = rawStep;

  return world;
}
