/**
 * AUTHORITATIVE STOCKLAB ENGINE — KSPM SV IPB EDITION
 * Pure game state, StockLab rules enforcement, AI decision logic, and BroadcastChannel sync.
 * No direct DOM manipulation inside this module — communicates with UI via callbacks/listeners.
 */

(function (global) {
  const Stocklab = (global.Stocklab = global.Stocklab || {});
  if (!Stocklab.sfx) {
    const noop = () => {};
    Stocklab.sfx = { playCoin: noop, playCard: noop, playAction: noop, playBell: noop, playSplit: noop, playCrash: noop, playTick: noop, playError: noop };
  }

  const PLAYER_PROFILES = [
    { id: 0, name: 'Anda', initials: 'AN', color: '#818CF8', persona: 'Human Investor', isHuman: true },
    { id: 1, name: 'Budi Santoso', initials: 'BS', color: '#F59E0B', persona: 'Agresif Momentum', isHuman: false },
    { id: 2, name: 'Siti Rahma', initials: 'SR', color: '#10B981', persona: 'Value & Reksadana', isHuman: false },
    { id: 3, name: 'Dimas Pratama', initials: 'DP', color: '#3B82F6', persona: 'Taktis Aksi', isHuman: false },
    { id: 4, name: 'Rina Kusuma', initials: 'RK', color: '#F472B6', persona: 'Kolektor Dividen', isHuman: false }
  ];

  class StocklabEngine {
    constructor(opts = {}) {
      this.headless = Boolean(opts.headless);
      this.listeners = new Set();
      this.channel = (!this.headless && typeof BroadcastChannel !== 'undefined')
        ? new BroadcastChannel('stocklab-kspm-sv-ipb')
        : null;
      this.timerHandle = null;
      this.aiTimeoutHandle = null;
      this.modalPaused = false;

      this.state = this.createInitialState();

      if (this.channel) {
        this.channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.senderId === this.instanceId) return;
          if (msg.type === 'STATE_SYNC' && msg.state) {
            this.state = msg.state;
            this.emit('sync', { fromRemote: true });
          } else if (msg.type === 'HOST_CMD' && this.state.povRole === 'PLAYER') {
            this.handleRemoteHostCommand(msg.cmd, msg.payload);
          }
        };
      }
      this.instanceId = Math.random().toString(36).slice(2, 10);
    }

    createInitialState() {
      const sectorIndices = {};
      Stocklab.STOCK_SECTOR_IDS.forEach((id) => {
        sectorIndices[id] = Stocklab.SECTORS[id].initialIdx;
      });

      const players = PLAYER_PROFILES.map((p, idx) => ({
        id: p.id,
        name: p.name,
        initials: p.initials,
        avatar: null,
        color: p.color,
        persona: p.persona,
        isHuman: p.isHuman,
        isHost: false,
        isDisconnected: false,
        coins: 15,
        shares: { KONSUMER: 0, KEUANGAN: 0, AGRIKULTUR: 0, TAMBANG: 0, REKSADANA: 0 },
        splitTokens: { KONSUMER: 0, KEUANGAN: 0, AGRIKULTUR: 0, TAMBANG: 0 },
        debtCards: 0,
        orderRank: idx + 1,
        lastBid: 0,
        bidSubmitted: false,
        status: 'WAITING', // WAITING | ACTIVE | DONE | QUICKBUY_DONE
        actionCardsTakenThisRound: 0,
        usedInfoBursaThisRound: false,
        infoBursaPeeked: []
      }));

      const layout = this.buildShuffledBoardLayout();

      return {
        roomCode: 'KSPM-SV-IPB',
        povRole: 'PLAYER', // PLAYER | BANDAR | ASSISTANT
        timerMode: 'PRACTICE', // PRACTICE (25s/20s/15s/manual) | OFFICIAL (5s/10s/5s/15s)
        aiSpeed: 'NORMAL', // NORMAL | FAST
        isPaused: false,
        reducedMotion: false,
        totalRounds: 5,
        currentRound: 1,
        phase: 'LOBBY', // LOBBY | BIDDING | ACTION | SELL | ECONOMY | GAMEOVER
        boardOrder: layout.boardOrder,
        reksadanaLinked: layout.reksadanaLinked,
        sectorIndices,
        players,
        turnOrder: [0, 1, 2, 3, 4],
        sellOrder: [0, 1, 2, 3, 4],
        activeTurnPtr: 0,
        actionPass: 1,
        tableCards: [],
        actionDeck: [],
        economyDecks: { KONSUMER: [], KEUANGAN: [], AGRIKULTUR: [], TAMBANG: [] },
        revealedEconomy: null, // { cardsBySector, events, priceChanges }
        selectedCardIdx: null,
        quickbuyState: null, // { playerId, remainingPicks, totalPicks }
        rumorUsedThisRound: false,
        bidsRevealed: false,
        reshuffleTriggered: false,
        timeRemaining: 0,
        timerMax: 1,
        activityLog: [],
        finalResults: null,
        lastUpdated: Date.now()
      };
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    emit(eventType = 'update', payload = {}) {
      this.state.lastUpdated = Date.now();
      this.listeners.forEach((fn) => fn(this.state, eventType, payload));
      if (!payload.fromRemote && this.channel && this.state.povRole === 'PLAYER') {
        try {
          this.channel.postMessage({
            type: 'STATE_SYNC',
            senderId: this.instanceId,
            state: JSON.parse(JSON.stringify(this.state))
          });
        } catch (err) {
          // Ignore serialization edge cases
        }
      }
    }

    sendHostCommand(cmd, payload = {}) {
      if (this.state.povRole === 'PLAYER') {
        this.handleRemoteHostCommand(cmd, payload);
      } else if (this.channel) {
        this.channel.postMessage({ type: 'HOST_CMD', senderId: this.instanceId, cmd, payload });
      }
    }

    handleRemoteHostCommand(cmd, payload) {
      if (cmd === 'TOGGLE_PAUSE') this.togglePause();
      else if (cmd === 'ADVANCE_PHASE') this.bandarForceAdvance();
      else if (cmd === 'ADJUST_COINS' && payload && typeof payload.playerId === 'number') {
        const p = this.state.players[payload.playerId];
        if (p) {
          p.coins = Math.max(0, p.coins + (payload.delta || 0));
          this.logActivity('BANDAR', `Bandar menyesuaikan koin ${p.name} (${payload.delta >= 0 ? '+' : ''}${payload.delta} Koin).`);
          this.emit('update');
        }
      } else if (cmd === 'RESET') this.resetToLobby();
    }

    // ==================== HELPERS & CALCULATIONS ====================
    buildShuffledBoardLayout() {
      const stocks = this.shuffle([...Stocklab.STOCK_SECTOR_IDS]);
      // Keep Reksadana centered (2 stock boards left, 2 stock boards right) while shuffling all 4 stock sectors
      const boardOrder = [
        stocks[0],
        stocks[1],
        'REKSADANA',
        stocks[2],
        stocks[3]
      ];
      const reksadanaLinked = [stocks[1], stocks[2]];
      return { boardOrder, reksadanaLinked };
    }

    shuffleBoardLayout() {
      if (this.state.phase !== 'LOBBY') return;
      const layout = this.buildShuffledBoardLayout();
      this.state.boardOrder = layout.boardOrder;
      this.state.reksadanaLinked = layout.reksadanaLinked;
      Stocklab.sfx.playCard();
      this.emit('board_shuffled', { boardOrder: layout.boardOrder });
    }

    getOrderedStockSectors() {
      const order = this.state.boardOrder || ['KONSUMER', 'KEUANGAN', 'REKSADANA', 'AGRIKULTUR', 'TAMBANG'];
      return order.filter((id) => id !== 'REKSADANA');
    }

    getReksadanaLinkedSectors() {
      if (Array.isArray(this.state.reksadanaLinked) && this.state.reksadanaLinked.length === 2) {
        return this.state.reksadanaLinked;
      }
      const order = this.state.boardOrder || ['KONSUMER', 'KEUANGAN', 'REKSADANA', 'AGRIKULTUR', 'TAMBANG'];
      const rdIdx = order.indexOf('REKSADANA');
      if (rdIdx > 0 && rdIdx < order.length - 1) {
        return [order[rdIdx - 1], order[rdIdx + 1]];
      }
      return ['KEUANGAN', 'AGRIKULTUR'];
    }

    getSectorPrice(sectorId) {
      if (sectorId === 'REKSADANA') {
        const [leftId, rightId] = this.getReksadanaLinkedSectors();
        const leftPrice = this.getSectorPrice(leftId);
        const rightPrice = this.getSectorPrice(rightId);
        return Math.floor((leftPrice + rightPrice) / 2);
      }
      const sec = Stocklab.SECTORS[sectorId];
      const idx = this.state.sectorIndices[sectorId];
      return sec.track[Math.max(0, Math.min(sec.track.length - 1, idx))];
    }

    getPlayerEffectiveUnits(player, sectorId) {
      const base = player.shares[sectorId] || 0;
      if (sectorId === 'REKSADANA') return base;
      const splits = player.splitTokens[sectorId] || 0;
      return base + splits;
    }

    getPlayerStockValue(player) {
      let total = 0;
      Stocklab.STOCK_SECTOR_IDS.forEach((secId) => {
        total += this.getPlayerEffectiveUnits(player, secId) * this.getSectorPrice(secId);
      });
      return total;
    }

    getPlayerMutualFundValue(player) {
      return (player.shares.REKSADANA || 0) * this.getSectorPrice('REKSADANA');
    }

    getPlayerNetWorth(player) {
      const debtPenalty = (player.debtCards || 0) * 13;
      return player.coins + this.getPlayerStockValue(player) + this.getPlayerMutualFundValue(player) - debtPenalty;
    }

    getTotalOwnedCards(player) {
      return Stocklab.ALL_SECTOR_IDS.reduce((acc, s) => acc + (player.shares[s] || 0), 0);
    }

    logActivity(type, message) {
      const now = new Date();
      const time = now.toTimeString().slice(0, 5);
      this.state.activityLog.unshift({
        id: Math.random().toString(36).slice(2, 9),
        round: this.state.currentRound,
        phase: this.state.phase,
        time,
        type,
        message
      });
      if (this.state.activityLog.length > 60) {
        this.state.activityLog.length = 60;
      }
    }

    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    }

    // ==================== DECK CONSTRUCTION ====================
    buildActionDeck() {
      const deck = [];
      const actions = ['TRADING_FEE', 'QUICKBUY', 'AKUISISI', 'RUMOR', 'INFO_BURSA'];
      // 2 copies of each (5 sectors * 5 actions = 25 * 2 = 50 cards) so reshuffles & 5 rounds x 10 cards run smoothly
      for (let copy = 0; copy < 2; copy++) {
        Stocklab.ALL_SECTOR_IDS.forEach((sector) => {
          actions.forEach((action) => {
            deck.push({
              uid: `${sector}_${action}_${copy}_${Math.random().toString(36).slice(2, 6)}`,
              sector,
              action,
              img: Stocklab.CARD_ASSETS.getActionCardImage(sector, action),
              taken: false,
              takenBy: null,
              modeTaken: null // 'SAVE' | 'ACTIVATE'
            });
          });
        });
      }
      return this.shuffle(deck);
    }

    buildEconomyDecks() {
      // Single shared 24-card Economy pool (6 per sector):
      // 1 unique copy of each of the 9 Purple Special Cards + 15 Directional/Blue cards
      const sharedPool = this.shuffle([
        'RESTRUKTURISASI', 'RESESI', 'MERGER', 'TAX_AMNESTY', 'BUYBACK',
        'PENERBITAN', 'PAJAK_JALAN', 'EXTRA_FEE', 'STIMULUS',
        'BOOM', 'MELAJU', 'MELAJU', 'NAIK', 'NAIK',
        'ANJLOK', 'ANJLOK', 'TERJUN', 'TERJUN', 'CRASH',
        'SIDEWAYS', 'SIDEWAYS', 'DIVIDEN', 'DIVIDEN', 'DIVIDEN'
      ]);
      const decks = {};
      Stocklab.STOCK_SECTOR_IDS.forEach((secId, sIdx) => {
        const slice = sharedPool.slice(sIdx * 6, (sIdx + 1) * 6);
        decks[secId] = slice.map((cardId) => ({
          ...Stocklab.ECONOMY_CARDS[cardId],
          uid: `${secId}_${cardId}_${Math.random().toString(36).slice(2, 6)}`
        }));
      });
      return decks;
    }

    // ==================== MATCH LIFECYCLE ====================
    startMatch(options = {}) {
      this.clearTimers();
      const prevReduced = this.state.reducedMotion;
      const prevBoardOrder = this.state.boardOrder;
      const prevLinked = this.state.reksadanaLinked;
      const fresh = this.createInitialState();
      fresh.reducedMotion = options.reducedMotion !== undefined ? options.reducedMotion : prevReduced;
      if (
        options.preserveBoardLayout &&
        Array.isArray(prevBoardOrder) &&
        prevBoardOrder.length === 5 &&
        Array.isArray(prevLinked) &&
        prevLinked.length === 2
      ) {
        fresh.boardOrder = [...prevBoardOrder];
        fresh.reksadanaLinked = [...prevLinked];
      }
      fresh.roomCode = options.roomCode || 'KSPM-SV-IPB';

      if (Array.isArray(options.seats) && options.seats.length > 0) {
        fresh.players.forEach((p, idx) => {
          const seat = options.seats[idx];
          if (seat && seat.isHuman) {
            const cleanName = String(seat.name || `Pemain ${idx + 1}`).trim().slice(0, 20) || `Pemain ${idx + 1}`;
            p.name = cleanName;
            p.initials = cleanName.slice(0, 2).toUpperCase();
            p.avatar = seat.avatar || null;
            p.isHuman = true;
            p.isHost = Boolean(seat.isHost);
            p.isDisconnected = Boolean(seat.isDisconnected);
            p.persona = seat.isHost ? 'Host • Online' : 'Pemain Online';
          } else {
            p.isHuman = false;
            p.isHost = false;
            p.avatar = null;
          }
        });
      } else {
        fresh.players[0].name = (options.playerName || 'Anda').trim().slice(0, 20) || 'Anda';
        fresh.players[0].initials = fresh.players[0].name.slice(0, 2).toUpperCase();
        fresh.players[0].avatar = options.playerAvatar || null;
        fresh.players[0].isHost = true;
      }

      fresh.timerMode = options.timerMode || 'PRACTICE';
      fresh.aiSpeed = options.aiSpeed || 'NORMAL';
      fresh.povRole = options.povRole || 'PLAYER';

      // Shuffle initial Kartu Urutan Jalan 1..5 in Round 1 (PRD 3.3)
      const initialOrder = this.shuffle([0, 1, 2, 3, 4]);
      fresh.turnOrder = initialOrder;
      fresh.sellOrder = [...initialOrder];
      initialOrder.forEach((pid, idx) => {
        fresh.players[pid].orderRank = idx + 1;
      });

      fresh.actionDeck = this.buildActionDeck();
      fresh.economyDecks = this.buildEconomyDecks();

      this.state = fresh;
      const [leftSecId, rightSecId] = fresh.reksadanaLinked;
      const boardTxt = fresh.boardOrder.map((s) => Stocklab.SECTORS[s].short).join(' • ');
      this.logActivity('SYSTEM', `Pertandingan Stocklab KSPM SV IPB dimulai (${fresh.timerMode === 'OFFICIAL' ? 'Timer Kompetisi' : 'Mode Latihan'}). Urutan awal dikocok acak.`);
      this.logActivity('SYSTEM', `Posisi papan acak: ${boardTxt} (Reksadana = ${Stocklab.SECTORS[leftSecId].short} & ${Stocklab.SECTORS[rightSecId].short}).`);
      this.startBiddingPhase();
    }

    resetToLobby() {
      this.clearTimers();
      this.state = this.createInitialState();
      this.emit('phase', { phase: 'LOBBY' });
    }

    setPovRole(role) {
      this.state.povRole = role;
      this.emit('update');
    }

    setAiSpeed(speed) {
      this.state.aiSpeed = speed;
      this.emit('update');
    }

    setReducedMotion(flag) {
      this.state.reducedMotion = Boolean(flag);
      this.emit('update');
    }

    setPlayerDisconnected(playerId, flag) {
      const p = this.state.players[playerId];
      if (!p) return;
      p.isDisconnected = Boolean(flag);
      this.emit('update');
    }

    togglePause() {
      this.state.isPaused = !this.state.isPaused;
      this.emit('update');
    }

    setModalPause(flag) {
      this.modalPaused = Boolean(flag);
    }

    resumeFromSnapshot(savedState) {
      if (!savedState || typeof savedState !== 'object') return;
      this.clearTimers();
      this.state = JSON.parse(JSON.stringify(savedState));
      this.state.lastUpdated = Date.now();

      const phase = this.state.phase;
      if (phase === 'BIDDING') {
        if (this.state.bidsRevealed) {
          this.aiTimeoutHandle = setTimeout(() => {
            this.startActionPhase();
          }, this.aiDelayMs(1200));
        } else {
          const allHumansSubmitted = this.state.players
            .filter((p) => p.isHuman)
            .every((p) => p.bidSubmitted);
          if (allHumansSubmitted) {
            this.finalizeBidding(false);
          } else {
            const rem = Math.max(5, this.state.timeRemaining || this.getPhaseDuration('BIDDING'));
            this.startCountdown(rem, () => {
              this.finalizeBidding(true);
            });
          }
        }
      } else if (phase === 'ACTION') {
        if (this.state.quickbuyState) {
          const qbPlayer = this.state.players[this.state.quickbuyState.playerId];
          this.scheduleQuickbuyPick(qbPlayer);
        } else {
          this.advanceActionTurn(true);
        }
      } else if (phase === 'SELL') {
        this.advanceSellTurn(true);
      } else if (phase === 'ECONOMY') {
        const rem = Math.max(4, this.state.timeRemaining || this.getPhaseDuration('ECONOMY'));
        this.startCountdown(rem, () => {
          this.proceedAfterEconomy();
        });
      } else {
        this.emit('update');
      }
    }

    // ==================== TIMERS ====================
    clearTimers() {
      if (this.timerHandle) {
        clearInterval(this.timerHandle);
        this.timerHandle = null;
      }
      if (this.aiTimeoutHandle) {
        clearTimeout(this.aiTimeoutHandle);
        this.aiTimeoutHandle = null;
      }
    }

    getPhaseDuration(phaseKey) {
      const official = this.state.timerMode === 'OFFICIAL';
      if (phaseKey === 'BIDDING') return official ? 5 : 30;
      if (phaseKey === 'ACTION') return official ? 10 : 30;
      if (phaseKey === 'SELL') return official ? 5 : 25;
      if (phaseKey === 'ECONOMY') return official ? 15 : 25;
      return 15;
    }

    startCountdown(seconds, onExpire) {
      if (this.timerHandle) clearInterval(this.timerHandle);
      this.state.timerMax = Math.max(1, seconds);
      this.state.timeRemaining = seconds;
      this.emit('timer');

      this.timerHandle = setInterval(() => {
        if (this.state.isPaused || this.modalPaused) return;
        this.state.timeRemaining -= 1;
        if (this.state.timeRemaining <= 0) {
          this.state.timeRemaining = 0;
          clearInterval(this.timerHandle);
          this.timerHandle = null;
          this.emit('timer');
          if (onExpire) onExpire();
          return;
        }
        if (this.state.timeRemaining <= 3 && this.state.timeRemaining > 0) {
          Stocklab.sfx.playTick();
        }
        this.emit('timer');
      }, 1000);
    }

    aiDelayMs(baseMs = 850) {
      return this.state.aiSpeed === 'FAST' ? Math.max(220, Math.floor(baseMs * 0.35)) : baseMs;
    }

    // ==================== PHASE 1: BIDDING ====================
    dealTableActionCards() {
      // PRD 3.1: Open 10 Action Cards per round, with StockLab KSPM SV IPB validation:
      // - Max 3 cards from the same sector
      // - Max 2 Quickbuy cards
      let reshuffled = false;
      let candidate = [];

      for (let attempt = 0; attempt < 30; attempt++) {
        if (this.state.actionDeck.length < 10) {
          this.state.actionDeck = this.buildActionDeck();
        }
        candidate = this.state.actionDeck.slice(0, 10);

        const sectorCounts = {};
        let quickbuyCount = 0;
        candidate.forEach((c) => {
          sectorCounts[c.sector] = (sectorCounts[c.sector] || 0) + 1;
          if (c.action === 'QUICKBUY') quickbuyCount++;
        });

        const maxSector = Math.max(...Object.values(sectorCounts));
        if (maxSector > 3 || quickbuyCount > 2) {
          reshuffled = true;
          this.shuffle(this.state.actionDeck);
        } else {
          this.state.actionDeck.splice(0, 10);
          break;
        }
      }

      this.state.tableCards = candidate.map((c) => ({ ...c, taken: false, takenBy: null, modeTaken: null }));
      this.state.reshuffleTriggered = reshuffled;
      if (reshuffled) {
        this.logActivity('RULE', 'Auto-Reshuffle dipicu (meja melebihi batas maks 3 sektor sama atau maks 2 Quickbuy).');
      }
    }

    startBiddingPhase() {
      this.clearTimers();
      this.state.phase = 'BIDDING';
      this.state.bidsRevealed = false;
      this.state.selectedCardIdx = null;
      this.state.quickbuyState = null;
      this.state.rumorUsedThisRound = false;
      this.state.revealedEconomy = null;

      this.state.players.forEach((p) => {
        p.lastBid = 0;
        p.bidSubmitted = false;
        p.status = 'WAITING';
        p.actionCardsTakenThisRound = 0;
        p.usedInfoBursaThisRound = false;
        p.infoBursaPeeked = [];
      });

      this.dealTableActionCards();
      this.logActivity('PHASE', `Ronde ${this.state.currentRound}/5 — Fase Bidding dimulai (10 kartu aksi dibuka di meja).`);
      this.emit('phase', { phase: 'BIDDING' });
      Stocklab.sfx.playCard();

      const duration = this.getPhaseDuration('BIDDING');
      this.startCountdown(duration, () => {
        this.finalizeBidding(true);
      });
    }

    submitHumanBid(amount, fromTimeout = false) {
      return this.submitBid(0, amount, fromTimeout);
    }

    submitBid(playerId, amount, fromTimeout = false) {
      if (this.state.phase !== 'BIDDING') return { ok: false, reason: 'Bukan Fase Bidding.' };
      const player = this.state.players[playerId];
      if (!player || !player.isHuman) return { ok: false, reason: 'Pemain tidak valid.' };
      if (player.bidSubmitted) return { ok: false, reason: 'Tawaran Anda sudah dikunci.' };

      const minBid = player.coins > 0 ? 1 : 0;
      const clamped = Math.max(minBid, Math.min(player.coins, Math.floor(amount)));
      if (clamped > player.coins) return { ok: false, reason: 'Saldo koin tidak mencukupi.' };

      player.lastBid = clamped;
      player.bidSubmitted = true;
      player.status = 'DONE';

      const pendingHumans = this.state.players.filter((p) => p.isHuman && !p.bidSubmitted);
      if (pendingHumans.length > 0 && !fromTimeout) {
        this.logActivity('BID', `${player.name} telah mengunci tawaran tertutupnya.`);
        Stocklab.sfx.playCard();
        this.emit('update');
        return { ok: true, waitingForOthers: true };
      }

      return this.finalizeBidding(fromTimeout);
    }

    finalizeBidding(fromTimeout = false) {
      if (this.state.phase !== 'BIDDING' || this.state.bidsRevealed) return { ok: false };
      this.clearTimers();

      // Auto-bid for any remaining unsubmitted human players (with official late penalty)
      this.state.players.forEach((p) => {
        if (p.isHuman && !p.bidSubmitted) {
          const autoBid = p.coins > 0 ? 1 : 0;
          if (fromTimeout && this.state.timerMode === 'OFFICIAL' && p.coins >= 2) {
            p.coins -= 1;
            this.logActivity('PENALTY', `${p.name} terkena denda keterlambatan bidding 1 Koin (KSPM SV IPB).`);
          }
          p.lastBid = autoBid;
          p.bidSubmitted = true;
          p.status = 'DONE';
        }
      });

      // Calculate strategic AI bids based on persona and open table cards
      const quickbuysOnTable = this.state.tableCards.filter((c) => c.action === 'QUICKBUY').length;
      this.state.players.forEach((bot) => {
        if (bot.isHuman) return;
        let bid = bot.coins > 0 ? 1 : 0;
        if (bot.coins > 1) {
          if (bot.persona.includes('Agresif')) {
            bid = Math.min(bot.coins, quickbuysOnTable > 0 ? 3 : 2);
          } else if (bot.persona.includes('Taktis')) {
            bid = Math.min(bot.coins, Math.floor(Math.random() * 3) + 2);
          } else if (bot.persona.includes('Value')) {
            bid = Math.min(bot.coins, Math.random() > 0.6 ? 2 : 1);
          } else {
            bid = 1;
          }
        }
        bot.lastBid = bid;
        bot.bidSubmitted = true;
        bot.status = 'DONE';
      });

      // Deduct coins & sort by bid desc, tie-breaker = previous orderRank asc (PRD 3.3)
      const prevRank = {};
      this.state.players.forEach((p) => {
        prevRank[p.id] = p.orderRank;
        p.coins = Math.max(0, p.coins - p.lastBid);
      });

      const sortedIds = [0, 1, 2, 3, 4].sort((a, b) => {
        const pa = this.state.players[a];
        const pb = this.state.players[b];
        if (pb.lastBid !== pa.lastBid) return pb.lastBid - pa.lastBid;
        return prevRank[a] - prevRank[b];
      });

      this.state.turnOrder = sortedIds;
      this.state.sellOrder = [...sortedIds];
      sortedIds.forEach((pid, idx) => {
        this.state.players[pid].orderRank = idx + 1;
      });
      this.state.bidsRevealed = true;

      const winner = this.state.players[sortedIds[0]];
      this.logActivity(
        'BID',
        `Hasil Bidding: ${winner.name} meraih Urutan #1 (${winner.lastBid} Koin).${fromTimeout ? ' (Batas waktu berakhir)' : ''}`
      );
      Stocklab.sfx.playBell();
      this.emit('bidding_revealed');

      this.aiTimeoutHandle = setTimeout(() => {
        this.startActionPhase();
      }, this.aiDelayMs(1600));

      return { ok: true };
    }

    // ==================== KARTU UTANG (DEBT CARD) ====================
    canTakeDebtCard(playerId = 0) {
      const p = this.state.players[playerId];
      if (!p) return { ok: false, reason: 'Pemain tidak ditemukan.' };
      if (this.state.phase === 'LOBBY' || this.state.phase === 'GAMEOVER') {
        return { ok: false, reason: 'Permainan belum aktif.' };
      }
      if (p.debtCards >= 2) {
        return { ok: false, reason: 'Batas maksimal 2 Kartu Utang per pertandingan telah tercapai.' };
      }
      return { ok: true };
    }

    takeDebtCard(playerId = 0) {
      const check = this.canTakeDebtCard(playerId);
      if (!check.ok) return check;
      const p = this.state.players[playerId];
      p.debtCards += 1;
      p.coins += 10;
      this.logActivity('DEBT', `${p.name} mengambil Kartu Utang (+10 Koin tunai, pelunasan -13 Koin di akhir game).`);
      Stocklab.sfx.playCoin();
      this.emit('coin_change', { playerId, delta: 10 });
      return { ok: true };
    }

    // ==================== PHASE 2: ACTION ====================
    startActionPhase() {
      this.clearTimers();
      this.state.phase = 'ACTION';
      this.state.activeTurnPtr = 0;
      this.state.actionPass = 1;
      this.state.selectedCardIdx = null;
      this.state.quickbuyState = null;

      this.state.players.forEach((p) => {
        p.status = 'WAITING';
      });

      this.logActivity('PHASE', 'Fase Aksi dimulai (10 kartu tersedia, 2 putaran ambil kartu).');
      this.emit('phase', { phase: 'ACTION' });
      this.advanceActionTurn(true);
    }

    getActivePlayer() {
      if (this.state.phase === 'ACTION') {
        const pid = this.state.turnOrder[this.state.activeTurnPtr];
        return this.state.players[pid];
      }
      if (this.state.phase === 'SELL') {
        const pid = this.state.sellOrder[this.state.activeTurnPtr];
        return this.state.players[pid];
      }
      return null;
    }

    selectTableCard(idx) {
      if (this.state.phase !== 'ACTION') return;
      const card = this.state.tableCards[idx];
      if (!card || card.taken) return;
      this.state.selectedCardIdx = idx;
      Stocklab.sfx.playCard();
      this.emit('card_selected', { idx });
    }

    clearCardSelection() {
      this.state.selectedCardIdx = null;
      this.emit('card_selected', { idx: null });
    }

    getCardActivationEligibility(playerId, card) {
      const player = this.state.players[playerId];
      if (!card || card.taken) {
        return { canSave: false, canActivate: false, reason: 'Kartu sudah diambil.' };
      }

      // If player is currently resolving Quickbuy picks, ONLY SAVE is allowed!
      if (this.state.quickbuyState && this.state.quickbuyState.playerId === playerId) {
        const pickNum = (this.state.quickbuyState.totalPicks - this.state.quickbuyState.remainingPicks) + 1;
        return {
          canSave: true,
          canActivate: false,
          reason: `Quickbuy Aktif (Pilih ${pickNum}/${this.state.quickbuyState.totalPicks}): Klik Simpan untuk mengambil kartu saham ini dari meja.`
        };
      }

      const secName = Stocklab.SECTORS[card.sector]?.name || card.sector;
      const remainingCards = this.state.tableCards.filter((c) => !c.taken).length;

      switch (card.action) {
        case 'QUICKBUY':
          if (remainingCards < 3) {
            return {
              canSave: true,
              canActivate: false,
              reason: 'Quickbuy butuh minimal 2 kartu lain tersisa di meja agar bisa mengambil 2 saham sekaligus.'
            };
          }
          return {
            canSave: true,
            canActivate: true,
            reason: 'Siap diaktifkan: kartu Quickbuy dibuang, lalu ambil & simpan 2 kartu saham lain dari meja sekaligus.'
          };

        case 'AKUISISI': {
          if (card.sector === 'REKSADANA') {
            return {
              canSave: true,
              canActivate: false,
              reason: 'Kartu Reksadana tidak dapat digunakan untuk mengakuisisi pemain lain (sesuai teks kartu).'
            };
          }
          const targets = this.getValidAkuisisiTargets(playerId, card.sector);
          if (targets.length === 0) {
            return {
              canSave: true,
              canActivate: false,
              reason: `Syarat tidak terpenuhi: tidak ada lawan dengan saham ${secName} (>=1) yang jumlahnya <= saham Anda (${player.shares[card.sector]}).`
            };
          }
          return {
            canSave: true,
            canActivate: true,
            reason: `Memenuhi syarat: ${targets.length} lawan bisa diakuisisi di sektor ${secName}.`
          };
        }

        case 'RUMOR': {
          if (this.state.rumorUsedThisRound) {
            return {
              canSave: true,
              canActivate: false,
              reason: 'Batas aturan: Kartu Rumor hanya boleh diaktifkan 1x per putaran Fase Aksi.'
            };
          }
          const anyMovable = Stocklab.STOCK_SECTOR_IDS.some((s) => {
            const idx = this.state.sectorIndices[s];
            return idx > 0 || idx < Stocklab.SECTORS[s].track.length - 1;
          });
          if (!anyMovable) {
            return {
              canSave: true,
              canActivate: false,
              reason: 'Tidak ada sektor yang dapat digeser tanpa memicu Stock Crash/Split.'
            };
          }
          return {
            canSave: true,
            canActivate: true,
            reason: 'Tersedia: atur hingga 2 poin (±2 di 1 sektor atau ±1 di 2 sektor) tanpa Crash/Split.'
          };
        }

        case 'INFO_BURSA':
          return {
            canSave: true,
            canActivate: true,
            reason: 'Intip kartu Ekonomi teratas dari 2 sektor pilihan & dapatkan +2 Koin dari Bank (giliran Fase Jual menjadi paling akhir).'
          };

        case 'TRADING_FEE':
          return {
            canSave: true,
            canActivate: true,
            reason: `Wajib jual seluruh saham ${secName} Anda pada harga pasar dan bayar biaya 1 Koin.`
          };

        default:
          return { canSave: true, canActivate: false, reason: '' };
      }
    }

    getValidAkuisisiTargets(playerId, sectorId) {
      if (sectorId === 'REKSADANA') return [];
      const player = this.state.players[playerId];
      const myCount = player.shares[sectorId] || 0;
      return this.state.players.filter(
        (p) => p.id !== playerId && (p.shares[sectorId] || 0) >= 1 && myCount >= (p.shares[sectorId] || 0)
      );
    }

    normalizeRumorMoves(effectParams = {}) {
      if (effectParams.moves && typeof effectParams.moves === 'object') {
        const clean = {};
        Stocklab.STOCK_SECTOR_IDS.forEach((secId) => {
          const val = Math.trunc(Number(effectParams.moves[secId] || 0));
          if (val !== 0) clean[secId] = val;
        });
        return clean;
      }
      if (effectParams.targetSector && effectParams.direction) {
        return { [effectParams.targetSector]: Math.trunc(Number(effectParams.direction)) };
      }
      return null;
    }

    validateRumorMoves(movesMap) {
      if (!movesMap || typeof movesMap !== 'object') {
        return { ok: false, reason: 'Pilih perubahan harga sektor (1 hingga 2 poin).' };
      }
      let totalPoints = 0;
      for (const [secId, delta] of Object.entries(movesMap)) {
        const secCfg = Stocklab.SECTORS[secId];
        if (!secCfg || secCfg.isMutualFund) {
          return { ok: false, reason: `Sektor ${secId} tidak valid untuk Rumor.` };
        }
        if (!Number.isInteger(delta) || Math.abs(delta) > 2) {
          return { ok: false, reason: 'Perubahan tiap sektor maksimal ±2 poin.' };
        }
        totalPoints += Math.abs(delta);
        const nextIdx = this.state.sectorIndices[secId] + delta;
        if (nextIdx < 0 || nextIdx >= secCfg.track.length) {
          return { ok: false, reason: `Rumor tidak dapat membuat ${secCfg.name} mengalami Stock Crash/Split.` };
        }
      }
      if (totalPoints < 1 || totalPoints > 2) {
        return { ok: false, reason: 'Total perubahan Rumor harus 1 atau 2 poin.' };
      }
      return { ok: true, totalPoints };
    }

    saveSelectedCard(playerId, cardIdx) {
      if (this.state.phase !== 'ACTION') return { ok: false, reason: 'Bukan Fase Aksi.' };
      const active = this.getActivePlayer();
      if (!active || active.id !== playerId) return { ok: false, reason: 'Bukan giliran Anda.' };
      const card = this.state.tableCards[cardIdx];
      if (!card || card.taken) return { ok: false, reason: 'Kartu tidak tersedia.' };

      this.clearTimers();
      card.taken = true;
      card.takenBy = playerId;
      card.modeTaken = 'SAVE';
      active.shares[card.sector] = (active.shares[card.sector] || 0) + 1;
      active.actionCardsTakenThisRound += 1;
      this.state.selectedCardIdx = null;

      const secName = Stocklab.SECTORS[card.sector]?.name || card.sector;
      Stocklab.sfx.playCard();

      if (this.state.quickbuyState && this.state.quickbuyState.playerId === playerId) {
        this.state.quickbuyState.remainingPicks -= 1;
        const pickedSoFar = this.state.quickbuyState.totalPicks - this.state.quickbuyState.remainingPicks;
        const stillAvail = this.state.tableCards.filter((c) => !c.taken).length;

        if (this.state.quickbuyState.remainingPicks > 0 && stillAvail > 0) {
          active.status = 'ACTIVE';
          this.logActivity(
            'ACTION',
            `${active.name} mengambil saham ke-${pickedSoFar} via Quickbuy (${secName}) — tersisa ${this.state.quickbuyState.remainingPicks} pilihan lagi.`
          );
          this.emit('card_taken', { cardIdx, playerId, mode: 'QUICKBUY_PICK1', sector: card.sector, action: card.action, img: card.img });
          this.scheduleQuickbuyPick(active);
          return { ok: true };
        }

        this.state.quickbuyState = null;
        active.status = 'QUICKBUY_DONE';
        this.logActivity(
          'ACTION',
          `${active.name} menyelesaikan Quickbuy dengan menyimpan saham ke-${pickedSoFar} (${secName}). Giliran Fase Aksi selesai.`
        );
        this.emit('card_taken', { cardIdx, playerId, mode: 'QUICKBUY_PICK2', sector: card.sector, action: card.action, img: card.img });
        this.scheduleNextActionTurn();
        return { ok: true };
      }

      active.status = active.actionCardsTakenThisRound >= 2 ? 'DONE' : 'WAITING';
      this.logActivity('ACTION', `${active.name} menyimpan kartu ${secName} ke portofolio.`);
      this.emit('card_taken', { cardIdx, playerId, mode: 'SAVE', sector: card.sector, action: card.action, img: card.img });
      this.scheduleNextActionTurn();
      return { ok: true };
    }

    activateSelectedCard(playerId, cardIdx, effectParams = {}) {
      if (this.state.phase !== 'ACTION') return { ok: false, reason: 'Bukan Fase Aksi.' };
      const active = this.getActivePlayer();
      if (!active || active.id !== playerId) return { ok: false, reason: 'Bukan giliran Anda.' };
      const card = this.state.tableCards[cardIdx];
      const elig = this.getCardActivationEligibility(playerId, card);
      if (!elig.canActivate) return { ok: false, reason: elig.reason };

      // Check if human still needs modal input before committing
      if (active.isHuman) {
        if (card.action === 'AKUISISI' && effectParams.targetPlayerId === undefined) {
          return { needsInput: 'AKUISISI', cardIdx, sector: card.sector };
        }
        if (card.action === 'RUMOR') {
          const moves = this.normalizeRumorMoves(effectParams);
          if (!moves) return { needsInput: 'RUMOR', cardIdx };
          const check = this.validateRumorMoves(moves);
          if (!check.ok) return check;
        }
        if (card.action === 'INFO_BURSA' && (!Array.isArray(effectParams.sectors) || effectParams.sectors.length !== 2)) {
          return { needsInput: 'INFO_BURSA', cardIdx };
        }
      } else if (card.action === 'RUMOR') {
        const aiMoves = this.normalizeRumorMoves(effectParams);
        const check = this.validateRumorMoves(aiMoves);
        if (!check.ok) return check;
      }

      this.clearTimers();
      card.taken = true;
      card.takenBy = playerId;
      card.modeTaken = 'ACTIVATE';
      active.actionCardsTakenThisRound += 1;
      this.state.selectedCardIdx = null;
      Stocklab.sfx.playAction();

      const secName = Stocklab.SECTORS[card.sector]?.name || card.sector;
      let acquiredTargetId = null;
      const rumorChangedSectors = [];

      switch (card.action) {
        case 'QUICKBUY': {
          // Physical & revised rule: discard this Quickbuy card, then pick & save 2 OTHER cards from table sequentially and end round turns
          this.state.quickbuyState = { playerId, remainingPicks: 2, totalPicks: 2 };
          this.logActivity('ACTION', `${active.name} mengaktifkan Quickbuy (${secName}) — kartu Quickbuy dibuang, mengambil 2 kartu saham dari meja.`);
          this.emit('card_taken', { cardIdx, playerId, mode: 'QUICKBUY_START', action: card.action, sector: card.sector, img: card.img });
          this.scheduleQuickbuyPick(active);
          return { ok: true };
        }

        case 'AKUISISI': {
          const targets = this.getValidAkuisisiTargets(playerId, card.sector);
          const targetId = effectParams.targetPlayerId !== undefined ? effectParams.targetPlayerId : targets[0]?.id;
          const target = this.state.players[targetId];
          if (target && target.shares[card.sector] > 0) {
            target.shares[card.sector] -= 1;
            active.shares[card.sector] = (active.shares[card.sector] || 0) + 1;
            // Card text: "Pemain terakuisisi mendapat 4 Koin dari Bank."
            target.coins += 4;
            acquiredTargetId = target.id;
            this.logActivity(
              'ACTION',
              `${active.name} mengaktifkan Akuisisi ${secName} terhadap ${target.name} (+1 Saham untuk ${active.name}, +4 Koin kompensasi untuk ${target.name}).`
            );
            Stocklab.sfx.playBell();
          }
          break;
        }

        case 'RUMOR': {
          this.state.rumorUsedThisRound = true;
          const moves = this.normalizeRumorMoves(effectParams);
          const summaryParts = [];
          Object.entries(moves).forEach(([secId, delta]) => {
            if (!delta) return;
            const secCfg = Stocklab.SECTORS[secId];
            const nextIdx = this.state.sectorIndices[secId] + delta;
            if (nextIdx >= 0 && nextIdx < secCfg.track.length) {
              const oldP = this.getSectorPrice(secId);
              this.state.sectorIndices[secId] = nextIdx;
              const newP = this.getSectorPrice(secId);
              rumorChangedSectors.push(secId);
              summaryParts.push(`${secCfg.short} ${delta > 0 ? `+${delta}` : delta} (${oldP} -> ${newP})`);
            }
          });
          this.logActivity(
            'ACTION',
            `${active.name} mengaktifkan Rumor: ${summaryParts.join(', ')}.`
          );
          break;
        }

        case 'INFO_BURSA': {
          const peekSectors = Array.isArray(effectParams.sectors)
            ? effectParams.sectors.slice(0, 2)
            : this.getOrderedStockSectors().slice(0, 2);
          const peeked = peekSectors.map((secId) => ({
            sectorId: secId,
            card: this.state.economyDecks[secId]?.[0] || null
          }));
          active.infoBursaPeeked = peeked;
          active.usedInfoBursaThisRound = true;
          active.coins += 2;
          Stocklab.sfx.playCoin();
          this.logActivity(
            'ACTION',
            `${active.name} mengaktifkan Info Bursa (mengintip 2 kartu Ekonomi & menerima +2 Koin; giliran Fase Jual dipindah ke TERAKHIR).`
          );
          this.emit('info_bursa_revealed', { playerId, peeked, bonusCoins: 2 });
          break;
        }

        case 'TRADING_FEE': {
          // Booklet VI.2 & card rule: Sell all owned shares in this sector at market price, and pay 1 coin per share / fee
          const baseOwned = active.shares[card.sector] || 0;
          const totalUnits = this.getPlayerEffectiveUnits(active, card.sector);
          const price = this.getSectorPrice(card.sector);
          const revenue = totalUnits * price;
          active.shares[card.sector] = 0;
          if (card.sector !== 'REKSADANA') {
            active.splitTokens[card.sector] = 0;
          }
          // Booklet VI.2: "peserta harus menjual kartu saham yang dimilikinya sesuai dengan sektor saham dari Trading Fee yang diaktifkan dan peserta tetap membayar 1 koin."
          const feePaid = Math.min(active.coins + revenue, 1);
          active.coins = Math.max(0, active.coins + revenue - feePaid);
          this.logActivity(
            'ACTION',
            `${active.name} mengaktifkan Trading Fee ${secName}: menjual ${totalUnits} unit (+${revenue} Koin) & membayar biaya transaksi ${feePaid} Koin.`
          );
          Stocklab.sfx.playCoin();
          break;
        }
      }

      active.status = active.actionCardsTakenThisRound >= 2 ? 'DONE' : 'WAITING';
      this.emit('card_taken', {
        cardIdx,
        playerId,
        mode: 'ACTIVATE',
        action: card.action,
        sector: card.sector,
        img: card.img,
        targetPlayerId: acquiredTargetId,
        rumorChangedSectors
      });
      this.scheduleNextActionTurn();
      return { ok: true };
    }

    scheduleQuickbuyPick(active) {
      if (!active) return;
      if (active.isHuman) {
        const dur = this.state.timerMode === 'OFFICIAL' ? 10 : 25;
        this.startCountdown(dur, () => {
          const firstAvail = this.tableCardsIndexFirstAvailable();
          if (firstAvail !== -1) {
            this.saveSelectedCard(active.id, firstAvail);
          } else {
            this.state.quickbuyState = null;
            active.status = 'QUICKBUY_DONE';
            this.scheduleNextActionTurn();
          }
        });
      } else {
        this.aiTimeoutHandle = setTimeout(() => {
          const nextIdx = this.pickBestSaveCardForAI(active);
          if (nextIdx !== -1) {
            this.saveSelectedCard(active.id, nextIdx);
          } else {
            this.state.quickbuyState = null;
            active.status = 'QUICKBUY_DONE';
            this.scheduleNextActionTurn();
          }
        }, this.aiDelayMs(600));
      }
    }

    scheduleNextActionTurn() {
      this.aiTimeoutHandle = setTimeout(() => {
        this.advanceActionTurn(false);
      }, this.aiDelayMs(850));
    }

    advanceActionTurn(isFirst) {
      if (this.state.phase !== 'ACTION') return;

      const remaining = this.state.tableCards.filter((c) => !c.taken).length;
      if (remaining === 0) {
        this.finishActionPhase();
        return;
      }

      if (!isFirst) {
        this.state.activeTurnPtr += 1;
      }

      // Loop to next eligible player across Pass 1 and Pass 2
      while (true) {
        if (this.state.activeTurnPtr >= this.state.turnOrder.length) {
          if (this.state.actionPass === 1) {
            this.state.actionPass = 2;
            this.state.activeTurnPtr = 0;
          } else {
            this.finishActionPhase();
            return;
          }
        }
        const pid = this.state.turnOrder[this.state.activeTurnPtr];
        const p = this.state.players[pid];
        // Quickbuy players skip pass 2; players who already took 2 cards also skip
        if (p.status !== 'QUICKBUY_DONE' && p.actionCardsTakenThisRound < 2) {
          break;
        }
        this.state.activeTurnPtr += 1;
      }

      this.state.players.forEach((p) => {
        if (p.status === 'ACTIVE') p.status = 'WAITING';
      });

      const active = this.getActivePlayer();
      active.status = 'ACTIVE';
      this.state.selectedCardIdx = null;
      this.emit('turn_change', { playerId: active.id });

      if (active.isHuman) {
        const dur = this.getPhaseDuration('ACTION');
        this.startCountdown(dur, () => {
          const firstAvail = this.state.tableCards.findIndex((c) => !c.taken);
          if (firstAvail !== -1) this.saveSelectedCard(active.id, firstAvail);
        });
      } else {
        this.aiTimeoutHandle = setTimeout(() => {
          this.runAIActionTurn(active);
        }, this.aiDelayMs(950));
      }
    }

    pickBestSaveCardForAI(bot) {
      const avail = this.state.tableCards
        .map((c, idx) => ({ ...c, idx }))
        .filter((c) => !c.taken);
      if (!avail.length) return -1;
      avail.sort((a, b) => this.getSectorPrice(b.sector) - this.getSectorPrice(a.sector));
      return avail[0].idx;
    }

    runAIActionTurn(bot) {
      if (this.state.phase !== 'ACTION') return;
      const avail = this.state.tableCards
        .map((c, idx) => ({ ...c, idx }))
        .filter((c) => !c.taken);
      if (!avail.length) {
        this.finishActionPhase();
        return;
      }

      // Check persona preferences for activating vs saving
      const eligList = avail.map((c) => ({ c, elig: this.getCardActivationEligibility(bot.id, c) }));

      if (bot.persona.includes('Agresif')) {
        const qb = eligList.find((x) => x.c.action === 'QUICKBUY' && x.elig.canActivate);
        if (qb) {
          this.activateSelectedCard(bot.id, qb.c.idx);
          return;
        }
      }

      if (bot.persona.includes('Taktis')) {
        const ak = eligList.find((x) => x.c.action === 'AKUISISI' && x.elig.canActivate);
        if (ak) {
          const targets = this.getValidAkuisisiTargets(bot.id, ak.c.sector);
          this.activateSelectedCard(bot.id, ak.c.idx, { targetPlayerId: targets[0].id });
          return;
        }
        const rm = eligList.find((x) => x.c.action === 'RUMOR' && x.elig.canActivate);
        if (rm) {
          // Pump own largest holding up to +2 if possible without split, else +1/-1 across two sectors
          const owned2 = Stocklab.STOCK_SECTOR_IDS.find(
            (s) => bot.shares[s] > 0 && this.state.sectorIndices[s] + 2 < Stocklab.SECTORS[s].track.length
          );
          if (owned2) {
            this.activateSelectedCard(bot.id, rm.c.idx, { moves: { [owned2]: 2 } });
            return;
          }
          const owned1 = Stocklab.STOCK_SECTOR_IDS.find(
            (s) => bot.shares[s] > 0 && this.state.sectorIndices[s] + 1 < Stocklab.SECTORS[s].track.length
          );
          if (owned1) {
            const rivalSec = Stocklab.STOCK_SECTOR_IDS.find(
              (s) => s !== owned1 && bot.shares[s] === 0 && this.state.sectorIndices[s] - 1 >= 0
            );
            const moves = rivalSec ? { [owned1]: 1, [rivalSec]: -1 } : { [owned1]: 1 };
            this.activateSelectedCard(bot.id, rm.c.idx, { moves });
            return;
          }
        }
        const ib = eligList.find((x) => x.c.action === 'INFO_BURSA' && x.elig.canActivate && !bot.usedInfoBursaThisRound);
        if (ib && Math.random() > 0.45) {
          this.activateSelectedCard(bot.id, ib.c.idx, { sectors: this.getOrderedStockSectors().slice(0, 2) });
          return;
        }
      }

      if (bot.persona.includes('Value')) {
        const rd = avail.find((c) => c.sector === 'REKSADANA');
        if (rd) {
          this.saveSelectedCard(bot.id, rd.idx);
          return;
        }
      }

      // Default: save highest-priced available stock card
      const bestIdx = this.pickBestSaveCardForAI(bot);
      this.saveSelectedCard(bot.id, bestIdx);
    }

    finishActionPhase() {
      this.clearTimers();
      this.state.quickbuyState = null;
      this.state.players.forEach((p) => (p.status = 'WAITING'));
      this.logActivity('PHASE', 'Fase Aksi selesai. Memasuki Fase Jual.');
      this.aiTimeoutHandle = setTimeout(() => {
        this.startSellPhase();
      }, this.aiDelayMs(800));
    }

    // ==================== PHASE 3: SELL ====================
    startSellPhase() {
      this.clearTimers();
      this.state.phase = 'SELL';
      this.state.activeTurnPtr = 0;

      // KSPM SV IPB Rule: Info Bursa users move to LAST in Sell Phase
      const regular = this.state.turnOrder.filter((pid) => !this.state.players[pid].usedInfoBursaThisRound);
      const infoUsers = this.state.turnOrder.filter((pid) => this.state.players[pid].usedInfoBursaThisRound);
      this.state.sellOrder = [...regular, ...infoUsers];

      if (infoUsers.length > 0) {
        const names = infoUsers.map((id) => this.state.players[id].name).join(', ');
        this.logActivity('RULE', `Aturan Info Bursa: giliran jual ${names} dipindahkan ke urutan terakhir.`);
      } else {
        this.logActivity('PHASE', 'Fase Jual dimulai. Setiap pemain dapat menjual 1 jenis Saham atau Reksadana.');
      }

      this.emit('phase', { phase: 'SELL' });
      this.advanceSellTurn(true);
    }

    advanceSellTurn(isFirst) {
      if (this.state.phase !== 'SELL') return;
      if (!isFirst) this.state.activeTurnPtr += 1;

      if (this.state.activeTurnPtr >= this.state.sellOrder.length) {
        this.finishSellPhase();
        return;
      }

      this.state.players.forEach((p) => {
        if (p.status === 'ACTIVE') p.status = 'DONE';
      });

      const active = this.getActivePlayer();
      active.status = 'ACTIVE';
      this.emit('turn_change', { playerId: active.id });

      if (active.isHuman) {
        const dur = this.getPhaseDuration('SELL');
        this.startCountdown(dur, () => {
          this.skipSell(active.id);
        });
      } else {
        this.aiTimeoutHandle = setTimeout(() => {
          this.runAISellTurn(active);
        }, this.aiDelayMs(850));
      }
    }

    executeHumanSell(sectorId, quantity) {
      return this.executeSell(0, sectorId, quantity);
    }

    executeSell(playerId, sectorId, quantity) {
      if (this.state.phase !== 'SELL') return { ok: false, reason: 'Bukan Fase Jual.' };
      const active = this.getActivePlayer();
      if (!active || active.id !== playerId) return { ok: false, reason: 'Bukan giliran Anda.' };

      const maxUnits = this.getPlayerEffectiveUnits(active, sectorId);
      const qty = Math.floor(quantity);
      if (qty < 1 || qty > maxUnits) return { ok: false, reason: 'Jumlah lembar tidak valid.' };

      this.clearTimers();
      const price = this.getSectorPrice(sectorId);
      const proceeds = qty * price;
      this.deductSoldUnits(active, sectorId, qty);
      active.coins += proceeds;
      active.status = 'DONE';

      const secName = Stocklab.SECTORS[sectorId]?.name || sectorId;
      this.logActivity('SELL', `${active.name} menjual ${qty} unit ${secName} @ ${price} Koin (+${proceeds} Koin).`);
      Stocklab.sfx.playCoin();
      this.emit('coin_change', { playerId: active.id, delta: proceeds });

      this.aiTimeoutHandle = setTimeout(() => {
        this.advanceSellTurn(false);
      }, this.aiDelayMs(700));
      return { ok: true, proceeds };
    }

    deductSoldUnits(player, sectorId, qty) {
      if (sectorId === 'REKSADANA') {
        player.shares.REKSADANA = Math.max(0, (player.shares.REKSADANA || 0) - qty);
        return;
      }
      // Deduct splitTokens first or base shares proportionally
      let remaining = qty;
      const base = player.shares[sectorId] || 0;
      const takeBase = Math.min(base, remaining);
      player.shares[sectorId] = base - takeBase;
      remaining -= takeBase;
      if (remaining > 0) {
        player.splitTokens[sectorId] = Math.max(0, (player.splitTokens[sectorId] || 0) - remaining);
      }
      if (player.shares[sectorId] === 0 && player.splitTokens[sectorId] > 0 && qty === base + player.splitTokens[sectorId]) {
        player.splitTokens[sectorId] = 0;
      }
    }

    skipHumanSell() {
      return this.skipSell(0);
    }

    skipSell(playerId) {
      if (this.state.phase !== 'SELL') return { ok: false, reason: 'Bukan Fase Jual.' };
      const active = this.getActivePlayer();
      if (!active || active.id !== playerId) return { ok: false, reason: 'Bukan giliran Anda.' };
      this.clearTimers();
      active.status = 'DONE';
      this.logActivity('SELL', `${active.name} memilih menyimpan seluruh portofolio pada Fase Jual.`);
      this.emit('update');
      this.aiTimeoutHandle = setTimeout(() => {
        this.advanceSellTurn(false);
      }, this.aiDelayMs(500));
      return { ok: true };
    }

    runAISellTurn(bot) {
      if (this.state.phase !== 'SELL') return;
      let sold = false;
      for (const secId of Stocklab.ALL_SECTOR_IDS) {
        const units = this.getPlayerEffectiveUnits(bot, secId);
        if (units <= 0) continue;
        const price = this.getSectorPrice(secId);
        // Sell if price is high (>= 7) or late round (round 5) or near crash risk
        if (price >= 7 || (this.state.currentRound === this.state.totalRounds && price >= 5)) {
          const proceeds = units * price;
          this.deductSoldUnits(bot, secId, units);
          bot.coins += proceeds;
          this.logActivity('SELL', `${bot.name} menjual ${units} unit ${Stocklab.SECTORS[secId].name} (+${proceeds} Koin).`);
          Stocklab.sfx.playCoin();
          sold = true;
          break;
        }
      }
      if (!sold) {
        this.logActivity('SELL', `${bot.name} menahan seluruh sahamnya.`);
      }
      bot.status = 'DONE';
      this.emit('update');
      this.aiTimeoutHandle = setTimeout(() => {
        this.advanceSellTurn(false);
      }, this.aiDelayMs(700));
    }

    finishSellPhase() {
      this.clearTimers();
      this.logActivity('PHASE', 'Fase Jual selesai. Bandar bersiap membuka Kartu Ekonomi!');
      this.aiTimeoutHandle = setTimeout(() => {
        this.startEconomyPhase();
      }, this.aiDelayMs(800));
    }

    // ==================== PHASE 4: ECONOMY ====================
    startEconomyPhase() {
      this.clearTimers();
      this.state.phase = 'ECONOMY';

      const beforePrices = {};
      Stocklab.ALL_SECTOR_IDS.forEach((id) => {
        beforePrices[id] = this.getSectorPrice(id);
      });

      const sectorList = this.getOrderedStockSectors();
      const cardsBySector = {};
      sectorList.forEach((secId) => {
        if (!this.state.economyDecks[secId] || this.state.economyDecks[secId].length === 0) {
          this.state.economyDecks = this.buildEconomyDecks();
        }
        cardsBySector[secId] = this.state.economyDecks[secId].shift();
      });

      const events = [];
      const traceBySector = {};
      sectorList.forEach((s) => {
        traceBySector[s] = [];
      });

      // Step 1: Check Restrukturisasi Ekonomi (cancels all other economy cards & resets all sectors to 5)
      const restrukt = sectorList.find((s) => cardsBySector[s].id === 'RESTRUKTURISASI');
      if (restrukt) {
        sectorList.forEach((s) => {
          this.state.sectorIndices[s] = Stocklab.SECTORS[s].initialIdx;
          traceBySector[s].push('Reset -> 5');
        });
        events.push({
          type: 'SPECIAL',
          text: `Restrukturisasi Ekonomi di ${Stocklab.SECTORS[restrukt].name}: semua sektor kembali ke Harga Awal (5) dan efek sektor lain dibatalkan.`
        });
      } else {
        // Step 2: Check Resesi (applies BEFORE other cards: sectors > Harga Awal 5 drop 1 step)
        const resesiSec = sectorList.find((s) => cardsBySector[s].id === 'RESESI');
        if (resesiSec) {
          const resesiMoved = [];
          sectorList.forEach((s) => {
            if (this.state.sectorIndices[s] > Stocklab.SECTORS[s].initialIdx && this.getSectorPrice(s) > 5) {
              const pBefore = this.getSectorPrice(s);
              this.applySectorStepDelta(s, -1, events, 'Efek Resesi');
              const pAfter = this.getSectorPrice(s);
              traceBySector[s].push(`Resesi ${pBefore}->${pAfter}`);
              resesiMoved.push(`${Stocklab.SECTORS[s].short} (${pBefore}->${pAfter})`);
            }
          });
          events.push({
            type: 'SPECIAL',
            text: resesiMoved.length > 0
              ? `Resesi (-1 sebelum kartu lain): ${resesiMoved.join(', ')}.`
              : 'Resesi: tidak ada saham di atas Harga Awal (5), tidak ada harga yang turun.'
          });
        }

        // Check Tax Amnesty bonus (+1 to any positive directional move)
        const hasTaxAmnesty = sectorList.some((s) => cardsBySector[s].id === 'TAX_AMNESTY');

        // Step 3: Resolve each sector's primary card (handling Merger copying neighbor)
        const effectiveDeltas = {};
        sectorList.forEach((s, idx) => {
          let card = cardsBySector[s];
          if (card.id === 'MERGER') {
            const neighborIdx = idx < sectorList.length - 1 ? idx + 1 : idx - 1;
            const neighborCard = cardsBySector[sectorList[neighborIdx]];
            card = neighborCard.id === 'MERGER' ? Stocklab.ECONOMY_CARDS.SIDEWAYS : neighborCard;
            events.push({
              type: 'SPECIAL',
              text: `Merger pada ${Stocklab.SECTORS[s].name} menyalin efek ${card.name} dari ${Stocklab.SECTORS[sectorList[neighborIdx]].name}.`
            });
          }

          let delta = card.delta || 0;
          if (hasTaxAmnesty && cardsBySector[s].id !== 'TAX_AMNESTY' && delta > 0) {
            delta += 1;
          }
          effectiveDeltas[s] = { card, delta };
        });

        sectorList.forEach((s) => {
          const { card, delta } = effectiveDeltas[s];
          const secName = Stocklab.SECTORS[s].name;

          if (delta !== 0) {
            const pBefore = this.getSectorPrice(s);
            this.applySectorStepDelta(s, delta, events, card.name);
            const pAfter = this.getSectorPrice(s);
            const taTag = hasTaxAmnesty && cardsBySector[s].id !== 'TAX_AMNESTY' && (card.delta || 0) > 0 ? '+TA' : '';
            traceBySector[s].push(`${card.name}${taTag} ${pBefore}->${pAfter}`);
          }

          if (card.id === 'DIVIDEN') {
            this.state.players.forEach((p) => {
              const units = this.getPlayerEffectiveUnits(p, s);
              if (units > 0) {
                p.coins += units;
                events.push({ type: 'COIN', text: `Dividen ${secName}: ${p.name} menerima +${units} Koin.` });
              }
            });
          } else if (card.id === 'PENERBITAN') {
            this.state.players.forEach((p) => {
              if ((p.shares[s] || 0) > 0) {
                p.splitTokens[s] = (p.splitTokens[s] || 0) + 1;
                events.push({ type: 'SPLIT', text: `Penerbitan Saham Baru ${secName}: ${p.name} mendapat +1 Token Split.` });
              }
            });
          } else if (card.id === 'PAJAK_JALAN') {
            this.state.players.forEach((p) => {
              const tax = Math.min(p.coins, p.orderRank);
              p.coins -= tax;
              events.push({ type: 'FEE', text: `Pajak Jalan: ${p.name} membayar ${tax} Koin (sesuai Urutan #${p.orderRank}).` });
            });
          } else if (card.id === 'EXTRA_FEE') {
            this.state.players.forEach((p) => {
              const units = this.getPlayerEffectiveUnits(p, s);
              if (units > 0) {
                const fee = Math.min(p.coins, units);
                p.coins -= fee;
                events.push({ type: 'FEE', text: `Extra Fee ${secName}: ${p.name} membayar ${fee} Koin.` });
              }
            });
          } else if (card.id === 'BUYBACK') {
            const buybackPrice = this.getSectorPrice(s);
            this.state.players.forEach((p) => {
              const units = this.getPlayerEffectiveUnits(p, s);
              if (units > 0) {
                const payout = units * buybackPrice;
                p.coins += payout;
                p.shares[s] = 0;
                p.splitTokens[s] = 0;
                events.push({ type: 'COIN', text: `Buyback ${secName}: ${p.name} menjual wajib ${units} unit @ ${buybackPrice} (+${payout} Koin).` });
              }
            });
            this.state.sectorIndices[s] = Stocklab.SECTORS[s].initialIdx;
            traceBySector[s].push('Reset -> 5');
            events.push({ type: 'SPECIAL', text: `Buyback: Harga ${secName} dikembalikan ke Harga Awal (5).` });
          }
        });

        // Step 4: Check Stimulus Ekonomi (applies AFTER other cards: ONLY sectors strictly below Harga Awal 5 rise 1 step)
        const stimSec = sectorList.find((s) => cardsBySector[s].id === 'STIMULUS');
        if (stimSec) {
          const stimMoved = [];
          sectorList.forEach((s) => {
            if (this.state.sectorIndices[s] < Stocklab.SECTORS[s].initialIdx && this.getSectorPrice(s) < 5) {
              const pBefore = this.getSectorPrice(s);
              this.applySectorStepDelta(s, 1, events, 'Efek Stimulus Ekonomi');
              const pAfter = this.getSectorPrice(s);
              traceBySector[s].push(`Stimulus ${pBefore}->${pAfter}`);
              stimMoved.push(`${Stocklab.SECTORS[s].short} (${pBefore}->${pAfter})`);
            }
          });
          events.push({
            type: 'SPECIAL',
            text: stimMoved.length > 0
              ? `Stimulus Ekonomi (+1 setelah kartu lain): ${stimMoved.join(', ')}. Saham harga >= 5 tidak naik.`
              : 'Stimulus Ekonomi: tidak ada saham di bawah Harga Awal (5), tidak ada harga yang naik.'
          });
        }
      }

      const afterPrices = {};
      Stocklab.ALL_SECTOR_IDS.forEach((id) => {
        afterPrices[id] = this.getSectorPrice(id);
      });

      this.state.revealedEconomy = { cardsBySector, events, beforePrices, afterPrices, traceBySector };
      events.forEach((ev) => this.logActivity(ev.type || 'ECON', ev.text));
      this.logActivity('PHASE', `Ronde ${this.state.currentRound} — Fase Ekonomi dibuka.`);
      Stocklab.sfx.playBell();
      this.emit('economy_revealed', this.state.revealedEconomy);

      const dur = this.getPhaseDuration('ECONOMY');
      this.startCountdown(dur, () => {
        this.proceedAfterEconomy();
      });
    }

    applySectorStepDelta(sectorId, delta, events, sourceLabel) {
      const sec = Stocklab.SECTORS[sectorId];
      const nextIdx = this.state.sectorIndices[sectorId] + delta;

      if (nextIdx < 0) {
        // STOCK CRASH!
        this.state.sectorIndices[sectorId] = sec.initialIdx;
        let wipedTotal = 0;
        this.state.players.forEach((p) => {
          wipedTotal += this.getPlayerEffectiveUnits(p, sectorId);
          p.shares[sectorId] = 0;
          p.splitTokens[sectorId] = 0;
        });
        Stocklab.sfx.playCrash();
        events.push({
          type: 'CRASH',
          sectorId,
          text: `STOCK CRASH ${sec.name} (${sourceLabel})! Semua saham sektor ini hangus (${wipedTotal} unit) & harga reset ke 5.`
        });
      } else if (nextIdx >= sec.track.length) {
        // STOCK SPLIT!
        this.state.sectorIndices[sectorId] = sec.initialIdx;
        this.state.players.forEach((p) => {
          const curUnits = this.getPlayerEffectiveUnits(p, sectorId);
          if (curUnits > 0) {
            p.splitTokens[sectorId] = (p.splitTokens[sectorId] || 0) + curUnits;
          }
        });
        Stocklab.sfx.playSplit();
        events.push({
          type: 'SPLIT',
          sectorId,
          text: `STOCK SPLIT x2 ${sec.name} (${sourceLabel})! Pemegang saham mendapat Token Split (kepemilikan x2) & harga reset ke 5.`
        });
      } else {
        this.state.sectorIndices[sectorId] = nextIdx;
      }
    }

    proceedAfterEconomy() {
      if (this.state.phase !== 'ECONOMY') return;
      this.clearTimers();
      if (this.state.currentRound >= this.state.totalRounds) {
        this.finishMatch();
      } else {
        this.state.currentRound += 1;
        this.startBiddingPhase();
      }
    }

    bandarForceAdvance() {
      if (this.state.phase === 'BIDDING') {
        this.finalizeBidding(true);
      } else if (this.state.phase === 'ACTION') {
        const active = this.getActivePlayer();
        if (active) {
          const idx = this.tableCardsIndexFirstAvailable();
          if (idx !== -1) this.saveSelectedCard(active.id, idx);
          else this.finishActionPhase();
        }
      } else if (this.state.phase === 'SELL') {
        const active = this.getActivePlayer();
        if (active && active.isHuman) this.skipSell(active.id);
        else if (active) this.runAISellTurn(active);
      } else if (this.state.phase === 'ECONOMY') {
        this.proceedAfterEconomy();
      }
    }

    tableCardsIndexFirstAvailable() {
      return this.state.tableCards.findIndex((c) => !c.taken);
    }

    // ==================== GAME OVER & FINAL SCORING ====================
    finishMatch() {
      this.clearTimers();
      this.state.phase = 'GAMEOVER';

      const results = this.state.players.map((p) => {
        const stockVal = this.getPlayerStockValue(p);
        const mfVal = this.getPlayerMutualFundValue(p);
        const debtPenalty = (p.debtCards || 0) * 13;
        const netWorth = p.coins + stockVal + mfVal - debtPenalty;
        return {
          id: p.id,
          name: p.name,
          initials: p.initials,
          avatar: p.avatar || null,
          color: p.color,
          isHuman: p.isHuman,
          coins: p.coins,
          stockVal,
          mfVal,
          debtCards: p.debtCards || 0,
          debtPenalty,
          netWorth,
          orderRank: p.orderRank
        };
      });

      // Tie-breaker: highest coins, then orderRank (Booklet VI.4.B/C)
      results.sort((a, b) => {
        if (b.netWorth !== a.netWorth) return b.netWorth - a.netWorth;
        if (b.coins !== a.coins) return b.coins - a.coins;
        return a.orderRank - b.orderRank;
      });

      const penyisihanPts = [5, 4, 3, 2, 1];
      results.forEach((r, idx) => {
        r.rank = idx + 1;
        r.rankPoints = penyisihanPts[idx];
      });

      this.state.finalResults = results;
      this.logActivity('GAMEOVER', `Permainan selesai! Juara 1: ${results[0].name} dengan total aset ${results[0].netWorth} Koin.`);
      Stocklab.sfx.playSplit();
      this.emit('gameover', { results });
    }
  }

  Stocklab.StocklabEngine = StocklabEngine;
  if (typeof window !== 'undefined') {
    Stocklab.engine = new StocklabEngine();
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = StocklabEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
