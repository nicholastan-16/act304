// Room management for online play. The server owns the game state; clients only ever
// receive their own filtered view (getView), so hidden information never leaves the server.
import { randomBytes, randomInt } from 'node:crypto';
import { createGame, applyAction, getView, tick, nextDeadline, waitingOn } from '../shared/engine.js';
import { botDecide } from '../shared/bots.js';
import { TIMERS, botThinkMs } from '../shared/rules.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
const BOT_NAMES = ['Dr. Aina', 'Dr. Ravi', 'Dr. Mei Ling', 'Dr. Hafiz', 'Dr. Siti', 'Dr. Kumar'];
const MAX_ROOMS = 500;
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000;

const clean = (name) => String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);

export class RoomManager {
  constructor({ onUpdate, now = () => Date.now(), botDelay = (game) => botThinkMs(game), timers = TIMERS } = {}) {
    this.rooms = new Map();
    this.onUpdate = onUpdate || (() => {});
    this.now = now;
    this.botDelay = botDelay;
    this.timers = timers;
  }

  newCode() {
    for (let i = 0; i < 50; i++) {
      let c = '';
      for (let k = 0; k < 5; k++) c += CODE_CHARS[randomInt(CODE_CHARS.length)];
      if (!this.rooms.has(c)) return c;
    }
    throw new Error('no free room code');
  }

  // A member's public id is separate from their secret reconnect token.
  create(token, name) {
    if (this.rooms.size >= MAX_ROOMS) this.sweep(true);
    if (this.rooms.size >= MAX_ROOMS) return { ok: false, error: 'serverFull' };
    const code = this.newCode();
    const room = { code, members: [], host: null, game: null, chat: [], active: this.now(), timer: null, botTimer: null };
    this.rooms.set(code, room);
    const res = this.join(code, token, name);
    room.host = res.pid;
    return { ...res, code };
  }

