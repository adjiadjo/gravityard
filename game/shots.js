/* GRAVITYARD — shots.js (presentation layer)
   Scripted deterministic screenshot scenes. Fixed geometry, fixed seed,
   fixed timestep (1/60 s), fixed tick counts — the same seed always
   builds the same world and steps it the same way, so the screenshot
   composition is reproducible. (Dust/crack garnish uses the renderer's
   seeded RNG; the structure itself is exact.)

   EXPECTED ENGINE INTERFACE (see index.html header):
     world.addPoint(x, y, {pinned, mass}) -> Point {x,y,px,py,pinned}
     world.addBeam(pa, pb, {material, breakStrain}) -> Beam
       material: 'wood' | 'steel' | 'rope'
       breakStrain: strain at which the beam breaks (lower = more fragile).
       The engine reports beam.strain NORMALIZED so 1.0 = breaking point;
       the renderer tints green->amber->red on that scale.
     world.addCrate(x, y, w, h) -> Crate { points: Point[4], ... }
     world.addWheel(x, y, r, {axle}) -> Wheel
     world.addBalloon(x, y, r, {lift}) -> Balloon { point }
     world.addThruster(x, y, angle, {power}) -> Thruster { on, point }
     world.addFlag(x, y, label) -> Flag
     world.step(dt), world.quake(s), world.wind (settable -1..1)
     world.clear() (optional; scenes assume a fresh world anyway)
     world.setVelocity(point, vx, vy) (optional; falls back to px/py)
     world.pins: array of pinned anchor points (renderer draws them)
   EXPECTED GAME INTERFACE:
     game.tool / game.material / game.mode / game.ghost /
     game.contract { kicker, title, goal, progress }

   API:
     SHOT_NAMES: ['span-test', 'rover-launch', 'quake-collapse', 'build-mode']
     runShot(world, game, name, seed=1337) -> boolean
     shotFromQuery(world, game) -> shot name | null
       (reads ?shot=<name>&seed=<n>; the bootstrap calls runShot itself)
*/

export const SHOT_NAMES = ['span-test', 'rover-launch', 'quake-collapse', 'build-mode'];
export const SHOT_DT = 1 / 60;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- scene builder: shared joints, pinned anchors, initial velocity ----------
function makeBuilder(world) {
  const cache = new Map();
  function pt(x, y, opts = {}) {
    const key = `${x},${y}`;
    if (cache.has(key)) return cache.get(key);
    const p = world.addPoint(x, y, opts);
    cache.set(key, p);
    return p;
  }
  function pin(x, y) {
    const p = pt(x, y, { pinned: true });
    if (world.pins && !world.pins.includes(p)) world.pins.push(p);
    return p;
  }
  function beam(ax, ay, bx, by, material = 'wood', opts = {}) {
    return world.addBeam(pt(ax, ay), pt(bx, by), { material, ...opts });
  }
  function setVel(p, vx, vy) {
    if (typeof world.setVelocity === 'function') world.setVelocity(p, vx, vy);
    else { p.px = p.x - vx * SHOT_DT; p.py = p.y - vy * SHOT_DT; }
  }
  return { pt, pin, beam, setVel, cache };
}

function setContract(game, kicker, title, goal) {
  if (!game.contract) game.contract = {};
  game.contract.kicker = kicker;
  game.contract.title = title;
  game.contract.goal = goal;
  game.contract.progress = game.contract.progress || 0;
}

function step(world, n) {
  for (let i = 0; i < n; i++) world.step(SHOT_DT);
}

