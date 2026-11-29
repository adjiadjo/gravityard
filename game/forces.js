// forces.js — external forces for GRAVITYARD.
// Every function applies forces to world points for the current step.
// All gusts/shakes are deterministic functions of world.tick — no randomness,
// so replays and screenshots are reproducible.
import { addPoint, addRope } from './verlet.js';

export function setGravity(world, gFactor) {
  // gFactor 0–2 (0 = weightless, 1 = Earth, 2 = heavy). Base 980 px/s^2.
  world.gravity = 980 * Math.max(0, Math.min(2, gFactor));
}

// Wind: steady push plus a deterministic gust that swells and fades.
// angle in radians (0 = blows right), strength in px/s^2 of horizontal accel.
export function applyWind(world, { angle = 0, strength = 0, gustAmp = 0.4, gustFreq = 0.11 } = {}) {
  if (strength === 0) return;
  const gust = 1 + gustAmp * Math.sin(world.tick * gustFreq);
  const ax = Math.cos(angle) * strength * gust;
  const ay = Math.sin(angle) * strength * gust;
  for (const p of world.points) {
    if (p.invMass === 0) continue;
    p.fx += ax * p.mass;
    p.fy += ay * p.mass;
  }
}

// Quake: horizontal shake impulse that ramps in, sustains, ramps out.
// Active while startTick <= tick < startTick + durationTicks.
export function applyQuake(world, { magnitude = 0, durationTicks = 90, startTick = 0 } = {}) {
  const t = world.tick - startTick;
  if (magnitude === 0 || t < 0 || t >= durationTicks) return 0;
  const envelope = Math.sin((Math.PI * t) / durationTicks); // 0 → 1 → 0
  const shake = magnitude * envelope * Math.sin(t * 0.9);
  for (const p of world.points) {
    if (p.invMass === 0) continue;
    p.fx += shake * p.mass;
  }
  return shake;
}

// Cannon: spawn a heavy ball with an initial velocity (px/s).
export function spawnCannonBall(world, x, y, vx, vy, opts = {}) {
  return addPoint(world, x, y, {
    mass: opts.mass ?? 12,
    radius: opts.radius ?? 14,
    restitution: 0.3,
    vx, vy,
    label: 'cannonball',
    tag: 'cannonball',
  });
}

// Wrecking ball: pinned anchor + rope chain + heavy ball. Returns { anchor, ball }.
export function createWreckingBall(world, anchorX, anchorY, chainLength, opts = {}) {
  const ballRadius = opts.ballRadius ?? 18;
  const ballMass = opts.ballMass ?? 14;
  const segments = opts.segments ?? 6;
  const anchor = addPoint(world, anchorX, anchorY, { pinned: true, label: 'crane' });
  let prev = anchor;
  const segLen = chainLength / segments;
  for (let i = 1; i <= segments; i++) {
    const last = i === segments;
    const p = addPoint(world, anchorX, anchorY + segLen * i, {
      mass: last ? ballMass : 0.4,
      label: last ? 'wrecking-ball' : 'chain',
      tag: last ? 'wrecking-ball' : 'chain',
      radius: last ? ballRadius : 3,
    });
    addRope(world, prev, p, { rest: segLen, stiffness: 1.0 });
    prev = p;
  }
  return { anchor, ball: prev };
}

// Buoyancy: balloon-tagged points rise against gravity.
// lift is the upward accel in px/s^2 (balloon material lift * gravity).
export function applyBuoyancy(world, liftPerPoint) {
  for (const p of world.points) {
    if (p.invMass === 0 || p.tag !== 'balloon') continue;
    const lift = liftPerPoint ?? 980 * 1.6;
    p.fy -= lift * p.mass;
  }
}

// Thruster: push one point along an angle with a thrust accel (px/s^2).
export function applyThruster(world, point, angle, thrust) {
  if (!point || point.invMass === 0 || thrust === 0) return;
  point.fx += Math.cos(angle) * thrust * point.mass;
  point.fy += Math.sin(angle) * thrust * point.mass;
}

// Crate load: a heavy box as a single circle point, for stress tests.
export function spawnCrate(world, x, y, mass = 8, radius = 16) {
  return addPoint(world, x, y, {
    mass,
    radius,
    restitution: 0.1,
    label: 'crate',
    tag: 'crate',
  });
}
