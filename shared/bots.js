// ACT 304 computer players. A bot decides from its own player view only (getView), like a human:
// its hand, identity and task, public information, and what it saw on its own visits.
import { CATS, parseCard, RULES } from './rules.js';
import { QUESTIONS } from './content.js';

// lie: how often the Traitor turns a GOOD it saw into a BAD claim (smart levels never lie to
//      the face of a player who can check it, and only frame when it helps).
// hold: until this round the Traitor keeps Bad cards in hand and shows Good "cover" cards (0 = never).
// noise: honest directors also build Bad versions early when no Good one is at hand.
export const BOT_LEVELS = {
  easy: { accGeneral: 0.6, accIncident: 0.55, callAt: 3, lie: 0.5, smartLies: false, hold: 0, noise: 0 },
  normal: { accGeneral: 0.72, accIncident: 0.68, callAt: 3, lie: 0.2, smartLies: true, hold: 2, noise: 0 },
  hard: { accGeneral: 0.85, accIncident: 0.8, callAt: 3, lie: 0.3, smartLies: true, hold: 3, noise: 0.05 },
};

// May this player call a meeting now? (meetings left, own emergency call unused, Traitor still hidden)
export const canCallMeeting = (view) => view.meetingsUsed < RULES.maxMeetings && !view.players.some((p) => p.out) &&
  (view.calledBy || []).filter((x) => x === view.me.id).length < (RULES.meetingsPerPlayer ?? 99);

const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];

// How much a card is worth to this bot (higher = keep).
function value(me, built, id) {
  const c = parseCard(id);
  if (c.task !== me.task) return 0;
  const slot = built[c.cat];
  if (me.identity === 'bad') {
    if (!c.good) return slot && !parseCard(slot.card).good ? 0.5 : 3;
    return slot ? 0.2 : 1; // a Good card of its own project can serve as cover
  }
  if (c.good) return slot && parseCard(slot.card).good ? 0.5 : 3;
  return slot ? 0.2 : 1.5;
}

// Suspicion of each other player, from public reveals, this bot's own visits,
// and other players' public claims (weighed, and checked against what the bot knows).
export function suspicion(view) {
  const me = view.me;
  const mine = view.players.find((p) => p.id === me.id);
  const score = {};
  for (const p of view.players) {
    if (p.id === me.id || p.out) continue;
    let s = 0;
    if (p.identity === 'good') s -= 99; // revealed Good after a wrong vote
    for (const c of CATS) {
      const slot = p.built[c];
      if (slot && slot.revealed) s += parseCard(slot.card).good ? -0.5 : 2;
    }
    for (const seen of me.seen) {
      if (seen.target !== p.id) continue;
      const slot = p.built[seen.cat];
      if (slot && slot.revealed) continue; // already counted publicly
      s += parseCard(seen.card).good ? -0.5 : 1.5;
    }
    score[p.id] = s;
  }
  // Answers are public: an honest director misses about a third; far more than that is a warning sign.
  const asked = {}, missed = {};
  for (const e of view.log) {
    if (e.k !== 'answer' || !(e.p.player in score)) continue;
    asked[e.p.player] = (asked[e.p.player] || 0) + 1;
    if (!e.p.correct) missed[e.p.player] = (missed[e.p.player] || 0) + 1;
  }
  for (const id of Object.keys(asked)) if (asked[id] >= 3) score[id] += Math.max(0, (missed[id] || 0) - 0.4 * asked[id]) * 0.6;
  // Grabbing a Bad card from the open market is a public tell (honest directors prefer Good ones).
  for (const e of view.log) {
    if (e.k === 'take' && e.p.player in score && !parseCard(e.p.card).good) score[e.p.player] += e.r <= 5 ? 0.7 : 0.3;
  }
  for (const e of view.log) {
    if (e.k !== 'claim') continue;
    const { player: by, target, cat, good } = e.p;
    if (by === me.id || !(by in score)) continue;
    // What do I know for sure about that slot?
    let truth;
    if (target === me.id) truth = mine.built[cat] ? parseCard(mine.built[cat].card).good : undefined;
    const pub = view.players.find((x) => x.id === target)?.built[cat];
    if (pub && pub.revealed) truth = parseCard(pub.card).good;
    const saw = [...me.seen].reverse().find((x) => x.target === target && x.cat === cat);
    if (truth === undefined && saw) truth = parseCard(saw.card).good;
    if (truth !== undefined) {
      if (truth !== good) score[by] += 2.5; // caught lying
      else score[by] -= 0.3;
      continue;
    }
    if (target in score) score[target] += good ? -0.3 : 0.9;
  }
  return score;
}

