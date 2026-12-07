/**
 * VIRTUAL STOCKLAB KSPM SV IPB — AUTHORITATIVE MULTIPLAYER & STATIC SERVER
 * Serves static tabletop files and runs authoritative WebSocket game rooms.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

// Load shared StockLab catalog and authoritative game engine
const Stocklab = require('./assets.js');
const StocklabEngine = require('./engine.js');

const PORT = Number(process.env.PORT) || 8765;
const ROOT_DIR = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon'
};

const SEAT_COLORS = ['#818CF8', '#F59E0B', '#10B981', '#3B82F6', '#F472B6'];
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();

function sanitizeName(raw, fallback = 'Pemain') {
  const cleaned = String(raw || '')
    .replace(/[<>&"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  return cleaned || fallback;
}

function sanitizeAvatar(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.length > 180000) return null;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(raw)) {
    return raw;
  }
  return null;
}

function normalizeRoomCode(raw) {
  const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').trim();
  if (!clean) return '';
  if (clean.startsWith('IPB-')) return clean;
  if (/^[A-Z0-9]{3}$/.test(clean)) return `IPB-${clean}`;
  return clean;
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let suffix = '';
    for (let i = 0; i < 3; i++) {
      suffix += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    const code = `IPB-${suffix}`;
    if (!rooms.has(code)) return code;
  }
  return `IPB-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function getLanUrls() {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const iface of nets[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${PORT}`);
      }
    }
  }
  return urls;
}

function serializeRoom(room) {
  const hostClient = room.clients.get(room.hostClientId);
  const hostSeatId = hostClient ? hostClient.seatId : 0;
  return {
    code: room.code,
    hostSeatId,
    started: room.started,
    settings: { ...room.settings },
    boardOrder: [...room.engine.state.boardOrder],
    reksadanaLinked: [...room.engine.state.reksadanaLinked],
    seats: room.seats.map((seat, idx) => {
      if (!seat) return null;
      return {
        seatId: idx,
        name: seat.name,
        initials: seat.initials,
        color: SEAT_COLORS[idx],
        avatar: seat.avatar || null,
        isHost: idx === hostSeatId,
        connected: Boolean(seat.connected)
      };
    })
  };
}

function sanitizeGameStateForSeat(rawState, viewerSeatId) {
  const state = JSON.parse(JSON.stringify(rawState));
  const revealAll = state.phase === 'GAMEOVER';

  state.players.forEach((p) => {
    if (p.id === viewerSeatId) return;
    if (!revealAll) {
      p.coins = null;
      p.infoBursaPeeked = [];
      if (!state.bidsRevealed) {
        p.lastBid = 0;
      }
    }
  });

  // Never expose someone else's personal peek inside activity payload
  return state;
}

function sendJson(ws, data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(data));
  }
}

function broadcastRoomState(room, extra = {}) {
  const roomData = serializeRoom(room);
  room.clients.forEach((client) => {
    sendJson(client.ws, {
      type: 'ROOM_STATE',
      mySeatId: client.seatId,
      room: roomData,
      ...extra
    });
  });
}

function attachEngineListeners(room) {
  room.engine.subscribe((state, eventType, payload = {}) => {
    if (eventType === 'timer') {
      room.clients.forEach((client) => {
        sendJson(client.ws, {
          type: 'GAME_TIMER',
          timeRemaining: state.timeRemaining,
          isPaused: state.isPaused
        });
      });
      return;
    }

    if (eventType === 'info_bursa_revealed') {
      room.clients.forEach((client) => {
        if (client.seatId === payload.playerId) {
          sendJson(client.ws, {
            type: 'INFO_BURSA_PEEK',
            peeked: payload.peeked,
            bonusCoins: payload.bonusCoins || 2
          });
        }
      });
      return;
    }

    if (eventType === 'board_shuffled') {
      broadcastRoomState(room, { boardShuffled: true });
      return;
    }

    if (!room.started && state.phase === 'LOBBY') {
      broadcastRoomState(room);
      return;
    }

    const roomData = serializeRoom(room);
    room.clients.forEach((client) => {
      sendJson(client.ws, {
        type: 'GAME_STATE',
        eventType,
        payload,
        mySeatId: client.seatId,
        room: roomData,
        state: sanitizeGameStateForSeat(state, client.seatId)
      });
    });
  });
}

function createRoomInstance() {
  const code = generateRoomCode();
  const engine = new StocklabEngine({ headless: true });
  const room = {
    code,
    hostClientId: null,
    settings: { timerMode: 'PRACTICE', aiSpeed: 'NORMAL' },
    seats: [null, null, null, null, null],
    engine,
    started: false,
    clients: new Map(),
    cleanupTimer: null
  };
  attachEngineListeners(room);
  rooms.set(code, room);
  return room;
}

function scheduleRoomCleanupIfEmpty(room) {
  if (room.clients.size > 0) return;
  if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  const delayMs = room.started ? 120000 : 15000;
  room.cleanupTimer = setTimeout(() => {
    if (room.clients.size === 0) {
      room.engine.clearTimers();
      rooms.delete(room.code);
    }
  }, delayMs);
}

function handleClientLeave(client, explicitLeave = false) {
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;

  room.clients.delete(client.id);
  const seatIdx = client.seatId;
  client.seatId = null;

  if (!room.started) {
    if (explicitLeave) {
      if (seatIdx !== null && room.seats[seatIdx]) {
        room.seats[seatIdx] = null;
      }
      if (room.hostClientId === client.id) {
        const nextHost = Array.from(room.clients.values()).sort((a, b) => a.seatId - b.seatId)[0];
        room.hostClientId = nextHost ? nextHost.id : null;
        if (nextHost && room.seats[nextHost.seatId]) {
          room.seats[nextHost.seatId].isHost = true;
        }
      }
    } else {
      if (seatIdx !== null && room.seats[seatIdx]) {
        room.seats[seatIdx].connected = false;
      }
      if (room.hostClientId === client.id) {
        const nextHost = Array.from(room.clients.values()).sort((a, b) => a.seatId - b.seatId)[0];
        if (nextHost) {
          room.hostClientId = nextHost.id;
        }
      }
    }
    if (room.clients.size === 0) {
      scheduleRoomCleanupIfEmpty(room);
    } else {
      broadcastRoomState(room);
    }
  } else {
    if (seatIdx !== null && room.seats[seatIdx]) {
      room.seats[seatIdx].connected = false;
      room.engine.setPlayerDisconnected(seatIdx, true);
    }
    if (room.hostClientId === client.id) {
      const nextHost = Array.from(room.clients.values()).sort((a, b) => a.seatId - b.seatId)[0];
      if (nextHost) room.hostClientId = nextHost.id;
    }
    broadcastRoomState(room);
    scheduleRoomCleanupIfEmpty(room);
  }
}

// ==================== HTTP STATIC FILE SERVER ====================
const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (reqUrl.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, lanUrls: getLanUrls() }));
    return;
  }

  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/') relPath = '/index.html';

  const safePath = path.normalize(relPath).replace(/^(\.\.[\/\\])+/, '');
  const fullPath = path.join(ROOT_DIR, safePath);

  if (!fullPath.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
});

// ==================== WEBSOCKET MULTIPLAYER GATEWAY ====================
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const client = {
    id: crypto.randomBytes(6).toString('hex'),
    persistentId: null,
    ws,
    roomCode: null,
    seatId: null
  };

  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  sendJson(ws, { type: 'HELLO', clientId: client.id });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      sendJson(ws, { type: 'ACTION_ERROR', reason: 'Format pesan tidak valid.' });
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'CREATE_ROOM') {
      handleClientLeave(client);
      const room = createRoomInstance();
      const name = sanitizeName(msg.name, 'Host');
      const avatar = sanitizeAvatar(msg.avatar);
      if (msg.persistentId) client.persistentId = String(msg.persistentId);

      if (msg.timerMode === 'OFFICIAL' || msg.timerMode === 'PRACTICE') {
        room.settings.timerMode = msg.timerMode;
      }
      if (msg.aiSpeed === 'FAST' || msg.aiSpeed === 'NORMAL') {
        room.settings.aiSpeed = msg.aiSpeed;
      }

      room.hostClientId = client.id;
      room.seats[0] = {
        persistentId: client.persistentId || client.id,
        name,
        initials: name.slice(0, 2).toUpperCase(),
        avatar,
        isHost: true,
        connected: true
      };
      client.roomCode = room.code;
      client.seatId = 0;
      room.clients.set(client.id, client);

      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'JOIN_ROOM') {
      const code = normalizeRoomCode(msg.roomCode);
      const room = rooms.get(code);
      if (!room) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: `Room "${code || msg.roomCode}" tidak ditemukan.` });
        return;
      }
      if (msg.persistentId) client.persistentId = String(msg.persistentId);
      const reqPid = client.persistentId;
      const cleanReqName = sanitizeName(msg.name, '');

      // Check returning player by persistentId or disconnected seat name
      let reclaimIdx = reqPid
        ? room.seats.findIndex((s) => s && s.persistentId === reqPid)
        : -1;
      if (reclaimIdx === -1 && room.started && cleanReqName) {
        reclaimIdx = room.seats.findIndex(
          (s) => s && !s.connected && s.name.toLowerCase() === cleanReqName.toLowerCase()
        );
      }

      if (reclaimIdx !== -1 && room.seats[reclaimIdx]) {
        handleClientLeave(client);
        if (room.cleanupTimer) {
          clearTimeout(room.cleanupTimer);
          room.cleanupTimer = null;
        }
        const seat = room.seats[reclaimIdx];
        seat.persistentId = reqPid || seat.persistentId;
        seat.connected = true;
        if (cleanReqName) {
          seat.name = cleanReqName;
          seat.initials = cleanReqName.slice(0, 2).toUpperCase();
        }
        const reqAvatar = sanitizeAvatar(msg.avatar);
        if (reqAvatar !== null) seat.avatar = reqAvatar;

        client.roomCode = room.code;
        client.seatId = reclaimIdx;
        room.clients.set(client.id, client);
        if (seat.isHost) room.hostClientId = client.id;

        if (room.started) {
          const p = room.engine.state.players[reclaimIdx];
          if (p) {
            p.name = seat.name;
            p.initials = seat.initials;
            p.avatar = seat.avatar;
            p.isDisconnected = false;
          }
          sendJson(ws, {
            type: 'GAME_STATE',
            eventType: 'reconnect',
            payload: {},
            mySeatId: reclaimIdx,
            room: serializeRoom(room),
            state: sanitizeGameStateForSeat(room.engine.state, reclaimIdx)
          });
        } else {
          broadcastRoomState(room);
        }
        return;
      }

      if (room.started) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: `Pertandingan di Room ${code} sudah dimulai.` });
        return;
      }
      const openSeat = room.seats.findIndex((s) => s === null);
      if (openSeat === -1) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: `Room ${code} sudah penuh (maksimal 5 pemain).` });
        return;
      }

      handleClientLeave(client);
      if (room.cleanupTimer) {
        clearTimeout(room.cleanupTimer);
        room.cleanupTimer = null;
      }

      const name = sanitizeName(msg.name, `Investor ${openSeat + 1}`);
      const avatar = sanitizeAvatar(msg.avatar);
      room.seats[openSeat] = {
        persistentId: reqPid || client.id,
        name,
        initials: name.slice(0, 2).toUpperCase(),
        avatar,
        isHost: false,
        connected: true
      };
      client.roomCode = room.code;
      client.seatId = openSeat;
      room.clients.set(client.id, client);

      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'LEAVE_ROOM') {
      handleClientLeave(client, true);
      sendJson(ws, { type: 'LEFT_ROOM' });
      return;
    }

    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (!room) {
      sendJson(ws, { type: 'ACTION_ERROR', reason: 'Anda belum terhubung ke dalam Room.' });
      return;
    }

    if (msg.type === 'UPDATE_PROFILE') {
      const seat = room.seats[client.seatId];
      if (!seat) return;
      const name = sanitizeName(msg.name, seat.name);
      const avatar = msg.avatar === null ? null : (sanitizeAvatar(msg.avatar) ?? seat.avatar);
      seat.name = name;
      seat.initials = name.slice(0, 2).toUpperCase();
      seat.avatar = avatar;

      if (room.started && room.engine.state.players[client.seatId]) {
        const p = room.engine.state.players[client.seatId];
        p.name = seat.name;
        p.initials = seat.initials;
        p.avatar = seat.avatar;
        room.engine.emit('update');
      } else {
        broadcastRoomState(room);
      }
      return;
    }

    if (msg.type === 'UPDATE_SETTINGS') {
      if (room.hostClientId !== client.id || room.started) return;
      if (msg.timerMode === 'OFFICIAL' || msg.timerMode === 'PRACTICE') {
        room.settings.timerMode = msg.timerMode;
      }
      if (msg.aiSpeed === 'FAST' || msg.aiSpeed === 'NORMAL') {
        room.settings.aiSpeed = msg.aiSpeed;
      }
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'SHUFFLE_BOARDS') {
      if (room.hostClientId !== client.id || room.started) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: 'Hanya Host yang dapat mengacak papan sebelum pertandingan.' });
        return;
      }
      room.engine.shuffleBoardLayout();
      return;
    }

    if (msg.type === 'START_MATCH') {
      if (room.hostClientId !== client.id) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: 'Hanya Host Room yang dapat memulai pertandingan.' });
        return;
      }
      if (room.started) return;

      room.started = true;
      const seatsPayload = room.seats.map((s) =>
        s
          ? { isHuman: true, name: s.name, avatar: s.avatar, isHost: s.isHost, isDisconnected: false }
          : null
      );

      room.engine.startMatch({
        roomCode: room.code,
        timerMode: room.settings.timerMode,
        aiSpeed: room.settings.aiSpeed,
        preserveBoardLayout: true,
        seats: seatsPayload
      });
      return;
    }

    if (msg.type === 'REMATCH') {
      if (room.hostClientId !== client.id) {
        sendJson(ws, { type: 'ACTION_ERROR', reason: 'Hanya Host Room yang dapat membuka lobi rematch.' });
        return;
      }
      room.started = false;
      room.engine.resetToLobby();
      // Remove disconnected guests on rematch
      room.seats.forEach((s, idx) => {
        if (s && !s.connected) room.seats[idx] = null;
      });
      broadcastRoomState(room, { rematch: true });
      return;
    }

    // ==================== IN-GAME AUTHORITATIVE ACTIONS ====================
    if (!room.started) return;

    let res = { ok: false, reason: 'Aksi tidak dikenal.' };
    if (msg.type === 'SUBMIT_BID') {
      res = room.engine.submitBid(client.seatId, Number(msg.amount));
    } else if (msg.type === 'SAVE_CARD') {
      res = room.engine.saveSelectedCard(client.seatId, Number(msg.cardIdx));
    } else if (msg.type === 'ACTIVATE_CARD') {
      res = room.engine.activateSelectedCard(client.seatId, Number(msg.cardIdx), msg.effectParams || {});
    } else if (msg.type === 'SELL_SHARES') {
      res = room.engine.executeSell(client.seatId, msg.sectorId, Number(msg.quantity));
    } else if (msg.type === 'SKIP_SELL') {
      res = room.engine.skipSell(client.seatId);
    } else if (msg.type === 'TAKE_DEBT') {
      res = room.engine.takeDebtCard(client.seatId);
    } else if (msg.type === 'PROCEED_ECONOMY') {
      if (room.hostClientId !== client.id) {
        res = { ok: false, reason: 'Hanya Host Room yang dapat mempercepat lanjut ke ronde berikutnya.' };
      } else {
        room.engine.proceedAfterEconomy();
        res = { ok: true };
      }
    }

    if (res && !res.ok && res.reason) {
      sendJson(ws, { type: 'ACTION_ERROR', reason: res.reason });
    }
  });

  ws.on('close', () => {
    handleClientLeave(client);
  });
});

// Ping heartbeat to detect dropped mobile/LAN connections cleanly
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  const lan = getLanUrls();
  console.log(`Virtual Stocklab KSPM SV IPB Server running on http://localhost:${PORT}`);
  if (lan.length > 0) {
    console.log(`LAN multiplayer URLs: ${lan.join(', ')}`);
  }
});
