// ACT 304 game engine — the single source of truth for the rules.
// Runs unchanged on the server (online play) and in the browser (single-player vs AI).
//
//   const s = createGame({ players, seed, now });
//   const res = applyAction(s, playerId, action, now);   // mutates s; res = { ok } | { ok:false, error }
//   const v = getView(s, playerId);                      // what that player may see
//   const t = nextDeadline(s);                           // { at } — call tick(s, now) once it passes
//
import { RULES, TIMERS, CATS, BOARD, ALL_CARDS, cardId, parseCard, projectKey } from './rules.js';
import { QUESTIONS } from './content.js';
import { nextRandom, randInt, shuffle } from './rng.js';

const deepCopy = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- setup

export function createGame({ players, seed = Date.now(), now = Date.now(), timers = TIMERS }) {
  if (players.length !== 4) throw new Error('ACT 304 needs exactly 4 players');
  const s = {
    v: 1,
    gid: (seed >>> 0).toString(36) + now.toString(36),
    rng: seed >>> 0,
    timers,
    trust: RULES.trustStart,
    lowStreak: 0,
    round: 1,
    meetingsUsed: 0,
    calledBy: [],      // who has used their emergency call
    winner: null,
    players: players.map((p) => ({
      id: p.id, name: String(p.name).slice(0, 20), bot: !!p.bot,
      identity: 'good', task: 0, hand: [], built: { S: null, R: null, E: null, C: null },
      pos: 0, canVote: true, out: false, revealedGood: false,
      seen: [],          // private visit results: { round, target, cat, card }
      locked: [],        // cards received by trade during your own turn (implement next turn)
    })),
    deck: [],
    discard: [],
    market: [],
    qdecks: {},
    turn: null,
    meeting: null,
    log: [],
    seq: 0,            // bumps on every change; clients use it to drop stale views
  };
  const traitor = randInt(s, 4);
  s.players[traitor].identity = 'bad';
  const tasks = shuffle(s, [1, 2, 3, 4]);
  s.players.forEach((p, i) => (p.task = tasks[i]));
  s.deck = shuffle(s, [...ALL_CARDS]);
  for (const p of s.players) for (let k = 0; k < RULES.startHand; k++) p.hand.push(s.deck.pop());
  if (RULES.startOwn) { // make sure each director starts with some cards for their own task
    for (const p of s.players) {
      while (p.hand.filter((c) => parseCard(c).task === p.task).length < RULES.startOwn) {
        const i = s.deck.findIndex((c) => parseCard(c).task === p.task);
        const j = p.hand.findIndex((c) => parseCard(c).task !== p.task);
        if (i < 0 || j < 0) break;
        [s.deck[i], p.hand[j]] = [p.hand[j], s.deck[i]];
      }
    }
  }
  if (RULES.market) for (let k = 0; k < RULES.market; k++) s.market.push(s.deck.pop());
  s.qdecks = {
    general: shuffle(s, QUESTIONS.general.map((_, i) => i)),
    incident: shuffle(s, QUESTIONS.incident.map((_, i) => i)),
  };
  s.firstSeat = randInt(s, 4);
  log(s, 'start', { first: s.players[s.firstSeat].id });
  if (RULES.mulligan) { // everyone may swap starting cards once, at the same time
    s.turn = null;
    s.setup = { done: [], deadline: timer(s, 'mulligan', now) };
  } else startTurn(s, s.firstSeat, now);
  return s;
}

// ---------------------------------------------------------------- helpers

function log(s, k, p = {}, to = null) {
  s.log.push({ n: s.log.length, r: s.round, k, p, ...(to ? { to } : {}) });
}
const P = (s, id) => s.players.find((p) => p.id === id);
const cur = (s) => s.players[s.turn.seat];
const traitorOf = (s) => s.players.find((p) => p.identity === 'bad');
const active = (s) => s.players.filter((p) => !p.out);
const voters = (s) => s.players.filter((p) => !p.out && p.canVote);
// A step missing from custom timers falls back to the default.
const timer = (s, step, now) => {
  const ms = step in s.timers ? s.timers[step] : TIMERS[step];
  return ms == null ? null : now + ms;
};

