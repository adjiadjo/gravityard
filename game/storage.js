/* GRAVITYARD — storage.js (presentation layer)
   localStorage persistence with safe fallbacks. Nothing here throws:
   private mode, file://, or a disabled storage all degrade to an
   in-memory map so the game keeps working.

   Keys are namespaced: gravityard.v1.<key>
   API:
     loadJSON(key, fallback) -> value
     saveJSON(key, value) -> boolean (false when storage unavailable)
     bestStars(levelId) -> 0..3
     saveBestStars(levelId, stars) -> keeps the max
     bestBuild(levelId) -> serialized build object | null
     saveBestBuild(levelId, build) -> boolean
     clearAll() -> void
*/

const PREFIX = 'gravityard.v1.';
const memory = new Map();

function storeAvailable() {
  try {
    if (typeof localStorage === 'undefined') return false;
    const probe = '__gravityard_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch (_e) {
    return false;
  }
}
const HAS_STORE = storeAvailable();

export function loadJSON(key, fallback = null) {
  const full = PREFIX + key;
  try {
    if (HAS_STORE) {
      const raw = localStorage.getItem(full);
      if (raw === null) return fallback;
      return JSON.parse(raw);
    }
  } catch (_e) { /* fall through to memory */ }
  return memory.has(full) ? memory.get(full) : fallback;
}

export function saveJSON(key, value) {
  const full = PREFIX + key;
  try {
    if (HAS_STORE) {
      localStorage.setItem(full, JSON.stringify(value));
      return true;
    }
  } catch (_e) { /* fall through to memory */ }
  try { memory.set(full, value); return true; } catch (_e2) { return false; }
}

export function bestStars(levelId) {
  const v = loadJSON(`stars.${levelId}`, 0);
  const n = Number(v) || 0;
  return Math.max(0, Math.min(3, n));
}

export function saveBestStars(levelId, stars) {
  const prev = bestStars(levelId);
  const next = Math.max(prev, Math.max(0, Math.min(3, Number(stars) || 0)));
  saveJSON(`stars.${levelId}`, next);
  return next;
}

export function bestBuild(levelId) {
  const v = loadJSON(`build.${levelId}`, null);
  return v && typeof v === 'object' ? v : null;
}

export function saveBestBuild(levelId, build) {
  return saveJSON(`build.${levelId}`, build);
}

export function clearAll() {
  try {
    if (HAS_STORE) {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) keys.push(k);
      }
      for (const k of keys) localStorage.removeItem(k);
    }
  } catch (_e) { /* silent */ }
  memory.clear();
}
