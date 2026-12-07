# Virtual Stocklab — KSPM SV IPB Edition

Aplikasi permainan papan (*digital board game*) simulasi pasar modal untuk **KSPM SV IPB** yang mengadaptasi **Stocklab OJK** dan menggunakan aset kartu fisik asli dari dokumen sumber `1000130088 (1).pdf`.

---

## Cara Menjalankan

1. **Server Multiplayer Online & Solo (Disarankan):**
   ```powershell
   cd C:\Users\ADVAN\.gemini\antigravity\scratch\stocklab-simulator
   npm install
   npm start
   ```
   Buka `http://localhost:8765` di browser modern (Chrome, Edge, Firefox).
   - **Main Online (Room):** Aktifkan **Kamera Wajah** atau **Upload Foto** untuk memasang foto wajah Anda & isi nama profil, lalu pilih tab **Main Online (Room)** → **Buat Room Baru** (membagikan kode room `IPB-XXX` atau link undangan `?room=IPB-XXX`) atau **Gabung Room**. Kursi kosong hingga 5 pemain otomatis diisi bot AI.
   - **Main Solo (vs AI):** Pilih tab **Main Solo (vs AI)**, atau buka tab kedua untuk menguji mode **Bandar** / **Asisten Bandar** via `BroadcastChannel`.
2. **Langsung via File Lokal (Khusus Solo):**
   Buka [`index.html`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/index.html) langsung di browser (mode Online memerlukan `node server.js`).

---

## Arsitektur Berkas