// --- Scene 1: cover — long truss bridge mid-sag under crates ------------------
function sceneSpanTest(world, game, seed) {
  const B = makeBuilder(world);
  if (typeof world.clear === 'function') world.clear();
  world.wind = 0.2;
  game.tool = 'beam';
  game.material = 'wood';
  game.mode = 'paused';
  game.ghost = null;
  setContract(game,
    'Contract 1 — Span the Gap',
    'Bridge the quarry',
    'Hold 3 crates for 5 seconds. The middle span is groaning — one beam is about to go.');

  // Anchor masts: tall steel posts + diagonal braces. The deck hangs high
  // (y ~382-392) so that even after ~75px of sag it stays well clear of
  // the bottom toolbar and the action fills the middle of the frame.
  B.beam(280, 648, 280, 382, 'steel');
  B.beam(280, 648, 340, 472, 'wood');
  B.beam(1000, 648, 1000, 382, 'steel');
  B.beam(1000, 648, 940, 472, 'wood');
  B.pin(280, 648); B.pin(1000, 648);

  // Deck: 9 joints, deep pre-sag. Lower chord + verticals + diagonals = truss.
  // The deck starts visibly curved (28px pre-sag at midspan) so the bridge
  // reads as loaded from the first ticks; gravity deepens the sag from there.
  const deckX = [280, 370, 460, 550, 640, 730, 820, 910, 1000];
  const deckY = [382, 388, 396, 404, 410, 404, 396, 388, 382];
  for (let i = 0; i < deckX.length - 1; i++) {
    // Midspan beam is rotten: its breakStrain sits just above the real
    // engine's working raw strain at the freeze, so it reads red (~0.86
    // of breaking, crack decal) without snapping. Calibrated against the
    // real verlet engine (probe 2026-11-30): with the deep pre-sag the
    // chord's raw strain rises monotonically to ~0.000163 at the 16-tick
    // freeze, so breakStrain 0.00019 lands it at 0.86 normalized. The
    // freeze is deterministic (fixed seed, fixed ticks), so this value is
    // stable for the shot.
    const fragile = (i === 4) ? { breakStrain: 0.00019 } : {};
    B.beam(deckX[i], deckY[i], deckX[i + 1], deckY[i + 1], 'wood', fragile);
  }
  for (let i = 0; i < deckX.length; i++) {
    B.beam(deckX[i], deckY[i], deckX[i], deckY[i] + 44, 'wood');
    if (i < deckX.length - 1) {
      B.beam(deckX[i], deckY[i] + 44, deckX[i + 1], deckY[i + 1], 'wood');
    }
  }
  // Cables from mast tops to deck (suspension flavour).
  B.beam(280, 382, 460, 396, 'rope');
  B.beam(1000, 382, 820, 396, 'rope');

  // Three crates resting on the deck + one mid-fall above it. The falling
  // crate drops from y 210 (v = 0) and is still well above the deck at the
  // freeze — visibly mid-fall, about to land, not slamming it.
  world.addCrate(505, 362, 36, 36);
  world.addCrate(640, 372, 36, 36);
  world.addCrate(770, 362, 36, 36);
  world.addCrate(640, 210, 36, 36);
  // A fifth crate hangs from the midspan joint on a rope, dragging the
  // fragile beam toward its breaking point. The rope is anchored to the
  // joint point and to the crate's top corner point.
  const hangCrate = world.addCrate(640, 488, 34, 34);
  world.addRope(B.pt(640, 410), hangCrate.points[0], { segments: 2 });

  world.addFlag(1000, 382, 'SPAN');
  step(world, 16);
  return true;
}

// --- Scene 2: wheeled rover with thrusters mid-flight over the gap -------------
function sceneRoverLaunch(world, game, seed) {
  const B = makeBuilder(world);
  if (typeof world.clear === 'function') world.clear();
  world.wind = 0.15;
  game.tool = 'thruster';
  game.material = 'steel';
  game.mode = 'paused';
  game.ghost = null;
  setContract(game,
    'Contract 2 — Rover Run',
    'Fly the rover home',
    'Build a rover that clears the pit and reaches the far flag. Thrusters help. Balloons help more.');

  // Launch ramp (left).
  B.beam(120, 648, 220, 600, 'wood');
  B.beam(220, 600, 320, 545, 'wood');
  B.beam(320, 545, 430, 470, 'wood');
  B.beam(220, 600, 220, 648, 'steel');
  B.beam(320, 545, 320, 648, 'steel');
  B.beam(430, 470, 430, 648, 'steel');
  B.pin(120, 648); B.pin(430, 648);

  // Rover: two wheels below a chassis frame + twin rear thrusters,
  // launched off the ramp. (Wheels sit below the frame on short axles —
  // never coincident with chassis joints.)
  const w1 = world.addWheel(380, 468, 20);
  const w2 = world.addWheel(455, 463, 20);
  const chassisA = world.addPoint(380, 443);
  const chassisB = world.addPoint(455, 438);
  const chassisC = world.addPoint(417, 410);
  world.addBeam(chassisA, chassisB, { material: 'steel' });
  world.addBeam(chassisA, chassisC, { material: 'steel' });
  world.addBeam(chassisB, chassisC, { material: 'steel' });
  // Axles: wheels bolted to the chassis, thrusters bolted on too.
  world.addBeam(w1.points[0], chassisA, { material: 'steel' });
  world.addBeam(w2.points[0], chassisB, { material: 'steel' });
  const th1 = world.addThruster(352, 452, Math.PI, 1);   // flame left, thrust right
  const th2 = world.addThruster(352, 428, Math.PI, 1);
  world.addBeam(th1.point, chassisA, { material: 'steel' });
  world.addBeam(th2.point, chassisA, { material: 'steel' });
  th1.on = true; th2.on = true;
  // Launch velocity: right + slightly up.
  const roverPts = [w1, w2, chassisA, chassisB, chassisC, th1.point, th2.point]
    .flatMap((o) => (o && o.points) || [o])
    .filter(Boolean);
  for (const p of roverPts) B.setVel(p, 420, -120);

  // Balloon-lifted payload trailing behind.
  const payload = world.addCrate(290, 400, 34, 34);
  const bal = world.addBalloon(290, 306, 30, 1);
  if (bal.point && payload.points && payload.points[0]) {
    bal.point = payload.points[0]; // string to the crate
  }

  world.addFlag(1060, 648, 'FLAG');
  step(world, 30);
  return true;
}

