// stress.js — per-beam strain, breaking, and the failure autopsy for GRAVITYARD.
// Strain is signed: positive = tension (stretched), negative = compression.
// A beam snaps when |strain| exceeds its breakStrain (compression tolerates
// 1.6x the rated strain — structures buckle before they crush).
import { material } from './materials.js';

export const COMPRESSION_FACTOR = 1.6;

// Compute strain for every beam/rope and snap any that exceed their rating.
// Returns the list of beams broken by this call (usually empty).
export function updateStress(world) {
  const brokenNow = [];
  const all = [...world.beams, ...world.ropes];
  for (const link of all) {
    if (link.broken) continue;
    const dx = link.b.x - link.a.x;
    const dy = link.b.y - link.a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    const strain = (len - link.rest) / link.rest;
    link.strain = strain;
    const limit = link.strain < 0
      ? link.breakStrain * COMPRESSION_FACTOR
      : link.breakStrain;
    if (Math.abs(strain) > limit) {
      breakBeam(world, link, strain);
      brokenNow.push(link);
    }
  }
  // Remove snapped links from the live constraint lists.
  if (brokenNow.length > 0) {
    const dead = new Set(brokenNow.map((b) => b.id));
    world.beams = world.beams.filter((b) => !dead.has(b.id));
    world.ropes = world.ropes.filter((r) => !dead.has(r.id));
  }
  return brokenNow;
}

export function breakBeam(world, link, strain) {
  link.broken = true;
  link.strain = strain;
  const info = {
    id: link.id,
    material: link.material,
    name: material(link.material).name,
    label: link.label || `beam #${link.id}`,
    load: Math.abs(strain), // strain at failure
    rating: link.breakStrain, // rated strain
    mode: strain >= 0 ? 'tension' : 'compression',
    tick: world.tick,
    time: world.time,
  };
  world.snapped.push(info);
  if (!world.firstSnap) world.firstSnap = info;
  return info;
}

// Strain 0..1 of rating → green → amber → red. Used by the renderer.
export function strainColor(strain, breakStrain) {
  const r = Math.min(1, Math.abs(strain) / breakStrain);
  if (r < 0.5) return '#5da85d'; // calm green
  if (r < 0.8) return '#d9a441'; // warning amber
  return '#d9533f'; // critical red
}

// One-line summary for HUD + autopsy panel.
export function stressSummary(world) {
  let maxRatio = 0;
  let maxBeam = null;
  let maxAbsStrain = 0;
  const all = [...world.beams, ...world.ropes];
  for (const link of all) {
    const ratio = Math.abs(link.strain) / link.breakStrain;
    if (ratio > maxRatio) {
      maxRatio = ratio;
      maxBeam = link;
    }
    if (Math.abs(link.strain) > maxAbsStrain) maxAbsStrain = Math.abs(link.strain);
  }
  return {
    maxStrain: maxAbsStrain,
    maxRatio,
    maxBeam: maxBeam
      ? { id: maxBeam.id, material: maxBeam.material, strain: maxBeam.strain }
      : null,
    stressMeter: Math.min(1, maxRatio), // 0–1 HUD gauge
    brokenCount: world.snapped.length,
    firstSnap: world.firstSnap, // { name, load, rating, mode, tick } or null
  };
}