- [`server.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/server.js) — Server HTTP & WebSocket (`ws`) otoritatif untuk room multiplayer online (`IPB-XXX`), sinkronisasi profil wajah, validasi giliran per kursi, serta privasi koin per klien.
- [`network.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/network.js) — Klien WebSocket browser (`Stocklab.net`) untuk buat/gabung room, link undangan, dan pengiriman aksi permainan real-time.
- [`index.html`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/index.html) — Struktur antarmuka tabletop 5-zona (Top Header, Left Player Sidebar, Center Market Boards + Emerald Felt Stage, Right Card Inspector & Activity Log, Bottom Hand Strip & Contextual Action Bar) serta modal Lobby Solo/Online, Kamera/Upload Foto Wajah, Interaksi, Panduan, dan Skor Akhir.
- [`style.css`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/style.css) — Sistem desain obsidian (`#0E0E10` / `#18181C` / `#27272A`) dipadukan arena felt hijau emerald (`#0A2C21`), tipografi `Inter` & `JetBrains Mono`, tata letak responsif Desktop/Laptop/Tablet, serta mode *reduced-motion*.
- [`assets.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/assets.js) — Manifest aset terpusat untuk 4 sektor saham (`Saham Konsumer`, `Saham Keuangan`, `Saham Agrikultur`, `Saham Tambang`) + `Reksadana`, 5 kartu aksi, 17 kartu ekonomi, papan sektor, kartu urutan, koin token, dan kartu referensi.
- [`sound.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/sound.js) — Synthesizer audio Web Audio API offline (efek kartu, koin, bel fase, Stock Split, Stock Crash, tick timer).
- [`engine.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/engine.js) — State machine permainan 5 ronde × 4 fase (mendukung Solo maupun multi-pemain online), validasi aturan StockLab KSPM SV IPB, logika AI lawan, perhitungan Reksadana & Split/Crash, serta sinkronisasi multi-tab `BroadcastChannel`.
- [`ui.js`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/ui.js) — Renderer UI per fase, kamera/upload foto profil wajah, waiting room online, Card Inspector kontekstual, kontrol bidding/jual, modal interaksi, dan animasi 3D GSAP 3.12.2.
- [`scripts/extract_assets.py`](file:///C:/Users/ADVAN/.gemini/antigravity/scratch/stocklab-simulator/scripts/extract_assets.py) — Skrip ekstraksi, pembersihan, dan komposit aset dari PDF sumber `1000130088 (1).pdf`.

---

## Inventaris Aset Kartu (62 Berkas PNG di `assets/`)

- **25 Kartu Aksi (`assets/cards/action_{sektor}_{aksi}.png`)**: 5 sektor (`konsumer`, `keuangan`, `agrikultur`, `tambang`, `reksadana`) × 5 aksi (`trading_fee`, `quickbuy`, `akuisisi`, `rumor`, `info_bursa`) + `assets/cards/card_back.png`.
- **5 Papan Sektor (`assets/boards/`)**: `board_konsumer.png`, `board_keuangan.png`, `board_reksadana.png`, `board_agrikultur.png`, `board_tambang.png`.
- **5 Kartu Urutan Jalan (`assets/orders/`)**: `order_1.png` s/d `order_5.png`.
- **5 Token Lingkaran (`assets/tokens/`)**: `token_coin_1.png`, `token_coin_5.png`, `token_coin_10.png`, `token_coin_50.png`, `token_split_x2.png`.
- **17 Kartu Ekonomi (`assets/economy/`)**: `econ_crash.png`, `econ_terjun.png`, `econ_anjlok.png`, `econ_naik.png`, `econ_melaju.png`, `econ_boom.png`, `econ_sideways.png`, `econ_dividen.png`, `econ_restrukturisasi.png`, `econ_resesi.png`, `econ_merger.png`, `econ_tax_amnesty.png`, `econ_buyback.png`, `econ_penerbitan.png`, `econ_pajak_jalan.png`, `econ_extra_fee.png`, `econ_stimulus.png`.
- **Kartu Khusus, Referensi & Logo**: `assets/special/kartu_utang.png`, `assets/reference/ref_phases.png`, `assets/reference/ref_actions.png`, `assets/brand/stocklab_logo.png`.

---

## Aturan Stocklab KSPM SV IPB yang Diterapkan

- **5 Ronde × 4 Fase**: Bidding (5s kompetisi / 30s latihan), Aksi (10s / 30s), Jual (5s / 25s), Ekonomi (15s / 25s).
- **10 Kartu Aksi Terbuka + Auto-Reshuffle**: Maksimal 3 kartu dari sektor yang sama dan maksimal 2 kartu Quickbuy di meja.
- **Quickbuy**: Kartu Quickbuy yang diaktifkan dibuang, lalu pemain mengambil & menyimpan **2 kartu saham lain** dari meja secara berurutan; setelah itu giliran ronde pemain tersebut berakhir.
- **Akuisisi**: Wajib memiliki saham sektor terkait lebih banyak/sama dari target; korban menerima 4 Koin dari Bank; tidak berlaku untuk Reksadana.
- **Rumor**: Maksimal 1 kali per putaran Fase Aksi dengan alokasi bebas hingga 2 poin (`±2` di 1 sektor atau `±1` di 2 sektor berbeda), dilarang menyebabkan Stock Crash atau Stock Split.
- **Trading Fee**: Menjual paksa seluruh saham sektor terkait di harga pasar saat ini + membayar 1 Koin biaya transaksi.
- **Info Bursa**: Mengintip **2** kartu Ekonomi teratas dari 2 sektor pilihan sekaligus mendapat **+2 Koin** dari Bank, dan memindahkan giliran Fase Jual pemain ke urutan terakhir.
- **Posisi Papan Acak & Reksadana Dinamis**: Keempat papan saham (`Konsumer`, `Keuangan`, `Agrikultur`, `Tambang`) diacak posisinya tiap awal permainan dengan **Reksadana tetap di tengah** (2 saham di kiri, 2 saham di kanan), dan harga Reksadana dihitung dinamis: `floor((Saham Kiri + Saham Kanan) / 2)`.
- **Kartu Utang**: +10 Koin tunai instan, potongan -13 Koin pada perhitungan skor akhir.