// --- Scene 3: tower mid-collapse after a quake ---------------------------------
function sceneQuakeCollapse(world, game, seed) {
  const B = makeBuilder(world);
  if (typeof world.clear === 'function') world.clear();
  world.wind = 0;
  game.tool = 'beam';
  game.material = 'wood';
  game.mode = 'paused';
  game.ghost = null;
  setContract(game,
    'Contract 3 — Shake Test',
    'Survive the quake',
    'Build a tower that stands through the earthquake. Anything standing at the end counts.');

  // 6-level tower, 120 wide, steel base, wood above. The tower LEANS:
  // each level shifts +12px right, so gravity alone is already pulling it
  // over. It is NOT pinned at the base — it stands on the ground by weight
  // and friction, so the lean + quake can topple it. Diagonals alternate
  // (odd levels can rack), and a weak joint sits at mid-height.
  const xs = [580, 700];
  const levels = [648, 592, 536, 480, 424, 368, 312];
  const lean = (i) => i * 12;
  for (let i = 0; i < levels.length - 1; i++) {
    const y0 = levels[i], y1 = levels[i + 1];
    const x0 = xs[0] + lean(i), x1 = xs[1] + lean(i);
    const nx0 = xs[0] + lean(i + 1), nx1 = xs[1] + lean(i + 1);
    const mat = i === 0 ? 'steel' : 'wood';
    B.beam(x0, y0, nx0, y1, mat);
    const weak = (i === 3) ? { breakStrain: 0.1 } : {};
    B.beam(x1, y0, nx1, y1, mat, weak);
    B.beam(nx0, y1, nx1, y1, mat);
    // alternating diagonal — the tower can rack sideways
    if (i % 2 === 0) B.beam(x0, y0, nx1, y1, 'wood');
    else B.beam(x1, y0, nx0, y1, 'wood');
  }
  // Top crate + flag ride the lean.
  world.addCrate(640 + lean(6), 288, 36, 36);
  world.addFlag(700 + lean(6), 312, 'TOWER');

  step(world, 25);
  if (typeof world.quake === 'function') world.quake(1.5);
  // Frozen mid-topple at 42 ticks total. Calibrated against the real
  // engine (probe 2026-11-30): the lean + one quake topples the tower
  // fast — it is already flat on the ground by ~t=55, so 42 catches it
  // leaning ~30 degrees, crate still aboard, dust at the base.
  step(world, 17);
  return true;
}

// --- Scene 4: build mode — ghost beam over a half-finished crane ---------------
function sceneBuildMode(world, game, seed) {
  const B = makeBuilder(world);
  if (typeof world.clear === 'function') world.clear();
  world.wind = 0.1;
  game.tool = 'beam';
  game.material = 'steel';
  game.mode = 'build';
  setContract(game,
    'Contract 4 — Crane Yard',
    'Raise the crane',
    'Finish the jib, hang the hook, lift the load. Steel for the mast, wood for the jib.');

  // Mast: steel verticals + cross braces, 380 x, 648 -> 300.
  for (let y = 648; y > 300; y -= 58) {
    B.beam(380, y, 380, y - 58, 'steel');
    B.beam(380, y, 420, y - 58, 'steel');
    B.beam(420, y, 420, y - 58, 'steel');
    B.beam(420, y, 380, y - 58, 'steel');
  }
  B.pin(380, 648); B.pin(420, 648);
  // Jib (right) + counter-jib (left) with counterweight crate.
  B.beam(380, 300, 700, 300, 'wood');
  B.beam(380, 300, 300, 300, 'wood');
  B.beam(380, 300, 700, 340, 'rope'); // jib tie
  world.addCrate(310, 330, 34, 34);
  // Balloon holding the jib tip up.
  const bal = world.addBalloon(700, 238, 30, 1);
  if (bal.point) { bal.point.x = 700; bal.point.y = 300; }
  // Hook cable + hanging load.
  B.beam(700, 300, 700, 380, 'rope');
  world.addCrate(700, 404, 30, 30);

  // Ghost preview: next beam from the jib tip, snapped to the grid.
  game.ghost = {
    a: { x: 700, y: 300 },
    b: { x: 780, y: 360 },
    valid: true,
    cost: 85,
  };
  // Static scene: no stepping.
  return true;
}

const SCENES = {
  'span-test': sceneSpanTest,
  'rover-launch': sceneRoverLaunch,
  'quake-collapse': sceneQuakeCollapse,
  'build-mode': sceneBuildMode,
};

export function runShot(world, game, name, seed = 1337) {
  const fn = SCENES[name];
  if (!fn) return false;
  const rng = mulberry32(seed >>> 0);
  void rng; // geometry is fixed; rng reserved for future jitter
  return fn(world, game, seed >>> 0);
}

export function shotFromQuery(world, game) {
  if (typeof location === 'undefined') return null;
  const params = new URLSearchParams(location.search);
  const name = params.get('shot');
  if (!name || !SCENES[name]) return null;
  const seed = Number(params.get('seed') || '1337') >>> 0;
  return runShot(world, game, name, seed) ? name : null;
}
