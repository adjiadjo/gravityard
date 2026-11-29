/* GRAVITYARD — toolbar.js (presentation layer)
   DOM UI only: toolbar state + behavior, HUD binding, hotkeys.
   It never draws and never touches the canvas.

   EXPECTED GAME INTERFACE (see index.html header):
     game.tool / game.material / game.mode ('build'|'test'|'paused') /
     game.slowMo / game.contract { kicker, title, goal, progress 0..1 } /
     game.budget { spent, limit } / game.stars / game.maxStrain() -> 0..1 /
     game.costOf(kind, material) / game.canAfford(kind, material) /
     game.startTest() / game.stopTest() / game.togglePause() /
     game.setSlowMo(b) / game.undo() / game.clearBuild() /
     game.setTool(t) / game.setMaterial(m) (if missing, sets the fields
     directly and calls game.onToolChange?.())
   World interface: world.quake(s) / world.gust(s) / world.cannon(x,y,angle,power)
     / world.wreckingBall(x,y) / world.wind.

   Elements map (els): root, playBtn, slowmoBtn, undoBtn, windBtn, quakeBtn,
     cannonBtn, wreckBtn, soundBtn, starsEl, stressBar, stressFill, stressPct,
     budgetSpent, budgetLimit, budgetEl, contractKicker, contractTitle,
     contractGoal, contractProgress.
   Audio interface: audio.setMuted(b), audio.muted, audio.click(), audio.whoosh().
*/

const TOOLS = ['beam', 'rope', 'wheel', 'thruster', 'balloon', 'erase', 'grab', 'pin'];
const TOOL_KEYS = { b: 'beam', r: 'rope', w: 'wheel', t: 'thruster', l: 'balloon', e: 'erase', g: 'grab', p: 'pin' };
const MATERIAL_KEYS = { 1: 'wood', 2: 'steel', 3: 'rope' };
const TOOL_COST_KIND = { beam: 'beam', rope: 'rope', wheel: 'wheel', thruster: 'thruster', balloon: 'balloon' };