function changeTrust(s, delta, reason) {
  const before = s.trust;
  s.trust = Math.max(0, Math.min(100, s.trust + delta));
  log(s, 'trust', { delta, from: before, to: s.trust, reason });
}

function draw(s) {
  if (!s.deck.length) {
    if (!s.discard.length) return null;
    s.deck = shuffle(s, s.discard);
    s.discard = [];
    log(s, 'reshuffle');
  }
  return s.deck.pop();
}

export function isComplete(p) {
  if (CATS.some((c) => !p.built[c])) return false;
  if (p.identity === 'bad') return CATS.every((c) => !parseCard(p.built[c].card).good);
  return true;
}

// Can player p implement card id right now?
export function canImplement(p, id) {
  const c = parseCard(id);
  if (c.task !== p.task) return false;
  const slot = p.built[c.cat];
  if (!slot) return true;
  return slot.card !== id; // the other version replaces the current card
}

// ---------------------------------------------------------------- turn flow

function startTurn(s, seat, now) {
  s.turn = { seat, step: 'roll', deadline: timer(s, 'roll', now), actionUsed: false, tradeTried: false, roll: null, builds: 0 };
  cur(s).locked = [];
  log(s, 'turn', { player: cur(s).id });
}

function nextSeat(s, from) {
  for (let k = 1; k <= 4; k++) {
    const seat = (from + k) % 4;
    if (!s.players[seat].out) return seat;
  }
  return from;
}

// Order of play starts at firstSeat; a round ends when play passes the last active seat before firstSeat.
function isRoundEnd(s, fromSeat, toSeat) {
  const order = (seat) => (seat - s.firstSeat + 4) % 4;
  return order(toSeat) <= order(fromSeat);
}

function endTurn(s, now) {
  const p = cur(s);
  p.locked = [];
  const from = s.turn.seat;
  const to = nextSeat(s, from);
  if (isRoundEnd(s, from, to)) {
    if (endRound(s, now)) return; // game ended or final verdict began
  }
  if (!s.winner) startTurn(s, to, now);
}

// Returns true when the round end stopped normal play (game over or final verdict).
function endRound(s, now) {
  if (s.trust < RULES.trustFloor) {
    s.lowStreak++;
    log(s, 'trustWarn', { streak: s.lowStreak });
    if (s.lowStreak >= RULES.lowRoundsToLose) return finish(s, fails(), 'trust');
  } else s.lowStreak = 0;
  log(s, 'roundEnd', { round: s.round });
  if (s.lastRound && !traitorOf(s).out) {
    openMeeting(s, null, now, true);
    return true;
  }
  if (s.round >= RULES.maxRounds) {
    if (!traitorOf(s).out && (!RULES.failIsTraitorWin || goodDone(s))) {
      openMeeting(s, null, now, true);
      return true;
    }
    return finish(s, fails(), 'unfinished');
  }
  s.round++;
  return false;
}

const fails = () => (RULES.failIsTraitorWin ? 'bad' : 'none');
const goodDone = (s) => s.players.every((p) => p.identity === 'bad' || isComplete(p));

function finish(s, side, reason) {
  s.winner = { side, reason };
  s.turn = s.turn ? { ...s.turn, step: 'over', deadline: null } : null;
  if (s.meeting && s.meeting.phase !== 'result') s.meeting = null;
  log(s, 'gameOver', { side, reason });
  return true;
}

// Good can still vote the Traitor out only while the Good voters alone make a majority.
function goodCanStillVote(s) {
  const n = voters(s).length;
  return n - 1 >= Math.floor(n / 2) + 1;
}

function checkWin(s, now = 0) {
  if (s.winner) return true;
  if (s.meeting && s.meeting.final) return true;
  const t = traitorOf(s);
  if (!t.out && isComplete(t) && s.trust >= RULES.trustFloor) return finish(s, 'bad', 'built');
  if (t.out && goodDone(s) && s.trust >= RULES.trustFloor) return finish(s, 'good', 'all');
  if (!t.out && !goodCanStillVote(s)) return finish(s, 'bad', 'novoters');
  if (!t.out && RULES.earlyVerdict && !s.lastRound && goodDone(s)) {
    s.lastRound = true; // every Good hospital stands: finish this round, then the final verdict
    log(s, 'lastRound', { round: s.round });
  }
  return false;
}

