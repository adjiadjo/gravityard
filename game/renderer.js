/* GRAVITYARD — renderer.js (presentation layer)
   Canvas drawing ONLY. No DOM access except the canvas passed in.
   No network, no images, no webfonts: every texture is drawn in code.

   EXPECTED ENGINE INTERFACE (see index.html header for the full spec):
     world.points / beams / ropes / wheels / balloons / thrusters /
            crates / flags / pins, world.wind (-1..1), world.shake (0..1),
            world.time (sim seconds), world.step(dt)
     Beam:    { a, b, material:'wood'|'steel'|'rope', strain:0..1+, broken }
     Rope:    { points: Point[], strain }
     Wheel:   { x, y, r, angle, av }
     Balloon: { x, y, r, lift, point }
     Thruster:{ x, y, angle, power, on }
     Crate:   { x, y, w, h, angle }
     Flag:    { x, y, label, reached }
   View object passed to draw(world, view):
     { mode:'build'|'test'|'paused', tool, ghost:{a,b,valid,cost}|null,
       contract, stress:0..1, pointer:{x,y}, shot?: string }
   Effects API (called by the bootstrap from engine events):
     notifyBreak(beam, x, y)   — spawn dust + crack decal at the break
     notifyImpact(x, y, s)     — spawn dust scaled by impact strength
*/

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const W = 1280, H = 720;
  const GROUND_Y = 648;

  // --- deterministic helpers -------------------------------------------------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rng = mulberry32(20261129);
  // Visual-only garnish uses its own seeded RNG so a frozen screenshot
  // scene renders identically every time.
  const vrng = mulberry32(987654321);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // Pre-baked distant scenery (deterministic, computed once).
  const hillsFar = [], hillsNear = [];
  for (let i = 0; i <= 24; i++) hillsFar.push(560 + rng() * 26);
  for (let i = 0; i <= 32; i++) hillsNear.push(600 + rng() * 34);
  const cranes = [
    { x: 120, h: 150, arm: 190 }, { x: 1080, h: 175, arm: 230 }, { x: 640, h: 120, arm: 150 },
  ];
  const clouds = [];
  for (let i = 0; i < 7; i++) clouds.push({ x: rng() * W, y: 60 + rng() * 130, s: 0.6 + rng() * 0.9, v: 2 + rng() * 4 });

  // --- particles / decals (renderer-owned, visual only) ----------------------
  const dust = [];       // {x,y,vx,vy,life,max,r}
  const cracks = [];     // {x,y,angle,len,life}
  const trails = new Map(); // id -> [{x,y,life}]
  let shakeEnergy = 0;

  function spawnDust(x, y, n, power = 1) {
    for (let i = 0; i < n; i++) {
      const a = vrng() * Math.PI * 2;
      const sp = (20 + vrng() * 70) * power;
      dust.push({
        x, y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30 * power,
        life: 0, max: 0.5 + vrng() * 0.5, r: 3 + vrng() * 7,
      });
    }
    if (dust.length > 220) dust.splice(0, dust.length - 220);
  }
  function spawnCrack(x, y, angle) {
    cracks.push({ x, y, angle, len: 14 + vrng() * 14, life: 0, max: 6 });
    if (cracks.length > 40) cracks.shift();
  }

  function notifyBreak(beam, x, y) {
    if (beam) spawnDust(x, y, 14, 1.2);
    if (beam) {
      const a = Math.atan2(beam.b.y - beam.a.y, beam.b.x - beam.a.x);
      spawnCrack(x, y, a + 0.5);
      spawnCrack(x, y, a - 0.9);
    }
    shakeEnergy = Math.min(1, shakeEnergy + 0.45);
  }
  function notifyImpact(x, y, strength) {
    spawnDust(x, y, Math.round(4 + strength * 14), 0.4 + strength);
    shakeEnergy = Math.min(1, shakeEnergy + strength * 0.35);
  }

  // --- color helpers ---------------------------------------------------------
  function strainColor(strain) {
    // green -> amber -> red as strain goes 0 -> 0.6 -> 1
    const t = clamp(strain, 0, 1);
    if (t < 0.55) return mixColor([62, 142, 65], [242, 160, 7], t / 0.55);
    return mixColor([242, 160, 7], [217, 56, 30], (t - 0.55) / 0.45);
  }
  function mixColor(a, b, t) {
    const r = Math.round(lerp(a[0], b[0], t));
    const g = Math.round(lerp(a[1], b[1], t));
    const bl = Math.round(lerp(a[2], b[2], t));
    return `rgb(${r},${g},${bl})`;
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const r = clamp(Math.round(((n >> 16) & 255) * f), 0, 255);
    const g = clamp(Math.round(((n >> 8) & 255) * f), 0, 255);
    const b = clamp(Math.round((n & 255) * f), 0, 255);
    return `rgb(${r},${g},${b})`;
  }

  // --- backdrop ---------------------------------------------------------------
  function drawSky(t) {
    const g = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    g.addColorStop(0, '#f7e8c9');
    g.addColorStop(0.55, '#f0b27a');
    g.addColorStop(1, '#e07856');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, GROUND_Y + 2);

    // low sun glow
    const sg = ctx.createRadialGradient(1020, 470, 10, 1020, 470, 260);
    sg.addColorStop(0, 'rgba(255, 244, 200, 0.9)');
    sg.addColorStop(1, 'rgba(255, 244, 200, 0)');
    ctx.fillStyle = sg;
    ctx.fillRect(700, 180, 640, 480);
    ctx.fillStyle = '#fff3c4';
    ctx.beginPath(); ctx.arc(1020, 470, 34, 0, Math.PI * 2); ctx.fill();

    // drifting clouds (slow, wrap around)
    ctx.fillStyle = 'rgba(251, 243, 223, 0.85)';
    for (const c of clouds) {
      const cx = ((c.x + t * c.v) % (W + 260)) - 130;
      ctx.beginPath();
      ctx.ellipse(cx, c.y, 52 * c.s, 15 * c.s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 34 * c.s, c.y + 5, 36 * c.s, 12 * c.s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - 36 * c.s, c.y + 6, 32 * c.s, 11 * c.s, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // far hills
    ctx.fillStyle = '#c98a6b';
    ctx.beginPath(); ctx.moveTo(0, GROUND_Y);
    hillsFar.forEach((y, i) => ctx.lineTo((i / 24) * W, y));
    ctx.lineTo(W, GROUND_Y); ctx.closePath(); ctx.fill();

    // near hills
    ctx.fillStyle = '#a86a4e';
    ctx.beginPath(); ctx.moveTo(0, GROUND_Y);
    hillsNear.forEach((y, i) => ctx.lineTo((i / 32) * W, y));
    ctx.lineTo(W, GROUND_Y); ctx.closePath(); ctx.fill();

    // distant crane silhouettes
    ctx.strokeStyle = '#7a4a34';
    ctx.fillStyle = '#7a4a34';
    ctx.lineWidth = 6;
    for (const c of cranes) {
      ctx.beginPath();
      ctx.moveTo(c.x, GROUND_Y); ctx.lineTo(c.x, GROUND_Y - c.h);
      ctx.lineTo(c.x + c.arm, GROUND_Y - c.h - 18);
      ctx.moveTo(c.x, GROUND_Y - c.h); ctx.lineTo(c.x - 46, GROUND_Y - c.h - 8);
      ctx.stroke();
      ctx.fillRect(c.x - 14, GROUND_Y - c.h - 26, 28, 22); // cab
      ctx.beginPath(); ctx.moveTo(c.x + c.arm - 26, GROUND_Y - c.h - 18);
      ctx.lineTo(c.x + c.arm - 26, GROUND_Y - c.h + 14); ctx.stroke(); // hook cable
      ctx.fillRect(c.x + c.arm - 32, GROUND_Y - c.h + 12, 12, 12); // hook block
    }
  }

  function drawGround() {
    // dirt body
    const g = ctx.createLinearGradient(0, GROUND_Y, 0, H);
    g.addColorStop(0, '#8a5a34');
    g.addColorStop(0.25, '#6e4525');
    g.addColorStop(1, '#4a2c17');
    ctx.fillStyle = g;
    ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
    // sandy top edge
    ctx.fillStyle = '#c89b6a';
    ctx.fillRect(0, GROUND_Y, W, 8);
    ctx.fillStyle = '#a87c4e';
    ctx.fillRect(0, GROUND_Y + 8, W, 3);
    // speckle texture (deterministic)
    const srng = mulberry32(777);
    ctx.fillStyle = 'rgba(60, 35, 18, 0.5)';
    for (let i = 0; i < 260; i++) {
      ctx.fillRect(srng() * W, GROUND_Y + 14 + srng() * 54, 2 + srng() * 3, 2);
    }
    ctx.fillStyle = 'rgba(200, 155, 106, 0.35)';
    for (let i = 0; i < 120; i++) {
      ctx.fillRect(srng() * W, GROUND_Y + 14 + srng() * 54, 2, 2);
    }
  }

  // --- material textures ------------------------------------------------------
  function beamPath(a, b, width) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * width / 2, ny = (dx / len) * width / 2;
    return { dx, dy, len, nx, ny, angle: Math.atan2(dy, dx) };
  }

  function drawWoodBeam(beam, tint) {
    const { a, b } = beam;
    const p = beamPath(a, b, 13);
    ctx.save();
    ctx.translate(a.x, a.y); ctx.rotate(p.angle);
    // body
    ctx.fillStyle = tint || '#c98a3d';
    ctx.fillRect(0, -6.5, p.len, 13);
    // top highlight + bottom shade
    ctx.fillStyle = 'rgba(255, 220, 150, 0.5)';
    ctx.fillRect(0, -6.5, p.len, 3);
    ctx.fillStyle = 'rgba(90, 50, 10, 0.45)';
    ctx.fillRect(0, 3.5, p.len, 3);
    // grain lines (wavy, along the beam)
    ctx.strokeStyle = 'rgba(138, 90, 30, 0.65)';
    ctx.lineWidth = 1.4;
    for (const off of [-2.5, 1.5]) {
      ctx.beginPath();
      ctx.moveTo(4, off);
      for (let x = 4; x < p.len - 4; x += 14) {
        ctx.lineTo(x + 7, off + Math.sin(x * 0.22) * 1.1);
      }
      ctx.stroke();
    }
    // end caps
    ctx.fillStyle = '#8a5a1e';
    ctx.fillRect(0, -6.5, 4, 13);
    ctx.fillRect(p.len - 4, -6.5, 4, 13);
    // bolt dots at both ends
    ctx.fillStyle = '#5c3a12';
    ctx.beginPath(); ctx.arc(7, 0, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(p.len - 7, 0, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawSteelBeam(beam, tint) {
    const { a, b } = beam;
    const p = beamPath(a, b, 11);
    ctx.save();
    ctx.translate(a.x, a.y); ctx.rotate(p.angle);
    ctx.fillStyle = tint || '#7e93a6';
    ctx.fillRect(0, -5.5, p.len, 11);
    // brushed highlight
    ctx.fillStyle = 'rgba(220, 235, 245, 0.55)';
    ctx.fillRect(0, -5.5, p.len, 2.5);
    ctx.fillStyle = 'rgba(40, 55, 70, 0.5)';
    ctx.fillRect(0, 3, p.len, 2.5);
    // brushed streaks
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    for (const off of [-2, 0.5, 2.5]) {
      ctx.beginPath(); ctx.moveTo(3, off); ctx.lineTo(p.len - 3, off); ctx.stroke();
    }
    // rivets
    ctx.fillStyle = '#3d4f5f';
    for (const x of [8, p.len / 2, p.len - 8]) {
      ctx.beginPath(); ctx.arc(x, 0, 2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function drawRope(rope) {
    const pts = rope.points || [];
    if (pts.length < 2) return;
    // rope body: thick tan line + twist ticks
    ctx.strokeStyle = '#d9b380';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.strokeStyle = '#a67c4e';
    ctx.lineWidth = 1.4;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.beginPath();
      ctx.moveTo(mx - Math.cos(ang + 0.7) * 3, my - Math.sin(ang + 0.7) * 3);
      ctx.lineTo(mx + Math.cos(ang + 0.7) * 3, my + Math.sin(ang + 0.7) * 3);
      ctx.stroke();
    }
  }

  function drawRopeBeam(beam) {
    // A single rope segment (cable/tie): tan line with twist ticks.
    const { a, b } = beam;
    ctx.strokeStyle = '#d9b380';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    ctx.strokeStyle = '#a67c4e';
    ctx.lineWidth = 1.4;
    for (let d = 8; d < len - 4; d += 12) {
      const mx = a.x + Math.cos(ang) * d, my = a.y + Math.sin(ang) * d;
      ctx.beginPath();
      ctx.moveTo(mx - Math.cos(ang + 0.7) * 3, my - Math.sin(ang + 0.7) * 3);
      ctx.lineTo(mx + Math.cos(ang + 0.7) * 3, my + Math.sin(ang + 0.7) * 3);
      ctx.stroke();
    }
  }

  function drawCrate(crate) {
    ctx.save();
    ctx.translate(crate.x, crate.y);
    ctx.rotate(crate.angle || 0);
    const w = crate.w, h = crate.h;
    ctx.fillStyle = '#b97e33';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeStyle = '#8a5a1e';
    ctx.lineWidth = 2;
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    // planks
    ctx.beginPath();
    ctx.moveTo(-w / 2, -h / 6); ctx.lineTo(w / 2, -h / 6);
    ctx.moveTo(-w / 2, h / 6); ctx.lineTo(w / 2, h / 6);
    ctx.stroke();
    // cross brace
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 3, -h / 2 + 3); ctx.lineTo(w / 2 - 3, h / 2 - 3);
    ctx.moveTo(w / 2 - 3, -h / 2 + 3); ctx.lineTo(-w / 2 + 3, h / 2 - 3);
    ctx.stroke();
    // weight stamp
    ctx.fillStyle = '#5c3a12';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('25t', 0, 4);
    ctx.restore();
  }

  function drawWheel(wheel) {
    ctx.save();
    ctx.translate(wheel.x, wheel.y);
    // tire
    ctx.fillStyle = '#3a2a1c';
    ctx.beginPath(); ctx.arc(0, 0, wheel.r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5c452e';
    ctx.beginPath(); ctx.arc(0, 0, wheel.r * 0.72, 0, Math.PI * 2); ctx.fill();
    // spokes
    ctx.strokeStyle = '#d9b380';
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i++) {
      const a = (wheel.angle || 0) + (i / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * wheel.r * 0.68, Math.sin(a) * wheel.r * 0.68);
      ctx.stroke();
    }
    // hub
    ctx.fillStyle = '#7e93a6';
    ctx.beginPath(); ctx.arc(0, 0, wheel.r * 0.22, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawBalloon(b) {
    const { x, y, r } = b;
    // string to its anchor point
    if (b.point) {
      ctx.strokeStyle = '#6b4a2e';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, y + r * 0.85); ctx.lineTo(b.point.x, b.point.y); ctx.stroke();
    }
    // fabric: safety-orange with cream panels
    ctx.fillStyle = '#f2661f';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbf3df';
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x + r * 0.55, y - r * 0.2, x, y + r);
    ctx.quadraticCurveTo(x - r * 0.55, y - r * 0.2, x, y - r);
    ctx.fill();
    // panel seams
    ctx.strokeStyle = 'rgba(138, 59, 26, 0.55)';
    ctx.lineWidth = 1.5;
    for (const a of [-0.9, -0.45, 0.45, 0.9]) {
      ctx.beginPath();
      ctx.moveTo(x + Math.sin(a) * r * 0.3, y - r);
      ctx.quadraticCurveTo(x + Math.sin(a) * r, y, x + Math.sin(a) * r * 0.3, y + r);
      ctx.stroke();
    }
    // highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.beginPath(); ctx.ellipse(x - r * 0.35, y - r * 0.4, r * 0.28, r * 0.16, -0.5, 0, Math.PI * 2); ctx.fill();
    // basket
    ctx.fillStyle = '#8a5a1e';
    ctx.fillRect(x - 7, y + r + 4, 14, 10);
  }

  function drawThruster(th, t) {
    ctx.save();
    ctx.translate(th.x, th.y);
    ctx.rotate(th.angle || 0);
    // nozzle
    ctx.fillStyle = '#4e6172';
    ctx.beginPath();
    ctx.moveTo(-7, -6); ctx.lineTo(4, -9); ctx.lineTo(4, 9); ctx.lineTo(-7, 6);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#7e93a6';
    ctx.fillRect(-8, -5, 4, 10);
    if (th.on) {
      // flickering flame (seeded by time so screenshots are deterministic)
      const f = 1 + 0.18 * Math.sin(t * 31) + 0.1 * Math.sin(t * 47 + 1);
      const len = 34 * f * (0.5 + (th.power || 1) * 0.5);
      const g = ctx.createLinearGradient(4, 0, 4 + len, 0);
      g.addColorStop(0, 'rgba(255, 220, 90, 0.95)');
      g.addColorStop(0.5, 'rgba(242, 102, 31, 0.85)');
      g.addColorStop(1, 'rgba(217, 56, 30, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(4, -7); ctx.lineTo(4 + len, 0); ctx.lineTo(4, 7);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  function drawFlag(flag, t) {
    ctx.save();
    ctx.translate(flag.x, flag.y);
    // pole
    ctx.strokeStyle = '#4e6172';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -64); ctx.stroke();
    // waving pennant
    const wave = Math.sin(t * 3 + flag.x * 0.01) * 5;
    ctx.fillStyle = flag.reached ? '#3e8e41' : '#f2661f';
    ctx.beginPath();
    ctx.moveTo(0, -64);
    ctx.quadraticCurveTo(18, -60 + wave, 38, -56 + wave);
    ctx.quadraticCurveTo(18, -50 + wave, 0, -46);
    ctx.closePath(); ctx.fill();
    // label plate beside the pennant (above the toolbar zone, so it is
    // readable in screenshots even for ground-level flags)
    ctx.fillStyle = 'rgba(251, 243, 223, 0.95)';
    ctx.strokeStyle = '#c65d2e';
    ctx.lineWidth = 1.5;
    const label = flag.label || 'GOAL';
    ctx.font = 'bold 12px sans-serif';
    const wdt = ctx.measureText(label).width + 12;
    ctx.fillRect(42, -64, wdt, 18);
    ctx.strokeRect(42, -64, wdt, 18);
    ctx.fillStyle = '#3a2415';
    ctx.textAlign = 'center';
    ctx.fillText(label, 42 + wdt / 2, -51);
    ctx.restore();
  }

  function drawPin(p) {
    ctx.fillStyle = '#4e6172';
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#a8bccb';
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#3a2415';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.stroke();
  }

  // --- strain + damage ----------------------------------------------------------
  function drawStrainTint(beam) {
    if (!beam || beam.strain < 0.35) return;
    const p = beamPath(beam.a, beam.b, 13);
    ctx.save();
    ctx.translate(beam.a.x, beam.a.y); ctx.rotate(p.angle);
    ctx.fillStyle = strainColor(beam.strain);
    ctx.globalAlpha = clamp((beam.strain - 0.35) * 1.6, 0, 0.85);
    ctx.fillRect(0, -6.5, p.len, 13);
    ctx.restore();
    if (beam.strain > 0.75) {
      // crack decal across the beam
      const mx = (beam.a.x + beam.b.x) / 2, my = (beam.a.y + beam.b.y) / 2;
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(p.angle + 1.2);
      ctx.strokeStyle = 'rgba(40, 20, 8, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-8, -6); ctx.lineTo(-3, 1); ctx.lineTo(2, -2); ctx.lineTo(8, 6);
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- build-mode ghost + grid ----------------------------------------------------
  function drawGrid() {
    ctx.strokeStyle = 'rgba(58, 36, 21, 0.10)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 40) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, GROUND_Y); ctx.stroke();
    }
    for (let y = 0; y <= GROUND_Y; y += 40) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(58, 36, 21, 0.22)';
    for (let x = 0; x <= W; x += 20) {
      for (let y = 0; y <= GROUND_Y; y += 20) ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }

  function drawGhost(ghost) {
    if (!ghost || !ghost.a || !ghost.b) return;
    const p = beamPath(ghost.a, ghost.b, 13);
    ctx.save();
    ctx.translate(ghost.a.x, ghost.a.y); ctx.rotate(p.angle);
    ctx.fillStyle = ghost.valid ? 'rgba(62, 142, 65, 0.55)' : 'rgba(217, 56, 30, 0.55)';
    ctx.fillRect(0, -6.5, p.len, 13);
    ctx.strokeStyle = ghost.valid ? '#3e8e41' : '#d9381e';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(0, -6.5, p.len, 13);
    ctx.setLineDash([]);
    ctx.restore();
    // snap points
    for (const pt of [ghost.a, ghost.b]) {
      ctx.fillStyle = ghost.valid ? '#3e8e41' : '#d9381e';
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2); ctx.fill();
    }
    // cost tag
    const mx = (ghost.a.x + ghost.b.x) / 2, my = (ghost.a.y + ghost.b.y) / 2 - 18;
    ctx.font = 'bold 13px sans-serif';
    const label = ghost.valid ? `$${ghost.cost || 0}` : 'too far / no anchor';
    const wdt = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(251, 243, 223, 0.95)';
    ctx.fillRect(mx - wdt / 2, my - 9, wdt, 18);
    ctx.fillStyle = ghost.valid ? '#3a2415' : '#d9381e';
    ctx.textAlign = 'center';
    ctx.fillText(label, mx, my + 4);
  }

  // --- wind, dust, trails ---------------------------------------------------------
  function drawWindStreaks(world, t) {
    const w = world.wind || 0;
    if (Math.abs(w) < 0.06) return;
    ctx.strokeStyle = `rgba(251, 243, 223, ${0.25 + Math.abs(w) * 0.4})`;
    ctx.lineWidth = 2;
    const dir = Math.sign(w);
    for (let i = 0; i < 12; i++) {
      const yy = 60 + ((i * 53 + 17) % 560);
      const speed = (140 + i * 23) * w;
      let xx = (i * 197 + t * speed) % (W + 240);
      if (xx < 0) xx += W + 240;
      xx -= 120;
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.lineTo(xx - dir * (26 + (i % 3) * 12), yy + 3);
      ctx.stroke();
    }
  }

  function drawDust() {
    for (const d of dust) {
      const a = 1 - d.life / d.max;
      ctx.fillStyle = `rgba(214, 178, 128, ${0.55 * a})`;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r * (1 + d.life * 0.8), 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawCrackDecals(t) {
    for (const c of cracks) {
      const a = clamp(1 - c.life / c.max, 0, 1) * 0.8;
      ctx.save();
      ctx.translate(c.x, c.y); ctx.rotate(c.angle);
      ctx.strokeStyle = `rgba(40, 20, 8, ${a})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-c.len / 2, -4); ctx.lineTo(-c.len / 6, 2); ctx.lineTo(c.len / 6, -2); ctx.lineTo(c.len / 2, 4);
      ctx.stroke();
      ctx.restore();
    }
  }

  function updateTrails(world, dt) {
    const moving = [...(world.wheels || []), ...(world.thrusters || []), ...(world.crates || [])];
    const seen = new Set();
    for (const m of moving) {
      const id = m.id || `${m.x},${m.y}`;
      seen.add(id);
      if (!trails.has(id)) trails.set(id, []);
      const arr = trails.get(id);
      const sp = Math.hypot((m.vx || 0), (m.vy || 0));
      if (sp > 60) arr.push({ x: m.x, y: m.y, life: 0 });
      if (arr.length > 14) arr.shift();
      for (const p of arr) p.life += dt;
      while (arr.length && arr[0].life > 0.5) arr.shift();
    }
    for (const id of [...trails.keys()]) if (!seen.has(id)) trails.delete(id);
  }

  function drawTrails() {
    for (const arr of trails.values()) {
      if (arr.length < 2) continue;
      ctx.strokeStyle = 'rgba(255, 240, 200, 0.5)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      arr.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    }
  }

  // --- main draw ------------------------------------------------------------------
  function draw(world, view = {}) {
    const t = world.time || 0;
    const dt = 1 / 60;

    // advance visual-only particles
    for (const d of dust) {
      d.life += dt; d.x += d.vx * dt; d.y += d.vy * dt; d.vy += 60 * dt; d.vx *= 0.98;
    }
    while (dust.length && dust[0].life >= dust[0].max) dust.shift();
    for (const c of cracks) c.life += dt;
    updateTrails(world, dt);

    // screen shake: world.shake decays here (visual only)
    shakeEnergy = Math.max(world.shake || 0, shakeEnergy * 0.88);
    const sh = shakeEnergy * shakeEnergy * 7;
    const sx = sh ? (Math.sin(t * 91) * sh) : 0;
    const sy = sh ? (Math.cos(t * 113) * sh * 0.7) : 0;

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (sh > 0.2) ctx.translate(sx, sy);

    drawSky(t);
    if (view.mode === 'build') drawGrid();
    drawGround();

    // ropes (under beams)
    for (const r of world.ropes || []) drawRope(r);
    // beams with strain tint (rope-material beams draw as rope, not timber)
    for (const b of world.beams || []) {
      if (b.broken) continue;
      if (b.material === 'steel') drawSteelBeam(b);
      else if (b.material === 'rope') drawRopeBeam(b);
      else drawWoodBeam(b);
      drawStrainTint(b);
    }
    // pins
    for (const p of world.pins || []) drawPin(p);
    // crates
    for (const c of world.crates || []) drawCrate(c);
    // wheels
    for (const w of world.wheels || []) drawWheel(w);
    // balloons (behind thrusters)
    for (const b of world.balloons || []) drawBalloon(b);
    // thrusters
    for (const th of world.thrusters || []) drawThruster(th, t);
    // flags
    for (const f of world.flags || []) drawFlag(f, t);

    drawTrails();
    drawDust();
    drawCrackDecals(t);
    drawWindStreaks(world, t);

    // build-mode ghost preview (on top, never obscured)
    if (view.mode === 'build' && view.ghost) drawGhost(view.ghost);

    ctx.restore();
  }

  return { draw, notifyBreak, notifyImpact, resize: () => {} };
}
