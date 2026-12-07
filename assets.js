/**
 * CENTRALIZED ASSET MANIFEST & CARD CATALOG — VIRTUAL STOCKLAB KSPM SV IPB
 * Every card, board, turn order card, coin token, economy card, and reference card
 * maps directly to the extracted photography assets from 1000130088 (1).pdf.
 */

(function (global) {
  const Stocklab = (global.Stocklab = global.Stocklab || {});

  const SECTORS = {
    KONSUMER: {
      id: 'KONSUMER',
      slug: 'konsumer',
      name: 'Saham Konsumer',
      short: 'Konsumer',
      color: '#3B82F6',
      colorSoft: 'rgba(59, 130, 246, 0.16)',
      track: [1, 2, 3, 4, 5, 6, 7, 8],
      initialIdx: 4, // Starts at price 5
      boardImg: 'assets/boards/board_konsumer.png',
      isMutualFund: false
    },
    KEUANGAN: {
      id: 'KEUANGAN',
      slug: 'keuangan',
      name: 'Saham Keuangan',
      short: 'Keuangan',
      color: '#F59E0B',
      colorSoft: 'rgba(245, 158, 11, 0.16)',
      track: [1, 3, 4, 5, 6, 7, 9],
      initialIdx: 3, // Starts at price 5
      boardImg: 'assets/boards/board_keuangan.png',
      isMutualFund: false
    },
    AGRIKULTUR: {
      id: 'AGRIKULTUR',
      slug: 'agrikultur',
      name: 'Saham Agrikultur',
      short: 'Agrikultur',
      color: '#22C55E',
      colorSoft: 'rgba(34, 197, 94, 0.16)',
      track: [1, 2, 4, 5, 6, 8, 9],
      initialIdx: 3, // Starts at price 5
      boardImg: 'assets/boards/board_agrikultur.png',
      isMutualFund: false
    },
    TAMBANG: {
      id: 'TAMBANG',
      slug: 'tambang',
      name: 'Saham Tambang',
      short: 'Tambang',
      color: '#EF4444',
      colorSoft: 'rgba(239, 68, 68, 0.16)',
      track: [2, 3, 5, 6, 8, 9],
      initialIdx: 2, // Starts at price 5
      boardImg: 'assets/boards/board_tambang.png',
      isMutualFund: false
    },
    REKSADANA: {
      id: 'REKSADANA',
      slug: 'reksadana',
      name: 'Reksadana',
      short: 'Reksadana',
      color: '#14B8A6',
      colorSoft: 'rgba(20, 184, 166, 0.16)',
      // Dynamically linked to its left & right neighbor boards in state.boardOrder
      linkedSectors: null,
      boardImg: 'assets/boards/board_reksadana.png',
      isMutualFund: true
    }
  };

  const STOCK_SECTOR_IDS = ['KONSUMER', 'KEUANGAN', 'AGRIKULTUR', 'TAMBANG'];
  const ALL_SECTOR_IDS = ['KONSUMER', 'KEUANGAN', 'AGRIKULTUR', 'TAMBANG', 'REKSADANA'];

  const ACTION_META = {
    TRADING_FEE: {
      id: 'TRADING_FEE',
      slug: 'trading_fee',
      name: 'Trading Fee',
      category: 'Transaksi Wajib',
      cardText:
        'Gunakan kartu ini untuk langsung menjual 1 jenis Saham. Saat mengambil kartu ini, pemain wajib membayar 1 Koin/Saham sektor ini yang dimilikinya (termasuk kartu ini).',
      kspmRule:
        'Aturan KSPM SV IPB: Jika diaktifkan, peserta wajib menjual seluruh saham sektor kartu Trading Fee yang dimilikinya dengan harga pasar dan tetap membayar 1 Koin biaya transaksi.',
      requirement: 'Aktif kapan saja pada giliran Anda.'
    },
    QUICKBUY: {
      id: 'QUICKBUY',
      slug: 'quickbuy',
      name: 'Quickbuy',
      category: 'Ekspansi Cepat',
      cardText:
        'Gunakan untuk mengambil & menyimpan 2 Kartu Saham lain dari meja sekaligus (kartu Quickbuy dibuang). Giliran Anda otomatis berakhir setelah mengaktifkan kartu ini.',
      kspmRule:
        'Aturan KSPM SV IPB: Maksimal 2 kartu Quickbuy di antara kartu terbuka meja. Mengaktifkan Quickbuy membuang kartu Quickbuy ini dan mengizinkan Anda mengambil & menyimpan 2 kartu saham lain dari meja secara berurutan, lalu giliran Anda selesai untuk ronde ini.',
      requirement: 'Minimal masih ada 2 kartu lain tersedia di meja (total ≥3 kartu termasuk kartu Quickbuy ini).'
    },
    AKUISISI: {
      id: 'AKUISISI',
      slug: 'akuisisi',
      name: 'Akuisisi',
      category: 'Pengambilalihan',
      cardText:
        'Mengambil 1 kartu Saham dari pemain lain, selain Reksadana. Pengakuisisi harus memiliki kartu Saham lebih banyak/sama di sektor tersebut. Pemain terakuisisi mendapat 4 Koin dari Bank.',
      kspmRule:
        'Aturan KSPM SV IPB: Dapat diaktifkan jika jumlah kartu sektor Anda sama atau lebih banyak dari target yang ingin diakuisisi. Tidak berlaku pada Reksadana.',
      requirement: 'Kartu bukan Reksadana & ada lawan dengan jumlah saham sektor ini <= saham Anda (min 1).'
    },
    RUMOR: {
      id: 'RUMOR',
      slug: 'rumor',
      name: 'Rumor',
      category: 'Sentimen Pasar',
      cardText:
        'Dapat dilakukan hingga 2 kali (maks 2 poin): menaikkan atau menurunkan 1 sektor hingga 2 poin, atau 2 sektor masing-masing 1 poin. Kartu ini tidak dapat menyebabkan Stock Crash/Split.',
      kspmRule:
        'Aturan KSPM SV IPB: Kartu Rumor hanya dapat diaktifkan maksimal 1 kali per putaran Fase Aksi (hingga 2 poin fleksibel: ±2 di 1 sektor atau ±1 di 2 sektor berbeda), dan tidak boleh menyebabkan Stock Crash atau Stock Split.',
      requirement: 'Rumor belum pernah diaktifkan di putaran ini & ada sektor yang bisa digeser tanpa Crash/Split.'
    },
    INFO_BURSA: {
      id: 'INFO_BURSA',
      slug: 'info_bursa',
      name: 'Info Bursa',
      category: 'Intelijen Pasar',
      cardText: 'Melihat kartu Ekonomi paling atas dari 2 jenis Saham pilihan serta memperoleh +2 Koin dari Bank.',
      kspmRule:
        'Aturan KSPM SV IPB: Anda dapat mengintip kartu Ekonomi teratas dari 2 sektor pilihan secara rahasia dan langsung memperoleh +2 Koin dari Bank, namun urutan giliran Anda pada Fase Jual dipindahkan menjadi urutan TERAKHIR.',
      requirement: 'Aktif kapan saja pada giliran Anda (Fase Aksi).'
    }
  };

  const ECONOMY_CARDS = {
    CRASH: {
      id: 'CRASH',
      name: 'Crash',
      category: 'DOWN',
      delta: -3,
      priority: 10,
      desc: 'Saham sektor ini turun 3 poin.',
      img: 'assets/economy/econ_crash.png'
    },
    TERJUN: {
      id: 'TERJUN',
      name: 'Terjun',
      category: 'DOWN',
      delta: -2,
      priority: 10,
      desc: 'Saham sektor ini turun 2 poin.',
      img: 'assets/economy/econ_terjun.png'
    },
    ANJLOK: {
      id: 'ANJLOK',
      name: 'Anjlok',
      category: 'DOWN',
      delta: -1,
      priority: 10,
      desc: 'Saham sektor ini turun 1 poin.',
      img: 'assets/economy/econ_anjlok.png'
    },
    NAIK: {
      id: 'NAIK',
      name: 'Naik',
      category: 'UP',
      delta: 1,
      priority: 10,
      desc: 'Saham sektor ini naik 1 poin.',
      img: 'assets/economy/econ_naik.png'
    },
    MELAJU: {
      id: 'MELAJU',
      name: 'Melaju',
      category: 'UP',
      delta: 2,
      priority: 10,
      desc: 'Saham sektor ini naik 2 poin.',
      img: 'assets/economy/econ_melaju.png'
    },
    BOOM: {
      id: 'BOOM',
      name: 'Boom',
      category: 'UP',
      delta: 3,
      priority: 10,
      desc: 'Saham sektor ini naik 3 poin.',
      img: 'assets/economy/econ_boom.png'
    },
    SIDEWAYS: {
      id: 'SIDEWAYS',
      name: 'Sideways',
      category: 'NEUTRAL',
      delta: 0,
      priority: 10,
      desc: 'Saham sektor ini tidak bergerak.',
      img: 'assets/economy/econ_sideways.png'
    },
    DIVIDEN: {
      id: 'DIVIDEN',
      name: 'Dividen',
      category: 'NEUTRAL',
      delta: 0,
      priority: 10,
      desc: 'Semua pemain mendapat 1 Koin / Kartu Saham sektor ini.',
      img: 'assets/economy/econ_dividen.png'
    },
    RESTRUKTURISASI: {
      id: 'RESTRUKTURISASI',
      name: 'Restrukturisasi Ekonomi',
      category: 'PURPLE',
      delta: 0,
      priority: 1,
      desc: 'Kembalikan harga Saham semua sektor ke Harga Awal (5), batalkan efek Kartu Ekonomi di semua sektor lainnya.',
      img: 'assets/economy/econ_restrukturisasi.png'
    },
    RESESI: {
      id: 'RESESI',
      name: 'Resesi',
      category: 'PURPLE',
      delta: 0,
      priority: 2,
      desc: 'Terapkan sebelum Kartu Ekonomi lainnya: semua Saham yang berada di atas Harga Awal (5) turun 1 poin.',
      img: 'assets/economy/econ_resesi.png'
    },
    MERGER: {
      id: 'MERGER',
      name: 'Merger',
      category: 'PURPLE',
      delta: 0,
      priority: 11,
      desc: 'Saham sektor ini mengikuti pergerakan Kartu Ekonomi di sebelah kanannya (atau kiri jika terletak paling kanan).',
      img: 'assets/economy/econ_merger.png'
    },
    TAX_AMNESTY: {
      id: 'TAX_AMNESTY',
      name: 'Tax Amnesty',
      category: 'PURPLE',
      delta: 1,
      priority: 12,
      desc: 'Saham sektor ini naik 1 poin, semua kenaikan di sektor lain bertambah 1 poin.',
      img: 'assets/economy/econ_tax_amnesty.png'
    },
    BUYBACK: {
      id: 'BUYBACK',
      name: 'Buyback',
      category: 'PURPLE',
      delta: 1,
      priority: 13,
      desc: 'Saham sektor ini naik 1 poin, semua pemilik Saham ini harus menjual semua Saham sektor ini sekarang, lalu kembalikan harga ke Harga Awal (5).',
      img: 'assets/economy/econ_buyback.png'
    },
    PENERBITAN: {
      id: 'PENERBITAN',
      name: 'Penerbitan Saham Baru',
      category: 'PURPLE',
      delta: -1,
      priority: 10,
      desc: 'Saham sektor ini turun 1 poin. Semua pemilik Saham ini mendapat 1 Saham tambahan (Token Split).',
      img: 'assets/economy/econ_penerbitan.png'
    },
    PAJAK_JALAN: {
      id: 'PAJAK_JALAN',
      name: 'Pajak Jalan',
      category: 'PURPLE',
      delta: 0,
      priority: 10,
      desc: 'Semua pemain membayar Koin sesuai angka Kartu Urutan yang dimiliki.',
      img: 'assets/economy/econ_pajak_jalan.png'
    },
    EXTRA_FEE: {
      id: 'EXTRA_FEE',
      name: 'Extra Fee',
      category: 'PURPLE',
      delta: 0,
      priority: 10,
      desc: 'Semua pemain membayar 1 Koin / kartu Saham sektor ini.',
      img: 'assets/economy/econ_extra_fee.png'
    },
    STIMULUS: {
      id: 'STIMULUS',
      name: 'Stimulus Ekonomi',
      category: 'PURPLE',
      delta: 0,
      priority: 20,
      desc: 'Terapkan setelah Kartu Ekonomi lainnya: semua Saham yang berada di bawah Harga Awal (5) naik 1 poin.',
      img: 'assets/economy/econ_stimulus.png'
    }
  };

  const CARD_ASSETS = {
    STOCKLAB_LOGO: 'assets/brand/stocklab_logo.png',
    CARD_BACK: 'assets/cards/card_back.png',
    DEBT_CARD: 'assets/special/kartu_utang.png',
    REF_PHASES: 'assets/reference/ref_phases.png',
    REF_ACTIONS: 'assets/reference/ref_actions.png',
    TOKENS: {
      SPLIT_X2: 'assets/tokens/token_split_x2.png',
      COIN_1: 'assets/tokens/token_coin_1.png',
      COIN_5: 'assets/tokens/token_coin_5.png',
      COIN_10: 'assets/tokens/token_coin_10.png',
      COIN_50: 'assets/tokens/token_coin_50.png'
    },
    ORDERS: {
      1: 'assets/orders/order_1.png',
      2: 'assets/orders/order_2.png',
      3: 'assets/orders/order_3.png',
      4: 'assets/orders/order_4.png',
      5: 'assets/orders/order_5.png'
    },
    getActionCardImage(sectorId, actionType) {
      const sec = SECTORS[sectorId];
      const act = ACTION_META[actionType];
      if (!sec || !act) return this.CARD_BACK;
      return `assets/cards/action_${sec.slug}_${act.slug}.png`;
    },
    getBoardImage(sectorId) {
      return SECTORS[sectorId]?.boardImg || this.CARD_BACK;
    },
    getOrderImage(rank) {
      return this.ORDERS[rank] || this.ORDERS[1];
    },
    getEconomyImage(econId) {
      return ECONOMY_CARDS[econId]?.img || this.CARD_BACK;
    },
    handleImgError(imgEl, label) {
      if (imgEl.dataset.fallbackApplied) return;
      imgEl.dataset.fallbackApplied = '1';
      console.warn('[Stocklab Asset Missing]', imgEl.getAttribute('src'), label || '');
      imgEl.alt = label || 'Stocklab Card';
      imgEl.classList.add('asset-fallback');
    }
  };

  Stocklab.SECTORS = SECTORS;
  Stocklab.STOCK_SECTOR_IDS = STOCK_SECTOR_IDS;
  Stocklab.ALL_SECTOR_IDS = ALL_SECTOR_IDS;
  Stocklab.ACTION_META = ACTION_META;
  Stocklab.ECONOMY_CARDS = ECONOMY_CARDS;
  Stocklab.CARD_ASSETS = CARD_ASSETS;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Stocklab;
  }
})(typeof window !== 'undefined' ? window : globalThis);