function resolveTile(s, now) {
  const p = cur(s);
  const tile = BOARD[p.pos];
  if (tile.kind === 'G' || tile.kind === 'I') {
    const deck = tile.kind === 'G' ? 'general' : 'incident';
    const idx = s.qdecks[deck].shift();
    s.qdecks[deck].push(idx); // used cards go to the bottom
    s.turn.question = { deck, idx, picked: null, correct: null };
    s.turn.step = 'question';
    s.turn.deadline = timer(s, 'question', now);
    return;
  }
  if (tile.kind === 'X') {
    const pool = [];
    for (const o of active(s)) for (const c of CATS) if (o.built[c] && !o.built[c].revealed) pool.push([o, c]);
    if (pool.length) {
      const [o, c] = pool[randInt(s, pool.length)];
      o.built[c].revealed = true;
      const card = o.built[c].card;
      const good = parseCard(card).good;
      log(s, 'inspect', { by: p.id, owner: o.id, cat: c, card });
      changeTrust(s, good ? RULES.inspection.good : RULES.inspection.bad, 'inspection');
      s.turn.inspection = { owner: o.id, cat: c, card };
    } else {
      log(s, 'inspectNone', { by: p.id });
      s.turn.inspection = { none: true };
    }
    if (checkWin(s, now)) return;
    return toDraw(s, now);
  }
  if (tile.kind === 'F') {
    const a = draw(s), b = draw(s);
    const cards = [a, b].filter(Boolean);
    log(s, 'support', { by: p.id, fact: tile.fact });
    if (cards.length === 2) {
      s.turn.support = { cards, fact: tile.fact };
      s.turn.step = 'support';
      s.turn.deadline = timer(s, 'support', now);
      return;
    }
    if (cards.length === 1) p.hand.push(cards[0]);
    return toDraw(s, now);
  }
  return toDraw(s, now);
}

function refillMarket(s) {
  while (RULES.market && s.market.length < RULES.market) {
    const c = draw(s);
    if (!c) break;
    s.market.push(c);
  }
}

function toDraw(s, now) {
  if (RULES.market && s.market.length) {
    s.turn.step = 'draw';
    s.turn.deadline = timer(s, 'draw', now);
    return;
  }
  drawFromDeck(s, now);
}

function drawFromDeck(s, now) {
  const c = draw(s);
  if (c) cur(s).hand.push(c);
  log(s, 'draw', { player: cur(s).id });
  s.turn.step = 'main';
  s.turn.deadline = timer(s, 'main', now);
}

function finishMain(s, now) {
  const p = cur(s);
  if (p.hand.length > RULES.handLimit) {
    s.turn.step = 'discard';
    s.turn.deadline = timer(s, 'discard', now);
    return;
  }
  endTurn(s, now);
}

// ---------------------------------------------------------------- meetings

function openMeeting(s, by, now, final = false) {
  s.meeting = { by, final, phase: 'discuss', ready: [], votes: {}, deadline: timer(s, 'discuss', now), result: null };
  log(s, final ? 'finalVerdict' : 'meeting', { by });
}

function startVote(s, now) {
  s.meeting.phase = 'vote';
  s.meeting.deadline = timer(s, 'vote', now);
}

function resolveVote(s, now) {
  const m = s.meeting;
  const eligible = voters(s);
  const counts = {};
  for (const v of eligible) {
    const t = m.votes[v.id];
    if (t) counts[t] = (counts[t] || 0) + 1;
  }
  const need = Math.floor(eligible.length / 2) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const target = top && top[1] >= need ? P(s, top[0]) : null;
  m.result = { counts, need, target: target ? target.id : null, traitor: target ? target.identity === 'bad' : null, votes: { ...m.votes } };
  m.phase = 'result';
  m.deadline = timer(s, 'result', now);
  if (!m.final) s.meetingsUsed++;
  log(s, 'voteResult', { ...m.result });
  if (target) {
    if (target.identity === 'bad') {
      target.out = true;
      s.discard.push(...target.hand);
      target.hand = [];
      for (const c of CATS) if (target.built[c]) { s.discard.push(target.built[c].card); target.built[c] = null; }
      changeTrust(s, RULES.voteTraitor, 'voteTraitor');
    } else {
      target.canVote = false;
      target.revealedGood = true;
      changeTrust(s, RULES.voteGood, 'voteGood');
    }
  }
}

