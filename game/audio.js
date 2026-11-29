/* GRAVITYARD — audio.js (presentation layer)
   Procedural WebAudio only — no audio files, no network.
   Safe by design: if AudioContext is unavailable (or the user hasn't
   interacted yet), every method is a silent no-op and never throws.

   API:
     createAudio() -> {
       muted, setMuted(b), click(), creak(intensity 0..1),
       thud(intensity 0..1), boom(intensity 0..1), whoosh()
     }
   All sounds are short synth bursts; a master gain caps loudness.
   Creaks are throttled internally (max ~1 per 120ms) so a straining
   structure doesn't turn into a buzzsaw.
*/

export function createAudio() {
  let ctx = null;
  let master = null;
  let muted = false;
  let lastCreak = 0;
  // AudioContext may only start after a user gesture; until then every
  // call is a silent no-op (no console warnings in headless/screenshot runs).
  let unlocked = false;
  function unlock() {
    unlocked = true;
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  }
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  function ensure() {
    if (!unlocked) return false;
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return true;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.5;
      master.connect(ctx.destination);
      return true;
    } catch (_e) {
      ctx = null;
      return false;
    }
  }

  function noiseBuffer(dur) {
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  function env(gainNode, t0, peak, dur) {
    gainNode.gain.setValueAtTime(0.0001, t0);
    gainNode.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + 0.012);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }

  function click() {
    if (!ensure()) return;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.exponentialRampToValueAtTime(440, t + 0.05);
      const g = ctx.createGain();
      env(g, t, 0.12, 0.06);
      osc.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + 0.07);
    } catch (_e) { /* silent */ }
  }

  function creak(intensity = 0.5) {
    if (!ensure()) return;
    const now = performance.now();
    if (now - lastCreak < 120) return; // throttle
    lastCreak = now;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const base = 90 + Math.random() * 60;
      osc.frequency.setValueAtTime(base, t);
      osc.frequency.linearRampToValueAtTime(base * (0.7 + Math.random() * 0.2), t + 0.18);
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 300 + Math.random() * 300;
      filt.Q.value = 6;
      const g = ctx.createGain();
      env(g, t, 0.05 + 0.1 * Math.min(1, intensity), 0.22);
      osc.connect(filt); filt.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + 0.25);
    } catch (_e) { /* silent */ }
  }

  function thud(intensity = 0.6) {
    if (!ensure()) return;
    try {
      const t = ctx.currentTime;
      const v = Math.min(1, intensity);
      // low sine thump
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(120, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.16);
      const g = ctx.createGain();
      env(g, t, 0.25 + 0.45 * v, 0.18);
      osc.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + 0.2);
      // noise knock
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(0.08);
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass'; filt.frequency.value = 400;
      const g2 = ctx.createGain();
      env(g2, t, 0.2 * v, 0.08);
      src.connect(filt); filt.connect(g2); g2.connect(master);
      src.start(t);
    } catch (_e) { /* silent */ }
  }

  function boom(intensity = 0.8) {
    if (!ensure()) return;
    try {
      const t = ctx.currentTime;
      const v = Math.min(1, intensity);
      // deep boom
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(90, t);
      osc.frequency.exponentialRampToValueAtTime(32, t + 0.4);
      const g = ctx.createGain();
      env(g, t, 0.4 + 0.4 * v, 0.45);
      osc.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + 0.5);
      // crack noise
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(0.25);
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.setValueAtTime(2400, t);
      filt.frequency.exponentialRampToValueAtTime(220, t + 0.22);
      const g2 = ctx.createGain();
      env(g2, t, 0.3 * v, 0.25);
      src.connect(filt); filt.connect(g2); g2.connect(master);
      src.start(t);
    } catch (_e) { /* silent */ }
  }

  function whoosh() {
    if (!ensure()) return;
    try {
      const t = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(0.6);
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(300, t);
      filt.frequency.linearRampToValueAtTime(1400, t + 0.3);
      filt.frequency.linearRampToValueAtTime(400, t + 0.6);
      filt.Q.value = 1.2;
      const g = ctx.createGain();
      env(g, t, 0.22, 0.6);
      src.connect(filt); filt.connect(g); g.connect(master);
      src.start(t);
    } catch (_e) { /* silent */ }
  }

  function setMuted(b) {
    muted = !!b;
    try { if (master) master.gain.value = muted ? 0 : 0.5; } catch (_e) { /* silent */ }
  }

  return {
    get muted() { return muted; },
    setMuted,
    click,
    creak,
    thud,
    boom,
    whoosh,
  };
}