// Should the Traitor reveal its Bad cards now? Smart Traitors wait behind Good covers and
// switch late or all at once (finishing four Bad cards ends the game in their favour).
function traitorBuildsBad(view, me, mine, L) {
  if (!L.hold) return true;
  const badBuilt = CATS.filter((c) => mine.built[c] && !parseCard(mine.built[c].card).good).length;
  const badInHand = new Set(me.hand.filter((id) => { const c = parseCard(id); return c.task === me.task && !c.good && !(mine.built[c.cat] && !parseCard(mine.built[c.cat].card).good); }).map((id) => parseCard(id).cat)).size;
  const permits = RULES.buildsPerTurn - ((view.turn && view.turn.builds) || 0);
  if (badBuilt + badInHand >= 4 && 4 - badBuilt <= permits) return view.trust >= RULES.trustFloor; // finish this turn
  if (badBuilt + badInHand >= 4) return true; // race: the permits limit means it takes more than one turn
  const handFull = me.hand.length >= RULES.handLimit - 1;
  return view.round >= L.hold || (handFull && view.round >= Math.min(L.hold, 3));
}

// A false claim is only worth it against a player who cannot prove it wrong to the table:
// a computer director already under public suspicion, and never about a slot others visited too.
function safeToFrame(view, seen) {
  const target = view.players.find((p) => p.id === seen.target);
  if (!target || !target.bot) return false;
  const othersVisited = view.log.some((e) => e.k === 'visit' && e.p.target === seen.target && e.p.cat === seen.cat && e.p.player !== view.me.id);
  if (othersVisited) return false;
  const pubBad = CATS.some((c) => target.built[c] && target.built[c].revealed && !parseCard(target.built[c].card).good);
  const accused = view.log.some((e) => e.k === 'claim' && e.p.target === seen.target && !e.p.good && e.p.player !== view.me.id);
  return pubBad || accused || view.round >= RULES.maxRounds - 4;
}

function bestTarget(score, rand) {
  const entries = Object.entries(score);
  if (!entries.length) return null;
  const max = Math.max(...entries.map((e) => e[1]));
  return pick(rand, entries.filter((e) => e[1] === max))[0];
}