function closeMeeting(s, now) {
  const m = s.meeting;
  s.meeting = null;
  const t = traitorOf(s);
  if (m.final) {
    if (t.out && goodDone(s) && s.trust >= RULES.trustFloor) return finish(s, 'good', 'final');
    if (t.out) return finish(s, fails(), 'unfinished');
    return finish(s, 'bad', 'final');
  }
  if (checkWin(s, now)) return;
  if (RULES.meetingsEndGame && !t.out && s.meetingsUsed >= RULES.maxMeetings) return finish(s, 'bad', 'meetings');
  // Resume play. If the player whose turn it was got voted out, move on.
  if (cur(s).out) {
    const from = s.turn.seat;
    const to = nextSeat(s, from);
    if (isRoundEnd(s, from, to) && endRound(s, now)) return;
    if (!s.winner) startTurn(s, to, now);
  } else {
    s.turn.deadline = timer(s, s.turn.step, now);
  }
}

// ---------------------------------------------------------------- actions

const fail = (error) => ({ ok: false, error });

export function applyAction(s, playerId, a, now = Date.now()) {
  const res = act(s, playerId, a || {}, now);
  if (res.ok) s.seq++;
  return res;
}

function act(s, pid, a, now) {
  if (!s.market) s.market = []; // games saved before the open market existed
  const p = P(s, pid);
  if (!p) return fail('notPlayer');
  if (s.winner) return fail('gameOver');

  // Public statement about a visit ("I saw P2's licence — it was Bad"). Free, any time, may be a lie.
  if (a.type === 'claim') {
    if (p.out) return fail('out');
    const o = P(s, a.target);
    if (!o || o.id === pid || !CATS.includes(a.cat) || typeof a.good !== 'boolean') return fail('bad');
    const last = s.log.filter((e) => e.k === 'claim' && e.p.player === pid).length;
    if (last >= 3 * s.round) return fail('tooManyClaims');
    log(s, 'claim', { player: pid, target: o.id, cat: a.cat, good: a.good });
    return { ok: true };
  }

  // ---- opening swap: choose any cards from the starting hand to put under the deck, draw as many
  if (s.setup) {
    if (a.type !== 'mulligan' || s.setup.done.includes(pid)) return fail('bad');
    const cards = Array.isArray(a.cards) ? [...new Set(a.cards)] : [];
    if (cards.some((c) => !p.hand.includes(c))) return fail('bad');
    const fresh = [];
    for (let k = 0; k < cards.length; k++) { const c = s.deck.pop(); if (c) fresh.push(c); }
    p.hand = [...p.hand.filter((c) => !cards.includes(c)), ...fresh];
    s.deck.unshift(...cards.slice(0, fresh.length));
    p.hand.push(...cards.slice(fresh.length)); // deck ran short: keep the rest
    log(s, 'mulligan', { player: pid, n: fresh.length });
    s.setup.done.push(pid);
    if (s.players.every((x) => s.setup.done.includes(x.id))) endSetup(s, now);
    return { ok: true };
  }

  // ---- meeting phase actions
  if (s.meeting) {
    const m = s.meeting;
    if (a.type === 'ready' && m.phase === 'discuss') {
      if (p.out || m.ready.includes(pid)) return fail('bad');
      m.ready.push(pid);
      if (active(s).every((x) => m.ready.includes(x.id))) startVote(s, now);
      return { ok: true };
    }
    if (a.type === 'vote' && m.phase === 'vote') {
      if (p.out || !p.canVote) return fail('cannotVote');
      if (pid in m.votes) return fail('alreadyVoted');
      if (a.target != null) {
        const t = P(s, a.target);
        if (!t || t.out || t.id === pid) return fail('badTarget');
      }
      m.votes[pid] = a.target ?? null;
      if (voters(s).every((v) => v.id in m.votes)) resolveVote(s, now);
      return { ok: true };
    }
    if (a.type === 'continue' && m.phase === 'result') {
      closeMeeting(s, now);
      return { ok: true };
    }
    return fail('meetingInProgress');
  }

  const t = s.turn;

  if (a.type === 'callMeeting') {
    if (p.out) return fail('out');
    if (t.step !== 'roll') return fail('notNow');
    if (s.meetingsUsed >= RULES.maxMeetings) return fail('noMeetingsLeft');
    if (!s.calledBy) s.calledBy = [];
    if (s.calledBy.filter((x) => x === pid).length >= RULES.meetingsPerPlayer) return fail('alreadyCalled');
    if (traitorOf(s).out) return fail('notNow');
    s.calledBy.push(pid);
    openMeeting(s, pid, now);
    return { ok: true };
  }

  // ---- trade response (by the trade target)
  if (t.step === 'trade') {
    const tr = t.trade;
    if (pid !== tr.to) return fail('notYourTurn');
    if (a.type !== 'tradeRespond') return fail('bad');
    const proposer = cur(s);
    if (!a.accept) {
      log(s, 'tradeDeclined', { from: proposer.id, to: pid });
      t.trade = null;
      t.step = 'main';
      t.deadline = timer(s, 'main', now);
      return { ok: true };
    }
    if (!p.hand.includes(a.give)) return fail('notInHand');
    proposer.hand.splice(proposer.hand.indexOf(tr.give), 1);
    p.hand.splice(p.hand.indexOf(a.give), 1);
    proposer.hand.push(a.give);
    p.hand.push(tr.give);
    proposer.locked.push(a.give);
    t.actionUsed = true;
    log(s, 'traded', { from: proposer.id, to: pid });
    log(s, 'tradeGot', { from: pid, card: a.give }, proposer.id);
    log(s, 'tradeGot', { from: proposer.id, card: tr.give }, pid);
    t.trade = null;
    t.step = 'main';
    t.deadline = timer(s, 'main', now);
    return { ok: true };
  }

  if (cur(s).id !== pid) return fail('notYourTurn');

  switch (t.step) {
    case 'roll': {
      if (a.type !== 'roll') return fail('bad');
      const roll = 1 + randInt(s, 6);
      t.roll = roll;
      p.pos = (p.pos + roll) % BOARD.length;
      log(s, 'roll', { player: pid, roll, pos: p.pos, tile: BOARD[p.pos].kind });
      resolveTile(s, now);
      return { ok: true };
    }
    case 'question': {
      if (a.type !== 'answer') return fail('bad');
      const q = t.question;
      const pick = Number.isInteger(a.choice) && a.choice >= 0 && a.choice < 4 ? a.choice : -1;
      q.picked = pick;
      q.correct = pick === QUESTIONS[q.deck][q.idx].answer;
      const val = q.deck === 'general' ? RULES.general : RULES.incident;
      log(s, 'answer', { player: pid, deck: q.deck, idx: q.idx, picked: pick, correct: q.correct });
      changeTrust(s, q.correct ? val.right : val.wrong, 'question');
      t.step = 'qresult';
      t.deadline = timer(s, 'qresult', now);
      return { ok: true };
    }
    case 'qresult': {
      if (a.type !== 'continue') return fail('bad');
      if (checkWin(s, now)) return { ok: true };
      if (t.question.correct && RULES.correctPick) { // a right answer earns a choice of two cards
        const c1 = draw(s), c2 = draw(s);
        const cards = [c1, c2].filter(Boolean);
        if (cards.length === 2) {
          t.support = { cards, fact: null };
          t.step = 'support';
          t.deadline = timer(s, 'support', now);
          return { ok: true };
        }
        if (cards.length === 1) p.hand.push(cards[0]);
      }
      toDraw(s, now);
      return { ok: true };
    }
    case 'support': {
      if (a.type !== 'keep') return fail('bad');
      const [c1, c2] = t.support.cards;
      if (a.card !== c1 && a.card !== c2) return fail('bad');
      p.hand.push(a.card);
      s.deck.unshift(a.card === c1 ? c2 : c1); // bottom of the deck
      t.support = null;
      toDraw(s, now);
      return { ok: true };
    }
    case 'draw': { // take a face-up card (everyone sees which) or the top of the deck
      if (a.type !== 'take') return fail('bad');
      if (a.card == null) { drawFromDeck(s, now); return { ok: true }; }
      const i = s.market.indexOf(a.card);
      if (i < 0) return fail('bad');
      s.market.splice(i, 1);
      p.hand.push(a.card);
      log(s, 'take', { player: pid, card: a.card });
      refillMarket(s);
      t.step = 'main';
      t.deadline = timer(s, 'main', now);
      return { ok: true };
    }
    case 'main': {
      if (a.type === 'implement') {
        if (!p.hand.includes(a.card)) return fail('notInHand');
        if (p.locked.includes(a.card)) return fail('lockedCard');
        if (!canImplement(p, a.card)) return fail('notYourProject');
        if (t.builds >= RULES.buildsPerTurn) return fail('noPermits');
        const c = parseCard(a.card);
        const old = p.built[c.cat];
        if (old) s.discard.push(old.card);
        p.hand.splice(p.hand.indexOf(a.card), 1);
        p.built[c.cat] = { card: a.card, revealed: false };
        t.builds++;
        log(s, old ? 'replaced' : 'implemented', { player: pid, cat: c.cat });
        checkWin(s, now);
        return { ok: true };
      }
      if (a.type === 'visit') {
        if (t.actionUsed) return fail('actionUsed');
        const o = P(s, a.target);
        if (!o || o.out || o.id === pid) return fail('badTarget');
        const slot = o.built[a.cat];
        if (!slot || slot.revealed) return fail('nothingToSee');
        t.actionUsed = true;
        p.seen.push({ round: s.round, target: o.id, cat: a.cat, card: slot.card });
        log(s, 'visit', { player: pid, target: o.id, cat: a.cat });
        log(s, 'visitSaw', { target: o.id, cat: a.cat, card: slot.card }, pid);
        return { ok: true };
      }
      if (a.type === 'trade') {
        if (t.actionUsed || t.tradeTried) return fail('actionUsed');
        const o = P(s, a.to);
        if (!o || o.out || o.id === pid) return fail('badTarget');
        if (!p.hand.includes(a.give)) return fail('notInHand');
        if (!o.hand.length) return fail('emptyHand');
        const request = typeof a.request === 'string' && /^[1-4][SREC]$/.test(a.request) ? a.request : null;
        t.tradeTried = true;
        t.trade = { to: o.id, give: a.give, request };
        t.step = 'trade';
        t.deadline = timer(s, 'trade', now);
        log(s, 'tradeOffer', { from: pid, to: o.id, request });
        return { ok: true };
      }
      if (a.type === 'endTurn') {
        finishMain(s, now);
        return { ok: true };
      }
      return fail('bad');
    }
    case 'discard': {
      if (a.type !== 'discard') return fail('bad');
      const cards = Array.isArray(a.cards) ? a.cards : [];
      const needed = p.hand.length - RULES.handLimit;
      if (cards.length !== needed) return fail('discardCount');
      const hand = [...p.hand];
      for (const c of cards) {
        const i = hand.indexOf(c);
        if (i < 0) return fail('notInHand');
        hand.splice(i, 1);
      }
      p.hand = hand;
      s.discard.push(...cards);
      log(s, 'discarded', { player: pid, n: cards.length });
      endTurn(s, now);
      return { ok: true };
    }
  }
  return fail('bad');
}

