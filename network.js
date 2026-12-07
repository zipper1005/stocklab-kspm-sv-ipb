/**
 * HYBRID ONLINE MULTIPLAYER CLIENT — VIRTUAL STOCKLAB KSPM SV IPB
 * Automatically uses native server WebSocket (`server.js`) when available,
 * or falls back seamlessly to Host-Authoritative WSS Cloud Relay (MQTT 3.1.1 over WebSocket)
 * on static HTTPS hosts such as GitHub Pages.
 * Includes tab-scoped session persistence so refreshing the page restores the Room/Match.
 */

(function (global) {
  const Stocklab = (global.Stocklab = global.Stocklab || {});

  const DEFAULT_BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  const TOPIC_ROOT = 'kspm-sv-ipb/stocklab/v2/r';
  const SEAT_COLORS = ['#818CF8', '#F59E0B', '#10B981', '#3B82F6', '#F472B6'];
  const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const CLIENT_ID_KEY = 'stocklab_kspm_client_id';
  const SESSION_KEY = 'stocklab_kspm_online_session';
  const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

  const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

  function utf8Encode(str) {
    if (textEncoder) return textEncoder.encode(String(str));
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(String(str), 'utf8'));
    throw new Error('UTF-8 encoder unavailable');
  }

  function utf8Decode(bytes) {
    if (textDecoder) return textDecoder.decode(bytes);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('utf8');
    throw new Error('UTF-8 decoder unavailable');
  }

  function randomId(prefix = 'sl_') {
    return prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
  }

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
    let suffix = '';
    for (let i = 0; i < 3; i++) {
      suffix += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    return `IPB-${suffix}`;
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
    return state;
  }

  function resolveWebSocketCtor(explicit) {
    if (explicit) return explicit;
    if (typeof global.WebSocket === 'function') return global.WebSocket;
    if (typeof require === 'function') {
      try {
        return require('ws');
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  function resolveEngineCtor(explicit) {
    if (explicit) return explicit;
    if (Stocklab.StocklabEngine) return Stocklab.StocklabEngine;
    if (typeof require === 'function') {
      try {
        return require('./engine.js');
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  // ==================== MINIMAL MQTT 3.1.1 OVER WSS ====================
  function encodeVarLen(len) {
    const out = [];
    let x = len;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 0x80;
      out.push(b);
    } while (x > 0);
    return out;
  }

  function encodeMqttString(str) {
    const bytes = utf8Encode(str);
    const len = bytes.length;
    const out = new Uint8Array(2 + len);
    out[0] = (len >> 8) & 0xff;
    out[1] = len & 0xff;
    out.set(bytes, 2);
    return out;
  }

  function buildPacket(headerByte, parts) {
    let remLen = 0;
    for (let i = 0; i < parts.length; i++) remLen += parts[i].length;
    const varLen = encodeVarLen(remLen);
    const out = new Uint8Array(1 + varLen.length + remLen);
    out[0] = headerByte;
    let offset = 1;
    for (let i = 0; i < varLen.length; i++) out[offset++] = varLen[i];
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], offset);
      offset += parts[i].length;
    }
    return out;
  }

  class MiniMqttClient {
    constructor(opts = {}) {
      this.brokers = opts.brokers || DEFAULT_BROKERS;
      this.WebSocketCtor = resolveWebSocketCtor(opts.WebSocket);
      this.clientId = opts.clientId || randomId('sl_');
      this.ws = null;
      this.connected = false;
      this.destroyed = false;
      this.brokerIdx = 0;
      this.packetId = 1;
      this.rxBuf = new Uint8Array(0);
      this.subscriptions = new Map(); // topic -> Set<fn>
      this.pingTimer = null;
      this.connackTimer = null;
      this.reconnectTimer = null;
      this.onConnect = null;
      this.onDisconnect = null;
    }

    nextPacketId() {
      this.packetId = (this.packetId % 65534) + 1;
      return this.packetId;
    }

    connect() {
      if (this.destroyed || !this.WebSocketCtor) return;
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;

      const url = this.brokers[this.brokerIdx % this.brokers.length];
      this.rxBuf = new Uint8Array(0);
      let ws;
      try {
        ws = new this.WebSocketCtor(url, ['mqtt']);
        ws.binaryType = 'arraybuffer';
      } catch (err) {
        this.scheduleFailover();
        return;
      }

      this.ws = ws;
      let opened = false;

      clearTimeout(this.connackTimer);
      this.connackTimer = setTimeout(() => {
        if (!this.connected && this.ws === ws) {
          try { ws.close(); } catch (e) {}
        }
      }, 4500);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        opened = true;
        const varHeader = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 30]);
        const payload = encodeMqttString(this.clientId);
        this.sendRaw(buildPacket(0x10, [varHeader, payload]));
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        this.handleBinaryData(ev.data);
      };

      ws.onerror = () => {};

      ws.onclose = () => {
        if (this.ws !== ws) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.ws = null;
        clearTimeout(this.connackTimer);
        clearInterval(this.pingTimer);
        if (wasConnected && this.onDisconnect) this.onDisconnect();
        if (!this.destroyed) {
          if (!opened || !wasConnected) {
            this.brokerIdx = (this.brokerIdx + 1) % this.brokers.length;
          }
          this.scheduleReconnect(wasConnected ? 1800 : 800);
        }
      };
    }

    scheduleFailover() {
      this.brokerIdx = (this.brokerIdx + 1) % this.brokers.length;
      this.scheduleReconnect(1000);
    }

    scheduleReconnect(delayMs) {
      clearTimeout(this.reconnectTimer);
      if (this.destroyed) return;
      this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
    }

    sendRaw(bytes) {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(bytes);
        return true;
      }
      return false;
    }

    appendRx(chunk) {
      let arr;
      if (chunk instanceof ArrayBuffer) {
        arr = new Uint8Array(chunk);
      } else if (ArrayBuffer.isView(chunk)) {
        arr = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      } else {
        return;
      }
      if (this.rxBuf.length === 0) {
        this.rxBuf = arr;
      } else {
        const merged = new Uint8Array(this.rxBuf.length + arr.length);
        merged.set(this.rxBuf, 0);
        merged.set(arr, this.rxBuf.length);
        this.rxBuf = merged;
      }
    }

    handleBinaryData(data) {
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        data.arrayBuffer().then((buf) => this.handleBinaryData(buf));
        return;
      }
      this.appendRx(data);

      while (this.rxBuf.length >= 2) {
        let multiplier = 1;
        let remLen = 0;
        let pos = 1;
        let incomplete = false;

        while (true) {
          if (pos >= this.rxBuf.length) {
            incomplete = true;
            break;
          }
          const digit = this.rxBuf[pos++];
          remLen += (digit & 0x7f) * multiplier;
          multiplier *= 128;
          if ((digit & 0x80) === 0) break;
          if (pos > 4) {
            this.rxBuf = new Uint8Array(0);
            return;
          }
        }
        if (incomplete || this.rxBuf.length < pos + remLen) break;

        const firstByte = this.rxBuf[0];
        const body = this.rxBuf.subarray(pos, pos + remLen);
        this.rxBuf = this.rxBuf.subarray(pos + remLen);

        this.dispatchPacket(firstByte, body);
      }
    }

    dispatchPacket(firstByte, body) {
      const pType = (firstByte >> 4) & 0x0f;
      const flags = firstByte & 0x0f;

      if (pType === 2) {
        clearTimeout(this.connackTimer);
        const returnCode = body.length >= 2 ? body[1] : 1;
        if (returnCode === 0) {
          this.connected = true;
          clearInterval(this.pingTimer);
          this.pingTimer = setInterval(() => {
            if (this.connected) this.sendRaw(new Uint8Array([0xc0, 0x00]));
          }, 20000);

          this.subscriptions.forEach((_cbs, topic) => {
            this.sendSubscribe(topic);
          });
          if (this.onConnect) this.onConnect();
        } else {
          try { this.ws.close(); } catch (e) {}
        }
      } else if (pType === 3) {
        if (body.length < 2) return;
        const qos = (flags >> 1) & 0x03;
        const topicLen = (body[0] << 8) | body[1];
        if (body.length < 2 + topicLen) return;
        const topic = utf8Decode(body.subarray(2, 2 + topicLen));
        let pOffset = 2 + topicLen;
        if (qos > 0) pOffset += 2;
        const payloadText = utf8Decode(body.subarray(pOffset));

        const listeners = this.subscriptions.get(topic);
        if (listeners) {
          listeners.forEach((cb) => {
            try { cb(payloadText, topic); } catch (e) {}
          });
        }
      }
    }

    sendSubscribe(topic) {
      if (!this.connected) return;
      const pid = this.nextPacketId();
      const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
      const topicStr = encodeMqttString(topic);
      const qosByte = new Uint8Array([0x00]);
      this.sendRaw(buildPacket(0x82, [pidBytes, topicStr, qosByte]));
    }

    sendUnsubscribe(topic) {
      if (!this.connected) return;
      const pid = this.nextPacketId();
      const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
      const topicStr = encodeMqttString(topic);
      this.sendRaw(buildPacket(0xa2, [pidBytes, topicStr]));
    }

    subscribe(topic, cb) {
      let set = this.subscriptions.get(topic);
      const isNew = !set;
      if (!set) {
        set = new Set();
        this.subscriptions.set(topic, set);
      }
      set.add(cb);
      if (isNew && this.connected) {
        this.sendSubscribe(topic);
      }
    }

    unsubscribe(topic, cb) {
      const set = this.subscriptions.get(topic);
      if (!set) return;
      if (cb) set.delete(cb);
      else set.clear();
      if (set.size === 0) {
        this.subscriptions.delete(topic);
        this.sendUnsubscribe(topic);
      }
    }

    publish(topic, jsonObj) {
      if (!this.connected) return false;
      const topicBytes = encodeMqttString(topic);
      const payloadBytes = utf8Encode(typeof jsonObj === 'string' ? jsonObj : JSON.stringify(jsonObj));
      return this.sendRaw(buildPacket(0x30, [topicBytes, payloadBytes]));
    }

    close() {
      this.destroyed = true;
      clearTimeout(this.connackTimer);
      clearTimeout(this.reconnectTimer);
      clearInterval(this.pingTimer);
      if (this.ws) {
        try {
          if (this.connected) this.sendRaw(new Uint8Array([0xe0, 0x00]));
          this.ws.close();
        } catch (e) {}
        this.ws = null;
      }
      this.connected = false;
    }
  }

  // ==================== HYBRID NETWORK CLIENT ====================
  class NetworkClient {
    constructor(opts = {}) {
      this.opts = opts;
      this.WebSocketCtor = resolveWebSocketCtor(opts.WebSocket);
      this.EngineCtor = resolveEngineCtor(opts.Engine);
      this.forcedTransport = opts.transport || null; // 'WS' | 'RELAY' | null (auto)
      this.transport = null; // 'WS' | 'RELAY'
      this.storage = opts.storage !== undefined
        ? opts.storage
        : (typeof global.sessionStorage !== 'undefined' ? global.sessionStorage : null);

      this.ws = null;
      this.mqtt = null;
      this.connected = false;
      this.connecting = false;
      this.clientId = this.loadOrCreateClientId();

      this.mode = 'SOLO'; // 'SOLO' | 'ONLINE'
      this.room = null;
      this.mySeatId = 0;
      this.lastState = null;
      this.lastProfile = { name: 'Pemain', avatar: null };
      this.reconnectTimer = null;
      this.pendingQueue = [];
      this.sessionRestoredOnce = false;
      this.isRejoining = false;

      // Relay state
      this.relayRoom = null;
      this.guestListenTopic = null;
      this.guestJoinTimer = null;
      this.guestRetryTimer1 = null;
      this.guestRetryTimer2 = null;

      this.handlers = {
        onConnectionChange: null,
        onRoomState: null,
        onGameState: null,
        onGameTimer: null,
        onInfoBursaPeek: null,
        onLeftRoom: null,
        onError: null
      };
    }

    loadOrCreateClientId() {
      try {
        if (this.storage) {
          const existing = this.storage.getItem(CLIENT_ID_KEY);
          if (existing && /^sl_[a-z0-9]+$/i.test(existing)) {
            return existing;
          }
          const created = randomId('sl_');
          this.storage.setItem(CLIENT_ID_KEY, created);
          return created;
        }
      } catch (e) {}
      return randomId('sl_');
    }

    saveSession(data) {
      if (!this.storage) return;
      try {
        this.storage.setItem(SESSION_KEY, JSON.stringify({ ...data, updatedAt: Date.now() }));
      } catch (e) {}
    }

    loadSavedSession() {
      if (!this.storage) return null;
      try {
        const raw = this.storage.getItem(SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.roomCode || !parsed.updatedAt) return null;
        if (Date.now() - parsed.updatedAt > SESSION_TTL_MS) {
          this.clearSavedSession();
          return null;
        }
        return parsed;
      } catch (e) {
        return null;
      }
    }

    clearSavedSession() {
      if (!this.storage) return;
      try {
        this.storage.removeItem(SESSION_KEY);
      } catch (e) {}
    }

    canUseNetwork() {
      return Boolean(this.WebSocketCtor);
    }

    canUseNativeHttp() {
      return Boolean(
        global.location &&
        (global.location.protocol === 'http:' || global.location.protocol === 'https:')
      );
    }

    isOnline() {
      return this.mode === 'ONLINE' && Boolean(this.room);
    }

    isHost() {
      return this.isOnline() && this.room.hostSeatId === this.mySeatId;
    }

    getInviteCodeFromUrl() {
      try {
        const params = new URLSearchParams(global.location.search || '');
        return (params.get('room') || '').toUpperCase().trim();
      } catch (e) {
        return '';
      }
    }

    async detectNativeServer() {
      if (this.forcedTransport === 'WS') return true;
      if (this.forcedTransport === 'RELAY') return false;
      if (!this.canUseNativeHttp() || typeof global.fetch !== 'function') return false;

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 1400) : null;
      try {
        const res = await global.fetch(`${global.location.origin}/api/health`, {
          cache: 'no-store',
          signal: controller ? controller.signal : undefined
        });
        if (!res.ok) return false;
        const data = await res.json();
        return Boolean(data && data.ok);
      } catch (e) {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async connect() {
      if (!this.canUseNetwork()) {
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'file');
        return;
      }
      if (this.connected || this.connecting) return;
      this.connecting = true;

      const useNativeWs = await this.detectNativeServer();
      this.connecting = false;

      if (useNativeWs) {
        this.connectNativeWs();
      } else {
        this.connectCloudRelay();
      }
    }

    connectNativeWs() {
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
      this.transport = 'WS';

      const wsProto = global.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${wsProto}//${global.location.host}`;
      try {
        this.ws = new this.WebSocketCtor(url);
      } catch (err) {
        this.connectCloudRelay();
        return;
      }

      this.ws.onopen = () => {
        this.connected = true;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(true, 'ws');
        this.flushPendingQueue();
        this.tryRestoreSavedSession();
      };

      this.ws.onclose = () => {
        this.connected = false;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'closed');
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          if (this.canUseNetwork()) this.connectNativeWs();
        }, 3000);
      };

      this.ws.onerror = () => {};

      this.ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : utf8Decode(new Uint8Array(ev.data)));
        } catch (e) {
          return;
        }
        this.handleServerMessage(msg);
      };
    }

    connectCloudRelay() {
      this.transport = 'RELAY';
      if (this.mqtt) {
        if (!this.mqtt.connected) this.mqtt.connect();
        return;
      }

      this.mqtt = new MiniMqttClient({
        brokers: this.opts.brokers || DEFAULT_BROKERS,
        WebSocket: this.WebSocketCtor,
        clientId: this.clientId
      });

      this.mqtt.onConnect = () => {
        this.connected = true;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(true, 'relay');
        this.flushPendingQueue();
        this.tryRestoreSavedSession();
      };

      this.mqtt.onDisconnect = () => {
        this.connected = false;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'closed');
      };

      this.mqtt.connect();
    }

    tryRestoreSavedSession() {
      if (this.sessionRestoredOnce || this.isOnline()) return;
      this.sessionRestoredOnce = true;

      const saved = this.loadSavedSession();
      if (!saved) return;

      if (saved.role === 'HOST' && this.transport === 'RELAY') {
        this.restoreRelayHostSession(saved);
      } else if (saved.roomCode) {
        this.isRejoining = true;
        this.joinRoom(saved.roomCode, {
          name: saved.name || this.lastProfile.name || 'Pemain',
          avatar: saved.avatar !== undefined ? saved.avatar : this.lastProfile.avatar,
          rejoin: true
        });
      }
    }

    flushPendingQueue() {
      while (this.pendingQueue.length > 0 && this.connected) {
        const next = this.pendingQueue.shift();
        this.dispatchOutgoing(next);
      }
    }

    persistGuestSession(room, mySeatId) {
      if (!room || this.relayRoom) return;
      const mySeat = room.seats && room.seats[mySeatId];
      const name = (mySeat && mySeat.name) || this.lastProfile.name || 'Pemain';
      const avatar = mySeat && mySeat.avatar !== undefined ? mySeat.avatar : this.lastProfile.avatar;
      this.saveSession({
        role: 'GUEST',
        roomCode: room.code,
        mySeatId,
        name,
        avatar: avatar || null
      });
    }

    handleServerMessage(msg) {
      if (!msg || !msg.type) return;

      if (msg.type === 'HELLO') {
        // Keep tab-scoped persistent clientId for reliable refresh reconnection
      } else if (msg.type === 'ROOM_STATE') {
        clearTimeout(this.guestJoinTimer);
        clearTimeout(this.guestRetryTimer1);
        clearTimeout(this.guestRetryTimer2);
        this.isRejoining = false;
        this.mode = 'ONLINE';
        this.room = msg.room;
        this.mySeatId = msg.mySeatId;
        if (msg.rematch) this.lastState = null;
        this.persistGuestSession(msg.room, msg.mySeatId);
        if (this.handlers.onRoomState) this.handlers.onRoomState(msg);
      } else if (msg.type === 'GAME_STATE') {
        clearTimeout(this.guestJoinTimer);
        clearTimeout(this.guestRetryTimer1);
        clearTimeout(this.guestRetryTimer2);
        this.isRejoining = false;
        this.mode = 'ONLINE';
        this.room = msg.room || this.room;
        this.mySeatId = typeof msg.mySeatId === 'number' ? msg.mySeatId : this.mySeatId;
        this.lastState = msg.state;
        if (this.room) this.persistGuestSession(this.room, this.mySeatId);
        if (this.handlers.onGameState) this.handlers.onGameState(msg.state, msg.eventType, msg.payload || {});
      } else if (msg.type === 'GAME_TIMER') {
        if (this.lastState) {
          this.lastState.timeRemaining = msg.timeRemaining;
          this.lastState.isPaused = msg.isPaused;
        }
        if (this.handlers.onGameTimer) this.handlers.onGameTimer(msg);
      } else if (msg.type === 'INFO_BURSA_PEEK') {
        if (this.handlers.onInfoBursaPeek) this.handlers.onInfoBursaPeek(msg);
      } else if (msg.type === 'LEFT_ROOM') {
        this.isRejoining = false;
        this.clearSavedSession();
        this.resetOnlineState();
        if (this.handlers.onLeftRoom) this.handlers.onLeftRoom();
      } else if (msg.type === 'ACTION_ERROR') {
        clearTimeout(this.guestJoinTimer);
        clearTimeout(this.guestRetryTimer1);
        clearTimeout(this.guestRetryTimer2);
        if (this.isRejoining) {
          this.isRejoining = false;
          this.clearSavedSession();
        }
        if (this.handlers.onError) this.handlers.onError(msg.reason || 'Aksi gagal.');
      }
    }

    send(data) {
      if (!this.canUseNetwork()) {
        if (this.handlers.onError) {
          this.handlers.onError('Browser tidak mendukung koneksi WebSocket.');
        }
        return false;
      }
      if (!this.connected) {
        this.pendingQueue.push(data);
        this.connect();
        return true;
      }
      return this.dispatchOutgoing(data);
    }

    dispatchOutgoing(data) {
      if (this.transport === 'WS') {
        if (this.ws && this.ws.readyState === 1) {
          this.ws.send(JSON.stringify({ ...data, persistentId: this.clientId }));
          return true;
        }
        return false;
      }
      return this.dispatchRelayMessage(data);
    }

    // ==================== CLOUD RELAY ROOM ENGINE (HOST + GUEST) ====================
    serializeRelayRoom(room) {
      return {
        code: room.code,
        hostSeatId: 0,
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
            isHost: idx === 0,
            connected: Boolean(seat.connected)
          };
        })
      };
    }

    saveRelayHostSnapshot(room, force = true) {
      if (!room) return;
      const now = Date.now();
      if (!force && room._lastSaveAt && now - room._lastSaveAt < 2500) return;
      room._lastSaveAt = now;
      this.saveSession({
        role: 'HOST',
        roomCode: room.code,
        started: room.started,
        settings: { ...room.settings },
        seats: room.seats.map((s) => (s ? { ...s } : null)),
        engineState: room.engine.state
      });
    }

    deliverRelayToSeat(room, seatId, msg) {
      const seat = room.seats[seatId];
      if (!seat) return;
      if (seatId === 0 || seat.clientId === this.clientId) {
        this.handleServerMessage(msg);
      } else if (this.mqtt && seat.connected) {
        this.mqtt.publish(`${TOPIC_ROOT}/${room.code}/to/${seat.clientId}`, msg);
      }
    }

    broadcastRelayRoomState(room, extra = {}) {
      this.saveRelayHostSnapshot(room, true);
      const roomData = this.serializeRelayRoom(room);
      room.seats.forEach((seat, idx) => {
        if (!seat) return;
        this.deliverRelayToSeat(room, idx, {
          type: 'ROOM_STATE',
          mySeatId: idx,
          room: roomData,
          ...extra
        });
      });
    }

    attachRelayEngineListeners(room) {
      room.engine.subscribe((state, eventType, payload = {}) => {
        if (this.relayRoom !== room) return;

        if (eventType === 'timer') {
          this.saveRelayHostSnapshot(room, false);
          room.seats.forEach((seat, idx) => {
            if (seat) {
              this.deliverRelayToSeat(room, idx, {
                type: 'GAME_TIMER',
                timeRemaining: state.timeRemaining,
                isPaused: state.isPaused
              });
            }
          });
          return;
        }

        this.saveRelayHostSnapshot(room, true);

        if (eventType === 'info_bursa_revealed') {
          this.deliverRelayToSeat(room, payload.playerId, {
            type: 'INFO_BURSA_PEEK',
            peeked: payload.peeked,
            bonusCoins: payload.bonusCoins || 2
          });
          return;
        }

        if (eventType === 'board_shuffled') {
          this.broadcastRelayRoomState(room, { boardShuffled: true });
          return;
        }

        if (!room.started && state.phase === 'LOBBY') {
          this.broadcastRelayRoomState(room);
          return;
        }

        const roomData = this.serializeRelayRoom(room);
        room.seats.forEach((seat, idx) => {
          if (!seat) return;
          this.deliverRelayToSeat(room, idx, {
            type: 'GAME_STATE',
            eventType,
            payload,
            mySeatId: idx,
            room: roomData,
            state: sanitizeGameStateForSeat(state, idx)
          });
        });
      });

      room.hostHandler = (rawText) => {
        let incoming;
        try { incoming = JSON.parse(rawText); } catch (e) { return; }
        if (!incoming || typeof incoming.type !== 'string') return;
        this.processHostRelayIncoming(room, incoming);
      };
    }

    cleanupRelayRoom() {
      if (this.relayRoom) {
        const room = this.relayRoom;
        room.engine.clearTimers();
        if (this.mqtt && room.hostTopic) {
          this.mqtt.unsubscribe(room.hostTopic, room.hostHandler);
        }
        this.relayRoom = null;
      }
      if (this.guestListenTopic && this.mqtt) {
        this.mqtt.unsubscribe(this.guestListenTopic);
        this.guestListenTopic = null;
      }
      clearTimeout(this.guestJoinTimer);
      clearTimeout(this.guestRetryTimer1);
      clearTimeout(this.guestRetryTimer2);
    }

    createRelayRoom(msg) {
      const EngineCtor = this.EngineCtor || resolveEngineCtor();
      if (!EngineCtor) {
        this.handleServerMessage({ type: 'ACTION_ERROR', reason: 'Engine StockLab tidak tersedia.' });
        return;
      }

      this.cleanupRelayRoom();
      this.sessionRestoredOnce = true;

      const code = generateRoomCode();
      const engine = new EngineCtor({ headless: true });
      const name = sanitizeName(msg.name, 'Host');
      const avatar = sanitizeAvatar(msg.avatar);
      this.lastProfile = { name, avatar };

      const room = {
        code,
        engine,
        started: false,
        _lastSaveAt: 0,
        settings: {
          timerMode: msg.timerMode === 'OFFICIAL' ? 'OFFICIAL' : 'PRACTICE',
          aiSpeed: msg.aiSpeed === 'FAST' ? 'FAST' : 'NORMAL'
        },
        seats: [
          {
            clientId: this.clientId,
            name,
            initials: name.slice(0, 2).toUpperCase(),
            avatar,
            isHost: true,
            connected: true
          },
          null,
          null,
          null,
          null
        ],
        clientsById: new Map([[this.clientId, 0]]),
        hostTopic: `${TOPIC_ROOT}/${code}/to-host`,
        hostHandler: null
      };

      this.attachRelayEngineListeners(room);
      this.relayRoom = room;
      if (this.mqtt) {
        this.mqtt.subscribe(room.hostTopic, room.hostHandler);
      }
      this.broadcastRelayRoomState(room);
    }

    restoreRelayHostSession(saved) {
      const EngineCtor = this.EngineCtor || resolveEngineCtor();
      if (!EngineCtor || !saved || !saved.roomCode) return false;

      this.cleanupRelayRoom();

      const engine = new EngineCtor({ headless: true });
      const seats = Array.isArray(saved.seats) ? saved.seats.map((s) => (s ? { ...s } : null)) : [null, null, null, null, null];
      if (seats[0]) {
        seats[0].clientId = this.clientId;
        seats[0].connected = true;
      }

      const clientsById = new Map();
      seats.forEach((s, idx) => {
        if (s && s.clientId) clientsById.set(s.clientId, idx);
      });

      const room = {
        code: saved.roomCode,
        engine,
        started: Boolean(saved.started),
        _lastSaveAt: 0,
        settings: saved.settings || { timerMode: 'PRACTICE', aiSpeed: 'NORMAL' },
        seats,
        clientsById,
        hostTopic: `${TOPIC_ROOT}/${saved.roomCode}/to-host`,
        hostHandler: null
      };

      this.attachRelayEngineListeners(room);
      this.relayRoom = room;
      if (this.mqtt) {
        this.mqtt.subscribe(room.hostTopic, room.hostHandler);
      }

      if (room.started && saved.engineState) {
        room.engine.resumeFromSnapshot(saved.engineState);
        const roomData = this.serializeRelayRoom(room);
        room.seats.forEach((seat, idx) => {
          if (!seat) return;
          this.deliverRelayToSeat(room, idx, {
            type: 'GAME_STATE',
            eventType: 'reconnect',
            payload: {},
            mySeatId: idx,
            room: roomData,
            state: sanitizeGameStateForSeat(room.engine.state, idx)
          });
        });
        this.saveRelayHostSnapshot(room, true);
      } else {
        if (saved.engineState) {
          room.engine.state = JSON.parse(JSON.stringify(saved.engineState));
        }
        this.broadcastRelayRoomState(room);
      }
      return true;
    }

    processHostRelayIncoming(room, msg) {
      const senderId = msg.from || this.clientId;

      if (msg.type === 'JOIN_ROOM') {
        const replyTopic = `${TOPIC_ROOT}/${room.code}/to/${senderId}`;
        const cleanReqName = sanitizeName(msg.name, '');

        // 1. Check if returning client (exact clientId after refresh or reconnect)
        let reclaimSeatId = room.clientsById.get(senderId);
        if (typeof reclaimSeatId !== 'number') {
          reclaimSeatId = room.seats.findIndex((s) => s && s.clientId === senderId);
        }
        // 2. Fallback mid-game reclaim by disconnected seat name
        if (reclaimSeatId < 0 && room.started && cleanReqName) {
          reclaimSeatId = room.seats.findIndex(
            (s, idx) => idx > 0 && s && !s.connected && s.name.toLowerCase() === cleanReqName.toLowerCase()
          );
        }

        if (typeof reclaimSeatId === 'number' && reclaimSeatId >= 0 && room.seats[reclaimSeatId]) {
          const seat = room.seats[reclaimSeatId];
          seat.clientId = senderId;
          seat.connected = true;
          if (cleanReqName) {
            seat.name = cleanReqName;
            seat.initials = cleanReqName.slice(0, 2).toUpperCase();
          }
          const reqAvatar = sanitizeAvatar(msg.avatar);
          if (reqAvatar !== null) seat.avatar = reqAvatar;
          room.clientsById.set(senderId, reclaimSeatId);

          if (room.started) {
            const p = room.engine.state.players[reclaimSeatId];
            if (p) {
              p.name = seat.name;
              p.initials = seat.initials;
              p.avatar = seat.avatar;
              p.isDisconnected = false;
            }
            const roomData = this.serializeRelayRoom(room);
            this.deliverRelayToSeat(room, reclaimSeatId, {
              type: 'GAME_STATE',
              eventType: 'reconnect',
              payload: {},
              mySeatId: reclaimSeatId,
              room: roomData,
              state: sanitizeGameStateForSeat(room.engine.state, reclaimSeatId)
            });
            this.saveRelayHostSnapshot(room, true);
          } else {
            this.broadcastRelayRoomState(room);
          }
          return;
        }

        if (room.started) {
          if (this.mqtt) {
            this.mqtt.publish(replyTopic, {
              type: 'ACTION_ERROR',
              reason: `Pertandingan di Room ${room.code} sudah dimulai.`
            });
          }
          return;
        }
        const openSeat = room.seats.findIndex((s) => s === null);
        if (openSeat === -1) {
          if (this.mqtt) {
            this.mqtt.publish(replyTopic, {
              type: 'ACTION_ERROR',
              reason: `Room ${room.code} sudah penuh (maksimal 5 pemain).`
            });
          }
          return;
        }

        const name = sanitizeName(msg.name, `Investor ${openSeat + 1}`);
        const avatar = sanitizeAvatar(msg.avatar);
        room.seats[openSeat] = {
          clientId: senderId,
          name,
          initials: name.slice(0, 2).toUpperCase(),
          avatar,
          isHost: false,
          connected: true
        };
        room.clientsById.set(senderId, openSeat);
        this.broadcastRelayRoomState(room);
        return;
      }

      if (msg.type === 'LEAVE_ROOM') {
        const seatId = room.clientsById.get(senderId);
        if (senderId === this.clientId) {
          room.seats.forEach((seat, idx) => {
            if (idx > 0 && seat && seat.connected && this.mqtt) {
              this.mqtt.publish(`${TOPIC_ROOT}/${room.code}/to/${seat.clientId}`, {
                type: 'ACTION_ERROR',
                reason: `Host telah menutup Room ${room.code}.`
              });
              this.mqtt.publish(`${TOPIC_ROOT}/${room.code}/to/${seat.clientId}`, { type: 'LEFT_ROOM' });
            }
          });
          this.clearSavedSession();
          this.cleanupRelayRoom();
          this.handleServerMessage({ type: 'LEFT_ROOM' });
          return;
        }
        if (typeof seatId === 'number') {
          room.clientsById.delete(senderId);
          if (!room.started) {
            room.seats[seatId] = null;
          } else if (room.seats[seatId]) {
            room.seats[seatId].connected = false;
            room.engine.setPlayerDisconnected(seatId, true);
          }
          if (this.mqtt) {
            this.mqtt.publish(`${TOPIC_ROOT}/${room.code}/to/${senderId}`, { type: 'LEFT_ROOM' });
          }
          this.broadcastRelayRoomState(room);
        }
        return;
      }

      const seatId = room.clientsById.get(senderId);
      if (typeof seatId !== 'number' || !room.seats[seatId]) return;

      if (msg.type === 'UPDATE_PROFILE') {
        const seat = room.seats[seatId];
        const name = sanitizeName(msg.name, seat.name);
        const avatar = msg.avatar === null ? null : (sanitizeAvatar(msg.avatar) ?? seat.avatar);
        seat.name = name;
        seat.initials = name.slice(0, 2).toUpperCase();
        seat.avatar = avatar;
        if (room.started && room.engine.state.players[seatId]) {
          const p = room.engine.state.players[seatId];
          p.name = seat.name;
          p.initials = seat.initials;
          p.avatar = seat.avatar;
          room.engine.emit('update');
        } else {
          this.broadcastRelayRoomState(room);
        }
        return;
      }

      if (msg.type === 'UPDATE_SETTINGS') {
        if (seatId !== 0 || room.started) return;
        if (msg.timerMode === 'OFFICIAL' || msg.timerMode === 'PRACTICE') {
          room.settings.timerMode = msg.timerMode;
        }
        if (msg.aiSpeed === 'FAST' || msg.aiSpeed === 'NORMAL') {
          room.settings.aiSpeed = msg.aiSpeed;
        }
        this.broadcastRelayRoomState(room);
        return;
      }

      if (msg.type === 'SHUFFLE_BOARDS') {
        if (seatId !== 0 || room.started) {
          this.deliverRelayToSeat(room, seatId, {
            type: 'ACTION_ERROR',
            reason: 'Hanya Host yang dapat mengacak papan sebelum pertandingan.'
          });
          return;
        }
        room.engine.shuffleBoardLayout();
        return;
      }

      if (msg.type === 'START_MATCH') {
        if (seatId !== 0 || room.started) return;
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
        if (seatId !== 0) return;
        room.started = false;
        room.engine.resetToLobby();
        room.seats.forEach((s, idx) => {
          if (s && !s.connected) {
            room.clientsById.delete(s.clientId);
            room.seats[idx] = null;
          }
        });
        this.broadcastRelayRoomState(room, { rematch: true });
        return;
      }

      if (!room.started) return;

      let res = { ok: false, reason: 'Aksi tidak dikenal.' };
      if (msg.type === 'SUBMIT_BID') {
        res = room.engine.submitBid(seatId, Number(msg.amount));
      } else if (msg.type === 'SAVE_CARD') {
        res = room.engine.saveSelectedCard(seatId, Number(msg.cardIdx));
      } else if (msg.type === 'ACTIVATE_CARD') {
        res = room.engine.activateSelectedCard(seatId, Number(msg.cardIdx), msg.effectParams || {});
      } else if (msg.type === 'SELL_SHARES') {
        res = room.engine.executeSell(seatId, msg.sectorId, Number(msg.quantity));
      } else if (msg.type === 'SKIP_SELL') {
        res = room.engine.skipSell(seatId);
      } else if (msg.type === 'TAKE_DEBT') {
        res = room.engine.takeDebtCard(seatId);
      } else if (msg.type === 'PROCEED_ECONOMY') {
        if (seatId !== 0) {
          res = { ok: false, reason: 'Hanya Host Room yang dapat mempercepat lanjut ke ronde berikutnya.' };
        } else {
          room.engine.proceedAfterEconomy();
          res = { ok: true };
        }
      }

      if (res && !res.ok && res.reason) {
        this.deliverRelayToSeat(room, seatId, { type: 'ACTION_ERROR', reason: res.reason });
      }
    }

    joinRelayRoom(msg) {
      const code = normalizeRoomCode(msg.roomCode);
      if (!code || code.length < 4) {
        this.handleServerMessage({ type: 'ACTION_ERROR', reason: 'Masukkan kode Room yang valid (contoh: IPB-A12).' });
        return false;
      }

      this.cleanupRelayRoom();
      this.sessionRestoredOnce = true;
      this.lastProfile = { name: msg.name || 'Pemain', avatar: msg.avatar || null };

      const listenTopic = `${TOPIC_ROOT}/${code}/to/${this.clientId}`;
      const hostTopic = `${TOPIC_ROOT}/${code}/to-host`;
      this.guestListenTopic = listenTopic;

      this.mqtt.subscribe(listenTopic, (rawText) => {
        let incoming;
        try { incoming = JSON.parse(rawText); } catch (e) { return; }
        this.handleServerMessage(incoming);
      });

      const joinPayload = {
        type: 'JOIN_ROOM',
        from: this.clientId,
        roomCode: code,
        name: msg.name || 'Pemain',
        avatar: msg.avatar || null
      };

      setTimeout(() => {
        if (this.mqtt && this.mqtt.connected) {
          this.mqtt.publish(hostTopic, joinPayload);
        }
      }, 250);

      clearTimeout(this.guestRetryTimer1);
      this.guestRetryTimer1 = setTimeout(() => {
        if (!this.room && this.mqtt && this.mqtt.connected) {
          this.mqtt.publish(hostTopic, joinPayload);
        }
      }, 1700);

      clearTimeout(this.guestRetryTimer2);
      this.guestRetryTimer2 = setTimeout(() => {
        if (!this.room && this.mqtt && this.mqtt.connected) {
          this.mqtt.publish(hostTopic, joinPayload);
        }
      }, 3600);

      clearTimeout(this.guestJoinTimer);
      this.guestJoinTimer = setTimeout(() => {
        if (!this.room) {
          this.cleanupRelayRoom();
          this.handleServerMessage({
            type: 'ACTION_ERROR',
            reason: `Room ${code} tidak ditemukan atau Host sudah menutup Room.`
          });
        }
      }, 7500);

      return true;
    }

    dispatchRelayMessage(data) {
      if (data.type === 'CREATE_ROOM') {
        this.createRelayRoom(data);
        return true;
      }
      if (data.type === 'JOIN_ROOM') {
        return this.joinRelayRoom(data);
      }
      if (this.relayRoom) {
        this.processHostRelayIncoming(this.relayRoom, { ...data, from: this.clientId });
        return true;
      }
      if (this.room && this.mqtt && this.mqtt.connected) {
        const hostTopic = `${TOPIC_ROOT}/${this.room.code}/to-host`;
        this.mqtt.publish(hostTopic, { ...data, from: this.clientId });
        if (data.type === 'LEAVE_ROOM') {
          this.clearSavedSession();
          this.cleanupRelayRoom();
          this.resetOnlineState();
        }
        return true;
      }
      return false;
    }

    resetOnlineState() {
      this.mode = 'SOLO';
      this.room = null;
      this.mySeatId = 0;
      this.lastState = null;
    }

    createRoom(opts = {}) {
      this.isRejoining = false;
      this.lastProfile = { name: opts.name || 'Host', avatar: opts.avatar || null };
      return this.send({
        type: 'CREATE_ROOM',
        name: opts.name || 'Host',
        avatar: opts.avatar || null,
        timerMode: opts.timerMode || 'PRACTICE',
        aiSpeed: opts.aiSpeed || 'NORMAL'
      });
    }

    joinRoom(roomCode, profile = {}) {
      this.isRejoining = Boolean(profile.rejoin);
      this.lastProfile = { name: profile.name || 'Pemain', avatar: profile.avatar || null };
      return this.send({
        type: 'JOIN_ROOM',
        roomCode,
        name: profile.name || 'Pemain',
        avatar: profile.avatar || null
      });
    }

    updateProfile(profile = {}) {
      this.lastProfile = { name: profile.name || this.lastProfile.name, avatar: profile.avatar };
      if (!this.isOnline()) return;
      this.send({ type: 'UPDATE_PROFILE', name: profile.name, avatar: profile.avatar });
    }

    updateSettings(settings = {}) {
      if (!this.isHost()) return;
      this.send({ type: 'UPDATE_SETTINGS', ...settings });
    }

    shuffleBoards() {
      if (!this.isHost()) return;
      this.send({ type: 'SHUFFLE_BOARDS' });
    }

    startMatch() {
      if (!this.isHost()) return;
      this.send({ type: 'START_MATCH' });
    }

    leaveRoom() {
      this.clearSavedSession();
      if (this.isOnline()) {
        this.send({ type: 'LEAVE_ROOM' });
      }
      this.cleanupRelayRoom();
      this.resetOnlineState();
    }

    rematch() {
      if (!this.isHost()) return;
      this.send({ type: 'REMATCH' });
    }

    sendGameAction(type, data = {}) {
      return this.send({ type, ...data });
    }

    destroy() {
      clearTimeout(this.reconnectTimer);
      this.cleanupRelayRoom();
      if (this.mqtt) {
        this.mqtt.close();
        this.mqtt = null;
      }
      if (this.ws) {
        try { this.ws.close(); } catch (e) {}
        this.ws = null;
      }
      this.connected = false;
    }
  }

  Stocklab.NetworkClient = NetworkClient;
  if (typeof global.window !== 'undefined') {
    Stocklab.net = new NetworkClient();
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { NetworkClient, MiniMqttClient };
  }
})(typeof window !== 'undefined' ? window : globalThis);
