import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, getView, tick, nextDeadline, waitingOn, isComplete } from '../shared/engine.js';
import { botDecide } from '../shared/bots.js';
import { BOARD, ALL_CARDS, TIMERS, CATS } from '../shared/rules.js';
import { QUESTIONS } from '../shared/content.js';

// Everyone keeps their starting hand, so round 1 begins.
const ready = (s) => { for (const p of s.players) applyAction(s, p.id, { type: 'mulligan', cards: [] }, 0); return s; };

const players = () => [1, 2, 3, 4].map((i) => ({ id: `p${i}`, name: `P${i}`, bot: true }));

function mulberry(seed) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cardCount(s) {
  let n = s.deck.length + s.discard.length;
  for (const p of s.players) {
    n += p.hand.length;
    for (const c of CATS) if (p.built[c]) n += 1;
  }
  if (s.turn && s.turn.support && s.turn.support.cards) n += s.turn.support.cards.length;
  return n;
}

// Play one full bot game. Meeting results are continued after a short pause, as a human would.
export function playGame(seed, { level = 'normal', withTimeouts = true } = {}) {
  const rand = mulberry(seed);
  let now = 1_000_000;
  const s = createGame({ players: players(), seed, now });
  let steps = 0;
  while (!s.winner) {
    assert.ok(++steps < 5000, 'game did not finish');
    assert.equal(cardCount(s), 32, 'card count changed');
    let acted = false;
    for (const id of waitingOn(s)) {
      const v = getView(s, id);
      const a = botDecide(v, { rand, level });
      if (!a) continue;
      const r = applyAction(s, id, a, now);
      assert.ok(r.ok, `bot action refused: ${JSON.stringify(a)} -> ${r.error} at step ${s.turn?.step ?? 'setup'}`);
      acted = true;
      break;
    }
    if (!acted) {
      const d = nextDeadline(s);
      assert.ok(d, 'stuck: nobody can act and no deadline');
      now = d.at;
      assert.ok(tick(s, now));
    } else now += 500;
  }
  return s;
}

test('board matches the physical layout', () => {
  assert.equal(BOARD.length, 44);
  const count = (k) => BOARD.filter((t) => t.kind === k).length;
  assert.equal(count('G'), 19);
  assert.equal(count('I'), 15);
  assert.equal(count('F'), 6);
  assert.equal(count('X'), 3);
  assert.equal(BOARD[0].kind, 'start');
  assert.deepEqual([11, 22, 33].map((i) => BOARD[i].kind), ['X', 'X', 'X']);
});

test('content is complete', () => {
  assert.equal(ALL_CARDS.length, 32);
  assert.equal(new Set(ALL_CARDS).size, 32);
  for (const deck of ['general', 'incident']) {
    assert.equal(QUESTIONS[deck].length, 30);
    for (const q of QUESTIONS[deck]) {
      assert.equal(q.options.length, 4);
      assert.ok(q.answer >= 0 && q.answer < 4);
      assert.ok(q.q.length > 10 && q.explain.length > 20);
    }
  }
});

test('setup deals secret roles, tasks and 4 cards each', () => {
  const s = ready(createGame({ players: players(), seed: 7, now: 0 }));
  assert.equal(s.players.filter((p) => p.identity === 'bad').length, 1);
  assert.deepEqual(s.players.map((p) => p.task).sort(), [1, 2, 3, 4]);
  for (const p of s.players) assert.equal(p.hand.length, 4);
  assert.equal(s.trust, 80);
});

test('views never leak hidden information', () => {
  const s = ready(createGame({ players: players(), seed: 11, now: 0 }));
  const v = getView(s, 'p1');
  const json = JSON.stringify(v);
  for (const p of s.players.slice(1)) {
    for (const c of p.hand) assert.ok(!v.me.hand.includes(c) || s.players[0].hand.includes(c));
    const pv = v.players.find((x) => x.id === p.id);
    assert.equal(pv.identity, null);
    assert.equal(pv.task, null);
  }
  assert.ok(!('deck' in v));
  assert.ok(!json.includes('"rng"'));
});

test('question answer hidden until answered', () => {
  for (let seed = 1; seed < 200; seed++) {
    const s = ready(createGame({ players: players(), seed, now: 0 }));
    const p = s.players[s.turn.seat];
    applyAction(s, p.id, { type: 'roll' }, 0);
    if (s.turn.step !== 'question') continue;
    const before = getView(s, p.id);
    assert.equal(before.turn.question.answer, undefined);
    const q = QUESTIONS[s.turn.question.deck][s.turn.question.idx];
    const trust = s.trust;
    applyAction(s, p.id, { type: 'answer', choice: q.answer }, 0);
    assert.equal(s.trust, trust + (s.turn.question.deck === 'general' ? 2 : 3));
    assert.equal(getView(s, p.id).turn.question.answer, q.answer);
    return;
  }
  assert.fail('no question tile reached');
});

test('implement rules: own projects only, replace other version', () => {
  const s = ready(createGame({ players: players(), seed: 3, now: 0 }));
  const p = s.players[s.turn.seat];
  s.turn.step = 'main';
  const mineG = `${p.task}SG`, mineB = `${p.task}SB`;
  const other = `${(p.task % 4) + 1}SG`;
  p.hand = [mineG, mineB, other];
  assert.equal(applyAction(s, p.id, { type: 'implement', card: other }, 0).error, 'notYourProject');
  assert.ok(applyAction(s, p.id, { type: 'implement', card: mineB }, 0).ok);
  assert.ok(applyAction(s, p.id, { type: 'implement', card: mineG }, 0).ok);
  assert.equal(p.built.S.card, mineG);
  assert.ok(s.discard.includes(mineB));
});