  join(code, token, name) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) return { ok: false, error: 'noRoom' };
    room.active = this.now();
    const existing = room.members.find((m) => m.token === token);
    if (existing) {
      if (clean(name) && !room.game) existing.name = clean(name);
      return { ok: true, pid: existing.id, code: room.code };
    }
    if (room.game) return { ok: false, error: 'started' };
    if (room.members.length >= 4) return { ok: false, error: 'full' };
    const pid = 'h' + randomBytes(4).toString('hex');
    room.members.push({ id: pid, token, name: clean(name) || 'Player', bot: false });
    this.onUpdate(room);
    return { ok: true, pid, code: room.code };
  }

  memberByToken(room, token) {
    return room.members.find((m) => m.token === token && !m.bot);
  }

  leave(code, token) {
    const room = this.rooms.get(code);
    if (!room) return;
    const m = this.memberByToken(room, token);
    if (!m || room.game) return; // during a game a seat stays (timers / reconnect)
    room.members = room.members.filter((x) => x !== m);
    if (!room.members.some((x) => !x.bot)) return this.close(room);
    if (room.host === m.id) room.host = room.members.find((x) => !x.bot).id;
    this.onUpdate(room);
  }

  addBot(code, token, level = 'normal') {
    const room = this.rooms.get(code);
    if (!room || room.game) return { ok: false, error: 'bad' };
    const m = this.memberByToken(room, token);
    if (!m || m.id !== room.host) return { ok: false, error: 'notHost' };
    if (room.members.length >= 4) return { ok: false, error: 'full' };
    const used = new Set(room.members.map((x) => x.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Dr. Bot';
    room.members.push({ id: 'b' + randomBytes(3).toString('hex'), name, bot: true, level: ['easy', 'normal', 'hard'].includes(level) ? level : 'normal' });
    this.onUpdate(room);
    return { ok: true };
  }

  removeMember(code, token, pid) {
    const room = this.rooms.get(code);
    if (!room || room.game) return { ok: false, error: 'bad' };
    const m = this.memberByToken(room, token);
    if (!m || m.id !== room.host || pid === m.id) return { ok: false, error: 'notHost' };
    room.members = room.members.filter((x) => x.id !== pid);
    this.onUpdate(room, { kicked: pid });
    return { ok: true };
  }

  start(code, token) {
    const room = this.rooms.get(code);
    if (!room || room.game) return { ok: false, error: 'bad' };
    const m = this.memberByToken(room, token);
    if (!m || m.id !== room.host) return { ok: false, error: 'notHost' };
    if (room.members.length !== 4) return { ok: false, error: 'needFour' };
    room.game = createGame({
      players: room.members.map((x) => ({ id: x.id, name: x.name, bot: x.bot })),
      seed: randomInt(2 ** 31), now: this.now(), timers: this.timers,
    });
    room.chat = [];
    this.changed(room);
    return { ok: true };
  }

  rematch(code, token) {
    const room = this.rooms.get(code);
    if (!room || !room.game || !room.game.winner) return { ok: false, error: 'bad' };
    const m = this.memberByToken(room, token);
    if (!m || m.id !== room.host) return { ok: false, error: 'notHost' };
    this.stopTimers(room);
    room.game = null;
    this.onUpdate(room);
    return { ok: true };
  }

  act(code, token, action) {
    const room = this.rooms.get(code);
    if (!room || !room.game) return { ok: false, error: 'noGame' };
    const m = this.memberByToken(room, token);
    if (!m) return { ok: false, error: 'notPlayer' };
    room.active = this.now();
    const res = applyAction(room.game, m.id, sanitizeAction(action), this.now());
    if (res.ok) this.changed(room);
    return res;
  }

  chat(code, token, text) {
    const room = this.rooms.get(code);
    if (!room) return null;
    const m = this.memberByToken(room, token);
    const t = String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!m || !t) return null;
    const msg = { id: room.chat.length, from: m.id, name: m.name, text: t, at: this.now() };
    room.chat.push(msg);
    if (room.chat.length > 200) room.chat.shift();
    return { room, msg };
  }

  // After every change: tell clients, then schedule the next timeout and any bot move.
  changed(room) {
    this.onUpdate(room);
    this.schedule(room);
  }

  stopTimers(room) {
    clearTimeout(room.timer);
    clearTimeout(room.botTimer);
    room.timer = room.botTimer = null;
  }

  schedule(room) {
    this.stopTimers(room);
    const g = room.game;
    if (!g || g.winner) return;
    const d = nextDeadline(g);
    if (d) {
      room.timer = setTimeout(() => {
        if (room.game === g && tick(g, this.now())) this.changed(room);
        else this.schedule(room);
      }, Math.max(0, d.at - this.now()) + 50);
    }
    const bots = waitingOn(g).filter((id) => room.members.find((m) => m.id === id)?.bot);
    if (bots.length) {
      room.botTimer = setTimeout(() => {
        if (room.game !== g) return;
        for (const id of waitingOn(g)) {
          const m = room.members.find((x) => x.id === id);
          if (!m || !m.bot) continue;
          const a = botDecide(getView(g, id), { level: m.level });
          if (a && applyAction(g, id, a, this.now()).ok) return this.changed(room);
        }
      }, this.botDelay(g));
    }
  }

  publicRoom(room, forPid) {
    return {
      code: room.code, host: room.host, you: forPid, started: !!room.game,
      members: room.members.map((m) => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, online: m.bot || !!m.online })),
    };
  }

  close(room) {
    this.stopTimers(room);
    this.rooms.delete(room.code);
  }

  sweep(force = false) {
    const cutoff = this.now() - (force ? ROOM_IDLE_MS / 6 : ROOM_IDLE_MS);
    for (const room of this.rooms.values()) if (room.active < cutoff && !room.members.some((m) => m.online)) this.close(room);
  }
}

// Only pass known fields of known types to the engine.
function sanitizeAction(a) {
  if (!a || typeof a !== 'object') return {};
  const out = {};
  const str = (v) => (typeof v === 'string' && v.length <= 40 ? v : undefined);
  out.type = str(a.type);
  for (const k of ['card', 'target', 'cat', 'to', 'give', 'request']) if (a[k] !== undefined) out[k] = a[k] === null ? null : str(a[k]);
  if (Number.isInteger(a.choice)) out.choice = a.choice;
  if (typeof a.accept === 'boolean') out.accept = a.accept;
  if (typeof a.good === 'boolean') out.good = a.good;
  if (Array.isArray(a.cards)) out.cards = a.cards.slice(0, 10).map(str).filter(Boolean);
  return out;
}

export { getView };
