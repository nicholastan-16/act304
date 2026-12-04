// Online transport: talks to the ACT 304 server over Socket.IO.
// The server sends this player's own filtered view only.
let ioReady = null;
function loadIo() {
  if (window.io) return Promise.resolve();
  ioReady ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/socket.io/socket.io.js';
    s.onload = res;
    s.onerror = () => rej(new Error('noServer'));
    document.head.appendChild(s);
  });
  return ioReady;
}

export async function connectOnline({ token, onRoom, onView, onChat, onChatHistory, onKicked, onStatus }) {
  await loadIo();
  const socket = window.io({ transports: ['websocket', 'polling'] });
  let joined = null; // { code, name } to rejoin after a reconnect
  const call = (event, data = {}) => new Promise((resolve) => {
    socket.timeout(8000).emit(event, { ...data, token }, (err, res) => resolve(err ? { ok: false, error: 'timeout' } : res || { ok: true }));
  });
  socket.on('room', onRoom);
  socket.on('view', onView);
  socket.on('chat', onChat);
  socket.on('chatHistory', onChatHistory);
  socket.on('kicked', onKicked);
  socket.on('disconnect', () => onStatus(false));
  socket.on('connect', async () => {
    onStatus(true);
    if (joined) await call('join', joined);
  });
  return {
    kind: 'online',
    async create(name) { const r = await call('create', { name }); if (r.ok) joined = { code: r.code, name }; return r; },
    async join(code, name) { const r = await call('join', { code, name }); if (r.ok) joined = { code: r.code, name }; return r; },
    leave() { joined = null; return call('leave'); },
    addBot: (level) => call('addBot', { level }),
    remove: (pid) => call('remove', { pid }),
    start: () => call('start'),
    rematch: () => call('rematch'),
    act: (action) => call('act', { action }),
    chat: (text) => call('chat', { text }),
    close() { joined = null; socket.close(); },
  };
}