export function botDecide(view, { rand = Math.random, level = 'normal' } = {}) {
  const L = BOT_LEVELS[level] || BOT_LEVELS.normal;
  const me = view.me;
  if (!me || view.winner || !view.waitingOn.includes(me.id)) return null;
  const mine = view.players.find((p) => p.id === me.id);
  const others = view.players.filter((p) => p.id !== me.id && !p.out);
  const traitor = me.identity === 'bad';

  // ---- opening swap: send back every card that is not for my task
  if (view.setup) {
    if (view.setup.done.includes(me.id)) return null;
    return { type: 'mulligan', cards: me.hand.filter((c) => parseCard(c).task !== me.task) };
  }

  // ---- meetings
  const m = view.meeting;
  if (m) {
    if (m.phase === 'discuss') return { type: 'ready' };
    if (m.phase === 'vote') {
      if (!me.canVote) return null;
      if (traitor) {
        // frame the most publicly suspicious Good player
        const pub = {};
        for (const p of others) pub[p.id] = p.identity === 'good' ? -99 : CATS.filter((c) => p.built[c]?.revealed && !parseCard(p.built[c].card).good).length + rand() * 0.5;
        return { type: 'vote', target: bestTarget(pub, rand) };
      }
      const score = suspicion(view);
      const target = bestTarget(score, rand);
      if (!target) return { type: 'vote', target: null };
      if (score[target] < 1 && !m.final) return { type: 'vote', target: null };
      return { type: 'vote', target };
    }
    return null; // results are continued by humans or the timer
  }

  const t = view.turn;
  // ---- trade response
  if (t.step === 'trade') {
    if (rand() > (traitor ? 0.85 : 0.75)) return { type: 'tradeRespond', accept: false };
    const hand = [...me.hand].sort((a, b) => value(me, mine.built, a) - value(me, mine.built, b));
    let give = hand[0];
    const req = t.trade.request;
    if (req) {
      const match = me.hand.filter((c) => c.slice(0, 2) === req && value(me, mine.built, c) < 1);
      const honest = traitor ? match.filter((c) => parseCard(c).good) : rand() < 0.85 ? match : [];
      if (honest.length) give = honest[0];
    }
    return { type: 'tradeRespond', accept: true, give };
  }

  switch (t.step) {
    case 'roll': {
      if (!traitor && canCallMeeting(view)) {
        const score = suspicion(view);
        const target = bestTarget(score, rand);
        const lateGame = view.round >= RULES.maxRounds - 3;
        const second = Object.values(score).sort((a, b) => b - a)[1] ?? 0;
        const clear = target && score[target] - second >= 1.5;
        const strong = view.round >= 3 ? L.callAt : L.callAt + 1.5;
        if (clear && (score[target] >= strong || (lateGame && score[target] >= 1.5))) return { type: 'callMeeting' };
      }
      return { type: 'roll' };
    }
    case 'question': {
      const q = QUESTIONS[t.question.deck][t.question.idx];
      const acc = t.question.deck === 'general' ? L.accGeneral : L.accIncident;
      if (rand() < acc) return { type: 'answer', choice: q.answer };
      return { type: 'answer', choice: pick(rand, [0, 1, 2, 3].filter((i) => i !== q.answer)) };
    }
    case 'qresult':
      return { type: 'continue' };
    case 'support': {
      const [a, b] = t.support.cards;
      return { type: 'keep', card: value(me, mine.built, a) >= value(me, mine.built, b) ? a : b };
    }
    case 'draw': { // face-up card if it helps; a careful Traitor rarely grabs its Bad cards in public
      const best = [...view.market].sort((x, y) => value(me, mine.built, y) - value(me, mine.built, x))[0];
      if (!best) return { type: 'take', card: null };
      const val = value(me, mine.built, best);
      const c = parseCard(best);
      if (traitor && !c.good && val >= 3 && L.smartLies && rand() < 0.5 && view.round < RULES.maxRounds - 3) return { type: 'take', card: null };
      if (!traitor && !c.good && val < 3 && view.round < 6) return { type: 'take', card: null };
      return { type: 'take', card: val >= 1.5 ? best : null };
    }
    case 'discard': {
      const n = me.hand.length - RULES.handLimit;
      const sorted = [...me.hand].sort((x, y) => value(me, mine.built, x) - value(me, mine.built, y));
      return { type: 'discard', cards: sorted.slice(0, n) };
    }
    case 'main': {
      // 1. implement (up to the construction permits for this turn)
      for (const id of (t.builds || 0) < RULES.buildsPerTurn ? me.hand : []) {
        if (me.locked.includes(id)) continue;
        const c = parseCard(id);
        if (c.task !== me.task) continue;
        const slot = mine.built[c.cat];
        const slotGood = slot && parseCard(slot.card).good;
        if (traitor) {
          if (!c.good && (!slot || slotGood) && traitorBuildsBad(view, me, mine, L)) return { type: 'implement', card: id };
          if (c.good && !slot && (L.hold ? true : view.round <= 4 && rand() < 0.35)) return { type: 'implement', card: id }; // cover
        } else {
          if (c.good && (!slot || !slotGood)) return { type: 'implement', card: id };
          const handFull = me.hand.length >= RULES.handLimit;
          const traitorGone = view.players.some((p) => p.out);
          const early = view.round >= 3 && rand() < L.noise;
          if (!c.good && !slot && (traitorGone || early || ((view.round >= 5 || handFull) && rand() < 0.5))) return { type: 'implement', card: id };
        }
      }
      // 2. one action
      if (!t.actionUsed) {
        const visits = [];
        for (const o of others) for (const c of CATS) {
          const slot = o.built[c];
          if (slot && !slot.revealed && !me.seen.some((x) => x.target === o.id && x.cat === c)) visits.push({ target: o.id, cat: c });
        }
        const needs = CATS.filter((c) => {
          const slot = mine.built[c];
          if (!slot) return true;
          return traitor ? parseCard(slot.card).good : !parseCard(slot.card).good;
        });
        const junk = me.hand.filter((c) => value(me, mine.built, c) < 1);
        const tradePossible = !t.tradeTried && needs.length && junk.length && others.some((o) => o.handCount > 0);
        const traitorGone = view.players.some((p) => p.out);
        const wantVisit = !traitorGone && visits.length && (!tradePossible || rand() < (traitor ? 0.3 : 0.55));
        if (wantVisit) return { type: 'visit', ...pick(rand, visits) };
        if (tradePossible && (traitorGone || rand() < 0.8)) {
          const to = pick(rand, others.filter((o) => o.handCount > 0)).id;
          return { type: 'trade', to, give: pick(rand, junk), request: `${me.task}${pick(rand, needs)}` };
        }
      }
      // 3. tell the table what I saw on this turn's visit (the Traitor may lie)
      const myClaims = view.log.filter((e) => e.k === 'claim' && e.p.player === me.id);
      const last = me.seen[me.seen.length - 1];
      if (last && last.round === view.round && t.actionUsed && rand() < 0.85 &&
          !myClaims.some((e) => e.p.target === last.target && e.p.cat === last.cat && e.r === view.round)) {
        let good = parseCard(last.card).good;
        if (traitor && good && rand() < L.lie && (!L.smartLies || safeToFrame(view, last))) good = false;
        return { type: 'claim', target: last.target, cat: last.cat, good };
      }
      return { type: 'endTurn' };
    }
  }
  return null;
}