// ---------------------------------------------------------------- timers

function endSetup(s, now) {
  s.setup = null;
  startTurn(s, s.firstSeat, now);
}

export function nextDeadline(s) {
  if (s.winner) return null;
  if (s.setup) return s.setup.deadline ? { at: s.setup.deadline } : null;
  const d = s.meeting ? s.meeting.deadline : s.turn && s.turn.deadline;
  return d ? { at: d } : null;
}

// Apply the default choice for whatever step has timed out.
export function tick(s, now = Date.now()) {
  const d = nextDeadline(s);
  if (!d || now < d.at) return false;
  if (s.setup) { // time is up: whoever has not chosen keeps their hand
    for (const p of s.players) if (!s.setup.done.includes(p.id)) log(s, 'mulligan', { player: p.id, n: 0 });
    endSetup(s, now);
    s.seq++;
    return true;
  }
  if (s.meeting) {
    const m = s.meeting;
    if (m.phase === 'discuss') startVote(s, now);
    else if (m.phase === 'vote') resolveVote(s, now);
    else closeMeeting(s, now);
    s.seq++;
    return true;
  }
  const t = s.turn, p = cur(s);
  const auto = {
    roll: () => act(s, p.id, { type: 'roll' }, now),
    question: () => act(s, p.id, { type: 'answer', choice: -1 }, now),
    qresult: () => act(s, p.id, { type: 'continue' }, now),
    support: () => act(s, p.id, { type: 'keep', card: t.support.cards[0] }, now),
    draw: () => act(s, p.id, { type: 'take', card: null }, now),
    main: () => act(s, p.id, { type: 'endTurn' }, now),
    trade: () => act(s, t.trade.to, { type: 'tradeRespond', accept: false }, now),
    discard: () => act(s, p.id, { type: 'discard', cards: p.hand.slice(RULES.handLimit) }, now),
  }[t.step];
  if (!auto) return false;
  auto();
  s.seq++;
  return true;
}