export function createToolbar(game, els, audio) {
  let world = null;
  let windHeld = false;
  let cannonArmed = false;
  let lastTool = game.tool || 'beam';

  const toolBtns = [...els.root.querySelectorAll('[data-tool]')];
  const matBtns = [...els.root.querySelectorAll('[data-material]')];

  function setTool(t) {
    if (!TOOLS.includes(t)) return;
    lastTool = t;
    if (typeof game.setTool === 'function') game.setTool(t);
    else { game.tool = t; if (typeof game.onToolChange === 'function') game.onToolChange(); }
    refreshToolUI();
    if (audio) audio.click();
  }
  function setMaterial(m) {
    if (typeof game.setMaterial === 'function') game.setMaterial(m);
    else game.material = m;
    refreshToolUI();
    if (audio) audio.click();
  }
  function refreshToolUI() {
    for (const b of toolBtns) {
      const t = b.dataset.tool;
      b.classList.toggle('active', game.tool === t);
      // price/disable: only build parts have a cost
      const kind = TOOL_COST_KIND[t];
      if (kind && typeof game.canAfford === 'function') {
        b.classList.toggle('disabled', !game.canAfford(kind, game.material));
      } else {
        b.classList.remove('disabled');
      }
    }
    for (const b of matBtns) {
      b.classList.toggle('active', game.material === b.dataset.material);
    }
    if (els.playBtn) {
      els.playBtn.classList.toggle('testing', game.mode === 'test');
      els.playBtn.querySelector('.name').textContent = game.mode === 'test' ? 'Back to build' : 'Test it';
      els.playBtn.querySelector('.icon').textContent = game.mode === 'test' ? '■' : '▶';
    }
    if (els.slowmoBtn) els.slowmoBtn.classList.toggle('active', !!game.slowMo);
    if (els.soundBtn) els.soundBtn.classList.toggle('active', audio ? !audio.muted : false);
    if (els.windBtn) els.windBtn.classList.toggle('active', windHeld);
    if (els.cannonBtn) els.cannonBtn.classList.toggle('active', cannonArmed);
  }

  function toggleTest() {
    if (game.mode === 'test') {
      if (typeof game.stopTest === 'function') game.stopTest();
      else game.mode = 'build';
    } else {
      if (typeof game.startTest === 'function') game.startTest();
      else game.mode = 'test';
    }
    refreshToolUI();
    if (audio) audio.click();
  }

  // --- wire buttons ------------------------------------------------------------
  for (const b of toolBtns) b.addEventListener('click', () => setTool(b.dataset.tool));
  for (const b of matBtns) b.addEventListener('click', () => setMaterial(b.dataset.material));
  if (els.playBtn) els.playBtn.addEventListener('click', toggleTest);
  if (els.slowmoBtn) els.slowmoBtn.addEventListener('click', () => {
    if (typeof game.setSlowMo === 'function') game.setSlowMo(!game.slowMo);
    else game.slowMo = !game.slowMo;
    refreshToolUI();
    if (audio) audio.click();
  });
  if (els.undoBtn) els.undoBtn.addEventListener('click', () => {
    if (typeof game.undo === 'function') game.undo();
    if (audio) audio.click();
  });
  if (els.soundBtn) els.soundBtn.addEventListener('click', () => {
    if (audio) audio.setMuted(!audio.muted);
    refreshToolUI();
  });

  // Wind: press-and-hold gusts.
  if (els.windBtn) {
    const startWind = () => {
      windHeld = true;
      if (world && typeof world.gust === 'function') world.gust(0.9);
      if (audio) audio.whoosh();
      refreshToolUI();
    };
    const endWind = () => { windHeld = false; refreshToolUI(); };
    els.windBtn.addEventListener('pointerdown', startWind);
    els.windBtn.addEventListener('pointerup', endWind);
    els.windBtn.addEventListener('pointerleave', endWind);
  }
  if (els.quakeBtn) els.quakeBtn.addEventListener('click', () => {
    if (world && typeof world.quake === 'function') world.quake(1);
    if (audio) audio.boom(0.7);
  });
  if (els.cannonBtn) els.cannonBtn.addEventListener('click', () => {
    cannonArmed = !cannonArmed;
    refreshToolUI();
    if (audio) audio.click();
  });
  if (els.wreckBtn) els.wreckBtn.addEventListener('click', () => {
    // Wrecking ball drops at the pointer position on next canvas click;
    // without a pointer, drop it mid-scene.
    if (world && typeof world.wreckingBall === 'function') world.wreckingBall(640, 120);
    if (audio) audio.boom(0.8);
  });

  // --- hotkeys -------------------------------------------------------------------
  function onKey(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') {
      e.preventDefault();
      if (typeof game.undo === 'function') game.undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (TOOL_KEYS[k]) { setTool(TOOL_KEYS[k]); return; }
    if (MATERIAL_KEYS[k]) { setMaterial(MATERIAL_KEYS[k]); return; }
    switch (k) {
      case ' ': e.preventDefault(); toggleTest(); break;
      case 's': // slow-mo (only when testing)
        if (typeof game.setSlowMo === 'function') game.setSlowMo(!game.slowMo);
        else game.slowMo = !game.slowMo;
        refreshToolUI(); break;
      case 'q': if (world && typeof world.quake === 'function') { world.quake(1); if (audio) audio.boom(0.7); } break;
      case 'c': cannonArmed = !cannonArmed; refreshToolUI(); break;
      case 'v': if (world && typeof world.wreckingBall === 'function') { world.wreckingBall(640, 120); if (audio) audio.boom(0.8); } break;
      case 'm': if (audio) { audio.setMuted(!audio.muted); refreshToolUI(); } break;
      case 'escape':
        if (cannonArmed) { cannonArmed = false; refreshToolUI(); }
        else if (game.mode === 'test') toggleTest();
        break;
    }
  }
  window.addEventListener('keydown', onKey);

  // --- HUD update (called every frame from the bootstrap) -------------------------
  let lastContract = '';
  function update(w, g) {
    world = w || world;
    game = g || game;
    // contract banner
    const c = game.contract || {};
    if (els.contractKicker) els.contractKicker.textContent = c.kicker || '';
    if (els.contractTitle) els.contractTitle.textContent = c.title || '';
    if (els.contractGoal) els.contractGoal.textContent = c.goal || '';
    if (els.contractProgress) els.contractProgress.style.width = `${Math.round((c.progress || 0) * 100)}%`;
    // stars
    if (els.starsEl) {
      const key = `${game.stars || 0}`;
      if (key !== lastContract) {
        lastContract = key;
        els.starsEl.querySelectorAll('.star').forEach((el, i) => {
          el.classList.toggle('lit', i < (game.stars || 0));
        });
      }
    }
    // stress meter: max beam strain across the structure
    const s = typeof game.maxStrain === 'function' ? game.maxStrain() : 0;
    const pct = Math.round(Math.max(0, Math.min(1, s)) * 100);
    if (els.stressFill) els.stressFill.style.width = `${pct}%`;
    if (els.stressPct) els.stressPct.textContent = `${pct}%`;
    if (els.stressBar) {
      els.stressBar.classList.toggle('hot', pct >= 55 && pct < 85);
      els.stressBar.classList.toggle('crit', pct >= 85);
    }
    // budget
    const b = game.budget || { spent: 0, limit: 400 };
    if (els.budgetSpent) els.budgetSpent.textContent = String(b.spent);
    if (els.budgetLimit) els.budgetLimit.textContent = String(b.limit);
    if (els.budgetEl) els.budgetEl.querySelector('#budget-spent')?.classList.toggle('over', b.spent > b.limit);
    // cannon armed state: next canvas click fires (handled by bootstrap via isCannonArmed)
    refreshToolUIThrottled();
  }

  // refreshToolUI is cheap, but avoid DOM churn every frame: only on change.
  let lastToolSig = '';
  function refreshToolUIThrottled() {
    const sig = `${game.tool}|${game.material}|${game.mode}|${game.slowMo}|${windHeld}|${cannonArmed}`;
    if (sig === lastToolSig) return;
    lastToolSig = sig;
    refreshToolUI();
  }

  refreshToolUI();
  return {
    update,
    setTool,
    setMaterial,
    toggleTest,
    isCannonArmed: () => cannonArmed,
    disarmCannon: () => { cannonArmed = false; refreshToolUI(); },
    destroy: () => window.removeEventListener('keydown', onKey),
  };
}
