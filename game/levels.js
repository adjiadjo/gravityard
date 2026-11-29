// levels.js — GRAVITYARD arenas: one per contract, plus free play.
//
// An arena is the ground the player builds on: ground segments (flat runs of
// earth), the gap, anchor points the player builds from, wind, and the
// contract's props (crates, flag, egg, cannon). Coordinates are pixels in a
// 960 x 540 world; groundY is the top of the ground. A gap is a stretch of
// x with no ground segment, its floor at floorY.
//
// NOTE: the game renders at 1280 x 720 (see gameplay.js, which rescales these
// arenas into presentation space: x * 4/3, and y measured up from the 648px
// ground line). The numbers below are the design-space originals.

import { getContractDef } from './contracts.js';

export const WORLD_WIDTH = 960;
export const WORLD_HEIGHT = 540;
export const GROUND_Y = 460;

// Ground is a list of flat segments: { x0, x1, y }. Anything between the
// segments is a pit whose floor is the bottom of the world.
export const ARENAS = {
  'span-gap': {
    id: 'span-gap',
    name: 'Span the Gap',
    contractId: 'span-gap',
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    groundY: GROUND_Y,
    ground: [
      { x0: 0, x1: 280, y: GROUND_Y },
      { x0: 680, x1: 960, y: GROUND_Y },
    ],
    gap: { x0: 280, x1: 680, floorY: WORLD_HEIGHT },
    anchors: [
      { x: 280, y: 460 }, { x: 280, y: 420 },
      { x: 680, y: 460 }, { x: 680, y: 420 },
    ],
    crates: [
      { x: 360, y: 400 },
      { x: 480, y: 400 },
      { x: 600, y: 400 },
    ],
    wind: { speed: 0 },
    budget: 4400,
  },

  'rover-run': {
    id: 'rover-run',
    name: 'Rover Run',
    contractId: 'rover-run',
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    groundY: GROUND_Y,
    ground: [
      { x0: 0, x1: 420, y: GROUND_Y },
      { x0: 420, x1: 560, y: 440 },
      { x0: 560, x1: 960, y: GROUND_Y },
    ],
    gap: null,
    anchors: [
      { x: 80, y: 460 }, { x: 120, y: 460 }, { x: 80, y: 420 },
    ],
    start: { x: 80, y: 440 },
    flag: { x: 880, y: 420, radius: 40 },
    killY: 620,
    wind: { speed: 0 },
    budget: 3600,
  },

  'quake-tower': {
    id: 'quake-tower',
    name: 'Quake Tower',
    contractId: 'quake-tower',
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    groundY: GROUND_Y,
    ground: [
      { x0: 0, x1: 960, y: GROUND_Y },
    ],
    gap: null,
    anchors: [
      { x: 420, y: 460 }, { x: 460, y: 460 },
      { x: 500, y: 460 }, { x: 540, y: 460 },
    ],
    quake: { magnitude: 7, startsAt: 2, duration: 12 },
    wind: { speed: 0 },
    budget: 5000,
  },

  'egg-drop': {
    id: 'egg-drop',
    name: 'Egg Drop',
    contractId: 'egg-drop',
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    groundY: GROUND_Y,
    ground: [
      { x0: 0, x1: 960, y: GROUND_Y },
    ],
    gap: null,
    anchors: [
      { x: 440, y: 460 }, { x: 480, y: 460 }, { x: 520, y: 460 },
      { x: 440, y: 420 }, { x: 520, y: 420 },
    ],
    egg: { x: 480, y: 420 },
    cannon: { x: 0, y: 300 },
    wind: { speed: 0 },
    budget: 4200,
  },

  'free-play': {
    id: 'free-play',
    name: 'Free Play',
    contractId: null,
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    groundY: GROUND_Y,
    ground: [
      { x0: 0, x1: 320, y: GROUND_Y },
      { x0: 640, x1: 960, y: GROUND_Y },
    ],
    gap: { x0: 320, x1: 640, floorY: WORLD_HEIGHT },
    anchors: [
      { x: 320, y: 460 }, { x: 640, y: 460 },
      { x: 160, y: 460 }, { x: 800, y: 460 },
    ],
    wind: { speed: 20 },
    budget: null,
  },
};

// The level list in menu order: the four contracts, then free play.
export const LEVELS = [
  { contractId: 'span-gap', arenaId: 'span-gap' },
  { contractId: 'rover-run', arenaId: 'rover-run' },
  { contractId: 'quake-tower', arenaId: 'quake-tower' },
  { contractId: 'egg-drop', arenaId: 'egg-drop' },
  { contractId: null, arenaId: 'free-play' },
];

export function getArena(id) {
  return ARENAS[id];
}

// A level pairs a contract definition with its arena (or null contract for
// free play). Returns { contract, arena }.
export function getLevel(arenaId) {
  const arena = ARENAS[arenaId];
  if (!arena) return null;
  const contract = arena.contractId ? getContractDef(arena.contractId) : null;
  return { contract, arena };
}

// Ground height at x, or null when x is over a pit.
export function groundHeightAt(arena, x) {
  for (const segment of arena.ground) {
    if (x >= segment.x0 && x <= segment.x1) return segment.y;
  }
  return null;
}

// True when (x, y) is inside solid ground.
export function isInsideGround(arena, x, y) {
  const height = groundHeightAt(arena, x);
  return height !== null && y >= height;
}
