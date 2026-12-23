// Balance check: one "sharp human" player against three computer players.
// Usage: node tools/balance.mjs [games=2000] [level=normal]
// Reports how often the sharp player's side wins, by the sharp player's identity.
import { createGame, applyAction, getView, waitingOn } from '../shared/engine.js';
import { botDecide, suspicion, BOT_LEVELS, canCallMeeting } from '../shared/bots.js';
import { CATS, parseCard, RULES } from '../shared/rules.js';
if (process.env.R) Object.assign(RULES, JSON.parse(process.env.R));

const N = Number(process.argv[2]) || 2000;
const LEVEL = process.argv[3] || 'normal';
// Try settings without editing bots.js: BOTCFG='{"hold":0}' node tools/balance.mjs
if (process.env.BOTCFG) Object.assign(BOT_LEVELS[LEVEL], JSON.parse(process.env.BOTCFG));

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// A thoughtful human Good player: visits every turn it can, reads every visit and claim,
// treats an early Bad card as near proof, calls a meeting as soon as one player stands out.
function sharpScore(view) {
  const s = suspicion(view);
  for (const seen of view.me.seen) {
    if (!(seen.target in s)) continue;
    if (!parseCard(seen.card).good && seen.round <= 4) s[seen.target] += 2; // early Bad is rare for honest directors
  }
  // Empty or thin sites are suspicious late on: honest directors build as fast as they can.
  for (const p of view.players) {
    if (!(p.id in s) || view.round < 6) continue;
    const built = CATS.filter((c) => p.built[c]).length;
    s[p.id] += Math.max(0, 2 - built) * 0.4;
  }
  return s;
}
function sharpDecide(view, rand) {
  const me = view.me;
  if (me.identity !== 'good') return botDecide(view, { rand, level: 'hard' });
  if (!view.waitingOn.includes(me.id) || view.winner) return null;
  if (view.setup) return botDecide(view, { rand, level: 'hard' });
  const t = view.turn, m = view.meeting;
  const score = sharpScore(view);
  const top = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  if (m && m.phase === 'vote') {
    if (!me.canVote) return null;
    return { type: 'vote', target: top && (top[1] >= 1 || m.final) ? top[0] : null };
  }
  if (!m && t.step === 'roll' && canCallMeeting(view)) {
    const second = Object.values(score).sort((a, b) => b - a)[1] ?? 0;
    const late = view.round >= RULES.maxRounds - 2;
    if (top && top[1] >= 2 && top[1] - second >= 1.5) return { type: 'callMeeting' };
    if (late && view.meetingsUsed === 0 && top && top[1] > second) return { type: 'callMeeting' };
  }
  if (!m && t.step === 'question') { // a well-prepared team member
    const a = botDecide(view, { rand: () => 0, level: 'hard' });
    return rand() < 0.85 ? a : botDecide(view, { rand, level: 'easy' });
  }
  if (!m && t.step === 'main' && !t.actionUsed && !view.players.some((p) => p.out)) {
    // implement first (same as bots), then always visit the most useful unseen slot
    const base = botDecide(view, { rand, level: 'hard' });
    if (base && base.type === 'implement') return base;
    const opts = [];
    for (const o of view.players) {
      if (o.id === me.id || o.out) continue;
      for (const c of CATS) {
        const slot = o.built[c];
        if (slot && !slot.revealed && !me.seen.some((x) => x.target === o.id && x.cat === c)) opts.push({ target: o.id, cat: c, w: (score[o.id] || 0) + rand() });
      }
    }
    if (opts.length) { opts.sort((a, b) => b.w - a.w); return { type: 'visit', target: opts[0].target, cat: opts[0].cat }; }
  }
  return botDecide(view, { rand, level: 'hard' });
}

const tally = { good: { good: 0, bad: 0, none: 0, n: 0 }, bad: { good: 0, bad: 0, none: 0, n: 0 } };
const reasons = {};
let rounds = 0;
for (let g = 0; g < N; g++) {
  const rand = rng(1000 + g);
  const players = [{ id: 'H', name: 'Human' }, { id: 'b1', name: 'A', bot: true }, { id: 'b2', name: 'B', bot: true }, { id: 'b3', name: 'C', bot: true }];
  const s = createGame({ players, seed: 77 + g * 7919, now: 0, timers: { roll: null, question: null, qresult: null, support: null, main: null, trade: null, discard: null, discuss: null, vote: null, result: null } });
  let steps = 0;
  while (!s.winner && steps++ < 5000) {
    const w = waitingOn(s);
    if (!w.length) {
      if (s.meeting && s.meeting.phase === 'result') { applyAction(s, s.players.find((p) => !p.out).id, { type: 'continue' }, 0); continue; }
      break;
    }
    const pid = w[0];
    const v = getView(s, pid);
    const a = pid === 'H' ? sharpDecide(v, rand) : botDecide(v, { rand, level: LEVEL });
    if (!a || !applyAction(s, pid, a, 0).ok) {
      // fall back so a game never stalls
      const r = applyAction(s, pid, s.meeting ? (s.meeting.phase === 'discuss' ? { type: 'ready' } : s.meeting.phase === 'vote' ? { type: 'vote', target: null } : { type: 'continue' }) : { type: 'endTurn' }, 0);
      if (!r.ok) applyAction(s, pid, { type: 'continue' }, 0);
    }
  }
  const id = s.players.find((p) => p.id === 'H').identity;
  const side = s.winner ? s.winner.side : 'none';
  tally[id][side]++; tally[id].n++;
  const key = `${id}:${side}:${s.winner ? s.winner.reason : '?'}`;
  reasons[key] = (reasons[key] || 0) + 1;
  rounds += s.round;
}
const pct = (x, n) => `${((100 * x) / Math.max(1, n)).toFixed(1)}%`;
console.log(`level=${LEVEL}  games=${N}  avg rounds=${(rounds / N).toFixed(1)}`);
console.log(`sharp player is GOOD (${tally.good.n}): good wins ${pct(tally.good.good, tally.good.n)}, traitor wins ${pct(tally.good.bad, tally.good.n)}, nobody ${pct(tally.good.none, tally.good.n)}`);
console.log(`sharp player is TRAITOR (${tally.bad.n}): traitor wins ${pct(tally.bad.bad, tally.bad.n)}, good wins ${pct(tally.bad.good, tally.bad.n)}, nobody ${pct(tally.bad.none, tally.bad.n)}`);
console.log(Object.entries(reasons).sort().map(([k, v]) => `${k} ${v}`).join('  '));
