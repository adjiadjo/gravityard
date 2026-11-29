// materials.js — material table for GRAVITYARD.
// Density drives point mass, stiffness drives constraint correction strength,
// breakStrain is the max |strain| a beam tolerates before snapping.
// Cost is per meter of beam, in the game's build currency.
export const MATERIALS = {
  wood: {
    id: 'wood',
    name: 'Timber',
    color: '#a9743f',
    dark: '#7d5527',
    density: 0.6, // mass per meter of beam
    stiffness: 0.9,
    breakStrain: 0.06,
    costPerMeter: 2,
  },
  steel: {
    id: 'steel',
    name: 'Steel',
    color: '#7d8aa0',
    dark: '#57657a',
    density: 2.4,
    stiffness: 1.0,
    breakStrain: 0.12,
    costPerMeter: 8,
  },
  rope: {
    id: 'rope',
    name: 'Rope',
    color: '#d9c08a',
    dark: '#a98f57',
    density: 0.15,
    stiffness: 0.8,
    breakStrain: 0.15,
    costPerMeter: 1,
    pullOnly: true, // ropes only pull, never push
  },
  balloon: {
    id: 'balloon',
    name: 'Balloon',
    color: '#e2574c',
    dark: '#b03a30',
    density: 0.05,
    stiffness: 0.3,
    breakStrain: 0.05,
    costPerMeter: 3,
    lift: 1.6, // upward accel factor vs gravity (balloon points rise)
  },
  thruster: {
    id: 'thruster',
    name: 'Thruster',
    color: '#4c9be8',
    dark: '#2f6db0',
    density: 1.2,
    stiffness: 0.95,
    breakStrain: 0.1,
    costPerMeter: 10,
  },
};

export function material(id) {
  const m = MATERIALS[id];
  if (!m) throw new Error(`unknown material: ${id}`);
  return m;
}

export function beamCost(matId, lengthPx) {
  // Cost per meter; 100 px = 1 meter in game scale.
  return Math.ceil(material(matId).costPerMeter * (lengthPx / 100));
}
