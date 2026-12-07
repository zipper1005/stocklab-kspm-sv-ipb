/**
 * ONLINE MULTIPLAYER WEBSOCKET CLIENT — VIRTUAL STOCKLAB KSPM SV IPB
 * Manages WebSocket connection, room lobby state, and authoritative game actions.
 */

(function (global) {
  const Stocklab = (global.Stocklab = global.Stocklab || {});

  class NetworkClient {
    constructor() {
      this.ws = null;
      this.connected = false;
      this.clientId = null;
      this.mode = 'SOLO'; // 'SOLO' | 'ONLINE'
      this.room = null;
      this.mySeatId = 0;
      this.lastState = null;
      this.reconnectTimer = null;
      this.pendingQueue = [];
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

    canUseNetwork() {
      return Boolean(
        typeof global.WebSocket !== 'undefined' &&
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

    connect() {
      if (!this.canUseNetwork()) {
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'file');
        return;
      }
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
        return;
      }

      const wsProto = global.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${wsProto}//${global.location.host}`;
      try {
        this.ws = new global.WebSocket(url);
      } catch (err) {
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'error');
        return;
      }

      this.ws.onopen = () => {
        this.connected = true;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(true);
        while (this.pendingQueue.length > 0 && this.ws.readyState === 1) {
          this.ws.send(JSON.stringify(this.pendingQueue.shift()));
        }
      };

      this.ws.onclose = () => {
        this.connected = false;
        if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false, 'closed');
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          if (this.canUseNetwork()) this.connect();
        }, 3000);
      };

      this.ws.onerror = () => {
        // Closed handler triggers reconnect/status
      };

      this.ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (e) {
          return;
        }
        if (!msg || !msg.type) return;

        if (msg.type === 'HELLO') {
          this.clientId = msg.clientId;
        } else if (msg.type === 'ROOM_STATE') {
          this.mode = 'ONLINE';
          this.room = msg.room;
          this.mySeatId = msg.mySeatId;
          if (msg.rematch) this.lastState = null;
          if (this.handlers.onRoomState) this.handlers.onRoomState(msg);
        } else if (msg.type === 'GAME_STATE') {
          this.mode = 'ONLINE';
          this.room = msg.room || this.room;
          this.mySeatId = typeof msg.mySeatId === 'number' ? msg.mySeatId : this.mySeatId;
          this.lastState = msg.state;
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
          this.resetOnlineState();
          if (this.handlers.onLeftRoom) this.handlers.onLeftRoom();
        } else if (msg.type === 'ACTION_ERROR') {
          if (this.handlers.onError) this.handlers.onError(msg.reason || 'Aksi gagal.');
        }
      };
    }

    send(data) {
      if (!this.canUseNetwork()) {
        if (this.handlers.onError) {
          this.handlers.onError('Mode Online memerlukan server Node (`node server.js` pada http://localhost:8765).');
        }
        return false;
      }
      if (!this.ws || this.ws.readyState !== 1) {
        this.pendingQueue.push(data);
        this.connect();
        return true;
      }
      this.ws.send(JSON.stringify(data));
      return true;
    }

    resetOnlineState() {
      this.mode = 'SOLO';
      this.room = null;
      this.mySeatId = 0;
      this.lastState = null;
    }

    createRoom(opts = {}) {
      return this.send({
        type: 'CREATE_ROOM',
        name: opts.name || 'Host',
        avatar: opts.avatar || null,
        timerMode: opts.timerMode || 'PRACTICE',
        aiSpeed: opts.aiSpeed || 'NORMAL'
      });
    }

    joinRoom(roomCode, profile = {}) {
      return this.send({
        type: 'JOIN_ROOM',
        roomCode,
        name: profile.name || 'Pemain',
        avatar: profile.avatar || null
      });
    }

    updateProfile(profile = {}) {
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
      if (this.isOnline()) {
        this.send({ type: 'LEAVE_ROOM' });
      }
      this.resetOnlineState();
    }

    rematch() {
      if (!this.isHost()) return;
      this.send({ type: 'REMATCH' });
    }

    sendGameAction(type, data = {}) {
      return this.send({ type, ...data });
    }
  }

  Stocklab.net = new NetworkClient();
})(window);
