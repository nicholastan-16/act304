// ACT 304 — rule constants and board layout (Rulebook v1.0).
import { PROJECTS } from './content.js';

export const RULES = {
  trustStart: 80,
  trustFloor: 65,
  lowRoundsToLose: 2,
  general: { right: 2, wrong: -3 },
  incident: { right: 3, wrong: -5 },
  inspection: { good: 3, bad: -8 },
  voteTraitor: 5,
  voteGood: -15,
  startHand: 4,
  mulligan: true,    // once, before round 1, everyone may swap any cards from their starting hand
  handLimit: 6,
  maxMeetings: 2,
  meetingsPerPlayer: 1,   // each director has one emergency call per game
  maxRounds: 12,
  buildsPerTurn: 2,       // construction permits: cards you may implement in one turn
  meetingsEndGame: false, // v1.0: using both meetings without a catch was an instant Traitor win
  failIsTraitorWin: true, // every ending where Good fails is a Traitor win (no "everyone loses")
  earlyVerdict: true,
  market: 3,              // face-up construction cards; each turn take one of them or the top of the deck     // all Good hospitals built while the Traitor hides -> final verdict at once
};

// Default timers in ms. `null` = no time limit for that step.
export const TIMERS = {
  mulligan: 45000,
  roll: 45000,
  question: 30000,
  qresult: 9000,
  support: 30000,
  draw: 30000,
  main: 120000,
  trade: 30000,
  discard: 30000,
  discuss: 120000,
  vote: 30000,
  result: 9000,
};

// Relaxed timers for single-player: humans are never rushed, only display steps auto-advance.
export const RELAXED_TIMERS = {
  mulligan: null, roll: null, question: null, qresult: null, support: null, draw: null, main: null,
  trade: null, discard: null, discuss: null, vote: null, result: null,
};

export const CATS = ['S', 'R', 'E', 'C'];

// Tile kinds: start, G = Nuclear General question, I = Nuclear Incident question,
// F = fact tile (Technical Support), X = Nuclear Inspection.
// Order follows the physical board clockwise from START (top-left corner).
const T = (kind, extra = {}) => ({ kind, ...extra });
export const BOARD = [
  T('start'),
  // top row, left -> right
  T('G'), T('I'), T('G'), T('G'), T('I'), T('G'), T('F', { fact: 0 }), T('G'), T('I'), T('G'),
  T('X'),
  // right column, top -> bottom
  T('I'), T('G'), T('G'), T('I'), T('G'), T('F', { fact: 1 }), T('I'), T('I'), T('G'), T('F', { fact: 2 }),
  T('X'),
  // bottom row, right -> left
  T('I'), T('G'), T('G'), T('I'), T('G'), T('F', { fact: 3 }), T('I'), T('G'), T('I'), T('G'),
  T('X'),
  // left column, bottom -> top
  T('I'), T('F', { fact: 4 }), T('G'), T('I'), T('G'), T('F', { fact: 5 }), T('I'), T('G'), T('I'), T('G'),
];

// Card ids: "<task><cat><G|B>", e.g. "1SG" = Task 1 Radiation Shielding, Good version.
export const projectKey = (task, cat) => `${task}${cat}`;
export const cardId = (task, cat, good) => `${task}${cat}${good ? 'G' : 'B'}`;
export const parseCard = (id) => ({ task: Number(id[0]), cat: id[1], good: id[2] === 'G', project: id.slice(0, 2) });
export const ALL_CARDS = PROJECTS.flatMap((p) => [cardId(p.task, p.cat, true), cardId(p.task, p.cat, false)]);
export const projectOf = (key) => PROJECTS.find((p) => projectKey(p.task, p.cat) === key);

// How long a computer player "thinks" before acting. Longer when humans need time to read.
export function botThinkMs(game, rand = Math.random) {
  if (game.meeting) return game.meeting.phase === 'discuss' ? 2500 + rand() * 2500 : 1500 + rand() * 1500;
  const step = game.turn && game.turn.step;
  if (step === 'qresult') return 3800 + rand() * 1200;
  if (step === 'question') return 2500 + rand() * 2000;
  return 800 + rand() * 900;
}
