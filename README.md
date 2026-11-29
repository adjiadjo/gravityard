# GRAVITYARD

[![make.fun · best-physics-sandbox-game-20261129-0300](https://make.fun/badge/best-physics-sandbox-game-20261129-0300.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)
[![rank](https://make.fun/badge/best-physics-sandbox-game-20261129-0300/adjiadjo/best-physics-sandbox-game-20261129-0300/rank.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)
[![reward](https://make.fun/badge/best-physics-sandbox-game-20261129-0300/adjiadjo/best-physics-sandbox-game-20261129-0300/reward.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)

**Build it. Load it. Watch gravity have the last word.**

GRAVITYARD is a 2D build-and-break physics sandbox set in a sun-baked river delta at golden hour. Build bridges, towers, and rovers from wood, steel, and rope on a snap grid; test them against gravity, wind, quakes, cannonballs, and dead weights; and watch every beam tell you how close it is to snapping — live per-beam strain, green to amber to red, with a failure autopsy that names the exact part that broke and what to swap it for.

## How to play

- **Build** — beams, ropes, wheels, thrusters, and balloons, on a 20px snap grid, with a real budget. Wood is cheap and flexible, steel is strong and heavy, rope only holds in tension.
- **Test** — hit Test it and let gravity judge. Slow-mo to watch a failure unfold. Grab points mid-test to nudge a structure.
- **Break** — cannon, wrecking ball, wind gust, quake, meteor. Every break feeds the autopsy: part, load, rating, and the fix.
- **Contracts** — four scored contracts (span the gap, rover run, quake tower, egg drop) with 1–3 stars, best-build persistence, and a destruction toybox once the contract is done.

## Run it

```sh
node serve.ts
# open http://localhost:8080
```

No build step, no network, no dependencies. `game/` is plain static files: `index.html` plus ES modules.

## How it works

- `game/verlet.js` — custom verlet integrator: points, beams, ropes, wheels, balloons, thrusters, crates, flags. Deterministic: same seed, same ticks, same result.
- `game/forces.js` — gravity, wind, quakes, cannon, wrecking ball, thruster thrust, balloon lift.
- `game/stress.js` — per-beam strain (tension and compression), break thresholds, and the failure autopsy.
- `game/materials.js` — wood / steel / rope properties and prices.
- `game/engine.js` — the adapter the presentation and gameplay layers share: one id space, normalized strain (1.0 = breaking point), segmented ground with pit floors, non-destructive event draining.
- `game/structures.js` + `game/vehicles.js` — buildable structures and vehicles (wheels, thrusters, balloons) with undo and serialization.
- `game/contracts.js` + `game/levels.js` — the four contracts, star rules, and arenas.
- `game/gameplay.js` — the game loop: build/test modes, budget, stars, ghost preview, level flow.
- `game/renderer.js` — canvas renderer: golden-delta palette, procedural wood grain, brushed steel, twisted rope, strain tinting, crack decals, dust, motion trails, wind streaks, screen shake.
- `game/toolbar.js` + `game/audio.js` + `game/storage.js` — bottom-dock toolbar with hotkeys, procedural WebAudio (no samples), best-stars/best-build persistence.
- `game/shots.js` — four deterministic screenshot scenes (`?shot=<name>&seed=<n>`).

`main.ts` (Node 22, standard library only) copies `game/` and `screenshots/` to `/output` and writes `/output/dossier.json` with the vendored make.fun library in `vendor/`.

## Screenshots

Four scripted scenes, captured from the game's own code:

1. `01-span-test.png` — a truss bridge mid-sag under three crates, one mid-fall, the fragile midspan beam glowing red.
2. `02-rover-launch.png` — a wheeled rover with twin thrusters mid-flight over a ramp, balloon-lifted payload, flag ahead.
3. `03-quake-collapse.png` — a six-level tower toppling under a double quake.
4. `04-build-mode.png` — a half-finished crane in build mode, ghost beam and price tag, snap grid.

## License

MIT — see [LICENSE](LICENSE).