// Who is the game waiting on? (used for bots and "waiting for…" UI)
export function waitingOn(s) {
  if (s.winner) return [];
  if (s.setup) return s.players.filter((p) => !s.setup.done.includes(p.id)).map((p) => p.id);
  if (s.meeting) {
    const m = s.meeting;
    if (m.phase === 'discuss') return active(s).filter((p) => !m.ready.includes(p.id)).map((p) => p.id);
    if (m.phase === 'vote') return voters(s).filter((p) => !(p.id in m.votes)).map((p) => p.id);
    return active(s).map((p) => p.id); // anyone may continue
  }
  if (s.turn.step === 'trade') return [s.turn.trade.to];
  return [cur(s).id];
}

// ---------------------------------------------------------------- views

// Everything a player may know. Never includes other players' hands, identities, tasks,
// face-down construction cards, the deck order, or a question's answer before it is given.
export function getView(s, pid) {
  const me = P(s, pid);
  const over = !!s.winner;
  const players = s.players.map((p) => {
    const mine = p.id === pid;
    const showAll = mine || over;
    return {
      id: p.id, name: p.name, bot: p.bot, pos: p.pos, out: p.out, canVote: p.canVote,
      handCount: p.hand.length,
      identity: showAll || p.out || p.revealedGood ? p.identity : null,
      task: showAll ? p.task : null,
      built: Object.fromEntries(CATS.map((c) => {
        const slot = p.built[c];
        if (!slot) return [c, null];
        return [c, showAll || slot.revealed ? { card: slot.card, revealed: slot.revealed } : { card: null, revealed: false }];
      })),
      complete: showAll ? isComplete(p) : null,
    };
  });
  const t = s.turn && deepCopy(s.turn);
  if (t) {
    if (t.question && t.step === 'question') t.question.answer = undefined;
    if (t.question && t.step !== 'question') t.question.answer = QUESTIONS[t.question.deck][t.question.idx].answer;
    if (t.support && s.players[t.seat].id !== pid) t.support = { hidden: true, fact: t.support.fact };
    if (t.trade && s.players[t.seat].id !== pid) delete t.trade.give;
  }
  let meeting = null;
  if (s.meeting) {
    const m = s.meeting;
    meeting = {
      by: m.by, final: m.final, phase: m.phase, ready: m.ready, deadline: m.deadline,
      voted: Object.keys(m.votes), myVote: me && pid in m.votes ? m.votes[pid] : undefined,
      result: m.result,
    };
  }
  return {
    gid: s.gid, seq: s.seq, round: s.round, trust: s.trust, lowStreak: s.lowStreak, meetingsUsed: s.meetingsUsed, calledBy: [...(s.calledBy || [])],
    market: [...s.market], deckCount: s.deck.length, discardCount: s.discard.length, firstSeat: s.firstSeat,
    winner: s.winner, lastRound: !!s.lastRound, players, turn: t, meeting, setup: s.setup ? { done: [...s.setup.done], deadline: s.setup.deadline } : null, waitingOn: waitingOn(s),
    me: me && {
      id: me.id, identity: me.identity, task: me.task, hand: [...me.hand], locked: [...me.locked],
      seen: deepCopy(me.seen), canVote: me.canVote, out: me.out,
    },
    log: s.log.filter((e) => !e.to || e.to === pid).slice(-150),
  };
}

export { BOARD, RULES, CATS, cardId, parseCard, projectKey };
