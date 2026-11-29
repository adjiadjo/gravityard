// verlet.js — fixed-timestep verlet point-mass physics core for GRAVITYARD.
// Dependency-free, DOM-free, no timers, no network. The game loop drives step().
// Deterministic: same inputs produce same outputs. No Math.random, no Date.now
// anywhere in the sim; procedural randomness comes from the seeded mulberry32.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const FIXED_DT = 1 / 60;

export function createWorld(opts = {}) {
  return {
    gravity: opts.gravity ?? 980, // px/s^2, positive = down
    damping: opts.damping ?? 0.995, // per-substep velocity retention
    iterations: opts.iterations ?? 10, // constraint solver passes per substep
    substeps: opts.substeps ?? 2,
    groundY: opts.groundY ?? Infinity, // flat floor; Infinity = no floor
    wallLeft: opts.wallLeft ?? -Infinity,
    wallRight: opts.wallRight ?? Infinity,
    points: [],
    beams: [],
    ropes: [],
    tick: 0,
    time: 0,
    nextPointId: 1,
    nextBeamId: 1,
    snapped: [], // autopsy log of broken beams, in order
    firstSnap: null,
  };
}

export function addPoint(world, x, y, opts = {}) {
  const mass = opts.mass ?? 1;
  const p = {
    id: world.nextPointId++,
    x, y, px: x, py: y,
    fx: 0, fy: 0, // accumulated force for this substep
    mass,
    invMass: opts.pinned ? 0 : 1 / mass,
    pinned: !!opts.pinned,
    radius: opts.radius ?? 0, // > 0 enables circle collision
    restitution: opts.restitution ?? 0.2,
    label: opts.label ?? '',
    tag: opts.tag ?? '',
  };
  // Give a point an initial velocity by offsetting its previous position.
  if (opts.vx !== undefined || opts.vy !== undefined) {
    const dt = FIXED_DT / world.substeps;
    p.px = x - (opts.vx ?? 0) * dt;
    p.py = y - (opts.vy ?? 0) * dt;
  }
  world.points.push(p);
  return p;
}

function linkLength(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function addBeam(world, a, b, opts = {}) {
  const mat = opts.material ?? 'wood';
  const beam = {
    id: world.nextBeamId++,
    a, b,
    rest: opts.rest ?? linkLength(a, b),
    material: mat,
    stiffness: opts.stiffness ?? 0.9,
    breakStrain: opts.breakStrain ?? 0.06,
    strain: 0, // signed: > 0 tension, < 0 compression
    broken: false,
    label: opts.label ?? '',
  };
  world.beams.push(beam);
  return beam;
}

// Ropes only pull (no push): a distance constraint active when stretched.
export function addRope(world, a, b, opts = {}) {
  const rope = {
    id: world.nextBeamId++,
    a, b,
    rest: opts.rest ?? linkLength(a, b),
    material: 'rope',
    stiffness: opts.stiffness ?? 0.8,
    breakStrain: opts.breakStrain ?? 0.15,
    strain: 0,
    broken: false,
    label: opts.label ?? '',
  };
  world.ropes.push(rope);
  return rope;
}

function integrate(world, dt) {
  const g = world.gravity;
  const dt2 = dt * dt;
  const damp = world.damping;
  for (const p of world.points) {
    if (p.invMass === 0) {
      p.fx = 0;
      p.fy = 0;
      continue;
    }
    const vx = (p.x - p.px) * damp;
    const vy = (p.y - p.py) * damp;
    p.px = p.x;
    p.py = p.y;
    // ax = fx / mass ; ay = g + fy / mass
    p.x += vx + (p.fx * p.invMass) * dt2;
    p.y += vy + (g + p.fy * p.invMass) * dt2;
    p.fx = 0;
    p.fy = 0;
  }
}

function solveLink(link, pullOnly) {
  const { a, b } = link;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.sqrt(dx * dx + dy * dy) || 0.0001;
  if (pullOnly && dist <= link.rest) return; // slack rope: no constraint
  const diff = (dist - link.rest) / dist;
  const wSum = a.invMass + b.invMass;
  if (wSum === 0) return;
  const k = link.stiffness;
  const corrA = (a.invMass / wSum) * k;
  const corrB = (b.invMass / wSum) * k;
  const ox = dx * diff;
  const oy = dy * diff;
  a.x += ox * corrA;
  a.y += oy * corrA;
  b.x -= ox * corrB;
  b.y -= oy * corrB;
}

function solveConstraints(world) {
  for (let i = 0; i < world.iterations; i++) {
    for (const beam of world.beams) solveLink(beam, false);
    for (const rope of world.ropes) solveLink(rope, true);
    resolveCircles(world);
  }
}

function resolveCircles(world) {
  const pts = world.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (a.radius <= 0) continue;
    for (let j = i + 1; j < pts.length; j++) {
      const b = pts[j];
      if (b.radius <= 0) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const min = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= min * min || d2 === 0) continue;
      const dist = Math.sqrt(d2);
      const overlap = (min - dist) / dist;
      const wSum = a.invMass + b.invMass;
      if (wSum === 0) continue;
      const pushA = (a.invMass / wSum) * overlap;
      const pushB = (b.invMass / wSum) * overlap;
      a.x -= dx * pushA;
      a.y -= dy * pushA;
      b.x += dx * pushB;
      b.y += dy * pushB;
    }
  }
}

function collideBounds(world) {
  const { groundY, wallLeft, wallRight } = world;
  for (const p of world.points) {
    if (p.invMass === 0) continue;
    const r = p.radius;
    if (p.y + r > groundY) {
      // Rest on the floor: clamp, then reflect previous position for a bounce.
      const vy = p.y - p.py;
      p.y = groundY - r;
      p.py = p.y + vy * p.restitution;
    }
    if (p.x - r < wallLeft) {
      p.x = wallLeft + r;
      p.px = p.x;
    }
    if (p.x + r > wallRight) {
      p.x = wallRight - r;
      p.px = p.x;
    }
  }
}

export function step(world, dt = FIXED_DT) {
  const sub = FIXED_DT / world.substeps;
  for (let s = 0; s < world.substeps; s++) {
    integrate(world, sub);
    solveConstraints(world);
    collideBounds(world);
  }
  world.tick += 1;
  world.time += dt;
}

export function pointVelocity(p, dt = FIXED_DT) {
  return { vx: (p.x - p.px) / dt, vy: (p.y - p.py) / dt };
}

// Snapshot of all point positions, rounded — for determinism checks.
export function snapshot(world) {
  return world.points
    .map((p) => `${p.id}:${p.x.toFixed(4)},${p.y.toFixed(4)}`)
    .join('|');
}
