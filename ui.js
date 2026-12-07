/**
 * TABLETOP UI RENDERER & INTERACTION CONTROLLER — VIRTUAL STOCKLAB KSPM SV IPB
 * Handles presentation, phase-specific views, card inspector, GSAP animations, and modals.
 */

(function (global) {
  const Stocklab = (global.Stocklab = global.Stocklab || {});
  const engine = Stocklab.engine;

  const PROFILE_STORAGE_KEY = 'stocklab_kspm_sv_ipb_profile_v1';

  const uiState = {
    bidDraft: 1,
    sellSelectedSector: null,
    sellQty: 1,
    inspectedCardIdx: null, // For bidding preview or non-turn inspection
    selectedCardIdx: null, // Used in online mode before committing SAVE/ACTIVATE
    lobbyMode: 'SOLO', // 'SOLO' | 'ONLINE'
    lobbyTimerMode: 'PRACTICE',
    lobbyPov: 'PLAYER',
    lobbySpeed: 'NORMAL',
    onlineTimerMode: 'PRACTICE',
    onlineSpeed: 'NORMAL',
    profileName: 'Anda',
    profileAvatar: null,
    cameraStream: null,
    lastPhaseRendered: null,
    lastRoundRendered: null
  };

  const el = (id) => document.getElementById(id);

  const isOnline = () => Boolean(Stocklab.net && Stocklab.net.isOnline());
  const getMySeatId = () => (isOnline() ? Stocklab.net.mySeatId : 0);
  const getActiveState = () => (isOnline() && Stocklab.net.lastState ? Stocklab.net.lastState : engine.state);
  const getMyPlayer = (state) => state.players[getMySeatId()] || state.players[0];
  const isMyPlayer = (p) => Boolean(p && p.id === getMySeatId());
  const getSelectedIdx = (state) => (isOnline() ? uiState.selectedCardIdx : state.selectedCardIdx);

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function renderAvatarInner(player, fallback = '??') {
    if (player && player.avatar) {
      return `<img src="${player.avatar}" alt="${escapeHtml(player.name || 'Pemain')}" class="avatar-photo" />`;
    }
    return escapeHtml(player?.initials || fallback);
  }

  function refreshIcons() {
    if (global.lucide && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons();
    }
  }

  function animateIfAllowed(target, vars) {
    if (!getActiveState().reducedMotion && global.gsap && target) {
      global.gsap.fromTo(target, vars.from, vars.to);
    }
  }

  function canViewPlayerCoins(state, player) {
    if (isOnline()) {
      return Boolean(isMyPlayer(player) || state.phase === 'GAMEOVER');
    }
    return Boolean(isMyPlayer(player) || state.povRole !== 'PLAYER' || state.phase === 'GAMEOVER');
  }

  // ==================== FACE PHOTO PROFILE & CAMERA HELPERS ====================
  function loadSavedProfile() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.name) uiState.profileName = String(parsed.name).slice(0, 20);
        if (typeof parsed.avatar === 'string' && parsed.avatar.startsWith('data:image/')) {
          uiState.profileAvatar = parsed.avatar;
        }
      }
    } catch (e) {
      // Ignore storage failures
    }
    if (el('inputPlayerName')) el('inputPlayerName').value = uiState.profileName;
    renderProfilePreview();
  }

  function persistProfile() {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(
          PROFILE_STORAGE_KEY,
          JSON.stringify({ name: uiState.profileName, avatar: uiState.profileAvatar })
        );
      }
    } catch (e) {
      // Ignore quota issues
    }
  }

  function renderProfilePreview() {
    const preview = el('profileAvatarPreview');
    const clearBtn = el('btnClearAvatar');
    if (!preview) return;
    const cleanName = (uiState.profileName || 'Anda').trim() || 'Anda';
    const initials = cleanName.slice(0, 2).toUpperCase();
    preview.innerHTML = renderAvatarInner({ name: cleanName, initials, avatar: uiState.profileAvatar }, initials);
    if (clearBtn) clearBtn.classList.toggle('hidden', !uiState.profileAvatar);
  }

  function compressSourceToAvatar(source, sw, sh) {
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const minSide = Math.min(sw, sh);
    const sx = Math.max(0, (sw - minSide) / 2);
    const sy = Math.max(0, (sh - minSide) / 2);
    ctx.drawImage(source, sx, sy, minSide, minSide, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.78);
  }

  function applyNewAvatar(dataUrl) {
    uiState.profileAvatar = dataUrl;
    persistProfile();
    renderProfilePreview();
    if (isOnline()) {
      Stocklab.net.updateProfile({ name: uiState.profileName, avatar: uiState.profileAvatar });
    }
    refreshIcons();
  }

  function stopCameraStream() {
    if (uiState.cameraStream) {
      uiState.cameraStream.getTracks().forEach((t) => t.stop());
      uiState.cameraStream = null;
    }
    const video = el('cameraVideo');
    if (video) video.srcObject = null;
    const box = el('cameraPreviewBox');
    if (box) box.classList.add('hidden');
  }

  async function openCameraViewfinder() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Kamera browser tidak tersedia — silakan gunakan tombol Upload Foto.', 'rule');
      el('inputAvatarFile')?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 } },
        audio: false
      });
      uiState.cameraStream = stream;
      const video = el('cameraVideo');
      video.srcObject = stream;
      el('cameraPreviewBox').classList.remove('hidden');
    } catch (err) {
      showToast('Izin kamera ditolak/tidak ditemukan — silakan pilih foto dari galeri.', 'rule');
    }
  }

  function snapCameraPhoto() {
    const video = el('cameraVideo');
    if (!video || !video.videoWidth || !video.videoHeight) return;
    // Mirror horizontally to match natural selfie preview
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const minSide = Math.min(video.videoWidth, video.videoHeight);
    const sx = (video.videoWidth - minSide) / 2;
    const sy = (video.videoHeight - minSide) / 2;
    ctx.save();
    ctx.translate(size, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, sx, sy, minSide, minSide, 0, 0, size, size);
    ctx.restore();
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    Stocklab.sfx.playCoin();
    stopCameraStream();
    applyNewAvatar(dataUrl);
  }

  function buildTableCardFaceHtml(card, secName, actName) {
    return `
      <div class="card-3d-inner">
        <div class="card-3d-face card-3d-front">
          <img src="${card.img}" alt="${secName} - ${actName}" onerror="Stocklab.CARD_ASSETS.handleImgError(this, '${secName} ${actName}')" />
        </div>
        <div class="card-3d-face card-3d-back">
          <img src="${Stocklab.CARD_ASSETS.CARD_BACK}" alt="Kartu Stocklab" />
        </div>
      </div>
    `;
  }

  // ==================== CARD FLIGHT, SHUFFLE & 3D FLIP ANIMATIONS ====================
  function clearCardAnimLayer() {
    const layer = el('cardAnimLayer');
    if (layer) layer.innerHTML = '';
  }

  function createFloatingCard3D(frontImg, rect, extraClass = '', badgeText = '') {
    const layer = el('cardAnimLayer');
    if (!layer || !rect || rect.width <= 0 || rect.height <= 0) return null;

    const cardEl = document.createElement('div');
    cardEl.className = `fx-card-3d ${extraClass}`.trim();
    cardEl.style.left = `${rect.left}px`;
    cardEl.style.top = `${rect.top}px`;
    cardEl.style.width = `${rect.width}px`;
    cardEl.style.height = `${rect.height}px`;
    cardEl.innerHTML = `
      <div class="fx-card-face fx-card-front">
        <img src="${frontImg}" alt="" />
        ${badgeText ? `<span class="fx-action-pill">${badgeText}</span>` : ''}
      </div>
      <div class="fx-card-face fx-card-back">
        <img src="${Stocklab.CARD_ASSETS.CARD_BACK}" alt="" />
      </div>
    `;
    layer.appendChild(cardEl);
    return cardEl;
  }

  function animateLobbyBoardShuffle() {
    const imgs = document.querySelectorAll('#lobbyPreviewStrip img');
    const icon = document.querySelector('#btnShuffleBoards svg, #btnShuffleBoards i');
    if (icon) {
      global.gsap.fromTo(icon, { rotation: 0 }, { rotation: 360, duration: 0.45, ease: 'power2.out' });
    }
    if (!imgs.length) return;
    global.gsap.fromTo(
      imgs,
      { opacity: 0.4, scale: 0.82, y: -12, rotationY: 90 },
      { opacity: 1, scale: 1, y: 0, rotationY: 0, duration: 0.42, stagger: 0.05, ease: 'back.out(1.4)', clearProps: 'transform' }
    );
  }

  function animateDeckRiffleAndDeal(gridEl, isReshuffle = false) {
    const layer = el('cardAnimLayer');
    const feltStage = document.querySelector('.felt-stage');
    if (!gridEl || !feltStage) return;

    const slots = Array.from(gridEl.querySelectorAll('.table-card-slot'));
    const inners = Array.from(gridEl.querySelectorAll('.card-3d-inner'));
    if (!slots.length) return;

    const stageRect = feltStage.getBoundingClientRect();
    const deckW = Math.min(82, Math.max(58, slots[0].getBoundingClientRect().width * 0.72));
    const deckH = deckW * 1.4;
    const deckCx = stageRect.left + stageRect.width * 0.52;
    const deckCy = stageRect.top + stageRect.height * 0.54;

    // Hide cards briefly until riffle finishes
    global.gsap.set(slots, { opacity: 0, scale: 0.78 });
    global.gsap.set(inners, { rotationY: -180 });

    const deckPackets = [];
    if (layer) {
      for (let i = 0; i < 6; i++) {
        const pkt = document.createElement('div');
        pkt.className = 'fx-deck-card';
        pkt.style.left = `${deckCx - deckW / 2}px`;
        pkt.style.top = `${deckCy - deckH / 2 - i * 1.5}px`;
        pkt.style.width = `${deckW}px`;
        pkt.style.height = `${deckH}px`;
        pkt.innerHTML = `<img src="${Stocklab.CARD_ASSETS.CARD_BACK}" alt="" />`;
        layer.appendChild(pkt);
        deckPackets.push(pkt);
      }

      const riffleTl = global.gsap.timeline({
        onComplete: () => deckPackets.forEach((p) => p.remove())
      });
      const passes = isReshuffle ? 2 : 1;
      for (let p = 0; p < passes; p++) {
        riffleTl
          .to(deckPackets, {
            x: (i) => (i % 2 === 0 ? -42 : 42),
            rotation: (i) => (i % 2 === 0 ? -9 : 9),
            duration: 0.14,
            ease: 'power2.out'
          })
          .to(deckPackets, {
            x: 0,
            rotation: 0,
            duration: 0.14,
            stagger: 0.015,
            ease: 'power2.in'
          });
      }
      riffleTl.to(deckPackets, { opacity: 0, scale: 0.75, duration: 0.18, ease: 'power1.out' });
    }

    const dealDelay = isReshuffle ? 0.34 : 0.2;
    slots.forEach((slot, idx) => {
      const r = slot.getBoundingClientRect();
      const dx = deckCx - (r.left + r.width / 2);
      const dy = deckCy - (r.top + r.height / 2);
      const d = dealDelay + idx * 0.036;

      global.gsap.fromTo(
        slot,
        { opacity: 0, x: dx * 0.65, y: dy * 0.65, scale: 0.72 },
        { opacity: 1, x: 0, y: 0, scale: 1, duration: 0.34, delay: d, ease: 'power2.out', clearProps: 'transform' }
      );
      if (inners[idx]) {
        global.gsap.fromTo(
          inners[idx],
          { rotationY: -180 },
          { rotationY: 0, duration: 0.44, delay: d + 0.08, ease: 'back.out(1.25)', clearProps: 'transform' }
        );
      }
    });
  }

  function animateCardActivateFlip(card, slotEl, player) {
    const feltStage = document.querySelector('.felt-stage');
    if (!card || !slotEl || !feltStage) return;

    const srcRect = slotEl.getBoundingClientRect();
    const stageRect = feltStage.getBoundingClientRect();
    const actMeta = Stocklab.ACTION_META[card.action];
    const who = player && !player.isHuman ? `${player.initials} • ` : '';
    const badge = `${who}AKTIFKAN • ${(actMeta?.name || card.action).toUpperCase()}`;

    const floatEl = createFloatingCard3D(card.img, srcRect, 'fx-activate-card', badge);
    if (!floatEl) return;

    const targetDx = stageRect.left + stageRect.width / 2 - (srcRect.left + srcRect.width / 2);
    const targetDy = stageRect.top + stageRect.height / 2 - (srcRect.top + srcRect.height / 2);

    const tl = global.gsap.timeline({
      onComplete: () => floatEl.remove()
    });
    tl.to(floatEl, {
      x: targetDx,
      y: targetDy,
      scale: 1.28,
      duration: 0.26,
      ease: 'power2.out'
    })
      .to(floatEl, {
        rotationY: 360,
        duration: 0.44,
        ease: 'power2.inOut'
      })
      .to(floatEl, {
        scale: 1.46,
        opacity: 0,
        y: targetDy - 18,
        duration: 0.22,
        delay: 0.14,
        ease: 'power2.in'
      });
  }

  function animateCardTakeFlight(card, slotEl, playerId) {
    if (!card || !slotEl) return;
    const srcRect = slotEl.getBoundingClientRect();
    const isMe = playerId === getMySeatId();
    const destEl = isMe
      ? (document.querySelector(`.hand-stack-pill[data-sector="${card.sector}"]`) || el('playerHandStrip'))
      : document.querySelector(`.player-card-row[data-player-id="${playerId}"]`);
    if (!destEl) return;

    const destRect = destEl.getBoundingClientRect();
    const floatEl = createFloatingCard3D(card.img, srcRect);
    if (!floatEl) return;

    const dx = destRect.left + destRect.width / 2 - (srcRect.left + srcRect.width / 2);
    const dy = destRect.top + destRect.height / 2 - (srcRect.top + srcRect.height / 2);

    const tl = global.gsap.timeline({
      onComplete: () => {
        floatEl.remove();
        global.gsap.fromTo(
          destEl,
          { scale: 1.08, boxShadow: '0 0 0 2px rgba(16, 185, 129, 0.7)' },
          { scale: 1, boxShadow: '0 0 0 0px rgba(16, 185, 129, 0)', duration: 0.32, ease: 'power2.out', clearProps: 'transform,boxShadow' }
        );
      }
    });

    tl.to(floatEl, {
      scale: 1.08,
      y: -14,
      rotationY: isMe ? 18 : 180,
      duration: 0.16,
      ease: 'power1.out'
    }).to(floatEl, {
      x: dx,
      y: dy,
      scale: 0.3,
      rotationY: isMe ? 0 : 360,
      opacity: 0.25,
      duration: 0.44,
      ease: 'power3.inOut'
    });
  }

  function animateAkuisisiTransfer(sectorId, fromPlayerId, toPlayerId) {
    const fromEl = document.querySelector(`.player-card-row[data-player-id="${fromPlayerId}"]`);
    const toEl = toPlayerId === getMySeatId()
      ? (document.querySelector(`.hand-stack-pill[data-sector="${sectorId}"]`) || el('playerHandStrip'))
      : document.querySelector(`.player-card-row[data-player-id="${toPlayerId}"]`);
    if (!fromEl || !toEl) return;

    const r1 = fromEl.getBoundingClientRect();
    const r2 = toEl.getBoundingClientRect();
    const startRect = { left: r1.left + r1.width * 0.3, top: r1.top + 8, width: 64, height: 90 };
    const cardImg = Stocklab.CARD_ASSETS.getActionCardImage(sectorId, 'AKUISISI');
    const floatEl = createFloatingCard3D(cardImg, startRect);
    if (!floatEl) return;

    const dx = r2.left + r2.width / 2 - (startRect.left + startRect.width / 2);
    const dy = r2.top + r2.height / 2 - (startRect.top + startRect.height / 2);

    global.gsap.fromTo(
      floatEl,
      { opacity: 0, scale: 0.5 },
      {
        opacity: 1,
        scale: 0.95,
        x: dx * 0.5,
        y: dy * 0.5 - 24,
        rotationY: 180,
        duration: 0.28,
        delay: 0.32,
        ease: 'power2.out',
        onComplete: () => {
          global.gsap.to(floatEl, {
            x: dx,
            y: dy,
            scale: 0.35,
            rotationY: 360,
            opacity: 0.2,
            duration: 0.36,
            ease: 'power2.in',
            onComplete: () => floatEl.remove()
          });
        }
      }
    );
  }

  function pulseMarketBoards(sectorIds = []) {
    sectorIds.forEach((secId) => {
      const board = document.querySelector(`.board-sector-card[data-sector="${secId}"]`);
      if (!board) return;
      global.gsap.fromTo(
        board,
        { scale: 1.05, borderColor: '#F59E0B' },
        { scale: 1, borderColor: 'rgba(255,255,255,0.1)', duration: 0.55, ease: 'elastic.out(1, 0.6)', clearProps: 'transform,borderColor' }
      );
    });
  }

  function animateEconomyRevealFlip(econ) {
    const inners = document.querySelectorAll('#economyCardsGrid .econ-card-3d-inner');
    const cards = document.querySelectorAll('#economyCardsGrid .econ-reveal-card');
    if (cards.length) {
      global.gsap.fromTo(
        cards,
        { opacity: 0, y: 14, scale: 0.94 },
        { opacity: 1, y: 0, scale: 1, duration: 0.28, stagger: 0.08, ease: 'power2.out', clearProps: 'transform' }
      );
    }
    if (inners.length) {
      global.gsap.fromTo(
        inners,
        { rotationY: 180, scale: 0.92 },
        { rotationY: 0, scale: 1, duration: 0.58, stagger: 0.12, ease: 'back.out(1.25)', clearProps: 'transform' }
      );
    }
    if (econ && econ.beforePrices && econ.afterPrices) {
      const changed = Stocklab.ALL_SECTOR_IDS.filter((id) => econ.beforePrices[id] !== econ.afterPrices[id]);
      if (changed.length) pulseMarketBoards(changed);
    }
  }

  // ==================== TOAST NOTIFICATIONS ====================
  function showToast(message, type = 'info') {
    const stack = el('toastStack');
    if (!stack) return;
    const item = document.createElement('div');
    item.className = `toast-item type-${type}`;
    item.textContent = message;
    stack.prepend(item);

    animateIfAllowed(item, {
      from: { opacity: 0, x: 24 },
      to: { opacity: 1, x: 0, duration: 0.25, ease: 'power2.out' }
    });

    while (stack.children.length > 4) {
      stack.lastElementChild.remove();
    }

    setTimeout(() => {
      if (item.parentNode) item.remove();
    }, 4200);
  }

  // ==================== HEADER & PHASE STEPPER ====================
  function renderHeader(state) {
    el('hdrRound').textContent = `${state.currentRound} / ${state.totalRounds}`;

    const phasesOrder = ['BIDDING', 'ACTION', 'SELL', 'ECONOMY'];
    const curIdx = phasesOrder.indexOf(state.phase);
    document.querySelectorAll('.step-item').forEach((node) => {
      const p = node.dataset.phase;
      const pIdx = phasesOrder.indexOf(p);
      node.classList.remove('active', 'completed');
      if (p === state.phase) node.classList.add('active');
      else if (curIdx > pIdx && curIdx !== -1) node.classList.add('completed');
    });

    const active = engine.getActivePlayer();
    const turnPill = el('hdrTurnPill');
    const turnLabel = el('hdrTurnLabel');
    turnPill.classList.remove('my-turn');

    if (state.phase === 'LOBBY') {
      turnLabel.textContent = 'Lobby Persiapan';
    } else if (state.phase === 'BIDDING') {
      turnLabel.textContent = state.bidsRevealed ? 'Lelang Ditutup' : 'Bidding Tertutup';
    } else if (state.phase === 'ECONOMY') {
      turnLabel.textContent = 'Pembukaan Ekonomi';
    } else if (state.phase === 'GAMEOVER') {
      turnLabel.textContent = 'Pertandingan Selesai';
    } else if (active) {
      if (isMyPlayer(active)) {
        turnLabel.textContent = 'Giliran Anda';
        turnPill.classList.add('my-turn');
      } else {
        turnLabel.textContent = `Giliran: ${active.name.split(' ')[0]}`;
      }
    }

    renderTimerOnly(state);

    const online = isOnline();
    document.querySelector('.pov-switcher')?.classList.toggle('hidden', online);
    el('btnSpeedToggle')?.classList.toggle('hidden', online);
    el('btnResetMatch').title = online ? 'Keluar dari Room' : 'Atur Ulang Pertandingan';
    if (el('sidebarRoomBadge')) el('sidebarRoomBadge').textContent = state.roomCode || 'KSPM-SV-IPB';
    if (el('hdrSyncPill')) {
      el('hdrSyncPill').innerHTML = `<span class="sync-dot"></span><span class="mono">${online ? 'ONLINE' : 'SYNC'}</span>`;
    }

    document.querySelectorAll('.pov-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pov === state.povRole);
    });

    el('btnSpeedToggle').textContent = state.aiSpeed === 'FAST' ? '2x' : '1x';
    el('btnSpeedToggle').classList.toggle('active-toggle', state.aiSpeed === 'FAST');
    el('btnMotionToggle').classList.toggle('active-toggle', state.reducedMotion);
    document.body.classList.toggle('reduced-motion', state.reducedMotion);
    el('bandarControlBox').classList.toggle('hidden', online || state.povRole !== 'BANDAR');
  }

  function renderTimerOnly(state) {
    const timerVal = el('hdrTimerVal');
    const timerPill = el('hdrTimerPill');
    if (state.phase === 'LOBBY' || state.phase === 'GAMEOVER') {
      timerVal.textContent = '--s';
      timerPill.classList.remove('urgent');
      return;
    }
    timerVal.textContent = state.isPaused ? 'JEDA' : `${state.timeRemaining}s`;
    timerPill.classList.toggle('urgent', !state.isPaused && state.timeRemaining > 0 && state.timeRemaining <= 3);
  }

  // ==================== LEFT PLAYER SIDEBAR ====================
  function renderPlayerSidebar(state) {
    const list = el('playerSidebarList');
    list.innerHTML = '';

    const displayOrder = state.phase === 'SELL' ? state.sellOrder : state.turnOrder;
    const activePlayer = engine.getActivePlayer();

    displayOrder.forEach((pid) => {
      const p = state.players[pid];
      const isActive = activePlayer && activePlayer.id === p.id && (state.phase === 'ACTION' || state.phase === 'SELL');
      const totalCards = engine.getTotalOwnedCards(p);

      let statusLabel = 'Menunggu';
      let statusCls = '';
      if (state.phase === 'BIDDING') {
        if (p.bidSubmitted) {
          statusLabel = (state.bidsRevealed || (!isOnline() && state.povRole !== 'PLAYER') || isMyPlayer(p))
            ? `Bid: ${p.lastBid}`
            : 'Sudah Bid';
          statusCls = 'status-done';
        } else {
          statusLabel = 'Memilih Bid';
        }
      } else if (isActive && state.quickbuyState && state.quickbuyState.playerId === p.id) {
        const qbNum = (state.quickbuyState.totalPicks - state.quickbuyState.remainingPicks) + 1;
        statusLabel = `Quickbuy (${qbNum}/${state.quickbuyState.totalPicks})`;
        statusCls = 'status-qb';
      } else if (isActive) {
        statusLabel = 'Aktif';
        statusCls = 'status-active';
      } else if (p.status === 'QUICKBUY_DONE') {
        statusLabel = 'Quickbuy Selesai';
        statusCls = 'status-qb';
      } else if (p.status === 'DONE') {
        statusLabel = 'Selesai';
        statusCls = 'status-done';
      }

      const isMe = isMyPlayer(p);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.playerId = p.id;
      btn.className = `player-card-row ${isActive ? 'is-active' : ''} ${isMe ? 'is-human' : ''}`;

      const showCoins = canViewPlayerCoins(state, p);
      const coinHtml = showCoins
        ? `<img src="${Stocklab.CARD_ASSETS.TOKENS.COIN_1}" alt="Koin" /><span class="mono">${p.coins}</span>`
        : `<img src="${Stocklab.CARD_ASSETS.TOKENS.COIN_1}" alt="Koin Rahasia" class="coin-hidden-icon" /><span class="mono coin-private-tag" title="Saldo koin lawan bersifat rahasia (privat)"><i data-lucide="lock" class="icon-xs"></i>Privat</span>`;

      const orderedAll = state.boardOrder || Stocklab.ALL_SECTOR_IDS;
      const ownedChips = orderedAll
        .map((secId) => {
          const units = engine.getPlayerEffectiveUnits(p, secId);
          if (units <= 0) return '';
          const sec = Stocklab.SECTORS[secId];
          const splits = secId !== 'REKSADANA' ? (p.splitTokens[secId] || 0) : 0;
          return `
            <span class="public-card-chip" style="border-color:${sec.color}55;" title="${sec.name}: ${units} Unit${splits > 0 ? ` (${splits} Split)` : ''}">
              <img src="${Stocklab.CARD_ASSETS.getActionCardImage(secId, 'AKUISISI')}" alt="${sec.short}" class="public-card-thumb" />
              <span style="color:${sec.color};">${sec.short.slice(0, 3)}</span>
              <span class="public-card-cnt mono">x${units}</span>
            </span>
          `;
        })
        .filter(Boolean)
        .join('');

      btn.innerHTML = `
        <div class="player-row-top">
          <div class="player-identity">
            <div class="player-avatar-circle" style="background:${p.color};">${renderAvatarInner(p)}</div>
            <div class="player-name-block">
              <div class="player-name-line">
                <span>${escapeHtml(p.name)}</span>
                ${isMe ? '<span class="you-tag">ANDA</span>' : ''}
                ${p.isDisconnected ? '<span class="disconnect-tag">OFFLINE</span>' : ''}
              </div>
              <div class="player-persona-sub">${escapeHtml(p.persona)}</div>
            </div>
          </div>
          <img src="${Stocklab.CARD_ASSETS.getOrderImage(p.orderRank)}" alt="Urutan ${p.orderRank}" class="order-card-thumb" onerror="Stocklab.CARD_ASSETS.handleImgError(this)" />
        </div>

        <div class="player-row-stats">
          <div class="coin-readout ${showCoins ? '' : 'is-private'}">
            ${coinHtml}
          </div>
          <span class="mono muted-text">${totalCards} Kartu</span>
          <span class="player-status-pill ${statusCls}">${statusLabel}</span>
        </div>

        <div class="player-public-cards">
          ${ownedChips || '<span class="player-no-cards-note">Belum ada kartu saham</span>'}
        </div>

        ${(p.usedInfoBursaThisRound || p.debtCards > 0) ? `
          <div class="player-extra-badges">
            ${p.usedInfoBursaThisRound ? '<span class="mini-flag">Info Bursa (Jual Akhir)</span>' : ''}
            ${p.debtCards > 0 ? `<span class="mini-flag debt">Utang x${p.debtCards}</span>` : ''}
          </div>
        ` : ''}
      `;

      btn.addEventListener('click', () => openPlayerInspectorModal(p.id));
      list.appendChild(btn);
    });
  }

  // ==================== LOBBY & ONLINE ROOM PREVIEW ====================
  function renderLobbyBoardPreview(state) {
    const strip = el('lobbyPreviewStrip');
    const note = el('lobbyReksadanaPairNote');
    if (!strip) return;

    const boardOrder = state.boardOrder || ['KONSUMER', 'KEUANGAN', 'REKSADANA', 'AGRIKULTUR', 'TAMBANG'];
    strip.innerHTML = boardOrder
      .map((secId) => {
        const sec = Stocklab.SECTORS[secId];
        return `<img src="${sec.boardImg}" alt="${sec.name}" title="${sec.name}" class="${sec.isMutualFund ? 'portrait-board' : ''}" />`;
      })
      .join('');

    if (note) {
      const [leftId, rightId] = engine.getReksadanaLinkedSectors();
      const leftSec = Stocklab.SECTORS[leftId];
      const rightSec = Stocklab.SECTORS[rightId];
      note.textContent = `Urutan Acak • Reksadana = floor((${leftSec.short} + ${rightSec.short}) / 2)`;
    }
  }

  function renderLobbyUI() {
    const soloPane = el('soloSetupPane');
    const onlinePane = el('onlineSetupPane');
    const entryView = el('onlineEntryView');
    const roomView = el('onlineRoomView');
    const btnStartSolo = el('btnStartMatch');
    const btnStartOnline = el('btnStartOnlineMatch');
    const waitStatus = el('onlineWaitStatus');

    const onlineMode = uiState.lobbyMode === 'ONLINE';
    soloPane.classList.toggle('hidden', onlineMode);
    onlinePane.classList.toggle('hidden', !onlineMode);

    document.querySelectorAll('#lobbyModeGroup .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === uiState.lobbyMode);
    });

    if (!onlineMode) {
      btnStartSolo.classList.remove('hidden');
      btnStartOnline.classList.add('hidden');
      waitStatus.classList.add('hidden');
      renderLobbyBoardPreview(engine.state);
      return;
    }

    btnStartSolo.classList.add('hidden');
    const inRoom = isOnline();
    entryView.classList.toggle('hidden', inRoom);
    roomView.classList.toggle('hidden', !inRoom);

    if (!inRoom) {
      btnStartOnline.classList.add('hidden');
      waitStatus.classList.add('hidden');
      return;
    }

    const room = Stocklab.net.room;
    const mySeatId = Stocklab.net.mySeatId;
    const amHost = Stocklab.net.isHost();

    el('roomCodeDisplay').textContent = room.code;
    const seatsGrid = el('onlineRoomSeatsGrid');
    seatsGrid.innerHTML = room.seats
      .map((seat, idx) => {
        if (!seat) {
          return `
            <div class="room-seat-card">
              <div class="room-seat-avatar ai-empty">AI</div>
              <div class="room-seat-name muted-text">Kursi #${idx + 1}</div>
              <div class="room-seat-tags"><span class="badge-muted">Diisi Bot AI</span></div>
            </div>
          `;
        }
        const isMe = idx === mySeatId;
        return `
          <div class="room-seat-card occupied ${isMe ? 'is-me' : ''}">
            <div class="room-seat-avatar" style="background:${seat.color};">${renderAvatarInner(seat)}</div>
            <div class="room-seat-name" title="${escapeHtml(seat.name)}">${escapeHtml(seat.name)}</div>
            <div class="room-seat-tags">
              ${seat.isHost ? '<span class="badge-gold">HOST</span>' : ''}
              ${isMe ? '<span class="you-tag">ANDA</span>' : ''}
            </div>
          </div>
        `;
      })
      .join('');

    const boardStrip = el('onlineBoardPreviewStrip');
    const pairNote = el('onlineReksadanaPairNote');
    const boardOrder = room.boardOrder || ['KONSUMER', 'KEUANGAN', 'REKSADANA', 'AGRIKULTUR', 'TAMBANG'];
    if (boardStrip) {
      boardStrip.innerHTML = boardOrder
        .map((secId) => {
          const sec = Stocklab.SECTORS[secId];
          return `<img src="${sec.boardImg}" alt="${sec.name}" title="${sec.name}" class="${sec.isMutualFund ? 'portrait-board' : ''}" />`;
        })
        .join('');
    }
    if (pairNote && Array.isArray(room.reksadanaLinked) && room.reksadanaLinked.length === 2) {
      const lSec = Stocklab.SECTORS[room.reksadanaLinked[0]];
      const rSec = Stocklab.SECTORS[room.reksadanaLinked[1]];
      pairNote.textContent = `Reksadana = floor((${lSec.short} + ${rSec.short}) / 2)`;
    }

    el('btnOnlineShuffleBoards').classList.toggle('hidden', !amHost);
    btnStartOnline.classList.toggle('hidden', !amHost);
    waitStatus.classList.toggle('hidden', amHost);
    const humanCount = room.seats.filter(Boolean).length;
    if (amHost) {
      btnStartOnline.innerHTML = `<i data-lucide="play" class="icon-sm"></i><span>Mulai Match (${humanCount} Pemain + ${5 - humanCount} AI)</span>`;
    } else {
      waitStatus.textContent = `Terhubung (${humanCount}/5 pemain). Menunggu Host memulai...`;
    }
    refreshIcons();
  }

  // ==================== TOP MARKET BOARDS STRIP ====================
  function renderMarketBoards(state) {
    const row = el('marketBoardsRow');
    row.innerHTML = '';

    const boardOrder = state.boardOrder || ['KONSUMER', 'KEUANGAN', 'REKSADANA', 'AGRIKULTUR', 'TAMBANG'];

    boardOrder.forEach((secId) => {
      const sec = Stocklab.SECTORS[secId];
      const price = engine.getSectorPrice(secId);

      const card = document.createElement('div');
      card.className = `board-sector-card ${sec.isMutualFund ? 'is-reksadana' : ''}`;
      card.dataset.sector = secId;

      let trackHtml = '';
      if (!sec.isMutualFund) {
        const curIdx = state.sectorIndices[secId];
        trackHtml = `
          <div class="board-track-dots">
            ${sec.track.map((val, idx) => `
              <div class="track-step ${idx === curIdx ? 'current' : ''}" style="${idx === curIdx ? `background:${sec.color};` : ''}">${val}</div>
            `).join('')}
          </div>
        `;
      } else {
        const [leftId, rightId] = engine.getReksadanaLinkedSectors();
        const leftSec = Stocklab.SECTORS[leftId];
        const rightSec = Stocklab.SECTORS[rightId];
        const leftP = engine.getSectorPrice(leftId);
        const rightP = engine.getSectorPrice(rightId);
        trackHtml = `<div class="mf-formula-note" title="Reksadana = floor((${leftSec.name} ${leftP} + ${rightSec.name} ${rightP}) / 2)">${leftSec.short.slice(0, 3)}(${leftP})+${rightSec.short.slice(0, 3)}(${rightP}) &rarr; ${price}</div>`;
      }

      const econLeft = !sec.isMutualFund ? (state.economyDecks[secId]?.length ?? 0) : null;

      card.innerHTML = `
        <div class="board-img-box">
          <img src="${sec.boardImg}" alt="${sec.name}" onerror="Stocklab.CARD_ASSETS.handleImgError(this, '${sec.name}')" />
        </div>
        <div class="board-meta-row">
          <span class="board-name" style="color:${sec.color};">${sec.short}</span>
          <span class="board-price-pill" style="color:${sec.color};">${price} Koin${econLeft !== null ? ` • E:${econLeft}` : ''}</span>
        </div>
        ${trackHtml}
      `;

      row.appendChild(card);
    });
  }

  // ==================== CENTER STAGE (PHASE-SPECIFIC) ====================
  function renderStage(state) {
    const phaseTag = el('stagePhaseTag');
    const instr = el('stageInstructionText');
    const deckCounter = el('deckCounterLabel');
    const reshufflePill = el('reshufflePill');

    const remaining = state.tableCards.filter((c) => !c.taken).length;
    deckCounter.textContent = `Kartu Meja: ${remaining}/10`;
    reshufflePill.classList.toggle('hidden', !state.reshuffleTriggered);

    ['stageBidding', 'stageAction', 'stageSell', 'stageEconomy'].forEach((id) => el(id).classList.add('hidden'));

    if (state.phase === 'BIDDING') {
      phaseTag.textContent = '01 BIDDING';
      instr.textContent = state.bidsRevealed
        ? 'Lelang ditutup! Urutan jalan baru telah ditetapkan.'
        : 'Tentukan tawaran koin tertutup Anda untuk memperebutkan urutan jalan.';
      el('stageBidding').classList.remove('hidden');
      renderBiddingStage(state);
    } else if (state.phase === 'ACTION') {
      phaseTag.textContent = `02 AKSI (PUTARAN ${state.actionPass}/2)`;
      const active = engine.getActivePlayer();
      const mySeatId = getMySeatId();
      const qb = state.quickbuyState && state.quickbuyState.playerId === mySeatId ? state.quickbuyState : null;
      if (qb) {
        const pickNum = (qb.totalPicks - qb.remainingPicks) + 1;
        instr.textContent = `Quickbuy Aktif (Pilih ${pickNum}/${qb.totalPicks})! Pilih kartu saham ke-${pickNum} dari meja untuk disimpan ke portofolio.`;
      } else if (isMyPlayer(active)) {
        instr.textContent = 'Giliran Anda: Pilih 1 kartu dari grid meja, lalu klik Simpan atau Aktifkan.';
      } else {
        instr.textContent = `Menunggu ${active ? active.name : 'pemain'} memilih kartu aksi di meja...`;
      }
      el('stageAction').classList.remove('hidden');
      renderActionStage(state);
    } else if (state.phase === 'SELL') {
      phaseTag.textContent = '03 JUAL';
      const active = engine.getActivePlayer();
      instr.textContent = isMyPlayer(active)
        ? 'Giliran Jual Anda: Pilih 1 sektor saham atau Reksadana untuk dijual, atau Lewati.'
        : `Menunggu keputusan jual ${active ? active.name : 'pemain'}...`;
      el('stageSell').classList.remove('hidden');
      renderSellStage(state);
    } else if (state.phase === 'ECONOMY') {
      phaseTag.textContent = '04 EKONOMI';
      instr.textContent = 'Kartu Ekonomi dibuka! Perhatikan perubahan harga sektor, Dividen, Split, dan Crash.';
      el('stageEconomy').classList.remove('hidden');
      renderEconomyStage(state);
    }
  }

  function renderBiddingStage(state) {
    const human = getMyPlayer(state);
    const minBid = human.coins > 0 ? 1 : 0;
    uiState.bidDraft = Math.max(minBid, Math.min(human.coins, uiState.bidDraft));

    el('bidAvailableCoins').textContent = `${human.coins} Koin`;
    el('bidCurrentVal').textContent = uiState.bidDraft;
    el('bidConstraintNote').textContent = human.coins === 0
      ? 'Koin Anda 0 — tawaran otomatis 0 (atau ambil Kartu Utang di bawah).'
      : `Minimal ${minBid} Koin • Maksimal ${human.coins} Koin • Koin lawan disembunyikan`;

    el('btnBidMinus').disabled = human.bidSubmitted || uiState.bidDraft <= minBid;
    el('btnBidPlus').disabled = human.bidSubmitted || uiState.bidDraft >= human.coins;

    // Preview 10 open cards
    const previewGrid = el('biddingPreviewGrid');
    previewGrid.innerHTML = '';
    state.tableCards.forEach((card, idx) => {
      const slot = document.createElement('button');
      slot.type = 'button';
      slot.dataset.cardIdx = idx;
      slot.className = `table-card-slot interactive ${uiState.inspectedCardIdx === idx ? 'selected' : ''}`;
      const secName = Stocklab.SECTORS[card.sector]?.name || card.sector;
      const actName = Stocklab.ACTION_META[card.action]?.name || card.action;
      slot.innerHTML = buildTableCardFaceHtml(card, secName, actName);
      slot.addEventListener('click', () => {
        uiState.inspectedCardIdx = idx;
        Stocklab.sfx.playCard();
        const cur = getActiveState();
        renderBiddingStage(cur);
        renderRightInspector(cur);
      });
      previewGrid.appendChild(slot);
    });

    // Reveal Box
    const revealBox = el('biddingRevealBox');
    const revealGrid = el('biddingRevealGrid');
    if (state.bidsRevealed || (!isOnline() && state.povRole !== 'PLAYER')) {
      revealBox.classList.remove('hidden');
      revealGrid.innerHTML = state.turnOrder
        .map((pid) => {
          const p = state.players[pid];
          return `
            <div class="reveal-row">
              <span>#${p.orderRank} ${escapeHtml(p.name)}</span>
              <span class="mono text-gold">${p.bidSubmitted ? `${p.lastBid} Koin` : 'Menunggu...'}</span>
            </div>
          `;
        })
        .join('');
    } else {
      revealBox.classList.add('hidden');
    }
  }

  function renderActionStage(state) {
    const mySeatId = getMySeatId();
    const qb = state.quickbuyState && state.quickbuyState.playerId === mySeatId ? state.quickbuyState : null;
    const callout = el('quickbuyCallout');
    callout.classList.toggle('hidden', !qb);
    if (qb) {
      const pickNum = (qb.totalPicks - qb.remainingPicks) + 1;
      const calloutTxt = el('quickbuyCalloutText');
      if (calloutTxt) {
        calloutTxt.innerHTML = `<strong>Quickbuy Aktif (Pilih ${pickNum}/${qb.totalPicks}):</strong> Pilih ${qb.remainingPicks === 2 ? 'kartu saham ke-1 dari 2' : '1 kartu saham terakhir'} dari meja untuk langsung disimpan ke portofolio Anda!`;
      }
    }
    const grid = el('actionCardsGrid');
    grid.innerHTML = '';

    const active = engine.getActivePlayer();
    const isHumanTurn = isMyPlayer(active);
    const activeSelectedIdx = getSelectedIdx(state);

    state.tableCards.forEach((card, idx) => {
      const isSelected = activeSelectedIdx === idx || (!isHumanTurn && uiState.inspectedCardIdx === idx);
      const slot = document.createElement('div');
      slot.dataset.cardIdx = idx;
      slot.className = `table-card-slot ${!card.taken ? 'interactive' : 'taken'} ${isSelected ? 'selected' : ''}`;

      const secName = Stocklab.SECTORS[card.sector]?.name || card.sector;
      const actName = Stocklab.ACTION_META[card.action]?.name || card.action;

      let takenHtml = '';
      if (card.taken) {
        const taker = state.players[card.takenBy];
        const modeTxt = card.modeTaken === 'ACTIVATE' ? 'Diaktifkan' : 'Disimpan';
        takenHtml = `
          <div class="taken-overlay">
            <span class="taken-badge">${taker ? escapeHtml(taker.initials) : 'AI'} • ${modeTxt}</span>
            <span class="taken-mode">${secName}</span>
          </div>
        `;
      }

      slot.innerHTML = `
        ${buildTableCardFaceHtml(card, secName, actName)}
        ${takenHtml}
      `;

      if (!card.taken) {
        slot.addEventListener('click', () => {
          if (isHumanTurn) {
            if (isOnline()) {
              uiState.selectedCardIdx = idx;
              Stocklab.sfx.playCard();
              const cur = getActiveState();
              renderActionStage(cur);
              renderRightInspector(cur);
              renderBottomBar(cur);
            } else {
              engine.selectTableCard(idx);
            }
          } else {
            uiState.inspectedCardIdx = idx;
            Stocklab.sfx.playCard();
            const cur = getActiveState();
            renderActionStage(cur);
            renderRightInspector(cur);
          }
        });
      }

      grid.appendChild(slot);
    });
  }

  function renderSellStage(state) {
    const active = engine.getActivePlayer();
    const mySeatId = getMySeatId();
    const human = getMyPlayer(state);
    const isHumanTurn = isMyPlayer(active);

    const mySellPos = state.sellOrder.indexOf(mySeatId) + 1;
    el('sellTurnBadge').textContent = `Urutan Jual Anda: #${mySellPos}`;

    const grid = el('sellHoldingsGrid');
    grid.innerHTML = '';

    const deskActions = el('sellDeskActions');
    const deskHint = el('sellDeskHint');
    const btnDeskSkip = el('btnDeskSkipSell');
    const btnDeskConfirm = el('btnDeskConfirmSell');

    const orderedAll = state.boardOrder || Stocklab.ALL_SECTOR_IDS;
    const ownedSectors = orderedAll.filter((s) => engine.getPlayerEffectiveUnits(human, s) > 0);
    if (ownedSectors.length === 0) {
      grid.innerHTML = '<div class="muted-text" style="grid-column: 1/-1; padding: 24px; text-align:center;">Anda tidak memiliki kartu Saham ataupun Reksadana untuk dijual saat ini.</div>';
      el('sellProceedsSummary').classList.add('hidden');
      uiState.sellSelectedSector = null;
    } else {
      if (uiState.sellSelectedSector && engine.getPlayerEffectiveUnits(human, uiState.sellSelectedSector) <= 0) {
        uiState.sellSelectedSector = null;
      }

      ownedSectors.forEach((secId) => {
        const sec = Stocklab.SECTORS[secId];
        const units = engine.getPlayerEffectiveUnits(human, secId);
        const splits = secId !== 'REKSADANA' ? (human.splitTokens[secId] || 0) : 0;
        const price = engine.getSectorPrice(secId);
        const isSelected = uiState.sellSelectedSector === secId;

        const cardBtn = document.createElement('button');
        cardBtn.type = 'button';
        cardBtn.disabled = !isHumanTurn;
        cardBtn.className = `sell-holding-card ${isSelected ? 'selected' : ''}`;
        cardBtn.innerHTML = `
          <img src="${Stocklab.CARD_ASSETS.getActionCardImage(secId, 'AKUISISI')}" alt="${sec.name}" class="sell-holding-img" />
          <div class="sell-holding-meta">
            <div class="sell-holding-name" style="color:${sec.color};">${sec.name}</div>
            <div class="sell-holding-stats mono">${units} Unit ${splits > 0 ? `(+${splits} Split)` : ''} • @${price} Koin</div>
            <div class="sell-holding-stats mono text-emerald">Maks: +${units * price} Koin</div>
          </div>
        `;

        cardBtn.addEventListener('click', () => {
          if (!isHumanTurn) return;
          uiState.sellSelectedSector = secId;
          uiState.sellQty = units;
          Stocklab.sfx.playCard();
          const cur = getActiveState();
          renderSellStage(cur);
          renderBottomBar(cur);
        });

        grid.appendChild(cardBtn);
      });
    }

    const summaryBar = el('sellProceedsSummary');
    if (uiState.sellSelectedSector && isHumanTurn && ownedSectors.length > 0) {
      const maxUnits = engine.getPlayerEffectiveUnits(human, uiState.sellSelectedSector);
      uiState.sellQty = Math.max(1, Math.min(maxUnits, uiState.sellQty));
      const price = engine.getSectorPrice(uiState.sellSelectedSector);
      const proceeds = uiState.sellQty * price;

      summaryBar.classList.remove('hidden');
      el('sellSelectedTitle').textContent = Stocklab.SECTORS[uiState.sellSelectedSector].name;
      el('sellQtyNum').textContent = uiState.sellQty;
      el('sellProceedsEst').textContent = `+${proceeds} Koin`;
      el('sellBalanceAfter').textContent = `${human.coins + proceeds} Koin`;
      el('btnSellMinus').disabled = uiState.sellQty <= 1;
      el('btnSellPlus').disabled = uiState.sellQty >= maxUnits;

      if (btnDeskConfirm) {
        btnDeskConfirm.classList.remove('hidden');
        btnDeskConfirm.innerHTML = `<i data-lucide="check" class="icon-sm"></i><span>Jual ${uiState.sellQty} Unit (+${proceeds} Koin)</span>`;
      }
      if (deskHint) {
        deskHint.textContent = `Siap menjual ${uiState.sellQty} unit ${Stocklab.SECTORS[uiState.sellSelectedSector].short}, atau batalkan dan tahan semua saham.`;
      }
    } else {
      summaryBar.classList.add('hidden');
      if (btnDeskConfirm) btnDeskConfirm.classList.add('hidden');
      if (deskHint) {
        deskHint.textContent = isHumanTurn
          ? (ownedSectors.length > 0 ? 'Pilih sektor di atas untuk dijual, atau tahan semua saham Anda.' : 'Tidak ada aset untuk dijual — klik tombol di kanan untuk lanjut.')
          : `Menunggu giliran jual ${active ? active.name : 'pemain lain'}...`;
      }
    }

    if (deskActions) {
      btnDeskSkip.disabled = !isHumanTurn;
      btnDeskSkip.classList.toggle('hidden', !isHumanTurn);
    }
  }

  function renderEconomyStage(state) {
    el('econRoundBadge').textContent = `Ronde ${state.currentRound}`;
    const grid = el('economyCardsGrid');
    const strip = el('economyEventsStrip');
    grid.innerHTML = '';
    strip.innerHTML = '';

    const econ = state.revealedEconomy;
    if (!econ) return;

    engine.getOrderedStockSectors().forEach((secId) => {
      const sec = Stocklab.SECTORS[secId];
      const card = econ.cardsBySector[secId];
      const before = econ.beforePrices[secId];
      const after = econ.afterPrices[secId];
      const diff = after - before;
      const diffLabel = diff > 0 ? `+${diff}` : `${diff}`;
      const diffColor = diff > 0 ? 'text-emerald' : diff < 0 ? 'text-danger' : 'muted-text';

      const trace = econ.traceBySector?.[secId] || [];
      const traceText = trace.length > 0 ? trace.join(' • ') : `Tetap di ${after}`;

      const col = document.createElement('div');
      col.className = 'econ-reveal-card';
      col.innerHTML = `
        <div class="econ-sector-head">
          <span style="color:${sec.color};">${sec.short}</span>
          <span class="mono">${card.name}</span>
        </div>
        <div class="econ-card-img-wrap">
          <div class="econ-card-3d-inner">
            <div class="card-3d-face card-3d-front">
              <img src="${card.img}" alt="${card.name}" onerror="Stocklab.CARD_ASSETS.handleImgError(this, '${card.name}')" />
            </div>
            <div class="card-3d-face card-3d-back">
              <img src="${Stocklab.CARD_ASSETS.CARD_BACK}" alt="Kartu Ekonomi" />
            </div>
          </div>
        </div>
        <div class="econ-price-delta-bar mono">
          <span>${before} &rarr; <strong>${after}</strong></span>
          <span class="${diffColor}">${diffLabel} Koin</span>
        </div>
        <div class="econ-trace-line mono" title="${traceText}">${traceText}</div>
      `;
      grid.appendChild(col);
    });

    if (econ.events.length === 0) {
      strip.innerHTML = '<span class="econ-event-chip">Tidak ada efek khusus tambahan pada putaran ekonomi ini.</span>';
    } else {
      econ.events.forEach((ev) => {
        const chip = document.createElement('div');
        chip.className = `econ-event-chip ${ev.type || ''}`;
        chip.textContent = ev.text;
        strip.appendChild(chip);
      });
    }
  }

  // ==================== RIGHT CONTEXTUAL INSPECTOR & ACTIVITY LOG ====================
  function renderRightInspector(state) {
    const body = el('inspectorBody');
    const heading = el('inspectorHeading');
    const clearBtn = el('btnClearInspect');
    const mySeatId = getMySeatId();
    const activeSel = getSelectedIdx(state);

    const cardIdx = activeSel !== null ? activeSel : uiState.inspectedCardIdx;
    const inspectedCard = cardIdx !== null && state.tableCards[cardIdx] && !state.tableCards[cardIdx].taken
      ? state.tableCards[cardIdx]
      : null;

    if (inspectedCard) {
      heading.textContent = 'Detail Kartu Terpilih';
      clearBtn.classList.remove('hidden');

      const sec = Stocklab.SECTORS[inspectedCard.sector];
      const act = Stocklab.ACTION_META[inspectedCard.action];
      const active = engine.getActivePlayer();
      const isHumanActionTurn = state.phase === 'ACTION' && isMyPlayer(active);
      const elig = engine.getCardActivationEligibility(mySeatId, inspectedCard);

      body.innerHTML = `
        <div class="inspector-card-preview">
          <img src="${inspectedCard.img}" alt="${sec.name} - ${act.name}" class="inspector-card-img" />
        </div>
        <div class="inspector-details">
          <div class="inspector-title-row">
            <h4>${act.name}</h4>
            <span class="badge-indigo" style="border-color:${sec.color}; color:#fff; background:${sec.color}33;">${sec.short}</span>
          </div>
          <div class="inspector-rule-box">
            <strong>Efek Resmi Kartu</strong>
            ${act.cardText}
          </div>
          <div class="inspector-rule-box">
            <strong>Ketentuan KSPM SV IPB</strong>
            ${act.kspmRule}
          </div>
          ${isHumanActionTurn ? `
            <div class="eligibility-box ${elig.canActivate ? 'ok' : 'warn'}">
              ${elig.reason}
            </div>
          ` : `
            <div class="eligibility-box ok">
              ${state.phase === 'BIDDING' ? 'Pratinjau kartu ronde ini — gunakan sebagai pertimbangan nilai Bidding Anda.' : 'Menunggu giliran Anda untuk mengambil kartu ini.'}
            </div>
          `}
        </div>
      `;
    } else {
      heading.textContent = 'Portofolio Anda';
      clearBtn.classList.add('hidden');
      const human = getMyPlayer(state);
      const netWorth = engine.getPlayerNetWorth(human);

      body.innerHTML = `
        <div class="portfolio-totals-card">
          <span>Total Nilai Kekayaan</span>
          <strong class="mono text-emerald">${netWorth} Koin</strong>
        </div>
        <div class="portfolio-summary-list">
          ${(state.boardOrder || Stocklab.ALL_SECTOR_IDS).map((secId) => {
            const sec = Stocklab.SECTORS[secId];
            const units = engine.getPlayerEffectiveUnits(human, secId);
            const splits = secId !== 'REKSADANA' ? (human.splitTokens[secId] || 0) : 0;
            const price = engine.getSectorPrice(secId);
            return `
              <div class="portfolio-row-item">
                <div class="portfolio-sec-left">
                  <span class="sec-dot" style="background:${sec.color};"></span>
                  <span>${sec.short}</span>
                </div>
                <span class="mono">${units} u${splits > 0 ? ` (${splits}S)` : ''} &times; ${price} = <strong>${units * price}</strong></span>
              </div>
            `;
          }).join('')}
          <div class="portfolio-row-item">
            <div class="portfolio-sec-left">
              <span class="sec-dot" style="background:#F59E0B;"></span>
              <span>Koin Tunai</span>
            </div>
            <strong class="mono text-gold">${human.coins} Koin</strong>
          </div>
          ${human.debtCards > 0 ? `
            <div class="portfolio-row-item">
              <div class="portfolio-sec-left">
                <span class="sec-dot" style="background:#EF4444;"></span>
                <span>Kartu Utang (x${human.debtCards})</span>
              </div>
              <strong class="mono text-danger">-${human.debtCards * 13} Koin</strong>
            </div>
          ` : ''}
        </div>
      `;
    }
  }

  function renderActivityLog(state) {
    const feed = el('activityLogFeed');
    el('logCountBadge').textContent = state.activityLog.length;
    feed.innerHTML = state.activityLog
      .map(
        (item) => `
          <div class="log-entry ${item.type}">
            <span class="log-meta">[R${item.round} ${item.time}]</span>${item.message}
          </div>
        `
      )
      .join('');
  }

  // ==================== BOTTOM HAND STRIP & DYNAMIC CONTROLS ====================
  function renderBottomBar(state) {
    const mySeatId = getMySeatId();
    const human = getMyPlayer(state);
    const totalCards = engine.getTotalOwnedCards(human);
    el('handTotalBadge').textContent = `${totalCards} Lbr`;
    el('bottomCashVal').textContent = human.coins;
    el('bottomNetVal').textContent = engine.getPlayerNetWorth(human);

    const debtCheck = engine.canTakeDebtCard(mySeatId);
    el('btnOpenDebtModal').disabled = !debtCheck.ok;

    const handStrip = el('playerHandStrip');
    const orderedAll = state.boardOrder || Stocklab.ALL_SECTOR_IDS;
    const owned = orderedAll.filter((s) => engine.getPlayerEffectiveUnits(human, s) > 0);
    if (owned.length === 0) {
      handStrip.innerHTML = '<span class="hand-empty-note">Belum ada kartu saham di tangan — ambil pada Fase Aksi.</span>';
    } else {
      handStrip.innerHTML = owned
        .map((secId) => {
          const sec = Stocklab.SECTORS[secId];
          const base = human.shares[secId] || 0;
          const splits = secId !== 'REKSADANA' ? (human.splitTokens[secId] || 0) : 0;
          const price = engine.getSectorPrice(secId);
          return `
            <div class="hand-stack-pill" data-sector="${secId}" style="border-color:${sec.color}55;">
              <img src="${Stocklab.CARD_ASSETS.getActionCardImage(secId, 'AKUISISI')}" alt="${sec.short}" class="hand-mini-card" />
              <div class="hand-stack-info">
                <span style="color:${sec.color}; font-weight:700;">${sec.short}</span>
                <strong>${base + splits} Lbr @ ${price}</strong>
              </div>
              ${splits > 0 ? `<img src="${Stocklab.CARD_ASSETS.TOKENS.SPLIT_X2}" alt="Split" class="split-badge-img" title="${splits} Token Split" />` : ''}
            </div>
          `;
        })
        .join('');
    }

    // Mobile quick card summary bar (visible <=767px via CSS when card is selected/inspected)
    const mobBar = el('mobileSelectedCardBar');
    if (mobBar) {
      const selIdx = getSelectedIdx(state);
      const inspectIdx = selIdx !== null ? selIdx : uiState.inspectedCardIdx;
      const previewCard = (state.phase === 'ACTION' || state.phase === 'BIDDING') &&
        inspectIdx !== null && state.tableCards[inspectIdx] && !state.tableCards[inspectIdx].taken
        ? state.tableCards[inspectIdx]
        : null;

      if (previewCard) {
        const sec = Stocklab.SECTORS[previewCard.sector];
        const act = Stocklab.ACTION_META[previewCard.action];
        mobBar.classList.remove('hidden');
        mobBar.innerHTML = `
          <div class="mobile-sel-info">
            <span class="mobile-sel-title"><strong style="color:${sec.color};">${sec.short}</strong> • ${escapeHtml(act.name)}</span>
            <span class="mobile-sel-rule">${escapeHtml(act.cardText)}</span>
          </div>
          <button type="button" class="btn-ghost-xs mobile-sel-detail-btn">Detail</button>
        `;
        const detBtn = mobBar.querySelector('.mobile-sel-detail-btn');
        if (detBtn) {
          detBtn.addEventListener('click', () => {
            const pane = document.querySelector('.right-inspector');
            if (pane) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        }
      } else {
        mobBar.classList.add('hidden');
        mobBar.innerHTML = '';
      }
    }

    // Dynamic Phase-Specific Action Controls
    const bar = el('bottomActionControls');
    bar.innerHTML = '';

    const active = engine.getActivePlayer();

    if (state.phase === 'BIDDING') {
      if (human.bidSubmitted) {
        bar.innerHTML = `<div class="waiting-bar-note mono">Tawaran Anda (${human.lastBid} Koin) terkunci. Menunggu pengungkapan...</div>`;
      } else {
        const submitBtn = document.createElement('button');
        submitBtn.className = 'btn-action-primary';
        submitBtn.innerHTML = `<i data-lucide="lock" class="icon-sm"></i><span>Kunci Tawaran (${uiState.bidDraft} Koin)</span>`;
        submitBtn.addEventListener('click', () => {
          if (isOnline()) {
            Stocklab.net.sendGameAction('SUBMIT_BID', { amount: uiState.bidDraft });
          } else {
            const res = engine.submitHumanBid(uiState.bidDraft);
            if (!res.ok) showToast(res.reason, 'rule');
          }
        });
        bar.appendChild(submitBtn);
      }
    } else if (state.phase === 'ACTION') {
      const qb = state.quickbuyState && state.quickbuyState.playerId === mySeatId ? state.quickbuyState : null;
      const qbPickNum = qb ? (qb.totalPicks - qb.remainingPicks) + 1 : 0;
      const activeSel = getSelectedIdx(state);

      if (!isMyPlayer(active)) {
        bar.innerHTML = `<div class="waiting-bar-note">Menunggu giliran ${active ? escapeHtml(active.name) : '...'}</div>`;
      } else if (activeSel === null || !state.tableCards[activeSel] || state.tableCards[activeSel].taken) {
        bar.innerHTML = `<div class="waiting-bar-note">${qb ? `Quickbuy Aktif (${qbPickNum}/${qb.totalPicks}): klik kartu di meja untuk disimpan (${qb.remainingPicks} kartu lagi).` : 'Klik salah satu kartu aksi di meja untuk memilih.'}</div>`;
      } else {
        const card = state.tableCards[activeSel];
        const elig = engine.getCardActivationEligibility(mySeatId, card);

        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn-action-emerald';
        saveBtn.disabled = !elig.canSave;
        saveBtn.innerHTML = `<i data-lucide="download" class="icon-sm"></i><span>${qb ? `Simpan via Quickbuy (${qbPickNum}/${qb.totalPicks})` : 'Simpan ke Portofolio'}</span>`;
        saveBtn.addEventListener('click', () => {
          if (isOnline()) {
            uiState.selectedCardIdx = null;
            Stocklab.net.sendGameAction('SAVE_CARD', { cardIdx: activeSel });
          } else {
            const res = engine.saveSelectedCard(0, activeSel);
            if (!res.ok) showToast(res.reason, 'rule');
          }
        });
        bar.appendChild(saveBtn);

        if (!qb) {
          const actBtn = document.createElement('button');
          actBtn.className = 'btn-action-amber';
          actBtn.disabled = !elig.canActivate;
          actBtn.title = elig.reason;
          actBtn.innerHTML = `<i data-lucide="zap" class="icon-sm"></i><span>Aktifkan Kartu</span>`;
          actBtn.addEventListener('click', () => handleHumanActivateClick(activeSel));
          bar.appendChild(actBtn);
        }

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'btn-secondary';
        cancelBtn.innerHTML = `<span>Batal</span>`;
        cancelBtn.addEventListener('click', () => {
          if (isOnline()) {
            uiState.selectedCardIdx = null;
            const cur = getActiveState();
            renderActionStage(cur);
            renderRightInspector(cur);
            renderBottomBar(cur);
          } else {
            engine.clearCardSelection();
          }
        });
        bar.appendChild(cancelBtn);
      }
    } else if (state.phase === 'SELL') {
      if (!isMyPlayer(active)) {
        bar.innerHTML = `<div class="waiting-bar-note">Menunggu keputusan jual ${active ? escapeHtml(active.name) : '...'}</div>`;
      } else {
        if (uiState.sellSelectedSector) {
          const confirmBtn = document.createElement('button');
          confirmBtn.className = 'btn-action-emerald';
          confirmBtn.innerHTML = `<i data-lucide="check" class="icon-sm"></i><span>Konfirmasi Jual (${uiState.sellQty} Unit)</span>`;
          confirmBtn.addEventListener('click', () => {
            if (isOnline()) {
              Stocklab.net.sendGameAction('SELL_SHARES', { sectorId: uiState.sellSelectedSector, quantity: uiState.sellQty });
              uiState.sellSelectedSector = null;
            } else {
              const res = engine.executeHumanSell(uiState.sellSelectedSector, uiState.sellQty);
              if (!res.ok) showToast(res.reason, 'rule');
              else uiState.sellSelectedSector = null;
            }
          });
          bar.appendChild(confirmBtn);
        }

        const skipBtn = document.createElement('button');
        skipBtn.className = 'btn-secondary';
        skipBtn.innerHTML = `<i data-lucide="shield-check" class="icon-sm"></i><span>Tidak Jual (Tahan)</span>`;
        skipBtn.addEventListener('click', () => {
          uiState.sellSelectedSector = null;
          if (isOnline()) {
            Stocklab.net.sendGameAction('SKIP_SELL');
          } else {
            engine.skipHumanSell();
          }
        });
        bar.appendChild(skipBtn);
      }
    } else if (state.phase === 'ECONOMY') {
      if (isOnline() && !Stocklab.net.isHost()) {
        bar.innerHTML = '<div class="waiting-bar-note">Menunggu Host / hitungan mundur untuk ronde berikutnya...</div>';
      } else {
        const nextBtn = document.createElement('button');
        nextBtn.className = 'btn-action-primary';
        const isLastRound = state.currentRound >= state.totalRounds;
        nextBtn.innerHTML = `<i data-lucide="arrow-right" class="icon-sm"></i><span>${isLastRound ? 'Lihat Hasil Akhir' : `Lanjut ke Ronde ${state.currentRound + 1}`}</span>`;
        nextBtn.addEventListener('click', () => {
          if (isOnline()) Stocklab.net.sendGameAction('PROCEED_ECONOMY');
          else engine.proceedAfterEconomy();
        });
        bar.appendChild(nextBtn);
      }
    }

    refreshIcons();
  }

  // ==================== INTERACTION MODALS ====================
  function openInteractionModal(title, contentHtml) {
    engine.setModalPause(true);
    el('interactionTitle').textContent = title;
    el('interactionContent').innerHTML = contentHtml;
    el('interactionModal').classList.remove('hidden');
    refreshIcons();
  }

  function closeInteractionModal() {
    engine.setModalPause(false);
    el('interactionModal').classList.add('hidden');
  }

  function commitActivateCard(cardIdx, effectParams = {}) {
    if (isOnline()) {
      uiState.selectedCardIdx = null;
      Stocklab.net.sendGameAction('ACTIVATE_CARD', { cardIdx, effectParams });
      return { ok: true };
    }
    return engine.activateSelectedCard(0, cardIdx, effectParams);
  }

  function handleHumanActivateClick(cardIdx) {
    const state = getActiveState();
    const mySeatId = getMySeatId();
    const card = state.tableCards[cardIdx];
    const elig = engine.getCardActivationEligibility(mySeatId, card);
    if (!elig.canActivate) {
      showToast(elig.reason, 'rule');
      Stocklab.sfx.playError();
      return;
    }

    if (card.action !== 'AKUISISI' && card.action !== 'RUMOR' && card.action !== 'INFO_BURSA') {
      const res = commitActivateCard(cardIdx);
      if (res && res.reason) {
        showToast(res.reason, 'rule');
        Stocklab.sfx.playError();
      }
      return;
    }

    if (card.action === 'AKUISISI') {
      const targets = engine.getValidAkuisisiTargets(mySeatId, card.sector);
      const sec = Stocklab.SECTORS[card.sector];
      openInteractionModal(
        `Akuisisi Sektor ${sec.name}`,
        `
          <p class="muted-text">Pilih lawan untuk diambil 1 kartu Saham ${sec.name}-nya. Lawan terakuisisi otomatis menerima <strong>4 Koin</strong> dari Bank.</p>
          <div class="modal-options-list">
            ${targets.map((t) => `
              <button type="button" class="modal-option-btn" data-target="${t.id}">
                <span><strong>${escapeHtml(t.name)}</strong></span>
                <span class="mono text-gold">${t.shares[card.sector]} Lbr &rarr; Ambil 1</span>
              </button>
            `).join('')}
          </div>
        `
      );
      document.querySelectorAll('#interactionContent [data-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tid = parseInt(btn.dataset.target, 10);
          closeInteractionModal();
          commitActivateCard(cardIdx, { targetPlayerId: tid });
        });
      });
    } else if (card.action === 'RUMOR') {
      const draftMoves = { KONSUMER: 0, KEUANGAN: 0, AGRIKULTUR: 0, TAMBANG: 0 };

      const renderRumorModal = () => {
        const usedPoints = Stocklab.STOCK_SECTOR_IDS.reduce((sum, s) => sum + Math.abs(draftMoves[s]), 0);
        const remainingPoints = 2 - usedPoints;

        openInteractionModal(
          'Aktifkan Kartu Rumor (Maks 2 Poin)',
          `
            <div class="rumor-allocator-bar">
              <div>
                <div style="font-size:12px; font-weight:600;">Alokasi Poin Rumor</div>
                <p class="muted-text">Bebas naik/turun hingga <strong>2 poin di 1 sektor</strong>, atau <strong>1 poin di 2 sektor berbeda</strong> (tanpa Crash/Split).</p>
              </div>
              <span class="mono badge-indigo" id="rumorPointsBadge">Terpakai: ${usedPoints} / 2 Poin</span>
            </div>
            <div class="modal-options-list">
              ${engine.getOrderedStockSectors().map((secId) => {
                const sec = Stocklab.SECTORS[secId];
                const baseIdx = engine.state.sectorIndices[secId];
                const delta = draftMoves[secId];
                const projIdx = baseIdx + delta;
                const curPrice = engine.getSectorPrice(secId);
                const projPrice = sec.track[projIdx];

                const canMinus = delta > 0 || (remainingPoints > 0 && projIdx - 1 >= 0);
                const canPlus = delta < 0 || (remainingPoints > 0 && projIdx + 1 < sec.track.length);

                const deltaStr = delta > 0 ? `+${delta}` : `${delta}`;
                const deltaCls = delta > 0 ? 'up' : delta < 0 ? 'down' : '';
                const priceArrow = delta !== 0
                  ? `<span class="mono ${delta > 0 ? 'text-emerald' : 'text-danger'}">${curPrice} &rarr; ${projPrice} Koin</span>`
                  : `<span class="mono muted-text">Harga: ${curPrice} Koin</span>`;

                return `
                  <div class="modal-option-btn" style="cursor:default;">
                    <div>
                      <strong style="color:${sec.color};">${sec.name}</strong>
                      <div style="font-size:11px; margin-top:2px;">${priceArrow}</div>
                    </div>
                    <div class="rumor-step-controls">
                      <button type="button" class="stepper-btn" data-rumor-sec="${secId}" data-step="-1" ${!canMinus ? 'disabled' : ''} title="Kurangi 1 poin">
                        <i data-lucide="minus" class="icon-xs"></i>
                      </button>
                      <span class="mono rumor-delta-pill ${deltaCls}">${deltaStr}</span>
                      <button type="button" class="stepper-btn" data-rumor-sec="${secId}" data-step="1" ${!canPlus ? 'disabled' : ''} title="Tambah 1 poin">
                        <i data-lucide="plus" class="icon-xs"></i>
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
            <div class="rumor-modal-footer">
              <button type="button" id="btnResetRumorDraft" class="btn-secondary" ${usedPoints === 0 ? 'disabled' : ''}>Reset</button>
              <div style="display:flex; gap:8px;">
                <button type="button" id="btnCancelRumorModal" class="btn-secondary">Batal</button>
                <button type="button" id="btnConfirmRumor" class="btn-action-primary" ${usedPoints === 0 ? 'disabled' : ''}>
                  Terapkan Rumor (${usedPoints}/2 Poin)
                </button>
              </div>
            </div>
          `
        );

        document.querySelectorAll('#interactionContent [data-rumor-sec]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const secId = btn.dataset.rumorSec;
            const step = parseInt(btn.dataset.step, 10);
            draftMoves[secId] += step;
            Stocklab.sfx.playCard();
            renderRumorModal();
          });
        });

        const resetBtn = el('btnResetRumorDraft');
        if (resetBtn) {
          resetBtn.addEventListener('click', () => {
            Stocklab.STOCK_SECTOR_IDS.forEach((s) => (draftMoves[s] = 0));
            Stocklab.sfx.playCard();
            renderRumorModal();
          });
        }

        const cancelBtn = el('btnCancelRumorModal');
        if (cancelBtn) cancelBtn.addEventListener('click', closeInteractionModal);

        const confirmBtn = el('btnConfirmRumor');
        if (confirmBtn) {
          confirmBtn.addEventListener('click', () => {
            closeInteractionModal();
            const resExec = commitActivateCard(cardIdx, { moves: draftMoves });
            if (resExec && !resExec.ok && resExec.reason) {
              showToast(resExec.reason, 'rule');
              Stocklab.sfx.playError();
            }
          });
        }
      };

      renderRumorModal();
    } else if (card.action === 'INFO_BURSA') {
      const selected = new Set(engine.getOrderedStockSectors().slice(0, 2));
      const renderPicker = () => {
        openInteractionModal(
          'Info Bursa — Pilih 2 Sektor Saham',
          `
            <p class="muted-text">Pilih tepat 2 sektor saham untuk mengintip kartu Ekonomi teratas sekaligus memperoleh <strong>+2 Koin</strong> dari Bank. Catatan: giliran Anda pada Fase Jual menjadi urutan TERAKHIR.</p>
            <div class="modal-options-list">
              ${engine.getOrderedStockSectors().map((secId) => {
                const sec = Stocklab.SECTORS[secId];
                const on = selected.has(secId);
                return `
                  <button type="button" class="modal-option-btn" data-toggle-sec="${secId}" style="${on ? 'border-color:#818CF8; background:rgba(129,140,248,0.16);' : ''}">
                    <span><strong style="color:${sec.color};">${sec.name}</strong></span>
                    <span class="mono">${on ? 'DIPILIH' : 'Pilih'}</span>
                  </button>
                `;
              }).join('')}
            </div>
            <div style="margin-top:14px; display:flex; justify-content:flex-end;">
              <button type="button" id="btnConfirmInfoBursa" class="btn-action-primary" ${selected.size !== 2 ? 'disabled' : ''}>Intip 2 Kartu &amp; +2 Koin (${selected.size}/2)</button>
            </div>
          `
        );
        document.querySelectorAll('[data-toggle-sec]').forEach((b) => {
          b.addEventListener('click', () => {
            const s = b.dataset.toggleSec;
            if (selected.has(s)) selected.delete(s);
            else if (selected.size < 2) selected.add(s);
            renderPicker();
          });
        });
        const confirmBtn = el('btnConfirmInfoBursa');
        if (confirmBtn) {
          confirmBtn.addEventListener('click', () => {
            if (selected.size !== 2) return;
            closeInteractionModal();
            commitActivateCard(cardIdx, { sectors: Array.from(selected) });
          });
        }
      };
      renderPicker();
    }
  }

  function showInfoBursaPeekModal(peeked) {
    openInteractionModal(
      'Intelijen Pasar — Info Bursa (+2 Koin)',
      `
        <p class="muted-text"><strong>+2 Koin</strong> telah ditambahkan ke saldo Anda! Berikut 2 kartu Ekonomi teratas yang akan terbuka pada Fase Ekonomi ronde ini (rahasia pribadi Anda):</p>
        <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:12px; margin-top:12px;">
          ${peeked.map((item) => {
            const sec = Stocklab.SECTORS[item.sectorId];
            return `
              <div style="background:#202026; border:1px solid #27272A; border-radius:10px; padding:8px; text-align:center;">
                <div style="font-size:11px; font-weight:700; color:${sec.color}; margin-bottom:6px;">${sec.short}</div>
                <img src="${item.card ? item.card.img : Stocklab.CARD_ASSETS.CARD_BACK}" alt="${item.card?.name || ''}" style="width:100%; border-radius:7px;" />
                <div class="mono" style="font-size:11px; margin-top:6px;">${item.card?.name || '-'}</div>
              </div>
            `;
          }).join('')}
        </div>
      `
    );
  }

  function openPlayerInspectorModal(playerId) {
    const state = getActiveState();
    const p = state.players[playerId];
    if (!p) return;
    const stockVal = engine.getPlayerStockValue(p);
    const mfVal = engine.getPlayerMutualFundValue(p);
    const netWorth = engine.getPlayerNetWorth(p);
    const showCoins = canViewPlayerCoins(state, p);
    const showPrivate = showCoins;
    const orderedAll = state.boardOrder || Stocklab.ALL_SECTOR_IDS;
    const publicCardsHtml = orderedAll
      .map((secId) => {
        const units = engine.getPlayerEffectiveUnits(p, secId);
        if (units <= 0) return '';
        const sec = Stocklab.SECTORS[secId];
        return `
          <div class="inspector-public-card-item">
            <img src="${Stocklab.CARD_ASSETS.getActionCardImage(secId, 'AKUISISI')}" alt="${sec.name}" />
            <span style="color:${sec.color};">${sec.short}</span>
            <span class="mono">${units} Unit</span>
          </div>
        `;
      })
      .filter(Boolean)
      .join('');

    openInteractionModal(
      `Kartu & Profil Publik — ${p.name}`,
      `
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px;">
          <div style="display:flex; align-items:center; gap:10px;">
            <div class="player-avatar-circle" style="background:${p.color}; width:42px; height:42px;">${renderAvatarInner(p)}</div>
            <div>
              <strong>${escapeHtml(p.name)}</strong>
              <div class="muted-text">${escapeHtml(p.persona)} • Urutan #${p.orderRank}</div>
            </div>
          </div>
          <img src="${Stocklab.CARD_ASSETS.getOrderImage(p.orderRank)}" alt="Urutan ${p.orderRank}" style="height:40px; border-radius:6px;" />
        </div>
        <div class="inspector-public-cards-grid">
          ${publicCardsHtml || '<span class="player-no-cards-note">Belum memiliki kartu saham maupun Reksadana.</span>'}
        </div>
        <div class="portfolio-summary-list">
          ${orderedAll.map((secId) => {
            const sec = Stocklab.SECTORS[secId];
            const units = engine.getPlayerEffectiveUnits(p, secId);
            return `
              <div class="portfolio-row-item">
                <span>${sec.name}</span>
                <span class="mono">${units} Unit (${units * engine.getSectorPrice(secId)} Koin)</span>
              </div>
            `;
          }).join('')}
          <div class="portfolio-row-item">
            <span>Koin Tunai</span>
            ${showCoins
              ? `<strong class="mono text-gold">${p.coins} Koin</strong>`
              : `<span class="mono coin-private-tag"><i data-lucide="lock" class="icon-xs"></i> Dirahasiakan (Privat)</span>`}
          </div>
          <div class="portfolio-row-item">
            <span>${showCoins ? 'Total Nilai Aset (Estimasi)' : 'Nilai Saham & Reksadana (Publik)'}</span>
            <strong class="mono text-emerald">${showCoins ? netWorth : (stockVal + mfVal)} Koin</strong>
          </div>
          ${showPrivate && state.phase === 'BIDDING' && p.bidSubmitted ? `
            <div class="portfolio-row-item">
              <span>Bid Tertutup Ronde Ini</span>
              <strong class="mono text-indigo">${p.lastBid} Koin</strong>
            </div>
          ` : ''}
        </div>
      `
    );
  }

  function openDebtModal() {
    const state = getActiveState();
    const mySeatId = getMySeatId();
    const check = engine.canTakeDebtCard(mySeatId);
    if (!check.ok) {
      showToast(check.reason, 'rule');
      return;
    }
    const human = getMyPlayer(state);
    openInteractionModal(
      'Ambil Kartu Utang',
      `
        <div style="display:flex; gap:14px; align-items:center;">
          <img src="${Stocklab.CARD_ASSETS.DEBT_CARD}" alt="Kartu Utang" style="width:120px; border-radius:10px;" />
          <div style="display:flex; flex-direction:column; gap:8px;">
            <p class="muted-text">Anda langsung memperoleh <strong>+10 Koin</strong> dari Bank sekarang. Sebagai gantinya, <strong>13 Koin</strong> akan dipotong otomatis di akhir permainan.</p>
            <p class="mono" style="font-size:11px;">Utang aktif Anda: ${human.debtCards} / 2</p>
            <div style="display:flex; gap:8px; margin-top:6px;">
              <button type="button" id="btnConfirmDebt" class="btn-action-amber">Ambil +10 Koin</button>
              <button type="button" id="btnCancelDebt" class="btn-secondary">Batal</button>
            </div>
          </div>
        </div>
      `
    );
    el('btnConfirmDebt').addEventListener('click', () => {
      closeInteractionModal();
      if (isOnline()) {
        Stocklab.net.sendGameAction('TAKE_DEBT');
        showToast('Permintaan Kartu Utang (+10 Koin) dikirim.', 'coin');
      } else {
        const res = engine.takeDebtCard(0);
        if (res.ok) showToast('Kartu Utang diambil: +10 Koin ditambahkan ke saldo Anda.', 'coin');
      }
    });
    el('btnCancelDebt').addEventListener('click', closeInteractionModal);
  }

  function renderGameoverModal(state) {
    const tbody = el('gameoverTableBody');
    const results = state.finalResults || [];
    const mySeatId = getMySeatId();
    tbody.innerHTML = results
      .map(
        (r) => `
          <tr>
            <td class="mono">#${r.rank}</td>
            <td>
              <div class="score-player-cell">
                <div class="player-avatar-circle" style="background:${r.color}; width:26px; height:26px; font-size:10px;">${renderAvatarInner(r)}</div>
                <span><strong>${escapeHtml(r.name)}</strong> ${r.id === mySeatId ? '<span class="you-tag">ANDA</span>' : ''}</span>
              </div>
            </td>
            <td class="mono">${r.coins}</td>
            <td class="mono">${r.stockVal}</td>
            <td class="mono">${r.mfVal}</td>
            <td class="mono text-danger">${r.debtPenalty > 0 ? `-${r.debtPenalty}` : '0'}</td>
            <td class="mono text-emerald"><strong>${r.netWorth} Koin</strong></td>
            <td class="mono text-indigo">${r.rankPoints} Poin</td>
          </tr>
        `
      )
      .join('');
    const playAgainSpan = el('btnPlayAgain')?.querySelector('span');
    if (playAgainSpan) {
      playAgainSpan.textContent = isOnline()
        ? (Stocklab.net.isHost() ? 'Kembali ke Room Lobby' : 'Keluar ke Lobby')
        : 'Main Pertandingan Baru';
    }
    el('gameoverModal').classList.remove('hidden');
  }

  // ==================== FULL UI RENDER ====================
  function renderAll(state, eventType = 'update', payload = {}) {
    if (state.phase === 'LOBBY') {
      clearCardAnimLayer();
    } else {
      stopCameraStream();
    }
    el('lobbyModal').classList.toggle('hidden', state.phase !== 'LOBBY');
    if (state.phase === 'LOBBY') renderLobbyUI();
    if (state.phase === 'GAMEOVER') renderGameoverModal(state);
    else el('gameoverModal').classList.add('hidden');

    renderHeader(state);
    renderPlayerSidebar(state);
    renderMarketBoards(state);
    renderStage(state);
    renderRightInspector(state);
    renderActivityLog(state);
    renderBottomBar(state);

    // Tabletop 3D flip, riffle-shuffle & card flight animations
    if (!state.reducedMotion && global.gsap) {
      if (eventType === 'board_shuffled') {
        animateLobbyBoardShuffle();
      } else if (eventType === 'phase' && state.phase !== 'LOBBY') {
        global.gsap.fromTo('.felt-stage', { opacity: 0.78 }, { opacity: 1, duration: 0.25, ease: 'power1.out' });
        if (state.phase === 'BIDDING') {
          animateDeckRiffleAndDeal(el('biddingPreviewGrid'), state.reshuffleTriggered);
        } else if (state.phase === 'ACTION') {
          global.gsap.fromTo(
            '#actionCardsGrid .table-card-slot',
            { opacity: 0, y: 14, scale: 0.92 },
            { opacity: 1, y: 0, scale: 1, duration: 0.28, stagger: 0.03, ease: 'power2.out', clearProps: 'transform' }
          );
        }
      } else if (eventType === 'bidding_revealed') {
        global.gsap.fromTo(
          '#biddingRevealGrid .reveal-row',
          { opacity: 0, x: -12 },
          { opacity: 1, x: 0, duration: 0.26, stagger: 0.06, ease: 'power2.out', clearProps: 'transform' }
        );
        global.gsap.fromTo(
          '.order-card-thumb',
          { scale: 1.25, rotation: -6 },
          { scale: 1, rotation: 0, duration: 0.35, stagger: 0.05, ease: 'back.out(1.6)', clearProps: 'transform' }
        );
      } else if (eventType === 'card_taken' && payload && typeof payload.cardIdx === 'number') {
        const takenCard = state.tableCards[payload.cardIdx];
        const gridEl = el('actionCardsGrid');
        const slotEl = gridEl ? gridEl.children[payload.cardIdx] : null;
        const actor = state.players[payload.playerId];
        if (takenCard && slotEl) {
          if (payload.mode === 'ACTIVATE' || payload.mode === 'QUICKBUY_START') {
            animateCardActivateFlip(takenCard, slotEl, actor);
            if (payload.action === 'AKUISISI' && payload.targetPlayerId !== null && payload.targetPlayerId !== undefined) {
              animateAkuisisiTransfer(takenCard.sector, payload.targetPlayerId, payload.playerId);
            }
            if (payload.action === 'RUMOR' && Array.isArray(payload.rumorChangedSectors) && payload.rumorChangedSectors.length > 0) {
              pulseMarketBoards(payload.rumorChangedSectors);
            }
          } else {
            animateCardTakeFlight(takenCard, slotEl, payload.playerId);
          }
        }
      } else if (eventType === 'economy_revealed') {
        animateEconomyRevealFlip(payload);
      }
    }

    if (eventType === 'info_bursa_revealed' && payload.playerId === getMySeatId()) {
      if (!state.reducedMotion && global.gsap) {
        setTimeout(() => showInfoBursaPeekModal(payload.peeked), 520);
      } else {
        showInfoBursaPeekModal(payload.peeked);
      }
    }

    if (eventType === 'economy_revealed' && payload.events) {
      payload.events.forEach((ev) => {
        if (ev.type === 'CRASH') showToast(ev.text, 'crash');
        else if (ev.type === 'SPLIT') showToast(ev.text, 'split');
      });
    }

    refreshIcons();
  }

  // ==================== EVENT BINDINGS ====================
  function bindStaticControls() {
    // Profile name & face photo upload/camera
    el('inputPlayerName').addEventListener('input', (ev) => {
      uiState.profileName = ev.target.value;
      persistProfile();
      renderProfilePreview();
      if (isOnline()) {
        Stocklab.net.updateProfile({ name: uiState.profileName, avatar: uiState.profileAvatar });
      }
    });

    el('btnOpenCamera').addEventListener('click', openCameraViewfinder);
    el('btnSnapPhoto').addEventListener('click', snapCameraPhoto);
    el('btnCancelCamera').addEventListener('click', stopCameraStream);
    el('btnUploadAvatar').addEventListener('click', () => el('inputAvatarFile').click());
    el('btnClearAvatar').addEventListener('click', () => {
      stopCameraStream();
      applyNewAvatar(null);
    });

    el('inputAvatarFile').addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const dataUrl = compressSourceToAvatar(img, img.width, img.height);
          Stocklab.sfx.playCoin();
          applyNewAvatar(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
      ev.target.value = '';
    });

    // Lobby Mode Switcher (Solo vs Online Room)
    document.querySelectorAll('#lobbyModeGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        uiState.lobbyMode = b.dataset.mode;
        if (uiState.lobbyMode === 'ONLINE' && Stocklab.net) Stocklab.net.connect();
        renderLobbyUI();
      });
    });

    // Lobby segmented controls (Solo)
    document.querySelectorAll('#lobbyTimerGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#lobbyTimerGroup .seg-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        uiState.lobbyTimerMode = b.dataset.timer;
      });
    });

    document.querySelectorAll('#lobbyPovGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#lobbyPovGroup .seg-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        uiState.lobbyPov = b.dataset.pov;
      });
    });

    document.querySelectorAll('#lobbySpeedGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#lobbySpeedGroup .seg-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        uiState.lobbySpeed = b.dataset.speed;
      });
    });

    // Online Room Creation / Joining Controls
    document.querySelectorAll('#onlineTimerGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#onlineTimerGroup .seg-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        uiState.onlineTimerMode = b.dataset.timer;
      });
    });

    document.querySelectorAll('#onlineSpeedGroup .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#onlineSpeedGroup .seg-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        uiState.onlineSpeed = b.dataset.speed;
      });
    });

    el('btnCreateOnlineRoom').addEventListener('click', () => {
      Stocklab.net.createRoom({
        name: el('inputPlayerName').value || 'Host',
        avatar: uiState.profileAvatar,
        timerMode: uiState.onlineTimerMode,
        aiSpeed: uiState.onlineSpeed
      });
    });

    const submitJoinRoom = () => {
      const code = el('inputJoinRoomCode').value.trim();
      if (!code) {
        showToast('Masukkan kode room terlebih dahulu (contoh: IPB-7K2).', 'rule');
        return;
      }
      Stocklab.net.joinRoom(code, {
        name: el('inputPlayerName').value || 'Pemain',
        avatar: uiState.profileAvatar
      });
    };

    el('btnJoinOnlineRoom').addEventListener('click', submitJoinRoom);
    el('inputJoinRoomCode').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') submitJoinRoom();
    });

    el('btnCopyRoomCode').addEventListener('click', () => {
      if (!Stocklab.net.room) return;
      navigator.clipboard?.writeText(Stocklab.net.room.code).catch(() => {});
      showToast(`Kode Room ${Stocklab.net.room.code} disalin!`, 'info');
    });

    el('btnCopyRoomLink').addEventListener('click', () => {
      if (!Stocklab.net.room) return;
      const inviteUrl = `${global.location.origin}${global.location.pathname}?room=${encodeURIComponent(Stocklab.net.room.code)}`;
      navigator.clipboard?.writeText(inviteUrl).catch(() => {});
      showToast(`Link undangan disalin: ?room=${Stocklab.net.room.code}`, 'info');
    });

    el('btnLeaveOnlineRoom').addEventListener('click', () => {
      Stocklab.net.leaveRoom();
      if (global.history && global.history.replaceState) {
        try {
          const u = new URL(global.location.href);
          u.searchParams.delete('room');
          global.history.replaceState(null, '', u.toString());
        } catch (e) {}
      }
      engine.resetToLobby();
      renderLobbyUI();
    });

    el('btnOnlineShuffleBoards').addEventListener('click', () => {
      Stocklab.net.shuffleBoards();
    });

    el('btnStartOnlineMatch').addEventListener('click', () => {
      uiState.inspectedCardIdx = null;
      uiState.selectedCardIdx = null;
      uiState.bidDraft = 1;
      stopCameraStream();
      Stocklab.net.startMatch();
    });

    el('btnShuffleBoards').addEventListener('click', () => engine.shuffleBoardLayout());

    el('btnStartMatch').addEventListener('click', () => {
      uiState.inspectedCardIdx = null;
      uiState.selectedCardIdx = null;
      uiState.bidDraft = 1;
      stopCameraStream();
      engine.startMatch({
        playerName: el('inputPlayerName').value,
        playerAvatar: uiState.profileAvatar,
        timerMode: uiState.lobbyTimerMode,
        povRole: uiState.lobbyPov,
        aiSpeed: uiState.lobbySpeed,
        preserveBoardLayout: true
      });
    });

    el('btnLobbyBooklet').addEventListener('click', () => el('bookletModal').classList.remove('hidden'));
    el('btnOpenBooklet').addEventListener('click', () => el('bookletModal').classList.remove('hidden'));
    el('btnCloseBooklet').addEventListener('click', () => el('bookletModal').classList.add('hidden'));
    el('btnCloseInteraction').addEventListener('click', closeInteractionModal);
    el('btnCloseGameover').addEventListener('click', () => el('gameoverModal').classList.add('hidden'));
    el('btnPlayAgain').addEventListener('click', () => {
      el('gameoverModal').classList.add('hidden');
      if (isOnline()) {
        if (Stocklab.net.isHost()) Stocklab.net.rematch();
        else {
          Stocklab.net.leaveRoom();
          engine.resetToLobby();
          renderLobbyUI();
        }
      } else {
        engine.resetToLobby();
      }
    });

    el('btnResetMatch').addEventListener('click', () => {
      if (isOnline()) {
        Stocklab.net.leaveRoom();
        engine.resetToLobby();
        renderLobbyUI();
      } else {
        engine.resetToLobby();
      }
    });
    el('btnPauseToggle').addEventListener('click', () => engine.sendHostCommand('TOGGLE_PAUSE'));
    el('btnBandarAdvance').addEventListener('click', () => engine.sendHostCommand('ADVANCE_PHASE'));

    el('btnSpeedToggle').addEventListener('click', () => {
      if (isOnline()) return;
      engine.setAiSpeed(engine.state.aiSpeed === 'FAST' ? 'NORMAL' : 'FAST');
    });

    el('btnMotionToggle').addEventListener('click', () => {
      const cur = getActiveState();
      if (isOnline()) {
        cur.reducedMotion = !cur.reducedMotion;
        engine.state.reducedMotion = cur.reducedMotion;
        renderAll(cur);
      } else {
        engine.setReducedMotion(!engine.state.reducedMotion);
      }
    });

    el('btnSoundToggle').addEventListener('click', () => {
      Stocklab.sfx.enabled = !Stocklab.sfx.enabled;
      el('btnSoundToggle').innerHTML = `<i data-lucide="${Stocklab.sfx.enabled ? 'volume-2' : 'volume-x'}" class="icon-sm"></i>`;
      refreshIcons();
    });

    document.querySelectorAll('.pov-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isOnline()) return;
        engine.setPovRole(btn.dataset.pov);
      });
    });

    el('btnClearInspect').addEventListener('click', () => {
      uiState.inspectedCardIdx = null;
      uiState.selectedCardIdx = null;
      if (isOnline()) {
        renderAll(getActiveState());
      } else {
        engine.clearCardSelection();
        renderAll(engine.state);
      }
    });

    // Bidding Steppers & Coin Chips
    el('btnBidMinus').addEventListener('click', () => {
      const cur = getActiveState();
      const human = getMyPlayer(cur);
      const minBid = human.coins > 0 ? 1 : 0;
      if (uiState.bidDraft > minBid) {
        uiState.bidDraft -= 1;
        Stocklab.sfx.playCard();
        renderBiddingStage(cur);
        renderBottomBar(cur);
      }
    });

    el('btnBidPlus').addEventListener('click', () => {
      const cur = getActiveState();
      const human = getMyPlayer(cur);
      if (uiState.bidDraft < human.coins) {
        uiState.bidDraft += 1;
        Stocklab.sfx.playCoin();
        renderBiddingStage(cur);
        renderBottomBar(cur);
      }
    });

    document.querySelectorAll('.coin-chip-btn[data-add]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const cur = getActiveState();
        const human = getMyPlayer(cur);
        if (human.bidSubmitted) return;
        const addVal = parseInt(chip.dataset.add, 10);
        uiState.bidDraft = Math.min(human.coins, uiState.bidDraft + addVal);
        Stocklab.sfx.playCoin();
        renderBiddingStage(cur);
        renderBottomBar(cur);
      });
    });

    el('btnBidResetMin').addEventListener('click', () => {
      const cur = getActiveState();
      const human = getMyPlayer(cur);
      if (human.bidSubmitted) return;
      uiState.bidDraft = human.coins > 0 ? 1 : 0;
      Stocklab.sfx.playCard();
      renderBiddingStage(cur);
      renderBottomBar(cur);
    });

    // Sell Qty Steppers
    el('btnSellMinus').addEventListener('click', () => {
      if (uiState.sellQty > 1) {
        uiState.sellQty -= 1;
        Stocklab.sfx.playCard();
        const cur = getActiveState();
        renderSellStage(cur);
        renderBottomBar(cur);
      }
    });

    el('btnSellPlus').addEventListener('click', () => {
      const cur = getActiveState();
      const human = getMyPlayer(cur);
      const maxU = uiState.sellSelectedSector ? engine.getPlayerEffectiveUnits(human, uiState.sellSelectedSector) : 1;
      if (uiState.sellQty < maxU) {
        uiState.sellQty += 1;
        Stocklab.sfx.playCard();
        renderSellStage(cur);
        renderBottomBar(cur);
      }
    });

    el('btnSellMax').addEventListener('click', () => {
      const cur = getActiveState();
      const human = getMyPlayer(cur);
      if (!uiState.sellSelectedSector) return;
      uiState.sellQty = engine.getPlayerEffectiveUnits(human, uiState.sellSelectedSector);
      Stocklab.sfx.playCoin();
      renderSellStage(cur);
      renderBottomBar(cur);
    });

    el('btnDeskSkipSell').addEventListener('click', () => {
      uiState.sellSelectedSector = null;
      if (isOnline()) Stocklab.net.sendGameAction('SKIP_SELL');
      else engine.skipHumanSell();
    });

    el('btnDeskConfirmSell').addEventListener('click', () => {
      if (!uiState.sellSelectedSector) return;
      if (isOnline()) {
        Stocklab.net.sendGameAction('SELL_SHARES', { sectorId: uiState.sellSelectedSector, quantity: uiState.sellQty });
        uiState.sellSelectedSector = null;
      } else {
        const res = engine.executeHumanSell(uiState.sellSelectedSector, uiState.sellQty);
        if (!res.ok) showToast(res.reason, 'rule');
        else uiState.sellSelectedSector = null;
      }
    });

    el('btnOpenDebtModal').addEventListener('click', openDebtModal);

    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (!el('bookletModal').classList.contains('hidden')) {
        el('bookletModal').classList.add('hidden');
      } else if (!el('interactionModal').classList.contains('hidden')) {
        closeInteractionModal();
      } else if (!el('gameoverModal').classList.contains('hidden')) {
        el('gameoverModal').classList.add('hidden');
      }
    });
  }

  // ==================== BOOTSTRAP ====================
  global.addEventListener('DOMContentLoaded', () => {
    loadSavedProfile();
    bindStaticControls();

    // Wire WebSocket multiplayer events
    if (Stocklab.net) {
      Stocklab.net.handlers.onConnectionChange = (connected, reason) => {
        const chip = el('onlineServerStatus');
        if (!chip) return;
        chip.classList.remove('online', 'offline');
        if (connected) {
          chip.classList.add('online');
          chip.textContent = 'Server Online Terhubung';
        } else if (reason === 'file') {
          chip.classList.add('offline');
          chip.textContent = 'Mode File Lokal (Hanya Solo)';
        } else {
          chip.classList.add('offline');
          chip.textContent = 'Menghubungkan Server...';
        }
      };

      Stocklab.net.handlers.onRoomState = (msg) => {
        uiState.lobbyMode = 'ONLINE';
        if (msg.room && msg.room.code && global.history && global.history.replaceState) {
          try {
            const u = new URL(global.location.href);
            u.searchParams.set('room', msg.room.code);
            global.history.replaceState(null, '', u.toString());
          } catch (e) {}
        }
        renderLobbyUI();
        if (msg.boardShuffled && !getActiveState().reducedMotion && global.gsap) {
          const imgs = document.querySelectorAll('#onlineBoardPreviewStrip img');
          if (imgs.length) {
            global.gsap.fromTo(
              imgs,
              { opacity: 0.4, scale: 0.85, rotationY: 90 },
              { opacity: 1, scale: 1, rotationY: 0, duration: 0.4, stagger: 0.05, ease: 'back.out(1.4)', clearProps: 'transform' }
            );
          }
        }
      };

      Stocklab.net.handlers.onGameState = (remoteState, eventType, payload) => {
        const localReduced = engine.state.reducedMotion;
        remoteState.reducedMotion = localReduced;

        if (remoteState.roomCode && remoteState.roomCode.startsWith('IPB-') && global.history && global.history.replaceState) {
          try {
            const u = new URL(global.location.href);
            if (u.searchParams.get('room') !== remoteState.roomCode) {
              u.searchParams.set('room', remoteState.roomCode);
              global.history.replaceState(null, '', u.toString());
            }
          } catch (e) {}
        }

        // Clear local card selection when turn moves away or card is taken
        const activeId = remoteState.phase === 'ACTION'
          ? remoteState.turnOrder[remoteState.activeTurnPtr]
          : null;
        if (
          remoteState.phase !== 'ACTION' ||
          activeId !== Stocklab.net.mySeatId ||
          (uiState.selectedCardIdx !== null && remoteState.tableCards[uiState.selectedCardIdx]?.taken)
        ) {
          uiState.selectedCardIdx = null;
        }

        // Sync engine.state read-only cache so shared math helpers operate on server state
        engine.state = remoteState;
        renderAll(remoteState, eventType, payload);
      };

      Stocklab.net.handlers.onGameTimer = (msg) => {
        renderTimerOnly(getActiveState());
      };

      Stocklab.net.handlers.onInfoBursaPeek = (msg) => {
        const cur = getActiveState();
        if (!cur.reducedMotion && global.gsap) {
          setTimeout(() => showInfoBursaPeekModal(msg.peeked), 520);
        } else {
          showInfoBursaPeekModal(msg.peeked);
        }
      };

      Stocklab.net.handlers.onLeftRoom = () => {
        if (global.history && global.history.replaceState) {
          try {
            const u = new URL(global.location.href);
            u.searchParams.delete('room');
            global.history.replaceState(null, '', u.toString());
          } catch (e) {}
        }
        engine.resetToLobby();
        renderLobbyUI();
      };

      Stocklab.net.handlers.onError = (reason) => {
        showToast(reason, 'rule');
        Stocklab.sfx.playError();
      };

      Stocklab.net.connect();

      const inviteCode = Stocklab.net.getInviteCodeFromUrl();
      if (inviteCode) {
        uiState.lobbyMode = 'ONLINE';
        if (el('inputJoinRoomCode')) el('inputJoinRoomCode').value = inviteCode;
      }
    }

    engine.subscribe((state, eventType, payload) => {
      if (isOnline()) return;
      if (eventType === 'timer') {
        renderTimerOnly(state);
        return;
      }
      renderAll(state, eventType, payload);
    });

    renderAll(engine.state, 'init');
    renderLobbyUI();
  });
})(window);
