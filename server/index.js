// ACT 304 online server: static files + Socket.IO game rooms.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { RoomManager, getView } from './rooms.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// /shared/* comes from the shared engine folder, everything else from public/.
async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  let path = decodeURIComponent(url.pathname);
  if (path === '/') path = '/index.html';
  const base = path.startsWith('/shared/') ? ROOT : join(ROOT, 'public');
  const file = normalize(join(base, path));
  if (!file.startsWith(base) || path.includes('\0')) { res.writeHead(400).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') return res.writeHead(200).end('ok');
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  serveStatic(req, res);
});

const io = new Server(server, { maxHttpBufferSize: 16 * 1024, pingInterval: 20000, pingTimeout: 25000 });

// Send each connected member their own room info and game view.
function broadcast(room) {
  for (const m of room.members) {
    if (m.bot) continue;
    for (const sid of m.sockets || []) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      s.emit('room', manager.publicRoom(room, m.id));
      if (room.game) s.emit('view', { ...getView(room.game, m.id), now: Date.now() });
    }
  }
}

const manager = new RoomManager({ onUpdate: (room, extra = {}) => {
  if (extra.kicked) io.to(room.code).emit('kicked', extra.kicked);
  broadcast(room);
} });
setInterval(() => manager.sweep(), 10 * 60 * 1000).unref();

io.on('connection', (socket) => {
  let bound = null; // { code, token }
  let budget = 40;  // simple flood guard: 40 events, refilled 4 per second
  const refill = setInterval(() => (budget = Math.min(40, budget + 4)), 1000);

  const attach = (code, token, pid) => {
    detach();
    const room = manager.rooms.get(code);
    if (!room) return;
    const m = room.members.find((x) => x.id === pid);
    m.sockets = [...(m.sockets || []), socket.id];
    m.online = true;
    bound = { code, token };
    socket.join(code);
    broadcast(room);
    socket.emit('chatHistory', room.chat);
  };
  const detach = () => {
    if (!bound) return;
    const room = manager.rooms.get(bound.code);
    socket.leave(bound.code);
    if (room) {
      const m = room.members.find((x) => x.token === bound.token);
      if (m) {
        m.sockets = (m.sockets || []).filter((id) => id !== socket.id);
        m.online = m.sockets.length > 0;
      }
      broadcast(room);
    }
    bound = null;
  };

  const on = (event, fn) => socket.on(event, (data, ack) => {
    if (--budget < 0) return typeof ack === 'function' && ack({ ok: false, error: 'slowDown' });
    try {
      const res = fn(data && typeof data === 'object' ? data : {});
      if (typeof ack === 'function') ack(res || { ok: true });
    } catch (e) {
      console.error(event, e);
      if (typeof ack === 'function') ack({ ok: false, error: 'server' });
    }
  });
  const tok = (d) => (typeof d.token === 'string' && /^[a-zA-Z0-9_-]{16,64}$/.test(d.token) ? d.token : null);

  on('create', (d) => {
    const token = tok(d);
    if (!token) return { ok: false, error: 'bad' };
    const res = manager.create(token, d.name);
    if (res.ok) attach(res.code, token, res.pid);
    return res;
  });
  on('join', (d) => {
    const token = tok(d);
    if (!token) return { ok: false, error: 'bad' };
    const res = manager.join(d.code, token, d.name);
    if (res.ok) attach(res.code, token, res.pid);
    return res;
  });
  on('leave', () => {
    if (!bound) return;
    const { code, token } = bound;
    detach();
    manager.leave(code, token);
  });
  on('addBot', (d) => bound && manager.addBot(bound.code, bound.token, d.level));
  on('remove', (d) => bound && manager.removeMember(bound.code, bound.token, d.pid));
  on('start', () => bound && manager.start(bound.code, bound.token));
  on('rematch', () => bound && manager.rematch(bound.code, bound.token));
  on('act', (d) => (bound ? manager.act(bound.code, bound.token, d.action) : { ok: false, error: 'noRoom' }));
  on('chat', (d) => {
    if (!bound) return;
    const r = manager.chat(bound.code, bound.token, d.text);
    if (r) io.to(r.room.code).emit('chat', r.msg);
  });

  socket.on('disconnect', () => { clearInterval(refill); detach(); });
});

server.listen(PORT, () => console.log(`ACT 304 server on http://localhost:${PORT}`));
