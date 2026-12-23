import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/rooms.js';
import { RELAXED_TIMERS } from '../shared/rules.js';

const TK = (n) => `token-${n}-abcdefghijklmnop`;

test('rooms: create, join, host rules, start needs four', () => {
  const rm = new RoomManager({ botDelay: () => 1e9, timers: RELAXED_TIMERS });
  const a = rm.create(TK(1), 'Alice');
  assert.ok(a.ok && /^[A-HJ-NP-Z2-9]{5}$/.test(a.code));
  const b = rm.join(a.code.toLowerCase(), TK(2), 'Bob');
  assert.ok(b.ok);
  assert.equal(rm.join(a.code, TK(2), 'Bobby').pid, b.pid, 'same token rejoins the same seat');
  assert.equal(rm.join('ZZZZZ', TK(3), 'X').error, 'noRoom');
  assert.equal(rm.addBot(a.code, TK(2)).error, 'notHost');
  assert.equal(rm.start(a.code, TK(1)).error, 'needFour');
  assert.ok(rm.addBot(a.code, TK(1), 'hard').ok);
  assert.ok(rm.addBot(a.code, TK(1)).ok);
  assert.equal(rm.join(a.code, TK(5), 'Late').error, 'full');
  assert.ok(rm.start(a.code, TK(1)).ok);
  assert.equal(rm.join(a.code, TK(6), 'Late').error, 'started');
  const room = rm.rooms.get(a.code);
  assert.equal(room.game.players.length, 4);
  rm.close(room);
});

test('rooms: actions are sanitized and checked per player', () => {
  const rm = new RoomManager({ botDelay: () => 1e9, timers: RELAXED_TIMERS });
  const { code } = rm.create(TK(1), 'A');
  for (let i = 2; i <= 4; i++) rm.join(code, TK(i), 'P' + i);
  rm.start(code, TK(1));
  const room = rm.rooms.get(code);
  assert.equal(rm.act(code, TK(1), { type: 'roll' }).ok, false, 'opening swap comes first');
  for (let i = 1; i <= 4; i++) assert.ok(rm.act(code, TK(i), { type: 'mulligan', cards: [] }).ok);
  const cur = room.game.players[room.game.turn.seat];
  const curTok = room.members.find((m) => m.id === cur.id).token;
  const other = room.members.find((m) => m.id !== cur.id).token;
  assert.equal(rm.act(code, other, { type: 'roll' }).ok, false);
  assert.equal(rm.act(code, TK(9), { type: 'roll' }).error, 'notPlayer');
  assert.equal(rm.act(code, curTok, { type: { evil: 1 } }).ok, false);
  assert.ok(rm.act(code, curTok, { type: 'roll', junk: 'x'.repeat(5000) }).ok);
  rm.close(room);
});

test('rooms: chat is trimmed and limited', () => {
  const rm = new RoomManager({ timers: RELAXED_TIMERS });
  const { code } = rm.create(TK(1), 'A');
  assert.equal(rm.chat(code, TK(1), '   '), null);
  assert.equal(rm.chat(code, TK(7), 'hi'), null);
  const r = rm.chat(code, TK(1), 'a\u0000b' + 'x'.repeat(500));
  assert.equal(r.msg.text.length, 200);
  assert.ok(!r.msg.text.includes('\u0000'));
  rm.close(rm.rooms.get(code));
});

test('rooms: a game with one idle human and three bots runs to the end on timers', async () => {
  const fast = { mulligan: 5, roll: 5, question: 5, qresult: 5, support: 5, draw: 5, main: 5, trade: 5, discard: 5, discuss: 5, vote: 5, result: 5 };
  const rm = new RoomManager({ botDelay: () => 0, timers: fast });
  const { code } = rm.create(TK(1), 'Idle');
  for (let i = 0; i < 3; i++) rm.addBot(code, TK(1));
  rm.start(code, TK(1));
  const room = rm.rooms.get(code);
  const t0 = Date.now();
  while (!room.game.winner && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 20));
  assert.ok(room.game.winner, 'game finished');
  rm.close(room);
});
