// Single-player transport: the same engine runs in the browser, with three computer players.
import { createGame, applyAction, getView, tick, nextDeadline, waitingOn } from './shared/engine.js';
import { botDecide } from './shared/bots.js';
import { RELAXED_TIMERS, botThinkMs } from './shared/rules.js';

const SAVE_KEY = 'act304.local.v1';
const BOT_NAMES = ['Dr. Aina', 'Dr. Ravi', 'Dr. Mei Ling'];

export const hasSavedGame = () => {
  try { const g = JSON.parse(localStorage.getItem(SAVE_KEY)); return !!(g && g.state && !g.state.winner); } catch { return false; }
};

export function startLocal({ name, level = 'normal', resume = false, onView, busy = () => 0 }) {
  let saved = null;
  if (resume) { try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch { saved = null; } }
  let state, lvl;
  if (saved && saved.state) { state = saved.state; lvl = saved.level; }
  else {
    lvl = level;
    const players = [{ id: 'me', name: name || 'You', bot: false }, ...BOT_NAMES.map((n, i) => ({ id: `bot${i + 1}`, name: n, bot: true }))];
    // shuffle seats so the human is not always first in order
    for (let i = players.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [players[i], players[j]] = [players[j], players[i]]; }
    state = createGame({ players, seed: Math.floor(Math.random() * 2 ** 31), now: Date.now(), timers: RELAXED_TIMERS });
  }
  let timer = null, botTimer = null, closed = false;
  const emit = () => {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ state, level: lvl })); } catch { /* storage full or blocked */ }
    onView({ ...getView(state, 'me'), now: Date.now() });
  };
  const schedule = () => {
    clearTimeout(timer); clearTimeout(botTimer);
    if (closed || state.winner) return;
    const d = nextDeadline(state);
    if (d) timer = setTimeout(() => { if (tick(state, Date.now())) { emit(); schedule(); } else schedule(); }, Math.max(0, d.at - Date.now()) + 30);
    const bots = waitingOn(state).filter((id) => id !== 'me');
    if (bots.length) {
      botTimer = setTimeout(() => {
        for (const id of waitingOn(state)) {
          if (id === 'me') continue;
          const a = botDecide(getView(state, id), { level: lvl });
          if (a && applyAction(state, id, a, Date.now()).ok) { emit(); return schedule(); }
        }
      }, botThinkMs(state) + Math.min(4000, Math.max(0, busy())));
    }
  };
  setTimeout(() => { emit(); schedule(); }, 0);
  return {
    kind: 'local',
    async act(action) {
      const r = applyAction(state, 'me', action, Date.now());
      if (r.ok) { emit(); schedule(); }
      return r;
    },
    chat: async () => ({ ok: false }),
    close() { closed = true; clearTimeout(timer); clearTimeout(botTimer); },
    clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ } },
  };
}