test('vote threshold is a majority of eligible voters', () => {
  const s = ready(createGame({ players: players(), seed: 5, now: 0 }));
  const bad = s.players.find((p) => p.identity === 'bad');
  const goods = s.players.filter((p) => p.identity === 'good');
  // first meeting: Good players wrongly vote out goods[0]
  assert.ok(applyAction(s, goods[1].id, { type: 'callMeeting' }, 0).ok);
  for (const p of s.players) applyAction(s, p.id, { type: 'ready' }, 0);
  assert.equal(s.meeting.phase, 'vote');
  applyAction(s, goods[1].id, { type: 'vote', target: goods[0].id }, 0);
  applyAction(s, goods[2].id, { type: 'vote', target: goods[0].id }, 0);
  applyAction(s, bad.id, { type: 'vote', target: goods[0].id }, 0);
  applyAction(s, goods[0].id, { type: 'vote', target: bad.id }, 0);
  assert.equal(s.meeting.result.target, goods[0].id);
  assert.equal(s.trust, 65);
  applyAction(s, goods[0].id, { type: 'continue' }, 0);
  assert.equal(goods[0].canVote, false);
  // second meeting: 3 voters remain, 2 votes are enough
  const caller = s.players[s.turn.seat];
  assert.ok(applyAction(s, caller.id, { type: 'callMeeting' }, 0).ok);
  for (const p of s.players) applyAction(s, p.id, { type: 'ready' }, 0);
  assert.equal(applyAction(s, goods[0].id, { type: 'vote', target: bad.id }, 0).error, 'cannotVote');
  applyAction(s, goods[1].id, { type: 'vote', target: bad.id }, 0);
  applyAction(s, goods[2].id, { type: 'vote', target: bad.id }, 0);
  applyAction(s, bad.id, { type: 'vote', target: goods[1].id }, 0);
  assert.equal(s.meeting.result.target, bad.id);
  assert.equal(s.meeting.result.need, 2);
  applyAction(s, goods[1].id, { type: 'continue' }, 0);
  assert.equal(bad.out, true);
  assert.equal(bad.hand.length, 0);
  assert.equal(s.winner, null); // Good still has to finish construction
});

test('two failed meetings hand the Traitor the win', () => {
  const s = ready(createGame({ players: players(), seed: 9, now: 0 }));
  for (let k = 0; k < 2; k++) {
    const caller = s.players[s.turn.seat];
    assert.ok(applyAction(s, caller.id, { type: 'callMeeting' }, 0).ok);
    for (const p of s.players) applyAction(s, p.id, { type: 'ready' }, 0);
    for (const p of s.players) applyAction(s, p.id, { type: 'vote', target: null }, 0);
    applyAction(s, caller.id, { type: 'continue' }, 0);
  }
  assert.deepEqual(s.winner, { side: 'bad', reason: 'meetings' });
});

test('1000 bot games finish cleanly with sane outcomes', () => {
  const tally = {};
  let rounds = 0;
  const N = 1000;
  for (let seed = 1; seed <= N; seed++) {
    const s = playGame(seed);
    const key = `${s.winner.side}:${s.winner.reason}`;
    tally[key] = (tally[key] || 0) + 1;
    rounds += s.round;
    if (s.winner.side === 'good') {
      assert.ok(s.players.every((p) => p.identity === 'bad' || isComplete(p)));
      assert.ok(s.trust >= 65);
    }
  }
  const side = (x) => Object.entries(tally).filter(([k]) => k.startsWith(x)).reduce((a, [, v]) => a + v, 0) / N;
  console.log('outcomes', tally, 'good', side('good'), 'bad', side('bad'), 'none', side('none'), 'avg rounds', rounds / N);
  assert.ok(side('good') > 0.15 && side('bad') > 0.15, 'one side never wins');
});

test('timeouts keep an idle game moving', () => {
  let now = 0;
  const s = createGame({ players: players(), seed: 21, now, timers: TIMERS });
  for (let i = 0; i < 3000 && !s.winner; i++) {
    const d = nextDeadline(s);
    if (!d) break;
    now = d.at;
    tick(s, now);
    if (s.meeting && s.meeting.phase === 'result') { now += TIMERS.result; tick(s, now); }
  }
  assert.ok(s.winner, 'idle game should end (trust collapse or round limit)');
});

test('opening swap: any cards go under the deck, same number drawn, once each', () => {
  const s = createGame({ players: players(), seed: 31, now: 0 });
  assert.equal(s.turn, null);
  assert.deepEqual(waitingOn(s).length, 4);
  const p = s.players[0];
  const give = p.hand.slice(0, 3);
  const top = s.deck.slice(-3).reverse();
  assert.ok(applyAction(s, p.id, { type: 'mulligan', cards: give }, 0).ok);
  assert.equal(p.hand.length, 4);
  assert.deepEqual(p.hand.slice(1), top);
  assert.deepEqual(s.deck.slice(0, 3), give);
  assert.equal(applyAction(s, p.id, { type: 'mulligan', cards: [] }, 0).ok, false, 'only once');
  assert.equal(applyAction(s, s.players[1].id, { type: 'mulligan', cards: ['9ZZ'] }, 0).ok, false, 'must own the cards');
  assert.equal(applyAction(s, s.players[1].id, { type: 'roll' }, 0).ok, false, 'no turns before everyone chose');
  for (const q of s.players.slice(1)) applyAction(s, q.id, { type: 'mulligan', cards: [] }, 0);
  assert.equal(s.turn.step, 'roll');
  assert.equal(cardCount(s), 32);
});
