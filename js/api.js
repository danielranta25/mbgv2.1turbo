/**
 * ============================================================================
 * SIM-MBG — REST API Client & Turbo Cache Engine (gas-pro-api + gas-scale-turbo)
 * ============================================================================
 * Fitur performa tanpa delay:
 * - Anti-CORS POST (Content-Type: text/plain;charset=utf-8) — tanpa google.script.run
 * - Deduplikasi request in-flight & _writeEpoch
 * - Auto-Batcher untuk read request dalam 1 event-loop tick
 * - SWR (Stale-While-Revalidate) cache di localStorage + RAM (0 ms pindah menu)
 * - Auto-drain antrean notifikasi GAS (res.nq > 0) di latar belakang
 * - Polling adaptif (berhenti saat tab tersembunyi, 30s aktif -> 90s diam)
 * - Mode Demo Lokal Interaktif penuh apabila GAS_URL belum diisi di js/config.js
 */

(function () {
  const CFG = window.SIM_MBG_CONFIG || {};
  const GAS_URL = String(CFG.GAS_URL || '').trim();
  const IS_DEMO = !GAS_URL || GAS_URL === 'MASUKKAN_URL_DEPLOY_GAS_ANDA' || !GAS_URL.startsWith('http');

  const STORAGE_TOKEN = 'simmbg_token_v1';
  const STORAGE_USER = 'simmbg_user_v1';
  const STORAGE_SWR = 'simmbg_swr_v1';
  const STORAGE_DEMO = 'simmbg_demo_db_v2';

  const _inflight = {};
  let _writeEpoch = 0;
  let _batchQueue = [];
  let _batchTimer = null;

  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function nowTimeStr() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // ==========================================================================
  // TOKEN & SWR LOCAL CACHE HELPERS
  // ==========================================================================
  function getToken() { return localStorage.getItem(STORAGE_TOKEN) || ''; }
  function setSession(token, user) {
    localStorage.setItem(STORAGE_TOKEN, token || '');
    localStorage.setItem(STORAGE_USER, JSON.stringify(user || null));
  }
  function getSavedUser() {
    try { return JSON.parse(localStorage.getItem(STORAGE_USER) || 'null'); } catch { return null; }
  }
  function clearSession() {
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_USER);
    localStorage.removeItem(STORAGE_SWR);
  }
  function getSwrCache(tanggal) {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_SWR) || '{}');
      return raw[tanggal] || null;
    } catch { return null; }
  }
  function setSwrCache(tanggal, bundle) {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_SWR) || '{}');
      // Simpan maksimal 3 tanggal terakhir agar localStorage tetap hemat
      const keys = Object.keys(raw);
      if (keys.length >= 3) delete raw[keys[0]];
      raw[tanggal] = bundle;
      localStorage.setItem(STORAGE_SWR, JSON.stringify(raw));
    } catch {}
  }

  // ==========================================================================
  // KOMPRESI FOTO DI BROWSER (< 150 KB, MAKS 1024px)
  // ==========================================================================
  function compressImageFile(file, maxWidth = 1024, quality = 0.72) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          let w = img.width;
          let h = img.height;
          if (w > maxWidth) {
            h = Math.round((h * maxWidth) / w);
            w = maxWidth;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = ev.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  // ==========================================================================
  // CORE LIVE REST FETCH (ANTI-CORS TEXT/PLAIN) + DEDUPLIKASI + BATCHER
  // ==========================================================================
  async function livePost(action, data) {
    const res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // WAJIB anti-CORS GAS
      body: JSON.stringify({ action, token: getToken(), data: data || {} })
    });
    const json = await res.json();
    if (json && json.nq > 0 && action !== 'notif.drain') {
      // Kuras antrean notifikasi di latar belakang tanpa memblokir UI
      setTimeout(() => {
        fetch(GAS_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'notif.drain', data: {} })
        }).catch(() => {});
      }, 300);
    }
    return json;
  }

  async function api(action, data = {}) {
    const isRead = /^(get|list|boot|mbg\.dashboard|mbg\.laporan|mbg\.checklist\.get|mbg\.penerimaan\.list|mbg\.distribusi\.list|mbg\.users\.list|mbg\.rahasia\.get|mbg\.audit\.list|de\.bootstrap|de\.dokumen\.list|de\.dokumen\.verify|auth\.config|ping)/i.test(action);

    if (!isRead) {
      _writeEpoch++;
      return IS_DEMO ? demoDispatch(action, data) : livePost(action, data);
    }

    const key = _writeEpoch + '|' + action + '|' + JSON.stringify(data);
    if (_inflight[key]) return _inflight[key];

    const p = IS_DEMO ? demoDispatch(action, data) : livePost(action, data);
    _inflight[key] = p;
    p.then(() => delete _inflight[key], () => delete _inflight[key]);
    return p;
  }

  function apiBatch(action, data = {}) {
    if (IS_DEMO) return demoDispatch(action, data);
    return new Promise((resolve, reject) => {
      _batchQueue.push({ action, data, resolve, reject });
      if (!_batchTimer) {
        _batchTimer = setTimeout(async () => {
          const items = _batchQueue.splice(0, 10);
          _batchTimer = null;
          try {
            if (items.length === 1) {
              const r = await api(items[0].action, items[0].data);
              items[0].resolve(r);
            } else {
              const res = await livePost('batch', { calls: items.map(i => ({ action: i.action, data: i.data })) });
              const arr = (res && res.data) || [];
              items.forEach((it, idx) => it.resolve(arr[idx] || { success: false, message: 'Batch kosong' }));
            }
          } catch (err) {
            items.forEach(it => it.reject(err));
          }
        }, 0);
      }
    });
  }

  // ==========================================================================
  // DEMO ENGINE LOKAL (BERJALAN PENUH SAAT GAS_URL BELUM DIISI)
  // ==========================================================================
  function createSeedDemoDb() {
    const tgl = todayStr();
    const kelas = [
      { ID_Kelas: 'KLS-7A', Nama_Kelas: 'VII-A', Tingkat: '7', ID_Wali_Kelas: 'USR-003', Jumlah_Siswa_Aktif: 8, Status: 'Aktif' },
      { ID_Kelas: 'KLS-7B', Nama_Kelas: 'VII-B', Tingkat: '7', ID_Wali_Kelas: 'USR-006', Jumlah_Siswa_Aktif: 6, Status: 'Aktif' },
      { ID_Kelas: 'KLS-8A', Nama_Kelas: 'VIII-A', Tingkat: '8', ID_Wali_Kelas: 'USR-007', Jumlah_Siswa_Aktif: 6, Status: 'Aktif' },
      { ID_Kelas: 'KLS-8B', Nama_Kelas: 'VIII-B', Tingkat: '8', ID_Wali_Kelas: 'USR-008', Jumlah_Siswa_Aktif: 6, Status: 'Aktif' },
      { ID_Kelas: 'KLS-9A', Nama_Kelas: 'IX-A', Tingkat: '9', ID_Wali_Kelas: 'USR-009', Jumlah_Siswa_Aktif: 6, Status: 'Aktif' },
      { ID_Kelas: 'KLS-9B', Nama_Kelas: 'IX-B', Tingkat: '9', ID_Wali_Kelas: 'USR-010', Jumlah_Siswa_Aktif: 6, Status: 'Aktif' }
    ];

    const users = [
      { ID_User: 'USR-001', Nama: 'Budi Santoso, S.Kom', Username: 'admin', Role: 'Admin Sekolah', ID_Kelas_Binaan: '', Status_Aktif: 'Aktif', Last_Login: new Date().toISOString() },
      { ID_User: 'USR-002', Nama: 'Rizky Pratama', Username: 'petugas', Role: 'Petugas MBG', ID_Kelas_Binaan: '', Status_Aktif: 'Aktif', Last_Login: new Date().toISOString() },
      { ID_User: 'USR-003', Nama: 'Sari Dewi, S.Pd', Username: 'walikelas', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-7A', Status_Aktif: 'Aktif', Last_Login: new Date().toISOString() },
      { ID_User: 'USR-004', Nama: 'Drs. Hendra Wijaya, M.Pd', Username: 'kepsek', Role: 'Kepala Sekolah', ID_Kelas_Binaan: '', Status_Aktif: 'Aktif', Last_Login: new Date().toISOString() },
      { ID_User: 'USR-005', Nama: 'Dina Marlina, S.Pd', Username: 'operator', Role: 'Operator MBG', ID_Kelas_Binaan: '', Status_Aktif: 'Aktif', Last_Login: new Date().toISOString() },
      { ID_User: 'USR-006', Nama: 'Ahmad Fauzi, S.Pd', Username: 'wali7b', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-7B', Status_Aktif: 'Aktif', Last_Login: '' },
      { ID_User: 'USR-007', Nama: 'Ratna Kumala, S.Pd', Username: 'wali8a', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-8A', Status_Aktif: 'Aktif', Last_Login: '' },
      { ID_User: 'USR-008', Nama: 'Agus Setiawan, S.Pd', Username: 'wali8b', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-8B', Status_Aktif: 'Aktif', Last_Login: '' },
      { ID_User: 'USR-009', Nama: 'Lestari Putri, S.Pd', Username: 'wali9a', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-9A', Status_Aktif: 'Aktif', Last_Login: '' },
      { ID_User: 'USR-010', Nama: 'Fajar Nugroho, S.Pd', Username: 'wali9b', Role: 'Wali Kelas', ID_Kelas_Binaan: 'KLS-9B', Status_Aktif: 'Aktif', Last_Login: '' }
    ];

    const namaSiswaPool = [
      ['Aditya Pratama', 'L', ''], ['Aisyah Zahra', 'P', 'Alergi Kacang & Udang'], ['Bagas Permana', 'L', ''],
      ['Citra Lestari', 'P', ''], ['Dimas Saputra', 'L', ''], ['Eka Rahmawati', 'P', ''],
      ['Farhan Maulana', 'L', ''], ['Gita Nuraini', 'P', 'Pantangan Susu Sapi'],
      ['Hafiz Ramadhan', 'L', ''], ['Intan Permata', 'P', ''], ['Joko Susilo', 'L', ''],
      ['Kayla Azzahra', 'P', ''], ['Lutfi Hakim', 'L', ''], ['Maya Sari', 'P', ''],
      ['Naufal Akbar', 'L', ''], ['Olivia Putri', 'P', 'Alergi Telur'], ['Putra Wijaya', 'L', ''],
      ['Qonita Salma', 'P', ''], ['Rafi Alfarizi', 'L', ''], ['Salsaabila', 'P', ''],
      ['Taufik Hidayat', 'L', ''], ['Umi Kulsum', 'P', ''], ['Vino Bastian', 'L', ''],
      ['Wulan Dari', 'P', ''], ['Yusuf Ibrahim', 'L', ''], ['Zahra Aulia', 'P', ''],
      ['Arif Budiman', 'L', ''], ['Bella Safitri', 'P', ''], ['Cahya Nugraha', 'L', ''],
      ['Dewi Anggraini', 'P', ''], ['Erlangga Putra', 'L', ''], ['Fitri Handayani', 'P', ''],
      ['Galih Prakoso', 'L', ''], ['Hana Oktaviani', 'P', ''], ['Ilham Kurniawan', 'L', ''],
      ['Jasmine Putri', 'P', ''], ['Kevin Pratama', 'L', ''], ['Nadia Safira', 'P', '']
    ];

    const siswa = [];
    let idx = 0;
    kelas.forEach(k => {
      for (let i = 0; i < k.Jumlah_Siswa_Aktif; i++) {
        const p = namaSiswaPool[idx] || ['Siswa ' + (idx + 1), 'L', ''];
        idx++;
        const isMenolakSample = idx === 8 || idx === 16; // Gita Nuraini (VII-A) & Olivia Putri (VIII-A)
        const isSudahTtdSample = idx <= 4;
        siswa.push({
          ID_Siswa: 'SIS-' + String(idx).padStart(4, '0'),
          NISN: '0124589' + String(100 + idx),
          Nama_Siswa: p[0],
          Jenis_Kelamin: p[1],
          ID_Kelas: k.ID_Kelas,
          Status_Penerima: 'Aktif',
          Catatan_Khusus: p[2],
          Status_Kesediaan: isMenolakSample ? 'Menolak' : 'Menerima',
          Alasan_Penolakan: isMenolakSample ? (p[2] ? p[2] + ' — membawa bekal khusus dari rumah' : 'Membawa bekal sendiri dari rumah') : '',
          Nama_Ortu: 'Bpk/Ibu Wali ' + p[0].split(' ')[0],
          No_HP_Ortu: '0812' + String(34560000 + idx),
          Status_Surat_Pernyataan: isSudahTtdSample ? 'Sudah Ditandatangani' : (isMenolakSample ? 'Belum Ada' : 'Sudah Dicetak'),
          Foto_Surat_URL: ''
        });
      }
    });

    const penerimaan = [
      {
        ID_Penerimaan: 'TRM-' + tgl.replace(/-/g, '') + '-01',
        Tanggal: tgl,
        Jam_Terima: '08:30',
        Penyedia_SPPG: 'SPPG Mitra Sehat Nusantara',
        Menu_Makanan: 'Nasi Putih, Ayam Panggang Madu, Tumis Buncis Wortel, Pisang Ambon, Susu UHT',
        Porsi_Diterima: 40,
        Kondisi_Makanan: 'Sebagian Rusak',
        Porsi_Rusak_Awal: 2,
        Foto_Bukti_URL: '',
        ID_Petugas: 'USR-002',
        Catatan: '2 kotak kemasan penyok saat diturunkan, 38 porsi layak salur.'
      }
    ];

    const distribusi = [
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-7A', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-7A', Porsi_Disalurkan: 8, Total_Menerima: 7, Total_Tidak_Menerima: 1, Porsi_Sisa: 1, Tindak_Lanjut_Sisa: 'Dikembalikan ke Petugas MBG', Status_Verifikasi: 'Terverifikasi', ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-003', Waktu_Verifikasi: '09:45', Foto_Bukti_URL: '' },
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-7B', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-7B', Porsi_Disalurkan: 6, Total_Menerima: 6, Total_Tidak_Menerima: 0, Porsi_Sisa: 0, Tindak_Lanjut_Sisa: 'Tidak ada porsi sisa', Status_Verifikasi: 'Terverifikasi', ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-006', Waktu_Verifikasi: '09:50', Foto_Bukti_URL: '' },
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-8A', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-8A', Porsi_Disalurkan: 6, Total_Menerima: 5, Total_Tidak_Menerima: 1, Porsi_Sisa: 1, Tindak_Lanjut_Sisa: 'Dialihkan ke petugas piket', Status_Verifikasi: 'Terverifikasi', ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-007', Waktu_Verifikasi: '09:58', Foto_Bukti_URL: '' },
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-8B', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-8B', Porsi_Disalurkan: 6, Total_Menerima: 4, Total_Tidak_Menerima: 2, Porsi_Sisa: 1, Tindak_Lanjut_Sisa: 'Sedang dikonfirmasi Wali', Status_Verifikasi: 'Selisih', ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-008', Waktu_Verifikasi: '10:12', Foto_Bukti_URL: '' },
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-9A', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-9A', Porsi_Disalurkan: 6, Total_Menerima: 6, Total_Tidak_Menerima: 0, Porsi_Sisa: 0, Tindak_Lanjut_Sisa: 'Tidak ada porsi sisa', Status_Verifikasi: 'Terverifikasi', ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-009', Waktu_Verifikasi: '10:05', Foto_Bukti_URL: '' },
      { ID_Distribusi: 'DST-' + tgl.replace(/-/g, '') + '-KLS-9B', Tanggal: tgl, ID_Penerimaan: penerimaan[0].ID_Penerimaan, ID_Kelas: 'KLS-9B', Porsi_Disalurkan: 6, Total_Menerima: 0, Total_Tidak_Menerima: 0, Porsi_Sisa: 0, Tindak_Lanjut_Sisa: '', Status_Verifikasi: 'Menunggu Verifikasi', ID_Petugas: 'USR-002', ID_Wali_Kelas: '', Waktu_Verifikasi: '', Foto_Bukti_URL: '' }
    ];

    // Seed 5 hari sebelumnya agar Grafik Tren 7 Hari terlihat kaya & nyata
    const base = new Date(tgl + 'T00:00:00');
    for (let off = 1; off <= 5; off++) {
      const d = new Date(base.getTime() - off * 86400000);
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      penerimaan.push({
        ID_Penerimaan: 'TRM-' + ds.replace(/-/g, '') + '-01',
        Tanggal: ds, Jam_Terima: '08:25', Penyedia_SPPG: 'SPPG Mitra Sehat Nusantara',
        Menu_Makanan: 'Paket MBG Harian Bergizi', Porsi_Diterima: 38, Kondisi_Makanan: 'Baik', Porsi_Rusak_Awal: 0,
        Foto_Bukti_URL: '', ID_Petugas: 'USR-002', Catatan: ''
      });
      distribusi.push({
        ID_Distribusi: 'DST-' + ds.replace(/-/g, '') + '-ALL', Tanggal: ds, ID_Penerimaan: 'TRM-' + ds.replace(/-/g, '') + '-01',
        ID_Kelas: 'KLS-7A', Porsi_Disalurkan: 38, Total_Menerima: 35 + (off % 3), Total_Tidak_Menerima: 3 - (off % 3),
        Porsi_Sisa: 3 - (off % 3), Tindak_Lanjut_Sisa: 'Sesuai SOP', Status_Verifikasi: 'Terverifikasi',
        ID_Petugas: 'USR-002', ID_Wali_Kelas: 'USR-003', Waktu_Verifikasi: '10:00', Foto_Bukti_URL: ''
      });
    }

    const logSiswa = [];
    siswa.forEach(s => {
      let st = 'Menerima';
      if (s.ID_Siswa === 'SIS-0003') st = 'Sakit';
      if (s.ID_Siswa === 'SIS-0016') st = 'Alergi/Menolak';
      if (s.ID_Siswa === 'SIS-0021') st = 'Izin';
      if (s.ID_Siswa === 'SIS-0022') st = 'Alpa';
      if (s.ID_Kelas !== 'KLS-9B') {
        logSiswa.push({
          ID_Log: 'LOG-' + tgl.replace(/-/g, '') + '-' + s.ID_Siswa,
          Tanggal: tgl, ID_Kelas: s.ID_Kelas, ID_Siswa: s.ID_Siswa,
          Status_Terima: st, Keterangan: st === 'Sakit' ? 'Surat izin orang tua' : '',
          Dicatat_Oleh: 'USR-003', Updated_At: new Date().toISOString()
        });
      }
    });

    const deTemplates = [
      {
        id: 'TPL-BAST01', kode: 'BAST-MBG', nama: 'Berita Acara Serah Terima (BAST) Harian MBG',
        modul: 'SIM-MBG', engine: 'docs', fileId: 'BUILTIN_BAST', versi: 1, aktif: 'true',
        keluaran: 'pdf', qrPerPenandatangan: 'false', diperbarui: new Date().toISOString(),
        bidangObj: [
          { kunci: 'TANGGAL_DISTRIBUSI', label: 'Tanggal Distribusi', tipe: 'date', wajib: true },
          { kunci: 'PENYEDIA_SPPG', label: 'Penyedia / SPPG', tipe: 'text', wajib: true },
          { kunci: 'MENU_HARI_INI', label: 'Menu Makanan', tipe: 'text', wajib: true },
          { kunci: 'PORSI_DITERIMA', label: 'Porsi Diterima', tipe: 'number', wajib: true },
          { kunci: 'SISWA_MENERIMA', label: 'Siswa Menerima', tipe: 'number', wajib: true },
          { kunci: 'PORSI_SISA', label: 'Porsi Sisa', tipe: 'number', wajib: true },
          { kunci: 'CATATAN_BAST', label: 'Catatan Berita Acara', tipe: 'textarea', wajib: false }
        ],
        slotTtdObj: [
          { slot: 1, label: 'Penanda Tangan 1 (Kepala Sekolah)', fields: ['NAMA_PEJABAT_1', 'JABATAN_1', 'NIP_1', 'TTD_1'] },
          { slot: 2, label: 'Penanda Tangan 2 (Koordinator MBG)', fields: ['NAMA_PEJABAT_2', 'JABATAN_2', 'NIP_2', 'TTD_2'] }
        ]
      }
    ];

    const dePejabat = [
      { id: 'PJB-001', nama: 'Drs. Hendra Wijaya', gelar: 'M.Pd', nip: '197205141998021001', jabatan: 'Kepala Sekolah', email: 'kepsek@smpn1harapan.sch.id', pinAda: true, demoPin: '123456', aktif: true },
      { id: 'PJB-002', nama: 'Dina Marlina', gelar: 'S.Pd', nip: '198908122015031004', jabatan: 'Koordinator / Operator MBG', email: 'mbg@smpn1harapan.sch.id', pinAda: true, demoPin: '123456', aktif: true }
    ];

    const deDokumen = [
      {
        id: 'DOK-' + tgl.replace(/-/g, '') + '-DEMO1',
        templateId: 'TPL-BAST01', versi: 1,
        nomor: '001/BAST-MBG/XII/2026',
        status: 'TERBIT',
        dataIsianObj: {
          TANGGAL_DISTRIBUSI: tgl,
          PENYEDIA_SPPG: 'SPPG Mitra Sehat Nusantara',
          MENU_HARI_INI: 'Nasi Putih, Ayam Panggang Madu, Tumis Buncis, Pisang',
          PORSI_DITERIMA: 40, SISWA_MENERIMA: 28, PORSI_SISA: 3,
          CATATAN_BAST: 'Distribusi berjalan tertib dan lancar.'
        },
        penandatanganObj: [
          { slot: 1, pejabatId: 'PJB-001', nama: 'Drs. Hendra Wijaya, M.Pd', jabatan: 'Kepala Sekolah', nip: '197205141998021001' },
          { slot: 2, pejabatId: 'PJB-002', nama: 'Dina Marlina, S.Pd', jabatan: 'Koordinator / Operator MBG', nip: '198908122015031004' }
        ],
        kodeVerifikasi: 'MBG2026VERIFY98765AB',
        hashPdf: 'a7f9c3e2b1d45890f123456789abcdef0123456789abcdef0123456789abc123',
        berkasObj: { mode: 'HTML_PRINT', sig: 'DEMO_HMAC_VALID_98765AB' },
        dibuat: new Date().toISOString(),
        terbit: new Date().toISOString(),
        oleh: 'USR-005'
      }
    ];

    return {
      pengaturan: {
        NAMA_SEKOLAH: 'SMPN 1 Harapan',
        NPSN: '20260001',
        ALAMAT_SEKOLAH: 'Jl. Pendidikan No. 10, Kec. Harapan, Kota Nusantara',
        NAMA_KEPALA_SEKOLAH: 'Drs. Hendra Wijaya, M.Pd',
        NIP_KEPALA_SEKOLAH: '197205141998021001',
        NAMA_KOORDINATOR_MBG: 'Dina Marlina, S.Pd',
        NIP_KOORDINATOR_MBG: '198908122015031004',
        TAHUN_AJARAN: '2026/2027',
        BATAS_JAM_VERIFIKASI: '10:30',
        LOGO_URL: ''
      },
      rahasia: {
        GOOGLE_CLIENT_ID: { ada: false, tersamar: '' },
        DOC_VERIFY_BASE_URL: { ada: true, tersamar: 'http••••••/mbg' },
        DOC_CENTRAL_WEBHOOK: { ada: false, tersamar: '' },
        NOTIF_EMAIL_ADMIN: { ada: true, tersamar: 'admi••••••.id' }
      },
      users, kelas, siswa, penerimaan, distribusi, logSiswa,
      deTemplates, dePejabat, deDokumen,
      dePersetujuan: [],
      audit: [
        { Timestamp: new Date().toISOString(), ID_User: 'USR-002', Nama_User: 'Rizky Pratama', Role: 'Petugas MBG', Aksi: 'SIMPAN_PENERIMAAN', Entitas: 'Penerimaan_Harian', Ringkasan_Perubahan: 'Penerimaan 40 porsi (2 rusak awal)' },
        { Timestamp: new Date().toISOString(), ID_User: 'USR-003', Nama_User: 'Sari Dewi, S.Pd', Role: 'Wali Kelas', Aksi: 'VERIFIKASI_KELAS', Entitas: 'Distribusi_Kelas', Ringkasan_Perubahan: 'KLS-7A: 7 menerima, 1 sisa (Terverifikasi)' }
      ]
    };
  }

  function loadDemoDb() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_DEMO) || 'null');
      if (saved && saved.kelas && saved.siswa) return saved;
    } catch {}
    const fresh = createSeedDemoDb();
    localStorage.setItem(STORAGE_DEMO, JSON.stringify(fresh));
    return fresh;
  }

  function saveDemoDb(db) {
    localStorage.setItem(STORAGE_DEMO, JSON.stringify(db));
  }

  function demoComputeDashboard(db, tgl) {
    const siswaAktif = db.siswa.filter(s => s.Status_Penerima === 'Aktif' && String(s.Status_Kesediaan || 'Menerima') !== 'Menolak');
    const trmHariIni = db.penerimaan.filter(p => p.Tanggal === tgl);
    const dstHariIni = db.distribusi.filter(d => d.Tanggal === tgl);
    const logHariIni = db.logSiswa.filter(l => l.Tanggal === tgl);

    const porsiDiterima = trmHariIni.reduce((s, r) => s + (Number(r.Porsi_Diterima) || 0), 0);
    const porsiRusakAwal = trmHariIni.reduce((s, r) => s + (Number(r.Porsi_Rusak_Awal) || 0), 0);
    const porsiSiapSalur = Math.max(0, porsiDiterima - porsiRusakAwal);
    const porsiDisalurkan = dstHariIni.reduce((s, r) => s + (Number(r.Porsi_Disalurkan) || 0), 0);
    const siswaMenerima = dstHariIni.reduce((s, r) => s + (Number(r.Total_Menerima) || 0), 0);
    const tidakMenerima = dstHariIni.reduce((s, r) => s + (Number(r.Total_Tidak_Menerima) || 0), 0);
    const porsiSisa = dstHariIni.reduce((s, r) => s + (Number(r.Porsi_Sisa) || 0), 0);
    const selisihSekolah = porsiSiapSalur - porsiDisalurkan;

    const uMap = {};
    db.users.forEach(u => { uMap[u.ID_User] = u.Nama; });
    const dMap = {};
    dstHariIni.forEach(d => { dMap[d.ID_Kelas] = d; });

    let jmlTerverifikasi = 0, jmlMenunggu = 0, jmlSelisih = 0, jmlBelum = 0, totalSelisihKelas = 0;
    const statusKelas = db.kelas.filter(k => k.Status !== 'Arsip').map(k => {
      const d = dMap[k.ID_Kelas];
      const siswaKls = siswaAktif.filter(s => s.ID_Kelas === k.ID_Kelas).length;
      if (!d) {
        jmlBelum++;
        return {
          ID_Kelas: k.ID_Kelas, Nama_Kelas: k.Nama_Kelas, Nama_Wali_Kelas: uMap[k.ID_Wali_Kelas] || '-',
          Jumlah_Siswa_Aktif: siswaKls, Porsi_Disalurkan: 0, Total_Menerima: 0, Total_Tidak_Menerima: 0,
          Porsi_Sisa: 0, Selisih: 0, Status_Verifikasi: 'Belum Disalurkan', Waktu_Verifikasi: '', Tindak_Lanjut_Sisa: ''
        };
      }
      const dis = Number(d.Porsi_Disalurkan) || 0;
      const men = Number(d.Total_Menerima) || 0;
      const sis = Number(d.Porsi_Sisa) || 0;
      const sel = d.Status_Verifikasi === 'Menunggu Verifikasi' ? 0 : (dis - (men + sis));
      let st = d.Status_Verifikasi;
      if (st !== 'Menunggu Verifikasi' && sel !== 0) st = 'Selisih';
      if (st === 'Terverifikasi') jmlTerverifikasi++;
      else if (st === 'Selisih') { jmlSelisih++; totalSelisihKelas += Math.abs(sel); }
      else jmlMenunggu++;
      return {
        ID_Kelas: k.ID_Kelas, Nama_Kelas: k.Nama_Kelas, Nama_Wali_Kelas: uMap[k.ID_Wali_Kelas] || '-',
        Jumlah_Siswa_Aktif: siswaKls, Porsi_Disalurkan: dis, Total_Menerima: men,
        Total_Tidak_Menerima: Number(d.Total_Tidak_Menerima) || 0, Porsi_Sisa: sis,
        Selisih: sel, Status_Verifikasi: st, Waktu_Verifikasi: d.Waktu_Verifikasi || '', Tindak_Lanjut_Sisa: d.Tindak_Lanjut_Sisa || ''
      };
    });

    const hariNama = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    const base = new Date(tgl + 'T00:00:00');
    const trendLabels = [], trendDiterima = [], trendMenerima = [], trendSisa = [];
    for (let off = 6; off >= 0; off--) {
      const dt = new Date(base.getTime() - off * 86400000);
      const ds = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      trendLabels.push(`${hariNama[dt.getDay()]} ${ds.slice(8, 10)}`);
      trendDiterima.push(db.penerimaan.filter(p => p.Tanggal === ds).reduce((s, r) => s + (Number(r.Porsi_Diterima) || 0), 0));
      const dd = db.distribusi.filter(x => x.Tanggal === ds);
      trendMenerima.push(dd.reduce((s, r) => s + (Number(r.Total_Menerima) || 0), 0));
      trendSisa.push(dd.reduce((s, r) => s + (Number(r.Porsi_Sisa) || 0), 0));
    }

    const alasan = { Sakit: 0, Izin: 0, Alpa: 0, 'Alergi/Menolak': 0 };
    logHariIni.forEach(l => { if (alasan[l.Status_Terima] !== undefined) alasan[l.Status_Terima]++; });

    const alerts = [];
    if (selisihSekolah !== 0 && porsiDiterima > 0) {
      alerts.push({ level: 'error', title: `Selisih Distribusi Sekolah (${selisihSekolah} porsi)`, desc: `Porsi siap salur (${porsiSiapSalur}) berbeda dengan total disalurkan (${porsiDisalurkan}).` });
    }
    if (jmlSelisih > 0) {
      const names = statusKelas.filter(k => k.Status_Verifikasi === 'Selisih').map(k => `${k.Nama_Kelas} (selisih ${k.Selisih})`).join(', ');
      alerts.push({ level: 'error', title: `${jmlSelisih} Kelas Terdeteksi Selisih Porsi`, desc: `Tinjau rekonsiliasi pada kelas: ${names}.` });
    }
    if (jmlMenunggu > 0) {
      const names = statusKelas.filter(k => k.Status_Verifikasi === 'Menunggu Verifikasi').map(k => k.Nama_Kelas).join(', ');
      alerts.push({ level: 'warning', title: `${jmlMenunggu} Kelas Menunggu Verifikasi Wali Kelas`, desc: `Kelas belum diverifikasi: ${names} (batas ${db.pengaturan.BATAS_JAM_VERIFIKASI || '10:30'} WIB).` });
    }

    return {
      kpi: {
        targetSiswa: siswaAktif.length, porsiDiterima, porsiRusakAwal, porsiSiapSalur, porsiDisalurkan,
        persenTersalur: porsiSiapSalur ? Math.round((porsiDisalurkan / porsiSiapSalur) * 1000) / 10 : 0,
        siswaMenerima, tidakMenerima, porsiSisa, selisihSekolah, totalSelisihKelas,
        totalKelas: statusKelas.length, jmlTerverifikasi, jmlMenunggu, jmlSelisih, jmlBelum
      },
      alerts, statusKelas,
      charts: {
        trend: { labels: trendLabels, diterima: trendDiterima, menerima: trendMenerima, sisa: trendSisa },
        perKelas: { labels: statusKelas.map(k => k.Nama_Kelas), pct: statusKelas.map(k => Math.round((k.Total_Menerima / (k.Porsi_Disalurkan || k.Jumlah_Siswa_Aktif || 1)) * 100)) },
        alasan: { labels: ['Sakit', 'Izin', 'Alpa', 'Alergi/Menolak'], data: [alasan.Sakit, alasan.Izin, alasan.Alpa, alasan['Alergi/Menolak']] }
      }
    };
  }

  async function demoDispatch(action, data = {}) {
    const db = loadDemoDb();
    const user = getSavedUser() || db.users[0];
    const tgl = data.tanggal || data.Tanggal || todayStr();

    const addAudit = (aksi, entitas, ringkasan) => {
      db.audit.unshift({ Timestamp: new Date().toISOString(), ID_User: user.ID_User, Nama_User: user.Nama, Role: user.Role, Aksi: aksi, Entitas: entitas, Ringkasan_Perubahan: ringkasan });
    };

    switch (action) {
      case 'auth.config':
        return { success: true, data: db.pengaturan, ms: 2 };

      case 'auth.login': {
        const u = String(data.username || '').toLowerCase().trim();
        const found = db.users.find(x => x.Username.toLowerCase() === u && x.Status_Aktif === 'Aktif');
        if (!found) return { success: false, message: 'User demo tidak ditemukan. Gunakan: admin, petugas, walikelas, kepsek, atau operator.' };
        return { success: true, data: { token: 'DEMO_TOKEN_' + found.ID_User, user: found }, message: 'Selamat datang (Mode Demo), ' + found.Nama + '!', ms: 3 };
      }

      case 'auth.logout':
        return { success: true, message: 'Keluar berhasil.', ms: 1 };

      case 'auth.changePassword':
        return { success: true, data: { token: getToken() }, message: 'Kata sandi berhasil diperbarui (Demo).', ms: 2 };

      case 'getVersions':
        return { success: true, data: { global: '1', master: '1', day: '1', doc: '1', tanggal: tgl }, ms: 1 };

      case 'boot': {
        const uMap = {};
        db.users.forEach(u => { uMap[u.ID_User] = u.Nama; });
        const masterKelas = db.kelas.filter(k => k.Status !== 'Arsip').map(k => ({
          ...k,
          Nama_Wali_Kelas: uMap[k.ID_Wali_Kelas] || '-',
          Jumlah_Siswa_Aktif: db.siswa.filter(s => s.ID_Kelas === k.ID_Kelas && s.Status_Penerima === 'Aktif' && String(s.Status_Kesediaan || 'Menerima') !== 'Menolak').length
        }));
        const masterSiswa = (user.Role === 'Wali Kelas' && user.ID_Kelas_Binaan)
          ? db.siswa.filter(s => s.ID_Kelas === user.ID_Kelas_Binaan)
          : db.siswa;
        return {
          success: true, cached: true, ms: 3,
          data: {
            tanggal: tgl, versions: { global: '1', master: '1', day: '1', doc: '1' },
            pengaturan: db.pengaturan, masterKelas, masterSiswa,
            penerimaanHariIni: db.penerimaan.filter(p => p.Tanggal === tgl),
            distribusiHariIni: db.distribusi.filter(d => d.Tanggal === tgl),
            logSiswaHariIni: db.logSiswa.filter(l => l.Tanggal === tgl),
            dashboard: demoComputeDashboard(db, tgl)
          }
        };
      }

      case 'mbg.penerimaan.save': {
        const id = data.ID_Penerimaan || ('TRM-' + tgl.replace(/-/g, '') + '-' + String(db.penerimaan.filter(p => p.Tanggal === tgl).length + 1).padStart(2, '0'));
        const rec = {
          ID_Penerimaan: id, Tanggal: tgl, Jam_Terima: data.Jam_Terima || nowTimeStr(),
          Penyedia_SPPG: data.Penyedia_SPPG || '', Menu_Makanan: data.Menu_Makanan || '',
          Porsi_Diterima: Number(data.Porsi_Diterima) || 0, Kondisi_Makanan: data.Kondisi_Makanan || 'Baik',
          Porsi_Rusak_Awal: Number(data.Porsi_Rusak_Awal) || 0, Foto_Bukti_URL: data.Foto_Base64 || data.Foto_Bukti_URL || '',
          ID_Petugas: user.ID_User, Catatan: data.Catatan || ''
        };
        const idx = db.penerimaan.findIndex(x => x.ID_Penerimaan === id);
        if (idx > -1) db.penerimaan[idx] = rec; else db.penerimaan.push(rec);
        addAudit('SIMPAN_PENERIMAAN', 'Penerimaan_Harian', `${id} (${rec.Porsi_Diterima} porsi)`);
        saveDemoDb(db);
        return { success: true, data: rec, message: `Penerimaan harian ${id} berhasil disimpan!`, ms: 4 };
      }

      case 'mbg.distribusi.saveBatch': {
        (data.items || []).forEach(it => {
          const idDist = 'DST-' + tgl.replace(/-/g, '') + '-' + it.ID_Kelas;
          const idx = db.distribusi.findIndex(d => d.Tanggal === tgl && d.ID_Kelas === it.ID_Kelas);
          const prev = idx > -1 ? db.distribusi[idx] : null;
          const dis = Math.max(0, Number(it.Porsi_Disalurkan) || 0);
          let st = prev ? prev.Status_Verifikasi : 'Menunggu Verifikasi';
          if (prev && st !== 'Menunggu Verifikasi') {
            st = (dis - ((Number(prev.Total_Menerima) || 0) + (Number(prev.Porsi_Sisa) || 0))) === 0 ? 'Terverifikasi' : 'Selisih';
          }
          const rec = {
            ID_Distribusi: idDist, Tanggal: tgl, ID_Penerimaan: data.ID_Penerimaan || '', ID_Kelas: it.ID_Kelas,
            Porsi_Disalurkan: dis, Total_Menerima: prev ? prev.Total_Menerima : 0, Total_Tidak_Menerima: prev ? prev.Total_Tidak_Menerima : 0,
            Porsi_Sisa: prev ? prev.Porsi_Sisa : 0, Tindak_Lanjut_Sisa: prev ? prev.Tindak_Lanjut_Sisa : '',
            Status_Verifikasi: st, ID_Petugas: user.ID_User, ID_Wali_Kelas: prev ? prev.ID_Wali_Kelas : '',
            Waktu_Verifikasi: prev ? prev.Waktu_Verifikasi : '', Foto_Bukti_URL: ''
          };
          if (idx > -1) db.distribusi[idx] = rec; else db.distribusi.push(rec);
        });
        addAudit('DISTRIBUSI_BATCH', 'Distribusi_Kelas', `Salur porsi ${(data.items || []).length} kelas pada ${tgl}`);
        saveDemoDb(db);
        return { success: true, message: 'Penyaluran porsi ke seluruh kelas berhasil disimpan!', ms: 4 };
      }

      case 'mbg.checklist.save': {
        const idKelas = data.ID_Kelas;
        let totM = 0, totT = 0;
        (data.entries || []).forEach(e => {
          if (e.Status_Terima === 'Menerima') totM++; else totT++;
          const idLog = 'LOG-' + tgl.replace(/-/g, '') + '-' + e.ID_Siswa;
          const idx = db.logSiswa.findIndex(l => l.ID_Log === idLog);
          const rec = { ID_Log: idLog, Tanggal: tgl, ID_Kelas: idKelas, ID_Siswa: e.ID_Siswa, Status_Terima: e.Status_Terima, Keterangan: e.Keterangan || '', Dicatat_Oleh: user.ID_User, Updated_At: new Date().toISOString() };
          if (idx > -1) db.logSiswa[idx] = rec; else db.logSiswa.push(rec);
        });
        const sisa = Math.max(0, Number(data.Porsi_Sisa) || 0);
        const dIdx = db.distribusi.findIndex(d => d.Tanggal === tgl && d.ID_Kelas === idKelas);
        const prev = dIdx > -1 ? db.distribusi[dIdx] : null;
        const disalur = prev ? Number(prev.Porsi_Disalurkan) : (totM + sisa);
        const selisih = disalur - (totM + sisa);
        const statusVerif = selisih === 0 ? 'Terverifikasi' : 'Selisih';
        const distRec = {
          ID_Distribusi: prev ? prev.ID_Distribusi : ('DST-' + tgl.replace(/-/g, '') + '-' + idKelas),
          Tanggal: tgl, ID_Penerimaan: prev ? prev.ID_Penerimaan : '', ID_Kelas: idKelas,
          Porsi_Disalurkan: disalur, Total_Menerima: totM, Total_Tidak_Menerima: totT,
          Porsi_Sisa: sisa, Tindak_Lanjut_Sisa: data.Tindak_Lanjut_Sisa || '',
          Status_Verifikasi: statusVerif, ID_Petugas: prev ? prev.ID_Petugas : user.ID_User,
          ID_Wali_Kelas: user.ID_User, Waktu_Verifikasi: nowTimeStr(), Foto_Bukti_URL: ''
        };
        if (dIdx > -1) db.distribusi[dIdx] = distRec; else db.distribusi.push(distRec);
        addAudit('VERIFIKASI_KELAS', 'Distribusi_Kelas', `${idKelas} (${totM} menerima, sisa ${sisa}, ${statusVerif})`);
        saveDemoDb(db);
        return {
          success: true, data: { distribusi: distRec, selisih },
          message: selisih === 0 ? `Checklist kelas ${idKelas} berhasil diverifikasi!` : `Tersimpan dengan SELISIH ${selisih} porsi.`, ms: 4
        };
      }

      case 'mbg.laporan.get': {
        const mode = data.mode || 'harian';
        let tglMulai = data.tglMulai || tgl;
        let tglAkhir = data.tglAkhir || tgl;
        const ref = new Date(tgl + 'T00:00:00');
        if (mode === 'mingguan') {
          const st = new Date(ref.getTime() - 6 * 86400000);
          tglMulai = `${st.getFullYear()}-${String(st.getMonth() + 1).padStart(2, '0')}-${String(st.getDate()).padStart(2, '0')}`;
          tglAkhir = tgl;
        } else if (mode === 'bulanan') {
          tglMulai = tgl.slice(0, 7) + '-01';
          tglAkhir = tgl.slice(0, 7) + '-31';
        }
        const kMap = {}; db.kelas.forEach(k => { kMap[k.ID_Kelas] = k.Nama_Kelas; });
        const sMap = {}; db.siswa.forEach(s => { sMap[s.ID_Siswa] = s; });

        const penerimaan = db.penerimaan.filter(p => p.Tanggal >= tglMulai && p.Tanggal <= tglAkhir);
        let distribusi = db.distribusi.filter(d => d.Tanggal >= tglMulai && d.Tanggal <= tglAkhir);
        if (data.idKelas) distribusi = distribusi.filter(d => d.ID_Kelas === data.idKelas);
        const distRows = distribusi.map(d => {
          const sel = d.Status_Verifikasi === 'Menunggu Verifikasi' ? 0 : (Number(d.Porsi_Disalurkan) - (Number(d.Total_Menerima) + Number(d.Porsi_Sisa)));
          return { ...d, Nama_Kelas: kMap[d.ID_Kelas] || d.ID_Kelas, Selisih: sel };
        }).filter(d => {
          if (!data.status) return true;
          if (data.status === 'Sesuai') return d.Status_Verifikasi === 'Terverifikasi' && d.Selisih === 0;
          if (data.status === 'Selisih') return d.Selisih !== 0 || d.Status_Verifikasi === 'Selisih';
          return d.Status_Verifikasi === data.status;
        });

        const q = String(data.search || '').toLowerCase().trim();
        let logs = db.logSiswa.filter(l => l.Tanggal >= tglMulai && l.Tanggal <= tglAkhir && (!data.idKelas || l.ID_Kelas === data.idKelas));
        const logSiswa = logs.map(l => {
          const s = sMap[l.ID_Siswa] || {};
          return { Tanggal: l.Tanggal, ID_Kelas: l.ID_Kelas, Nama_Kelas: kMap[l.ID_Kelas] || l.ID_Kelas, ID_Siswa: l.ID_Siswa, NISN: s.NISN || '-', Nama_Siswa: s.Nama_Siswa || l.ID_Siswa, Status_Terima: l.Status_Terima, Keterangan: l.Keterangan || '' };
        }).filter(r => !q || r.Nama_Siswa.toLowerCase().includes(q) || r.NISN.toLowerCase().includes(q));

        const totDiterima = penerimaan.reduce((s, r) => s + Number(r.Porsi_Diterima || 0), 0);
        const totRusak = penerimaan.reduce((s, r) => s + Number(r.Porsi_Rusak_Awal || 0), 0);
        const totDisalur = distRows.reduce((s, r) => s + Number(r.Porsi_Disalurkan || 0), 0);
        const totMenerima = distRows.reduce((s, r) => s + Number(r.Total_Menerima || 0), 0);
        const totTidak = distRows.reduce((s, r) => s + Number(r.Total_Tidak_Menerima || 0), 0);
        const totSisa = distRows.reduce((s, r) => s + Number(r.Porsi_Sisa || 0), 0);
        const totSelKls = distRows.reduce((s, r) => s + Math.abs(r.Selisih), 0);

        return {
          success: true, ms: 3,
          data: {
            periode: { mode, tglMulai, tglAkhir },
            ringkasan: {
              porsiDiterima: totDiterima, porsiRusakAwal: totRusak, porsiSiapSalur: Math.max(0, totDiterima - totRusak),
              porsiDisalurkan: totDisalur, siswaMenerima: totMenerima, tidakMenerima: totTidak, porsiSisa: totSisa,
              selisihSekolah: Math.max(0, totDiterima - totRusak) - totDisalur, totalSelisihKelas: totSelKls
            },
            penerimaan, distribusi: distRows, logSiswa
          }
        };
      }

      case 'mbg.master.kelas.save': {
        const id = data.ID_Kelas || ('KLS-' + String(data.Nama_Kelas).replace(/[^A-Za-z0-9]/g, '').toUpperCase());
        const rec = { ID_Kelas: id, Nama_Kelas: data.Nama_Kelas, Tingkat: data.Tingkat || '7', ID_Wali_Kelas: data.ID_Wali_Kelas || '', Jumlah_Siswa_Aktif: 0, Status: 'Aktif' };
        const i = db.kelas.findIndex(k => k.ID_Kelas === id);
        if (i > -1) db.kelas[i] = { ...db.kelas[i], ...rec }; else db.kelas.push(rec);
        addAudit('SIMPAN_KELAS', 'Master_Kelas', id);
        saveDemoDb(db);
        return { success: true, data: rec, message: 'Data kelas tersimpan.', ms: 3 };
      }

      case 'mbg.master.siswa.save': {
        const isWali = user.Role === 'Wali Kelas' && user.ID_Kelas_Binaan;
        const i = data.ID_Siswa ? db.siswa.findIndex(s => s.ID_Siswa === data.ID_Siswa) : -1;
        const prev = i > -1 ? db.siswa[i] : null;
        if (isWali && prev && prev.ID_Kelas !== user.ID_Kelas_Binaan) {
          return { success: false, message: 'Wali Kelas hanya dapat mengedit data siswa di kelas binaannya sendiri.' };
        }
        const id = (prev && prev.ID_Siswa) || data.ID_Siswa || ('SIS-' + String(db.siswa.length + 1).padStart(4, '0'));
        const fotoUrl = data.Foto_Surat_Base64 || data.Foto_Surat_URL || (prev && prev.Foto_Surat_URL) || '';
        const statusSurat = data.Foto_Surat_Base64
          ? 'Sudah Ditandatangani'
          : (data.Status_Surat_Pernyataan || (prev && prev.Status_Surat_Pernyataan) || 'Belum Ada');
        const rec = {
          ID_Siswa: id,
          NISN: isWali && prev ? prev.NISN : (data.NISN !== undefined ? data.NISN : (prev?.NISN || '')),
          Nama_Siswa: data.Nama_Siswa || prev?.Nama_Siswa || '',
          Jenis_Kelamin: isWali && prev ? prev.Jenis_Kelamin : (data.Jenis_Kelamin || prev?.Jenis_Kelamin || 'L'),
          ID_Kelas: isWali ? user.ID_Kelas_Binaan : (data.ID_Kelas || prev?.ID_Kelas || ''),
          Status_Penerima: isWali && prev ? prev.Status_Penerima : (data.Status_Penerima || prev?.Status_Penerima || 'Aktif'),
          Catatan_Khusus: data.Catatan_Khusus !== undefined ? data.Catatan_Khusus : (prev?.Catatan_Khusus || ''),
          Status_Kesediaan: String(data.Status_Kesediaan || prev?.Status_Kesediaan || 'Menerima') === 'Menolak' ? 'Menolak' : 'Menerima',
          Alasan_Penolakan: data.Alasan_Penolakan !== undefined ? data.Alasan_Penolakan : (prev?.Alasan_Penolakan || ''),
          Nama_Ortu: data.Nama_Ortu !== undefined ? data.Nama_Ortu : (prev?.Nama_Ortu || ''),
          No_HP_Ortu: data.No_HP_Ortu !== undefined ? data.No_HP_Ortu : (prev?.No_HP_Ortu || ''),
          Status_Surat_Pernyataan: statusSurat,
          Foto_Surat_URL: fotoUrl
        };
        if (i > -1) db.siswa[i] = rec; else db.siswa.push(rec);
        addAudit('SIMPAN_SISWA', 'Master_Siswa', `${id} (${rec.Nama_Siswa} | ${rec.Status_Kesediaan} | Surat: ${rec.Status_Surat_Pernyataan})`);
        saveDemoDb(db);
        return { success: true, data: rec, message: 'Data siswa & kesediaan MBG berhasil disimpan.', ms: 3 };
      }

      case 'mbg.master.siswa.import': {
        let inserted = 0, updated = 0;
        (data.rows || []).forEach(r => {
          const i = db.siswa.findIndex(s => r.NISN && s.NISN === r.NISN);
          if (i > -1) { db.siswa[i] = { ...db.siswa[i], ...r }; updated++; }
          else { db.siswa.push({ ID_Siswa: 'SIS-' + String(db.siswa.length + 1).padStart(4, '0'), Status_Penerima: 'Aktif', ...r }); inserted++; }
        });
        addAudit('IMPOR_SISWA', 'Master_Siswa', `+${inserted} baru, ~${updated} diperbarui`);
        saveDemoDb(db);
        return { success: true, data: { inserted, updated }, message: `Impor selesai: ${inserted} baru, ${updated} diperbarui.`, ms: 4 };
      }

      case 'mbg.users.list':
        return { success: true, data: db.users, ms: 2 };

      case 'mbg.users.save': {
        const id = data.ID_User || ('USR-' + String(db.users.length + 1).padStart(3, '0'));
        const rec = { ID_User: id, Nama: data.Nama, Username: String(data.Username || '').toLowerCase(), Role: data.Role, ID_Kelas_Binaan: data.ID_Kelas_Binaan || '', Status_Aktif: data.Status_Aktif || 'Aktif', Last_Login: '' };
        const i = db.users.findIndex(u => u.ID_User === id);
        if (i > -1) db.users[i] = { ...db.users[i], ...rec }; else db.users.push(rec);
        addAudit('SIMPAN_USER', 'Users', `${id} (${rec.Username})`);
        saveDemoDb(db);
        return { success: true, data: rec, message: 'Pengguna berhasil disimpan.', ms: 3 };
      }

      case 'mbg.pengaturan.save': {
        db.pengaturan = { ...db.pengaturan, ...data };
        addAudit('UBAH_PENGATURAN', 'Pengaturan', 'Profil sekolah diperbarui');
        saveDemoDb(db);
        return { success: true, data: db.pengaturan, message: 'Pengaturan sekolah tersimpan.', ms: 3 };
      }

      case 'mbg.rahasia.get':
        return { success: true, data: db.rahasia, ms: 2 };

      case 'mbg.rahasia.save': {
        Object.keys(data || {}).forEach(k => {
          if (!db.rahasia[k]) return;
          const v = String(data[k] || '').trim();
          if (!v) return;
          if (v === '__HAPUS__') db.rahasia[k] = { ada: false, tersamar: '' };
          else db.rahasia[k] = { ada: true, tersamar: v.length <= 8 ? '••••••' : v.slice(0, 4) + '••••••' + v.slice(-3) };
        });
        addAudit('UBAH_RAHASIA', 'ScriptProperties', 'Rahasia diperbarui via allowlist');
        saveDemoDb(db);
        return { success: true, data: db.rahasia, message: 'Konfigurasi rahasia aman tersimpan (Demo).', ms: 3 };
      }

      case 'mbg.audit.list':
        return { success: true, data: db.audit, ms: 2 };

      case 'migrasi.pindai':
      case 'migrasi.jalankan': {
        const dryRun = action === 'migrasi.pindai';
        const sheets = (data.sheets && data.sheets.length) ? data.sheets : ['Master_Kelas', 'Master_Siswa', 'Users', 'Penerimaan_Harian', 'Distribusi_Kelas', 'Log_Penerima_Siswa'];
        const reports = sheets.map((s, idx) => ({ sheet: s, status: 'OK', sourceCount: 12 + idx * 5, inserted: dryRun ? 4 + idx : 4 + idx, updated: 2, skipped: 6 + idx * 4 }));
        if (!dryRun) { addAudit('MIGRASI_DATABASE', 'Migrasi', `Delta-sync ${sheets.length} sheet (Demo)`); saveDemoDb(db); }
        return { success: true, data: { dryRun, sourceName: 'Database SIM-MBG v1 (Simulasi)', sourceId: data.sourceIdOrUrl, reports }, message: dryRun ? 'Pemindaian Dry-Run selesai (Simulasi Demo).' : 'Migrasi Delta-Sync selesai (Simulasi Demo)!', ms: 12 };
      }

      // --- GAS Doc Engine Demo ---
      case 'de.bootstrap':
        return { success: true, data: { templates: db.deTemplates, pejabat: db.dePejabat, dokumen: db.deDokumen, persetujuan: db.dePersetujuan }, ms: 3 };

      case 'de.template.scan': {
        const id = 'TPL-' + Math.random().toString(36).slice(2, 8).toUpperCase();
        const tpl = {
          id, kode: (data.kode || 'SRT-MBG').toUpperCase(), nama: data.nama || 'Template Kustom MBG',
          modul: 'SIM-MBG', engine: data.engine || 'docs', fileId: data.fileId || 'DEMO_DOC_ID',
          versi: 1, aktif: 'true', keluaran: 'pdf', diperbarui: new Date().toISOString(),
          bidangObj: [
            { kunci: 'PERIHAL', label: 'Perihal', tipe: 'text', wajib: true },
            { kunci: 'TANGGAL_KEGIATAN', label: 'Tanggal Kegiatan', tipe: 'date', wajib: true },
            { kunci: 'JUMLAH_PORSI', label: 'Jumlah Porsi', tipe: 'number', wajib: true },
            { kunci: 'ISI_SURAT', label: 'Isi / Uraian', tipe: 'textarea', wajib: true }
          ],
          slotTtdObj: [{ slot: 1, label: 'Penanda Tangan 1', fields: ['NAMA_PEJABAT_1', 'JABATAN_1', 'NIP_1', 'TTD_1'] }]
        };
        db.deTemplates.unshift(tpl);
        addAudit('DE_SCAN_TEMPLATE', 'DE_Template', `${tpl.nama} (4 field, 1 slot TTD)`);
        saveDemoDb(db);
        return { success: true, data: tpl, message: 'Template berhasil dipindai! Ditemukan 4 field & 1 slot TTD.', ms: 6 };
      }

      case 'de.pejabat.save': {
        const id = data.id || ('PJB-' + String(db.dePejabat.length + 1).padStart(3, '0'));
        const rec = { id, nama: data.nama, gelar: data.gelar || '', nip: data.nip || '', jabatan: data.jabatan, email: data.email || '', pinAda: !!data.pin, demoPin: data.pin || '123456', aktif: true };
        const i = db.dePejabat.findIndex(p => p.id === id);
        if (i > -1) db.dePejabat[i] = { ...db.dePejabat[i], ...rec }; else db.dePejabat.push(rec);
        saveDemoDb(db);
        return { success: true, data: rec, message: 'Pejabat penanda tangan tersimpan.', ms: 3 };
      }

      case 'de.dokumen.create': {
        const id = 'DOK-' + tgl.replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
        const dok = {
          id, templateId: data.templateId, versi: 1, nomor: '', status: 'DRAF',
          dataIsianObj: data.dataIsian || {}, penandatanganObj: data.penandatangan || [],
          kodeVerifikasi: '', hashPdf: '', berkasObj: {}, dibuat: new Date().toISOString(), terbit: '', oleh: user.ID_User
        };
        db.deDokumen.unshift(dok);
        saveDemoDb(db);
        return { success: true, data: dok, message: `Draf dokumen ${id} dibuat.`, ms: 3 };
      }

      case 'de.dokumen.submit': {
        const dok = db.deDokumen.find(d => d.id === data.dokumenId);
        if (!dok) return { success: false, message: 'Dokumen tidak ditemukan.' };
        dok.status = 'MENUNGGU_TTD';
        saveDemoDb(db);
        return { success: true, message: 'Dokumen diajukan untuk persetujuan PIN penanda tangan.', ms: 3 };
      }

      case 'de.dokumen.approve':
      case 'de.dokumen.bypass': {
        const dok = db.deDokumen.find(d => d.id === data.dokumenId);
        if (!dok) return { success: false, message: 'Dokumen tidak ditemukan.' };
        if (action === 'de.dokumen.approve') {
          const pjb = db.dePejabat.find(p => p.id === data.pejabatId);
          if (!pjb || String(data.pin) !== String(pjb.demoPin || '123456')) {
            return { success: false, message: 'PIN salah! (Untuk Mode Demo gunakan PIN: 123456)' };
          }
        }
        const urut = String(db.deDokumen.filter(d => d.status === 'TERBIT').length + 1).padStart(3, '0');
        const tpl = db.deTemplates.find(t => t.id === dok.templateId) || { kode: 'BAST-MBG' };
        dok.nomor = `${urut}/${tpl.kode}/XII/2026`;
        dok.status = 'TERBIT';
        dok.kodeVerifikasi = 'MBG' + Math.random().toString(36).slice(2, 10).toUpperCase() + '998877AA';
        dok.hashPdf = 'sha256_' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
        dok.berkasObj = { mode: 'HTML_PRINT', sig: 'DEMO_HMAC_' + dok.kodeVerifikasi.slice(-6) };
        dok.terbit = new Date().toISOString();
        addAudit(action === 'de.dokumen.bypass' ? 'DE_BYPASS_TERBIT' : 'DE_TERBIT', 'DE_Dokumen', `${dok.nomor} (${dok.kodeVerifikasi})`);
        saveDemoDb(db);
        return { success: true, data: { terbit: dok }, message: `Dokumen resmi TERBIT dengan nomor ${dok.nomor}!`, ms: 5 };
      }

      case 'de.dokumen.tarik': {
        const dok = db.deDokumen.find(d => d.id === data.dokumenId);
        if (dok) dok.status = 'DITARIK';
        saveDemoDb(db);
        return { success: true, message: 'Dokumen telah ditarik (tidak berlaku).', ms: 3 };
      }

      case 'de.dokumen.verify': {
        const kode = String(data.kode || '').trim().toUpperCase();
        const dok = db.deDokumen.find(d => String(d.kodeVerifikasi || '').toUpperCase() === kode);
        if (!dok) return { success: false, message: 'Kode verifikasi tidak ditemukan di database.' };
        const tpl = db.deTemplates.find(t => t.id === dok.templateId) || {};
        return {
          success: true, ms: 2,
          data: {
            valid: dok.status === 'TERBIT', status: dok.status, nomor: dok.nomor,
            namaTemplate: tpl.nama || 'Dokumen Resmi SIM-MBG', institusi: db.pengaturan.NAMA_SEKOLAH,
            terbit: dok.terbit, hashPdf: dok.hashPdf, kodeVerifikasi: dok.kodeVerifikasi,
            hmacTerverifikasi: true, penandatangan: dok.penandatanganObj || []
          },
          message: dok.status === 'TERBIT' ? 'Dokumen ASLI dan SAH terdaftar di SIM-MBG.' : `Dokumen berstatus ${dok.status}.`
        };
      }

      default:
        return { success: true, data: {}, message: 'OK (Demo)', ms: 1 };
    }
  }

  window.SimApi = {
    IS_DEMO,
    GAS_URL,
    todayStr,
    nowTimeStr,
    getToken,
    setSession,
    getSavedUser,
    clearSession,
    getSwrCache,
    setSwrCache,
    compressImageFile,
    api,
    apiBatch
  };
})();
