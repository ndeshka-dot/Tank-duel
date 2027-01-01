import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  DT, TICK_RATE, createMatch, stepMatch, snapshot,
  sanitizeLoadout, emptyInput, clamp,
} from './shared/sim.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const STATIC_MAP = {
  '/shared/sim.js': path.join(__dirname, 'shared', 'sim.js'),
  '/shared/tankPhysics.js': path.join(__dirname, 'shared', 'tankPhysics.js'),
  '/vendor/cannon-es.js': path.join(__dirname, 'node_modules', 'cannon-es', 'dist', 'cannon-es.js'),
  '/vendor/three.module.js': path.join(__dirname, 'node_modules', 'three', 'build', 'three.module.js'),
  '/vendor/three.core.js': path.join(__dirname, 'node_modules', 'three', 'build', 'three.core.js'),
  '/vendor/TDSLoader.js': path.join(__dirname, 'node_modules', 'three', 'examples', 'jsm', 'loaders', 'TDSLoader.js'),
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let filePath = STATIC_MAP[url.pathname];
  if (!filePath) {
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    filePath = path.join(__dirname, 'public', rel);
    const root = path.join(__dirname, 'public');
    if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, 'index.html')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
const rooms = new Map();
const queue = [];
let nextRoomSeed = 1;

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function cleanName(n) {
  return String(n || 'ИГРОК').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 14).toUpperCase() || 'ИГРОК';
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function sanitizeInput(raw) {
  const i = raw || {};
  const out = emptyInput();
  out.move = clamp(Number(i.move) || 0, -1, 1);
  out.turn = clamp(Number(i.turn) || 0, -1, 1);
  if (typeof i.aim === 'number' && Number.isFinite(i.aim)) out.aim = i.aim;
  out.turretDelta = clamp(Number(i.turretDelta) || 0, -1, 1);
  out.fire = !!i.fire;
  out.power = !!i.power;
  return out;
}

function startRoom(room) {
  room.state = createMatch({
    loadouts: room.players.map(p => p.loadout),
    names: room.players.map(p => p.name),
    seed: (Date.now() ^ (nextRoomSeed++ * 2654435761)) >>> 0,
  });
  room.started = true;
  room.players.forEach((p, side) => {
    p.side = side;
    send(p.ws, {
      type: 'matched',
      code: room.code,
      side,
      opponent: { name: room.players[1 - side].name, loadout: room.players[1 - side].loadout },
      self: { name: p.name, loadout: p.loadout },
      snapshot: snapshot(room.state),
    });
  });
}

function destroyRoom(room, reason = 'opponentLeft') {
  clearInterval(room.timer);
  rooms.delete(room.code);
  for (const p of room.players) send(p.ws, { type: 'opponentLeft', reason });
}

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    const loadout = sanitizeLoadout(msg.loadout);
    const name = cleanName(msg.name);

    switch (msg.type) {
      case 'queue': {
        if (queue.some(q => q.ws === ws)) return;
        const candidate = { ws, loadout, name };
        const idx = queue.findIndex(q => q.ws.readyState === 1 && q.ws !== ws);
        if (idx >= 0) {
          const other = queue.splice(idx, 1)[0];
          const code = makeCode();
          const room = {
            code,
            players: [other, candidate],
            state: null,
            started: false,
            timer: null,
          };
          rooms.set(code, room);
          startRoom(room);
          room.timer = setInterval(() => tickRoom(room), 1000 / TICK_RATE);
        } else {
          queue.push(candidate);
          send(ws, { type: 'queued' });
        }
        break;
      }
      case 'create': {
        removeFromQueue(ws);
        const code = makeCode();
        const room = { code, players: [{ ws, loadout, name, side: 0 }], state: null, started: false, timer: null };
        rooms.set(code, room);
        send(ws, { type: 'roomCreated', code, side: 0, self: { name, loadout } });
        break;
      }
      case 'join': {
        removeFromQueue(ws);
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room || room.started || room.players.length >= 2) {
          send(ws, { type: 'error', message: 'Комната не найдена или уже занята' });
          return;
        }
        room.players.push({ ws, loadout, name, side: 1, input: emptyInput() });
        startRoom(room);
        room.timer = setInterval(() => tickRoom(room), 1000 / TICK_RATE);
        break;
      }
      case 'input': {
        const room = findRoom(ws);
        if (!room || !room.started) return;
        const p = room.players.find(x => x.ws === ws);
        if (p) p.input = sanitizeInput(msg.input);
        break;
      }
      case 'rematch': {
        const room = findRoom(ws);
        if (!room || !room.started || room.state.matchWinner < 0) return;
        room.state = createMatch({
          loadouts: room.players.map(p => p.loadout),
          names: room.players.map(p => p.name),
          seed: (Date.now() ^ (nextRoomSeed++ * 2654435761)) >>> 0,
        });
        room.players.forEach((p, side) => {
          p.side = side;
          p.input = emptyInput();
          send(p.ws, {
            type: 'matched', code: room.code, side,
            opponent: { name: room.players[1 - side].name, loadout: room.players[1 - side].loadout },
            self: { name: p.name, loadout: p.loadout },
            snapshot: snapshot(room.state),
          });
        });
        break;
      }
      case 'leave':
        removeFromQueue(ws);
        {
          const room = findRoom(ws);
          if (room) destroyRoom(room);
        }
        break;
      case 'ping':
        send(ws, { type: 'pong', t: msg.t });
        break;
    }
  });

  ws.on('close', () => {
    removeFromQueue(ws);
    const room = findRoom(ws);
    if (room) destroyRoom(room);
  });
});

function findRoom(ws) {
  for (const room of rooms.values()) {
    if (room.players.some(p => p.ws === ws)) return room;
  }
  return null;
}

function removeFromQueue(ws) {
  const i = queue.findIndex(q => q.ws === ws);
  if (i >= 0) queue.splice(i, 1);
}

function tickRoom(room) {
  if (!room.started || room.players.length !== 2) return;
  if (room.players.some(p => p.ws.readyState !== 1)) {
    destroyRoom(room);
    return;
  }
  const inputs = room.players.map(p => p.input || emptyInput());
  stepMatch(room.state, inputs, DT);
  const events = room.state.events.slice();
  if (room.state.tick % 2 === 0 || events.length) {
    const payload = JSON.stringify({ type: 'snapshot', s: snapshot(room.state), events });
    for (const p of room.players) if (p.ws.readyState === 1) p.ws.send(payload);
  }
}

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 20000);

server.listen(PORT, HOST, () => {
  console.log(`Mini Tanks Online 2009 — PvP 3D server: http://localhost:${PORT}`);
});
