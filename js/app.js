/**
 * ============================================================================
 * SIM-MBG — Main Zero-Delay SPA Controller & PWA Lifecycle
 * ============================================================================
 * - 0ms perpindahan antar menu & klik data (hydrate dari RAM + SWR cache)
 * - Optimistic UI untuk verifikasi checklist & simpan data
 * - Adaptive background polling (getVersions) hanya saat tab aktif
 * - PWA Service Worker registration + beforeinstallprompt (Android/Desktop)
 */
(function () {
  const APP = {
    user: null,
    tanggal: window.SimApi.todayStr(),
    activeView: 'dashboard',
    boot: null,
    checklistKelasId: '',
    checklistDraft: {}, // { ID_Siswa: { Status_Terima, Keterangan } }
    checklistSearch: '',
    laporanState: { mode: 'harian', idKelas: '', status: '', search: '', tab: 'kelas', data: null },
    masterTab: 'siswa',
    masterFilter: { search: '', idKelas: '', kesediaan: '', surat: '' },
    pengaturanTab: 'profil',
    usersCache: null,
    rahasiaCache: null,
    auditCache: null,
    installPrompt: null,
    lastActivity: Date.now(),
    pollTimer: null
  };

  const MENU_CONFIG = [
    { id: 'dashboard', label: 'Dashboard', short: 'Home', icon: 'dashboard', title: 'Monitoring Distribusi MBG', subtitle: 'Pantauan real-time penerimaan & verifikasi kelas', roles: ['Admin Sekolah', 'Petugas MBG', 'Wali Kelas', 'Kepala Sekolah', 'Operator MBG'] },
    { id: 'penerimaan', label: 'Penerimaan', short: 'Terima', icon: 'local_shipping', title: 'Penerimaan & Distribusi Harian', subtitle: 'Catat kedatangan makanan dari SPPG dan salurkan porsi ke setiap kelas', roles: ['Admin Sekolah', 'Petugas MBG', 'Operator MBG', 'Kepala Sekolah'] },
    { id: 'checklist', label: 'Checklist Siswa', short: 'Checklist', icon: 'fact_check', title: 'Checklist Penerimaan Siswa', subtitle: 'Smart Default aktif: seluruh siswa otomatis Menerima, ketuk siswa yang berhalangan', roles: ['Admin Sekolah', 'Wali Kelas', 'Operator MBG', 'Petugas MBG', 'Kepala Sekolah'] },
    { id: 'laporan', label: 'Laporan', short: 'Laporan', icon: 'assessment', title: 'Laporan & Rekonsiliasi', subtitle: 'Berita Acara Serah Terima (BAST), rekap mingguan/bulanan, dan ekspor resmi', roles: ['Admin Sekolah', 'Petugas MBG', 'Wali Kelas', 'Kepala Sekolah', 'Operator MBG'] },
    { id: 'dokumen', label: 'Dokumen QR', short: 'Dokumen', icon: 'verified', title: 'Mesin Dokumen Resmi Ber-QR', subtitle: 'Template Scanner, Persetujuan PIN 6 Digit, & Verifikasi Keaslian HMAC', roles: ['Admin Sekolah', 'Petugas MBG', 'Kepala Sekolah', 'Operator MBG'] },
    { id: 'master', label: 'Data Siswa & Surat', short: 'Siswa', icon: 'group', title: 'Data Siswa, Kesediaan MBG & Surat Pernyataan', subtitle: 'Edit data siswa (nama, alergi, menerima/menolak MBG) serta cetak & arsip surat pernyataan bertanda tangan siswa & orang tua', roles: ['Admin Sekolah', 'Operator MBG', 'Wali Kelas'] },
    { id: 'pengaturan', label: 'Pengaturan', short: 'Setelan', icon: 'tune', title: 'Pengaturan, Keamanan & Migrasi', subtitle: 'Profil sekolah, Script Properties, Migrasi Database, Arsip & Jejak Audit', roles: ['Admin Sekolah', 'Operator MBG', 'Kepala Sekolah'] }
  ];

  function esc(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function initials(name) {
    const p = String(name || 'U').trim().split(/\s+/);
    return ((p[0]?.[0] || '') + (p[1]?.[0] || p[0]?.[1] || '')).toUpperCase();
  }

  // ==========================================================================
  // TOAST, MODAL & DARK MODE
  // ==========================================================================
  function toast(message, type = 'info') {
    const box = document.getElementById('toastContainer');
    if (!box) return;
    const colors = {
      success: 'bg-primary text-white border-emerald-fresh',
      error: 'bg-error text-white border-coral-red',
      warning: 'bg-tertiary text-white border-amber-citrus',
      info: 'bg-navy-shell text-white border-secondary'
    };
    const icons = { success: 'check_circle', error: 'error', warning: 'warning', info: 'info' };
    const el = document.createElement('div');
    el.className = `toast-enter pointer-events-auto rounded-xl border px-4 py-3 shadow-lg flex items-center gap-2.5 text-xs sm:text-sm font-label font-medium ${colors[type] || colors.info}`;
    el.innerHTML = `<span class="material-symbols-outlined text-lg shrink-0">${icons[type] || 'info'}</span><span>${esc(message)}</span>`;
    box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 180ms'; setTimeout(() => el.remove(), 200); }, 3400);
  }

  function openModal(title, bodyHtml) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = bodyHtml;
    document.getElementById('appModal').classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('appModal').classList.add('hidden');
  }

  function initDarkMode() {
    if (localStorage.getItem('simmbg_dark') === '1') {
      document.documentElement.classList.add('dark');
      document.getElementById('iconDarkMode').textContent = 'light_mode';
    }
    document.getElementById('btnDarkMode').addEventListener('click', () => {
      const isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem('simmbg_dark', isDark ? '1' : '0');
      document.getElementById('iconDarkMode').textContent = isDark ? 'light_mode' : 'dark_mode';
      if (APP.activeView === 'dashboard' && APP.boot?.dashboard?.charts) {
        window.SimCharts.renderDashboardCharts(APP.boot.dashboard.charts);
      }
    });
  }

  // ==========================================================================
  // PWA REGISTRATION & INSTALL PROMPT (gas-pwa-github)
  // ==========================================================================
  function initPwa() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    const installBtns = [
      document.getElementById('btnInstallLogin'),
      document.getElementById('btnInstallSidebar'),
      document.getElementById('btnInstallDrawer')
    ].filter(Boolean);

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      APP.installPrompt = e;
      installBtns.forEach(b => b.classList.remove('hidden'));
    });

    installBtns.forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!APP.installPrompt) return;
        APP.installPrompt.prompt();
        const { outcome } = await APP.installPrompt.userChoice;
        if (outcome === 'accepted') {
          installBtns.forEach(b => b.classList.add('hidden'));
          toast('Aplikasi SIM-MBG sedang dipasang ke perangkat Anda!', 'success');
        }
        APP.installPrompt = null;
      });
    });
  }

  // ==========================================================================
  // NAVIGASI INSTAN 0ms (DESKTOP SIDEBAR + MOBILE BOTTOM NAV + DRAWER)
  // ==========================================================================
  function getAllowedMenus() {
    const role = APP.user?.Role || '';
    return MENU_CONFIG.filter(m => m.roles.includes(role));
  }

  function renderNavigation() {
    const menus = getAllowedMenus();

    // Desktop Sidebar
    const dNav = document.getElementById('desktopNav');
    dNav.innerHTML = menus.map(m => `
      <button type="button" data-nav="${m.id}"
        class="nav-item flex items-center gap-3 text-left rounded-l-full ml-3 pl-4 pr-5 py-3 font-label text-sm ${APP.activeView === m.id ? 'active' : 'text-white/90 hover:bg-navy-shell-hover'}">
        <span class="material-symbols-outlined text-xl" aria-hidden="true">${m.icon}</span>
        <span>${m.label}</span>
      </button>
    `).join('');

    // Mobile Bottom Nav (maks 5 ikon terpenting)
    const bottomMenus = menus.slice(0, 5);
    const mNav = document.getElementById('mobileBottomNav');
    mNav.style.gridTemplateColumns = `repeat(${bottomMenus.length}, minmax(0, 1fr))`;
    mNav.innerHTML = bottomMenus.map(m => `
      <button type="button" data-nav="${m.id}"
        class="bottom-nav-item min-h-[48px] flex flex-col items-center justify-center gap-0.5 font-label text-[11px] font-semibold ${APP.activeView === m.id ? 'active' : 'text-outline'}">
        <span class="material-symbols-outlined text-xl">${m.icon}</span>
        <span>${m.short}</span>
      </button>
    `).join('');

    // Mobile Drawer Full Menu
    const drNav = document.getElementById('drawerNavList');
    drNav.innerHTML = menus.map(m => `
      <button type="button" data-nav="${m.id}"
        class="min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 font-label text-sm font-semibold ${APP.activeView === m.id ? 'bg-primary text-white' : 'text-white/90 hover:bg-navy-shell-hover'}">
        <span class="material-symbols-outlined text-xl">${m.icon}</span>
        <span>${m.label}</span>
      </button>
    `).join('');

    document.querySelectorAll('[data-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        navigateTo(btn.dataset.nav);
        document.getElementById('mobileDrawer').classList.add('hidden');
      });
    });
  }

  function navigateTo(viewId) {
    const allowed = getAllowedMenus();
    if (!allowed.find(m => m.id === viewId)) viewId = allowed[0]?.id || 'dashboard';
    APP.activeView = viewId;

    const meta = MENU_CONFIG.find(m => m.id === viewId) || MENU_CONFIG[0];
    document.getElementById('topBarTitle').textContent = meta.title;
    document.getElementById('topBarSubtitle').textContent = meta.subtitle;

    document.querySelectorAll('.spa-view').forEach(el => el.classList.remove('active'));
    const target = document.getElementById('view-' + viewId);
    if (target) target.classList.add('active');

    renderNavigation();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderCurrentView() {
    if (!APP.boot) return;
    switch (APP.activeView) {
      case 'dashboard': renderDashboardView(); break;
      case 'penerimaan': renderPenerimaanView(); break;
      case 'checklist': renderChecklistView(); break;
      case 'laporan': renderLaporanView(); break;
      case 'dokumen': window.SimDocEngine.render(document.getElementById('view-dokumen'), appCtx()); break;
      case 'master': renderMasterView(); break;
      case 'pengaturan': renderPengaturanView(); break;
    }
  }

  function appCtx() {
    return {
      user: APP.user,
      tanggal: APP.tanggal,
      boot: APP.boot,
      toast,
      openModal,
      closeModal,
      refreshBoot: (silent) => loadBoot(silent)
    };
  }

  // ==========================================================================
  // BOOT & SWR INSTANT HYDRATION + ADAPTIVE POLLING
  // ==========================================================================
  function setSyncUi(state, text) {
    const dot = document.getElementById('syncDot');
    const lbl = document.getElementById('syncText');
    const ic = document.getElementById('iconSync');
    if (state === 'loading') {
      dot.className = 'w-2 h-2 rounded-full bg-amber-citrus animate-pulse';
      lbl.textContent = text || 'Menyinkronkan...';
      ic.classList.add('animate-spin');
    } else if (state === 'demo') {
      dot.className = 'w-2 h-2 rounded-full bg-amber-citrus';
      lbl.textContent = 'Mode Demo Lokal';
      ic.classList.remove('animate-spin');
    } else if (state === 'error') {
      dot.className = 'w-2 h-2 rounded-full bg-coral-red';
      lbl.textContent = 'Offline / Cache';
      ic.classList.remove('animate-spin');
    } else {
      dot.className = 'w-2 h-2 rounded-full bg-emerald-fresh';
      lbl.textContent = text || 'Tersinkron';
      ic.classList.remove('animate-spin');
    }
  }

  async function loadBoot(silent = false) {
    // 1. Hydrate instan dari SWR cache jika tersedia (0ms delay!)
    const cached = window.SimApi.getSwrCache(APP.tanggal);
    if (cached && !APP.boot) {
      APP.boot = cached;
      hydrateShellInfo();
      renderCurrentView();
    }

    if (!silent) setSyncUi('loading');
    try {
      const res = await window.SimApi.api('boot', { tanggal: APP.tanggal });
      if (!res || !res.success) {
        if (String(res?.message || '').includes('UNAUTHORIZED')) {
          handleLogout();
          toast('Sesi berakhir. Silakan login kembali.', 'warning');
          return;
        }
        throw new Error(res?.message || 'Gagal memuat data.');
      }
      APP.boot = res.data;
      window.SimApi.setSwrCache(APP.tanggal, res.data);
      hydrateShellInfo();
      renderCurrentView();
      setSyncUi(window.SimApi.IS_DEMO ? 'demo' : 'ok', window.SimApi.IS_DEMO ? 'Mode Demo Lokal' : `Tersinkron (${res.ms || 0}ms)`);
    } catch (err) {
      setSyncUi('error');
      if (!silent) toast(err.message || 'Gagal menghubungi server.', 'error');
    }
  }

  function hydrateShellInfo() {
    const peng = APP.boot?.pengaturan || {};
    const school = peng.NAMA_SEKOLAH || 'SIM-MBG Sekolah';
    document.getElementById('sidebarSchoolName').textContent = school;
    document.getElementById('sidebarUserName').textContent = APP.user?.Nama || 'Pengguna';
    document.getElementById('sidebarUserRole').textContent = APP.user?.Role || '';
    document.getElementById('sidebarAvatar').textContent = initials(APP.user?.Nama);
    document.getElementById('drawerUserName').textContent = APP.user?.Nama || 'Pengguna';
    document.getElementById('drawerUserRole').textContent = APP.user?.Role || '';

    const alerts = APP.boot?.dashboard?.alerts || [];
    const badge = document.getElementById('notifBadge');
    if (alerts.length > 0) {
      badge.textContent = String(alerts.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function startAdaptivePolling() {
    if (APP.pollTimer) clearTimeout(APP.pollTimer);
    if (window.SimApi.IS_DEMO) return;

    const tick = async () => {
      if (!APP.user) return;
      if (document.visibilityState === 'visible') {
        try {
          const res = await window.SimApi.api('getVersions', { tanggal: APP.tanggal });
          if (res?.success && res.data && APP.boot?.versions) {
            const v = res.data;
            const cur = APP.boot.versions;
            if (v.global !== cur.global || v.master !== cur.master || v.day !== cur.day) {
              await loadBoot(true);
            }
          }
        } catch {}
      }
      const idle = (Date.now() - APP.lastActivity) > 60000;
      APP.pollTimer = setTimeout(tick, idle ? 90000 : 30000);
    };
    APP.pollTimer = setTimeout(tick, 30000);
  }

  // ==========================================================================
  // VIEW 1: DASHBOARD MONITORING HARIAN (SESUAI STITCH DESKTOP & MOBILE)
  // ==========================================================================
  function renderDashboardView() {
    const el = document.getElementById('view-dashboard');
    const dash = APP.boot?.dashboard;
    if (!dash) return;
    const kpi = dash.kpi || {};
    const alerts = dash.alerts || [];
    const kelasList = dash.statusKelas || [];

    const totalSelisih = Math.abs(kpi.selisihSekolah || 0) + (kpi.totalSelisihKelas || 0);

    el.innerHTML = `
      <div class="flex flex-col gap-6">
        <!-- Smart Alert Banner -->
        ${alerts.length ? `
          <div role="alert" class="${alerts.some(a => a.level === 'error') ? 'bg-error-container border-coral-red text-on-error-container' : 'bg-tertiary-container border-amber-citrus text-on-tertiary-container'} border rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-start gap-3">
              <div class="w-10 h-10 rounded-xl ${alerts.some(a => a.level === 'error') ? 'bg-error text-white' : 'bg-tertiary text-white'} flex items-center justify-center shrink-0">
                <span class="material-symbols-outlined">warning</span>
              </div>
              <div>
                <p class="font-label text-sm font-bold">${esc(alerts[0].title)}</p>
                <p class="text-xs sm:text-sm opacity-90 mt-0.5">${esc(alerts[0].desc)}</p>
              </div>
            </div>
            <a href="#status-kelas-section" class="min-h-[42px] px-4 rounded-xl ${alerts.some(a => a.level === 'error') ? 'bg-error text-white' : 'bg-tertiary text-white'} font-label text-xs font-semibold inline-flex items-center">
              Tinjau Kelas
            </a>
          </div>
        ` : `
          <div class="bg-primary-container border border-emerald-fresh rounded-2xl p-4 flex items-center gap-3 text-on-primary-container">
            <div class="w-10 h-10 rounded-xl bg-primary text-white flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined">verified</span>
            </div>
            <div>
              <p class="font-label text-sm font-bold">Distribusi Hari Ini Tertib & Tanpa Selisih</p>
              <p class="text-xs sm:text-sm">Seluruh data penerimaan dan verifikasi kelas telah cocok 100%.</p>
            </div>
          </div>
        `}

        <!-- 4 KPI Cards -->
        <section class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4" aria-label="Ringkasan KPI Harian">
          <article class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm flex items-center gap-4">
            <div class="w-12 h-12 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-2xl">restaurant</span>
            </div>
            <div>
              <p class="text-xs sm:text-sm text-on-surface-muted">Porsi Diterima</p>
              <p class="font-headline text-2xl font-bold text-on-surface tabular-nums">${(kpi.porsiDiterima || 0).toLocaleString('id-ID')}</p>
              <p class="font-label text-xs font-semibold text-primary tabular-nums">Target ${kpi.targetSiswa || 0} siswa${kpi.porsiRusakAwal ? ` · ${kpi.porsiRusakAwal} rusak` : ''}</p>
            </div>
          </article>

          <article class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm flex items-center gap-4">
            <div class="w-12 h-12 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-2xl">local_shipping</span>
            </div>
            <div>
              <p class="text-xs sm:text-sm text-on-surface-muted">Tersalurkan ke Kelas</p>
              <p class="font-headline text-2xl font-bold text-on-surface tabular-nums">${(kpi.porsiDisalurkan || 0).toLocaleString('id-ID')}</p>
              <p class="font-label text-xs font-semibold text-secondary tabular-nums">${String(kpi.persenTersalur || 0).replace('.', ',')}% · ${kpi.totalKelas || 0} kelas</p>
            </div>
          </article>

          <article class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm flex items-center gap-4">
            <div class="w-12 h-12 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-2xl">how_to_reg</span>
            </div>
            <div>
              <p class="text-xs sm:text-sm text-on-surface-muted">Siswa Menerima</p>
              <p class="font-headline text-2xl font-bold text-on-surface tabular-nums">${(kpi.siswaMenerima || 0).toLocaleString('id-ID')}</p>
              <p class="font-label text-xs font-semibold text-on-surface-muted tabular-nums">${kpi.tidakMenerima || 0} tidak menerima</p>
            </div>
          </article>

          <article class="bg-surface rounded-2xl border ${totalSelisih > 0 ? 'border-coral-red' : 'border-outline-variant'} p-4 shadow-sm flex items-center gap-4">
            <div class="w-12 h-12 rounded-xl ${totalSelisih > 0 ? 'bg-error-container text-on-error-container' : 'bg-surface-muted text-on-surface-muted'} flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-2xl">balance</span>
            </div>
            <div>
              <p class="text-xs sm:text-sm text-on-surface-muted">Porsi Sisa & Status</p>
              <p class="font-headline text-2xl font-bold text-on-surface tabular-nums">${(kpi.porsiSisa || 0).toLocaleString('id-ID')}</p>
              <p class="font-label text-xs font-semibold tabular-nums ${totalSelisih > 0 ? 'text-error' : 'text-primary'}">
                ${totalSelisih > 0 ? `Selisih ${totalSelisih} porsi` : 'Sesuai (Selisih = 0)'}
              </p>
            </div>
          </article>
        </section>

        <!-- 3 Charts Row -->
        <section class="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div class="bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
            <div class="flex items-center justify-between">
              <h2 class="font-headline text-base font-bold text-on-surface">Tren Distribusi 7 Hari</h2>
              <span class="px-2.5 py-0.5 rounded-full bg-surface-muted text-on-surface-muted font-label text-xs font-semibold">Mingguan</span>
            </div>
            <div class="h-56"><canvas id="trendChart"></canvas></div>
          </div>

          <div class="bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
            <h2 class="font-headline text-base font-bold text-on-surface">Penerimaan Per Kelas (%)</h2>
            <div class="h-56"><canvas id="classChart"></canvas></div>
          </div>

          <div class="bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
            <h2 class="font-headline text-base font-bold text-on-surface">Alasan Tidak Terima</h2>
            <div class="h-56"><canvas id="reasonChart"></canvas></div>
          </div>
        </section>

        <!-- Status Kelas Harian Grid -->
        <section id="status-kelas-section" class="bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="font-headline text-base font-bold text-on-surface">Monitor Status Kelas Harian</h2>
              <p class="text-xs sm:text-sm text-on-surface-muted">${kpi.jmlTerverifikasi || 0} dari ${kpi.totalKelas || 0} kelas telah terverifikasi sesuai</p>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-xs font-label font-semibold">
              <span class="px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container">${kpi.jmlTerverifikasi || 0} Terverifikasi</span>
              <span class="px-2.5 py-1 rounded-full bg-tertiary-container text-on-tertiary-container">${kpi.jmlMenunggu || 0} Menunggu</span>
              <span class="px-2.5 py-1 rounded-full bg-error-container text-on-error-container">${kpi.jmlSelisih || 0} Selisih</span>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
            ${kelasList.map(k => {
              const borderCls = k.Status_Verifikasi === 'Selisih' ? 'border-coral-red' : k.Status_Verifikasi === 'Menunggu Verifikasi' ? 'border-amber-citrus' : 'border-outline-variant';
              const badgeCls = k.Status_Verifikasi === 'Terverifikasi'
                ? 'bg-primary-container text-on-primary-container'
                : k.Status_Verifikasi === 'Selisih'
                  ? 'bg-error-container text-on-error-container'
                  : k.Status_Verifikasi === 'Menunggu Verifikasi'
                    ? 'bg-tertiary-container text-on-tertiary-container'
                    : 'bg-surface-muted text-on-surface-muted';
              const badgeText = k.Status_Verifikasi === 'Selisih' ? `Selisih ${k.Selisih} Porsi` : k.Status_Verifikasi;
              return `
                <article data-jump-kelas="${esc(k.ID_Kelas)}"
                  class="bg-canvas hover:border-primary cursor-pointer rounded-xl border ${borderCls} p-4 flex flex-col gap-2.5 transition-colors">
                  <header class="flex items-start justify-between gap-2">
                    <div>
                      <h3 class="font-headline text-sm font-bold text-on-surface">Kelas ${esc(k.Nama_Kelas)}</h3>
                      <p class="text-xs text-on-surface-muted">Wali: ${esc(k.Nama_Wali_Kelas)}</p>
                    </div>
                    <span class="px-2.5 py-0.5 rounded-full font-label text-[11px] font-semibold shrink-0 ${badgeCls}">${esc(badgeText)}</span>
                  </header>
                  <div class="flex items-center justify-between text-xs sm:text-sm text-on-surface tabular-nums">
                    <span>${k.Status_Verifikasi === 'Menunggu Verifikasi' || k.Status_Verifikasi === 'Belum Disalurkan'
                      ? `${k.Porsi_Disalurkan} porsi disalurkan`
                      : `${k.Total_Menerima} / ${k.Porsi_Disalurkan} Menerima · ${k.Porsi_Sisa} Sisa`}</span>
                    <span class="font-mono text-xs ${k.Status_Verifikasi === 'Selisih' ? 'text-error' : 'text-outline'}">${esc(k.Waktu_Verifikasi || 'Belum verif')}</span>
                  </div>
                </article>
              `;
            }).join('')}
          </div>
        </section>
      </div>
    `;

    // Klik kartu kelas -> langsung loncat ke Checklist Siswa kelas tsb (0ms!)
    el.querySelectorAll('[data-jump-kelas]').forEach(card => {
      card.addEventListener('click', () => {
        if (APP.user.Role === 'Wali Kelas' && APP.user.ID_Kelas_Binaan && APP.user.ID_Kelas_Binaan !== card.dataset.jumpKelas) {
          toast('Wali Kelas hanya dapat membuka kelas binaannya sendiri.', 'warning');
          return;
        }
        APP.checklistKelasId = card.dataset.jumpKelas;
        APP.checklistDraft = {};
        navigateTo('checklist');
      });
    });

    // Render 3 Chart.js tanpa lag
    setTimeout(() => window.SimCharts.renderDashboardCharts(dash.charts), 0);
  }

  // ==========================================================================
  // VIEW 2: PENERIMAAN HARIAN & DISTRIBUSI MASSAL KE KELAS (SESUAI STITCH)
  // ==========================================================================
  function renderPenerimaanView() {
    const el = document.getElementById('view-penerimaan');
    const canEdit = ['Admin Sekolah', 'Petugas MBG', 'Operator MBG'].includes(APP.user.Role);
    const trm = (APP.boot.penerimaanHariIni && APP.boot.penerimaanHariIni[0]) || {};
    const kelasList = APP.boot.masterKelas || [];
    const dstMap = {};
    (APP.boot.distribusiHariIni || []).forEach(d => { dstMap[d.ID_Kelas] = d; });

    const porsiDiterima = Number(trm.Porsi_Diterima || 0);
    const porsiRusak = Number(trm.Porsi_Rusak_Awal || 0);
    const siapSalur = Math.max(0, porsiDiterima - porsiRusak);
    const totalDisalur = kelasList.reduce((s, k) => s + Number(dstMap[k.ID_Kelas]?.Porsi_Disalurkan ?? k.Jumlah_Siswa_Aktif ?? 0), 0);

    let fotoBase64Pending = '';

    el.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <!-- Kolom Kiri: 1. Penerimaan dari SPPG -->
        <form id="formPenerimaan" class="lg:col-span-5 bg-surface rounded-2xl border border-outline-variant p-5 lg:p-6 shadow-sm flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-headline text-base font-bold text-on-surface">1. Penerimaan dari SPPG</h2>
            <span class="px-2.5 py-1 rounded-lg bg-surface-muted font-mono text-xs text-on-surface-muted">${esc(trm.ID_Penerimaan || 'BARU')}</span>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Tanggal</span>
              <input name="Tanggal" type="date" value="${esc(trm.Tanggal || APP.tanggal)}" readonly class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Jam Terima</span>
              <input name="Jam_Terima" type="time" value="${esc(trm.Jam_Terima || window.SimApi.nowTimeStr())}" ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
            </label>
          </div>

          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Penyedia / Dapur Mitra (SPPG)</span>
            <input name="Penyedia_SPPG" type="text" required value="${esc(trm.Penyedia_SPPG || 'SPPG Mitra Sehat Nusantara')}" ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-surface text-sm">
          </label>

          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Menu Makanan Hari Ini</span>
            <input name="Menu_Makanan" type="text" required value="${esc(trm.Menu_Makanan || '')}" placeholder="Nasi Putih, Ayam Panggang, Sayur, Buah..." ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-surface text-sm">
          </label>

          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Porsi Diterima</span>
              <input name="Porsi_Diterima" type="number" min="0" required value="${porsiDiterima}" ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-surface text-sm tabular-nums font-semibold">
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Porsi Rusak Awal</span>
              <input name="Porsi_Rusak_Awal" type="number" min="0" value="${porsiRusak}" ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-surface text-sm tabular-nums">
            </label>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Kondisi Makanan</span>
              <select name="Kondisi_Makanan" ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-surface text-sm">
                ${['Baik', 'Sebagian Rusak', 'Kurang Porsi', 'Terlambat'].map(c => `<option ${trm.Kondisi_Makanan === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Catatan Tambahan</span>
              <input name="Catatan" type="text" value="${esc(trm.Catatan || '')}" placeholder="Opsional..." ${!canEdit ? 'disabled' : ''} class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-surface text-sm">
            </label>
          </div>

          <!-- Upload Foto Bukti (Auto Compress <150KB) -->
          <div class="flex flex-col gap-1.5">
            <span class="font-label text-xs font-semibold">Foto Bukti Serah Terima (Drive Otomatis Bulanan)</span>
            <div id="fotoPreviewWrap" class="${trm.Foto_Bukti_URL ? '' : 'hidden'} relative">
              <img id="fotoPreviewImg" src="${esc(trm.Foto_Bukti_URL || '')}" alt="Bukti MBG" class="w-full h-36 object-cover rounded-xl border border-outline-variant">
            </div>
            ${canEdit ? `
              <label class="min-h-[44px] px-3.5 rounded-xl border border-dashed border-outline hover:border-primary bg-canvas flex items-center justify-center gap-2 cursor-pointer text-xs font-label font-semibold text-on-surface-muted">
                <span class="material-symbols-outlined text-lg text-primary">photo_camera</span>
                <span id="fotoFileLabel">Ambil Kamera / Pilih Foto (Auto-Kompres)</span>
                <input id="inputFotoBukti" type="file" accept="image/*" capture="environment" class="hidden">
              </label>
            ` : ''}
          </div>

          ${canEdit ? `
            <button id="btnSavePenerimaan" type="submit" class="w-full min-h-[46px] rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors">
              <span class="material-symbols-outlined text-lg">save</span>
              <span>Simpan Penerimaan Harian</span>
            </button>
          ` : ''}
        </form>

        <!-- Kolom Kanan: 2. Penyaluran Porsi ke Kelas -->
        <section class="lg:col-span-7 bg-surface rounded-2xl border border-outline-variant p-5 lg:p-6 shadow-sm flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="font-headline text-base font-bold text-on-surface">2. Penyaluran Porsi ke Kelas</h2>
              <p class="text-xs sm:text-sm text-on-surface-muted tabular-nums">Siap salur: <strong>${siapSalur} porsi</strong> (${porsiDiterima} diterima − ${porsiRusak} rusak awal)</p>
            </div>
            <div class="flex items-center gap-2">
              <span id="badgeTotalSalur" class="px-3 py-1 rounded-full font-label text-xs font-bold tabular-nums ${totalDisalur === siapSalur ? 'bg-primary-container text-on-primary-container' : 'bg-secondary-container text-on-secondary-container'}">
                Tersalur: ${totalDisalur} / ${siapSalur}
              </span>
              ${canEdit ? `
                <button id="btnAutoFillSalur" type="button" class="px-3 py-1.5 rounded-lg bg-surface-muted hover:bg-primary-container text-xs font-label font-semibold">
                  Samakan dgn Siswa Aktif
                </button>
              ` : ''}
            </div>
          </div>

          <div class="border border-outline-variant rounded-xl overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                <tr>
                  <th class="px-4 py-3">Kelas</th>
                  <th class="px-4 py-3 text-right">Siswa Aktif</th>
                  <th class="px-4 py-3 text-right">Porsi Disalurkan</th>
                  <th class="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant">
                ${kelasList.map(k => {
                  const d = dstMap[k.ID_Kelas];
                  const val = d ? Number(d.Porsi_Disalurkan) : Number(k.Jumlah_Siswa_Aktif || 0);
                  const st = d ? d.Status_Verifikasi : 'Belum Disalurkan';
                  const stCls = st === 'Terverifikasi' ? 'bg-primary-container text-on-primary-container' : st === 'Selisih' ? 'bg-error-container text-on-error-container' : st === 'Menunggu Verifikasi' ? 'bg-tertiary-container text-on-tertiary-container' : 'bg-surface-muted text-on-surface-muted';
                  return `
                    <tr>
                      <td class="px-4 py-2.5 font-label font-bold text-on-surface">
                        ${esc(k.Nama_Kelas)}
                        <div class="text-[11px] font-normal text-outline">${esc(k.Nama_Wali_Kelas)}</div>
                      </td>
                      <td class="px-4 py-2.5 text-right text-on-surface-muted tabular-nums">${k.Jumlah_Siswa_Aktif}</td>
                      <td class="px-4 py-2.5 text-right">
                        <input type="number" min="0" data-salur-kelas="${esc(k.ID_Kelas)}" data-aktif="${k.Jumlah_Siswa_Aktif}" value="${val}" ${!canEdit ? 'disabled' : ''}
                          class="salur-input w-24 min-h-[40px] px-2.5 rounded-lg border border-outline-variant bg-canvas text-right tabular-nums font-semibold">
                      </td>
                      <td class="px-4 py-2.5"><span class="px-2.5 py-0.5 rounded-full font-label text-[11px] font-semibold ${stCls}">${esc(st)}</span></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>

          ${canEdit ? `
            <div class="flex justify-end">
              <button id="btnSaveDistribusiBatch" type="button" class="min-h-[46px] px-6 rounded-xl bg-secondary hover:bg-navy-shell text-white font-label text-sm font-semibold inline-flex items-center gap-2 transition-colors">
                <span class="material-symbols-outlined text-lg">send</span>
                <span>Simpan Penyaluran Kelas</span>
              </button>
            </div>
          ` : ''}
        </section>
      </div>
    `;

    // Live hitung total penyaluran (0ms instan!)
    const updateTotalBadge = () => {
      let tot = 0;
      el.querySelectorAll('.salur-input').forEach(inp => { tot += Math.max(0, Number(inp.value) || 0); });
      const b = el.querySelector('#badgeTotalSalur');
      b.textContent = `Tersalur: ${tot} / ${siapSalur}`;
      b.className = `px-3 py-1 rounded-full font-label text-xs font-bold tabular-nums ${tot === siapSalur ? 'bg-primary-container text-on-primary-container' : tot > siapSalur ? 'bg-error-container text-on-error-container' : 'bg-secondary-container text-on-secondary-container'}`;
    };
    el.querySelectorAll('.salur-input').forEach(inp => inp.addEventListener('input', updateTotalBadge));

    const btnAuto = el.querySelector('#btnAutoFillSalur');
    if (btnAuto) btnAuto.addEventListener('click', () => {
      el.querySelectorAll('.salur-input').forEach(inp => { inp.value = inp.dataset.aktif; });
      updateTotalBadge();
    });

    // Kompresi foto di sisi browser sebelum unggah
    const fileInp = el.querySelector('#inputFotoBukti');
    if (fileInp) fileInp.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        fotoBase64Pending = await window.SimApi.compressImageFile(f, 1024, 0.72);
        el.querySelector('#fotoPreviewImg').src = fotoBase64Pending;
        el.querySelector('#fotoPreviewWrap').classList.remove('hidden');
        el.querySelector('#fotoFileLabel').textContent = `Foto siap unggah (~${Math.round(fotoBase64Pending.length * 0.75 / 1024)} KB)`;
      } catch {
        toast('Gagal memproses foto.', 'error');
      }
    });

    // Submit Penerimaan Harian
    el.querySelector('#formPenerimaan').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = Object.fromEntries(fd.entries());
      payload.ID_Penerimaan = trm.ID_Penerimaan || '';
      payload.Foto_Bukti_URL = trm.Foto_Bukti_URL || '';
      if (fotoBase64Pending) payload.Foto_Base64 = fotoBase64Pending;

      const btn = el.querySelector('#btnSavePenerimaan');
      btn.disabled = true;
      btn.innerHTML = '<span>Menyimpan...</span>';
      const res = await window.SimApi.api('mbg.penerimaan.save', payload);
      toast(res.message, res.success ? 'success' : 'error');
      if (res.success) await loadBoot(true);
      else { btn.disabled = false; btn.innerHTML = '<span>Simpan Penerimaan Harian</span>'; }
    });

    // Submit Distribusi Batch
    const btnDist = el.querySelector('#btnSaveDistribusiBatch');
    if (btnDist) btnDist.addEventListener('click', async () => {
      const items = [];
      el.querySelectorAll('.salur-input').forEach(inp => {
        items.push({ ID_Kelas: inp.dataset.salurKelas, Porsi_Disalurkan: Number(inp.value) || 0 });
      });
      btnDist.disabled = true;
      btnDist.innerHTML = '<span>Menyimpan...</span>';
      const res = await window.SimApi.api('mbg.distribusi.saveBatch', {
        Tanggal: APP.tanggal,
        ID_Penerimaan: trm.ID_Penerimaan || '',
        items
      });
      toast(res.message, res.success ? 'success' : 'error');
      if (res.success) await loadBoot(true);
      else { btnDist.disabled = false; btnDist.innerHTML = '<span>Simpan Penyaluran Kelas</span>'; }
    });
  }

  // ==========================================================================
  // VIEW 3: CHECKLIST PENERIMAAN SISWA (SMART DEFAULT — 0ms TAP INSTAN)
  // ==========================================================================
  function renderChecklistView() {
    const el = document.getElementById('view-checklist');
    const kelasList = APP.boot.masterKelas || [];
    const isWali = APP.user.Role === 'Wali Kelas' && APP.user.ID_Kelas_Binaan;
    const canVerify = ['Admin Sekolah', 'Wali Kelas', 'Operator MBG'].includes(APP.user.Role);

    if (isWali) {
      APP.checklistKelasId = APP.user.ID_Kelas_Binaan;
    } else if (!APP.checklistKelasId || !kelasList.find(k => k.ID_Kelas === APP.checklistKelasId)) {
      APP.checklistKelasId = kelasList[0]?.ID_Kelas || '';
    }

    const klsObj = kelasList.find(k => k.ID_Kelas === APP.checklistKelasId) || { Nama_Kelas: '-', ID_Kelas: '' };
    const siswaKls = (APP.boot.masterSiswa || []).filter(s => s.ID_Kelas === APP.checklistKelasId && s.Status_Penerima === 'Aktif');
    const logsMap = {};
    (APP.boot.logSiswaHariIni || []).filter(l => l.ID_Kelas === APP.checklistKelasId).forEach(l => { logsMap[l.ID_Siswa] = l; });
    const dist = (APP.boot.distribusiHariIni || []).find(d => d.ID_Kelas === APP.checklistKelasId) || null;

    // Inisialisasi Smart Default Draft (Otomatis "Alergi/Menolak" jika siswa berstatus Menolak MBG)
    siswaKls.forEach(s => {
      if (!APP.checklistDraft[s.ID_Siswa]) {
        const l = logsMap[s.ID_Siswa];
        const menolakMbg = String(s.Status_Kesediaan || 'Menerima') === 'Menolak';
        APP.checklistDraft[s.ID_Siswa] = {
          Status_Terima: l ? l.Status_Terima : (menolakMbg ? 'Alergi/Menolak' : 'Menerima'),
          Keterangan: l ? (l.Keterangan || '') : (menolakMbg ? (s.Alasan_Penolakan || 'Menolak MBG') : '')
        };
      }
    });

    const filteredSiswa = siswaKls.filter(s => {
      const q = APP.checklistSearch.toLowerCase().trim();
      if (!q) return true;
      return s.Nama_Siswa.toLowerCase().includes(q) || String(s.NISN).toLowerCase().includes(q);
    });

    const hitungRekon = () => {
      let menerima = 0, sakit = 0, izin = 0, alpa = 0, alergi = 0;
      siswaKls.forEach(s => {
        const st = APP.checklistDraft[s.ID_Siswa]?.Status_Terima || 'Menerima';
        if (st === 'Menerima') menerima++;
        else if (st === 'Sakit') sakit++;
        else if (st === 'Izin') izin++;
        else if (st === 'Alpa') alpa++;
        else alergi++;
      });
      const disalurkan = dist ? Number(dist.Porsi_Disalurkan) : siswaKls.length;
      const perkiraanSisa = Math.max(0, disalurkan - menerima);
      return { menerima, sakit, izin, alpa, alergi, tidak: sakit + izin + alpa + alergi, disalurkan, perkiraanSisa };
    };

    const rekon = hitungRekon();
    const statuses = [
      { key: 'Menerima', short: 'Terima', activeCls: 'bg-primary text-white' },
      { key: 'Sakit', short: 'Sakit', activeCls: 'bg-tertiary text-white' },
      { key: 'Izin', short: 'Izin', activeCls: 'bg-secondary text-white' },
      { key: 'Alpa', short: 'Alpa', activeCls: 'bg-error text-white' },
      { key: 'Alergi/Menolak', short: 'Alergi', activeCls: 'bg-amber-citrus text-white' }
    ];

    el.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <!-- Daftar Siswa -->
        <section class="lg:col-span-8 bg-surface rounded-2xl border border-outline-variant p-4 lg:p-6 shadow-sm flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            ${!isWali ? `
              <select id="chkSelectKelas" class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-canvas font-label text-sm font-bold text-on-surface">
                ${kelasList.map(k => `<option value="${esc(k.ID_Kelas)}" ${k.ID_Kelas === APP.checklistKelasId ? 'selected' : ''}>Kelas ${esc(k.Nama_Kelas)} (${k.Jumlah_Siswa_Aktif} siswa)</option>`).join('')}
              </select>
            ` : `<span class="px-3.5 py-2 rounded-xl bg-navy-shell text-white font-label text-sm font-bold">Kelas Binaan: ${esc(klsObj.Nama_Kelas)}</span>`}

            <label class="relative flex items-center flex-1 min-w-[200px]">
              <span class="material-symbols-outlined absolute left-3 text-outline text-xl">search</span>
              <input id="chkSearchInput" type="search" value="${esc(APP.checklistSearch)}" placeholder="Cari nama siswa atau NISN..."
                class="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-outline-variant bg-canvas text-sm focus:border-primary focus:ring-1 focus:ring-primary">
            </label>

            <span id="chkCounterPill" class="px-3 py-1.5 rounded-full bg-primary-container text-on-primary-container font-label text-xs font-bold tabular-nums">
              ${rekon.menerima} / ${siswaKls.length} Menerima
            </span>

            ${canVerify ? `
              <button id="btnGoKelolaSiswa" type="button" class="min-h-[40px] px-3.5 rounded-xl bg-secondary-container text-on-secondary-container hover:bg-secondary hover:text-white font-label text-xs font-semibold inline-flex items-center gap-1.5 transition-colors">
                <span class="material-symbols-outlined text-base">edit_document</span>
                <span>Edit Siswa & Surat Pernyataan</span>
              </button>
            ` : ''}
          </div>

          <div id="chkStudentList" class="divide-y divide-outline-variant border border-outline-variant rounded-xl overflow-hidden">
            ${filteredSiswa.length ? filteredSiswa.map(s => {
              const curSt = APP.checklistDraft[s.ID_Siswa]?.Status_Terima || 'Menerima';
              const hasAlergi = !!s.Catatan_Khusus;
              const isMenolakMbg = String(s.Status_Kesediaan || 'Menerima') === 'Menolak';
              const rowBg = isMenolakMbg ? 'bg-error-container/40' : hasAlergi ? 'bg-tertiary-container/70' : 'bg-surface';
              return `
                <div data-student-row="${esc(s.ID_Siswa)}" class="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${rowBg}">
                  <div class="flex items-center gap-3 min-w-0">
                    <div class="w-10 h-10 rounded-full ${isMenolakMbg ? 'bg-error text-white' : hasAlergi ? 'bg-white text-on-tertiary-container' : curSt === 'Menerima' ? 'bg-primary-container text-on-primary-container' : 'bg-surface-muted text-on-surface-muted'} flex items-center justify-center font-label text-sm font-bold shrink-0">
                      ${initials(s.Nama_Siswa)}
                    </div>
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <p class="font-label text-sm font-bold ${hasAlergi && !isMenolakMbg ? 'text-on-tertiary-container' : 'text-on-surface'} truncate">${esc(s.Nama_Siswa)}</p>
                        ${isMenolakMbg ? '<span class="px-2 py-0.5 rounded-full bg-error text-white font-label text-[11px] font-semibold">Menolak MBG</span>' : ''}
                        ${hasAlergi ? `<span class="px-2 py-0.5 rounded-full bg-tertiary text-white font-label text-[11px] font-semibold">${esc(s.Catatan_Khusus)}</span>` : ''}
                        ${canVerify ? `<button type="button" data-quick-edit-siswa="${esc(s.ID_Siswa)}" title="Edit Siswa & Surat Pernyataan" class="p-1 rounded-md text-outline hover:text-secondary hover:bg-white/70 inline-flex items-center"><span class="material-symbols-outlined text-base">edit</span></button>` : ''}
                      </div>
                      <p class="font-mono text-xs ${hasAlergi && !isMenolakMbg ? 'text-on-tertiary-container/80' : 'text-outline'}">
                        NISN: ${esc(s.NISN || '-')}
                        ${isMenolakMbg && s.Alasan_Penolakan ? ` · <span class="font-body text-error">${esc(s.Alasan_Penolakan)}</span>` : ''}
                      </p>
                    </div>
                  </div>

                  <div class="grid grid-cols-5 sm:flex items-center gap-1.5 shrink-0">
                    ${statuses.map(st => `
                      <button type="button" data-chk-id="${esc(s.ID_Siswa)}" data-chk-st="${st.key}" ${!canVerify ? 'disabled' : ''}
                        class="chk-btn min-h-[42px] px-2 sm:px-3 rounded-lg font-label text-xs font-semibold ${curSt === st.key ? st.activeCls : (hasAlergi ? 'bg-white text-on-surface hover:bg-surface-muted' : 'bg-surface-muted text-on-surface-muted hover:bg-outline-variant/60')}">
                        ${st.short}
                      </button>
                    `).join('')}
                  </div>
                </div>
              `;
            }).join('') : '<p class="p-6 text-center text-sm text-on-surface-muted">Tidak ada siswa yang cocok dengan pencarian.</p>'}
          </div>
        </section>

        <!-- Panel Rekonsiliasi Real-Time & Verifikasi -->
        <aside class="lg:col-span-4 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-4 lg:sticky lg:top-24">
          <div class="flex items-center justify-between">
            <h2 class="font-headline text-base font-bold text-on-surface">Rekonsiliasi Kelas ${esc(klsObj.Nama_Kelas)}</h2>
            ${dist?.Status_Verifikasi ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-label font-semibold ${dist.Status_Verifikasi === 'Terverifikasi' ? 'bg-primary-container text-on-primary-container' : dist.Status_Verifikasi === 'Selisih' ? 'bg-error-container text-on-error-container' : 'bg-tertiary-container text-on-tertiary-container'}">${esc(dist.Status_Verifikasi)}</span>` : ''}
          </div>

          <div id="chkRekonCard" class="bg-canvas rounded-xl p-4 flex flex-col gap-2.5 border border-outline-variant text-sm tabular-nums">
            <div class="flex justify-between">
              <span class="text-on-surface-muted">Porsi Disalurkan</span>
              <strong id="rekDisalurkan" class="font-label">${rekon.disalurkan} Porsi</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-on-surface-muted">Siswa Menerima</span>
              <strong id="rekMenerima" class="font-label text-primary">${rekon.menerima} Siswa</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-on-surface-muted">Tidak Menerima</span>
              <strong id="rekTidak" class="font-label text-tertiary">${rekon.tidak} Siswa</strong>
            </div>
            <div class="pt-2.5 border-t border-outline-variant flex justify-between font-label font-bold text-base">
              <span>Perkiraan Porsi Sisa</span>
              <span id="rekSisaEst" class="text-secondary">${rekon.perkiraanSisa} Porsi</span>
            </div>
          </div>

          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Porsi Sisa Aktual di Kelas</span>
            <input id="chkPorsiSisa" type="number" min="0" value="${dist && dist.Status_Verifikasi !== 'Menunggu Verifikasi' ? Number(dist.Porsi_Sisa) : rekon.perkiraanSisa}" ${!canVerify ? 'disabled' : ''}
              class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-surface text-sm font-bold tabular-nums">
          </label>

          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Tindak Lanjut Porsi Sisa</span>
            <select id="chkTindakLanjut" ${!canVerify ? 'disabled' : ''} class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-surface text-sm">
              ${['Dikembalikan ke Petugas MBG', 'Dialihkan ke Kelas Lain', 'Dialihkan ke Petugas Piket/Guru', 'Tidak ada porsi sisa'].map(opt => `<option ${(dist?.Tindak_Lanjut_Sisa === opt) ? 'selected' : ''}>${opt}</option>`).join('')}
            </select>
          </label>

          ${canVerify ? `
            <button id="btnVerifyKelas" type="button" class="w-full min-h-[48px] rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors">
              <span class="material-symbols-outlined text-xl">verified</span>
              <span>Simpan & Verifikasi Kelas</span>
            </button>
          ` : ''}
        </aside>
      </div>
    `;

    // Event: Ganti Kelas (instan 0ms)
    const selKls = el.querySelector('#chkSelectKelas');
    if (selKls) selKls.addEventListener('change', () => {
      APP.checklistKelasId = selKls.value;
      APP.checklistDraft = {};
      renderChecklistView();
    });

    // Event: Cari Siswa (instan 0ms, jaga fokus input)
    const inpSearch = el.querySelector('#chkSearchInput');
    if (inpSearch) inpSearch.addEventListener('input', () => {
      APP.checklistSearch = inpSearch.value;
      const pos = inpSearch.selectionStart;
      renderChecklistView();
      const newInp = document.getElementById('chkSearchInput');
      if (newInp) { newInp.focus(); newInp.setSelectionRange(pos, pos); }
    });

    // Event: Pintasan ke Edit Siswa & Surat Pernyataan
    const btnGoSiswa = el.querySelector('#btnGoKelolaSiswa');
    if (btnGoSiswa) btnGoSiswa.addEventListener('click', () => {
      APP.masterTab = 'siswa';
      navigateTo('master');
    });
    el.querySelectorAll('[data-quick-edit-siswa]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = (APP.boot.masterSiswa || []).find(s => s.ID_Siswa === btn.dataset.quickEditSiswa);
        if (target) openSiswaFormModal(target);
      });
    });

    // Event: Klik Tombol Status Siswa (0ms instant update tanpa re-render penuh!)
    el.querySelectorAll('[data-chk-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.chkId;
        const st = btn.dataset.chkSt;
        APP.checklistDraft[sid] = { ...(APP.checklistDraft[sid] || {}), Status_Terima: st };

        // Update warna tombol di baris ini secara instan (< 2ms)
        const row = el.querySelector(`[data-student-row="${sid}"]`);
        const isAlergiRow = row.classList.contains('bg-tertiary-container/70');
        row.querySelectorAll('[data-chk-id]').forEach(b => {
          const def = statuses.find(x => x.key === b.dataset.chkSt);
          b.className = `chk-btn min-h-[42px] px-2 sm:px-3 rounded-lg font-label text-xs font-semibold ${b.dataset.chkSt === st ? def.activeCls : (isAlergiRow ? 'bg-white text-on-surface hover:bg-surface-muted' : 'bg-surface-muted text-on-surface-muted hover:bg-outline-variant/60')}`;
        });

        // Update angka rekonsiliasi secara instan
        const r = hitungRekon();
        el.querySelector('#chkCounterPill').textContent = `${r.menerima} / ${siswaKls.length} Menerima`;
        el.querySelector('#rekMenerima').textContent = `${r.menerima} Siswa`;
        el.querySelector('#rekTidak').textContent = `${r.tidak} Siswa`;
        el.querySelector('#rekSisaEst').textContent = `${r.perkiraanSisa} Porsi`;
        el.querySelector('#chkPorsiSisa').value = r.perkiraanSisa;
      });
    });

    // Event: Simpan & Verifikasi Kelas (Optimistic UI)
    const btnVerif = el.querySelector('#btnVerifyKelas');
    if (btnVerif) btnVerif.addEventListener('click', async () => {
      const entries = siswaKls.map(s => ({
        ID_Siswa: s.ID_Siswa,
        Status_Terima: APP.checklistDraft[s.ID_Siswa]?.Status_Terima || 'Menerima',
        Keterangan: APP.checklistDraft[s.ID_Siswa]?.Keterangan || ''
      }));
      const porsiSisa = Number(el.querySelector('#chkPorsiSisa').value) || 0;
      const tindakLanjut = el.querySelector('#chkTindakLanjut').value;

      btnVerif.disabled = true;
      btnVerif.innerHTML = '<span>Menyimpan & Memverifikasi...</span>';
      const res = await window.SimApi.api('mbg.checklist.save', {
        Tanggal: APP.tanggal,
        ID_Kelas: APP.checklistKelasId,
        entries,
        Porsi_Sisa: porsiSisa,
        Tindak_Lanjut_Sisa: tindakLanjut
      });
      toast(res.message, res.success ? (res.data?.selisih ? 'warning' : 'success') : 'error');
      if (res.success) {
        APP.checklistDraft = {};
        await loadBoot(true);
      } else {
        btnVerif.disabled = false;
        btnVerif.innerHTML = '<span class="material-symbols-outlined text-xl">verified</span><span>Simpan & Verifikasi Kelas</span>';
      }
    });
  }

  // ==========================================================================
  // VIEW 4: LAPORAN & REKONSILIASI (HARIAN / MINGGUAN / BULANAN + EXCEL/PDF)
  // ==========================================================================
  async function renderLaporanView() {
    const el = document.getElementById('view-laporan');
    const ls = APP.laporanState;
    const kelasList = APP.boot.masterKelas || [];
    const isWali = APP.user.Role === 'Wali Kelas' && APP.user.ID_Kelas_Binaan;
    if (isWali) ls.idKelas = APP.user.ID_Kelas_Binaan;

    const res = await window.SimApi.api('mbg.laporan.get', {
      mode: ls.mode,
      tanggal: APP.tanggal,
      idKelas: ls.idKelas,
      status: ls.status,
      search: ls.search
    });
    ls.data = res.data || { periode: {}, ringkasan: {}, distribusi: [], logSiswa: [] };
    const r = ls.data.ringkasan || {};

    el.innerHTML = `
      <div class="flex flex-col gap-5">
        <!-- Filter Bar & Tombol Ekspor -->
        <section class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm flex flex-col gap-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Periode Laporan</span>
              <select id="lapMode" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
                <option value="harian" ${ls.mode === 'harian' ? 'selected' : ''}>Harian (${APP.tanggal})</option>
                <option value="mingguan" ${ls.mode === 'mingguan' ? 'selected' : ''}>Mingguan (7 Hari Terakhir)</option>
                <option value="bulanan" ${ls.mode === 'bulanan' ? 'selected' : ''}>Bulanan (${APP.tanggal.slice(0, 7)})</option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Filter Kelas</span>
              <select id="lapKelas" ${isWali ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
                <option value="">Semua Kelas (${kelasList.length})</option>
                ${kelasList.map(k => `<option value="${esc(k.ID_Kelas)}" ${ls.idKelas === k.ID_Kelas ? 'selected' : ''}>${esc(k.Nama_Kelas)}</option>`).join('')}
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Status Rekonsiliasi</span>
              <select id="lapStatus" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
                <option value="" ${!ls.status ? 'selected' : ''}>Semua Status</option>
                <option value="Sesuai" ${ls.status === 'Sesuai' ? 'selected' : ''}>Sesuai (Selisih = 0)</option>
                <option value="Selisih" ${ls.status === 'Selisih' ? 'selected' : ''}>Ada Selisih</option>
                <option value="Menunggu Verifikasi" ${ls.status === 'Menunggu Verifikasi' ? 'selected' : ''}>Menunggu Verifikasi</option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Cari Siswa / NISN</span>
              <input id="lapSearch" type="search" value="${esc(ls.search)}" placeholder="Nama atau NISN..." class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
            </label>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant">
            <div class="flex gap-1.5">
              <button type="button" data-lap-tab="kelas" class="min-h-[38px] px-3.5 rounded-xl font-label text-xs font-semibold ${ls.tab === 'kelas' ? 'bg-navy-shell text-white' : 'bg-surface-muted text-on-surface-muted'}">Rekap Per Kelas (${ls.data.distribusi.length})</button>
              <button type="button" data-lap-tab="siswa" class="min-h-[38px] px-3.5 rounded-xl font-label text-xs font-semibold ${ls.tab === 'siswa' ? 'bg-navy-shell text-white' : 'bg-surface-muted text-on-surface-muted'}">Riwayat Per Siswa (${ls.data.logSiswa.length})</button>
            </div>
            <div class="flex flex-wrap gap-2">
              <button id="btnExportExcel" type="button" class="min-h-[40px] px-4 rounded-xl bg-surface-muted hover:bg-secondary-container text-on-surface font-label text-xs font-semibold inline-flex items-center gap-1.5">
                <span class="material-symbols-outlined text-lg">table_view</span>
                <span>Unduh Excel (CSV)</span>
              </button>
              <button id="btnPrintPdf" type="button" class="min-h-[40px] px-4 rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-xs font-semibold inline-flex items-center gap-1.5">
                <span class="material-symbols-outlined text-lg">picture_as_pdf</span>
                <span>Cetak PDF Resmi</span>
              </button>
            </div>
          </div>
        </section>

        <!-- 3 Kartu Rekonsiliasi -->
        <section class="grid grid-cols-1 md:grid-cols-3 gap-4 tabular-nums">
          <div class="bg-surface rounded-2xl border ${r.selisihSekolah ? 'border-coral-red' : 'border-outline-variant'} p-4 shadow-sm">
            <p class="font-label text-xs font-semibold text-on-surface-muted">Rekonsiliasi Tingkat Sekolah</p>
            <p class="font-headline text-lg font-bold mt-1 ${r.selisihSekolah ? 'text-error' : 'text-primary'}">${r.selisihSekolah ? `Selisih ${r.selisihSekolah} Porsi` : 'Sesuai (Selisih = 0)'}</p>
            <p class="text-xs text-outline mt-1">${r.porsiDiterima || 0} diterima − ${r.porsiRusakAwal || 0} rusak − ${r.porsiDisalurkan || 0} disalurkan</p>
          </div>
          <div class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm">
            <p class="font-label text-xs font-semibold text-on-surface-muted">Total Siswa Menerima & Sisa</p>
            <p class="font-headline text-lg font-bold text-on-surface mt-1">${r.siswaMenerima || 0} Siswa · ${r.porsiSisa || 0} Sisa</p>
            <p class="text-xs text-outline mt-1">${r.tidakMenerima || 0} siswa tidak menerima pada periode ini</p>
          </div>
          <div class="bg-surface rounded-2xl border ${r.totalSelisihKelas ? 'border-coral-red' : 'border-outline-variant'} p-4 shadow-sm">
            <p class="font-label text-xs font-semibold ${r.totalSelisihKelas ? 'text-error' : 'text-on-surface-muted'}">Selisih Tingkat Kelas</p>
            <p class="font-headline text-lg font-bold mt-1 ${r.totalSelisihKelas ? 'text-error' : 'text-primary'}">${r.totalSelisihKelas || 0} Porsi</p>
            <p class="text-xs text-outline mt-1">${r.totalSelisihKelas ? 'Perlu validasi Operator MBG' : 'Semua kelas telah rekonsiliasi'}</p>
          </div>
        </section>

        <!-- Tabel Laporan -->
        <section class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-x-auto">
          ${ls.tab === 'kelas' ? `
            <table class="w-full text-left border-collapse text-sm">
              <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                <tr>
                  <th class="px-4 py-3">Tanggal</th>
                  <th class="px-4 py-3">Kelas</th>
                  <th class="px-4 py-3 text-right">Disalurkan</th>
                  <th class="px-4 py-3 text-right">Menerima</th>
                  <th class="px-4 py-3 text-right">Tidak Terima</th>
                  <th class="px-4 py-3 text-right">Porsi Sisa</th>
                  <th class="px-4 py-3">Tindak Lanjut Sisa</th>
                  <th class="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant tabular-nums">
                ${ls.data.distribusi.length ? ls.data.distribusi.map(d => `
                  <tr class="hover:bg-canvas/60">
                    <td class="px-4 py-3 font-mono text-xs">${esc(d.Tanggal)}</td>
                    <td class="px-4 py-3 font-label font-bold">${esc(d.Nama_Kelas)}</td>
                    <td class="px-4 py-3 text-right">${d.Porsi_Disalurkan}</td>
                    <td class="px-4 py-3 text-right font-semibold text-primary">${d.Total_Menerima}</td>
                    <td class="px-4 py-3 text-right">${d.Total_Tidak_Menerima}</td>
                    <td class="px-4 py-3 text-right">${d.Porsi_Sisa}</td>
                    <td class="px-4 py-3 text-xs text-on-surface-muted">${esc(d.Tindak_Lanjut_Sisa || '-')}</td>
                    <td class="px-4 py-3">
                      <span class="px-2.5 py-0.5 rounded-full font-label text-xs font-semibold ${d.Selisih ? 'bg-error-container text-on-error-container' : d.Status_Verifikasi === 'Terverifikasi' ? 'bg-primary-container text-on-primary-container' : 'bg-tertiary-container text-on-tertiary-container'}">
                        ${d.Selisih ? `Selisih ${d.Selisih}` : esc(d.Status_Verifikasi)}
                      </span>
                    </td>
                  </tr>
                `).join('') : '<tr><td colspan="8" class="px-4 py-8 text-center text-on-surface-muted">Belum ada data distribusi pada periode ini.</td></tr>'}
              </tbody>
            </table>
          ` : `
            <table class="w-full text-left border-collapse text-sm">
              <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                <tr>
                  <th class="px-4 py-3">Tanggal</th>
                  <th class="px-4 py-3">Kelas</th>
                  <th class="px-4 py-3">NISN</th>
                  <th class="px-4 py-3">Nama Siswa</th>
                  <th class="px-4 py-3">Status Terima</th>
                  <th class="px-4 py-3">Keterangan</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant">
                ${ls.data.logSiswa.length ? ls.data.logSiswa.map(l => `
                  <tr class="hover:bg-canvas/60">
                    <td class="px-4 py-3 font-mono text-xs">${esc(l.Tanggal)}</td>
                    <td class="px-4 py-3 font-label font-semibold">${esc(l.Nama_Kelas)}</td>
                    <td class="px-4 py-3 font-mono text-xs text-outline">${esc(l.NISN)}</td>
                    <td class="px-4 py-3 font-label font-semibold">${esc(l.Nama_Siswa)}</td>
                    <td class="px-4 py-3">
                      <span class="px-2.5 py-0.5 rounded-full font-label text-xs font-semibold ${l.Status_Terima === 'Menerima' ? 'bg-primary-container text-on-primary-container' : l.Status_Terima === 'Alpa' ? 'bg-error-container text-on-error-container' : 'bg-tertiary-container text-on-tertiary-container'}">
                        ${esc(l.Status_Terima)}
                      </span>
                    </td>
                    <td class="px-4 py-3 text-xs text-on-surface-muted">${esc(l.Keterangan || '-')}</td>
                  </tr>
                `).join('') : '<tr><td colspan="6" class="px-4 py-8 text-center text-on-surface-muted">Tidak ada riwayat siswa pada filter ini.</td></tr>'}
              </tbody>
            </table>
          `}
        </section>
      </div>
    `;

    el.querySelector('#lapMode').addEventListener('change', (e) => { ls.mode = e.target.value; renderLaporanView(); });
    el.querySelector('#lapKelas').addEventListener('change', (e) => { ls.idKelas = e.target.value; renderLaporanView(); });
    el.querySelector('#lapStatus').addEventListener('change', (e) => { ls.status = e.target.value; renderLaporanView(); });
    el.querySelector('#lapSearch').addEventListener('change', (e) => { ls.search = e.target.value; ls.tab = 'siswa'; renderLaporanView(); });
    el.querySelectorAll('[data-lap-tab]').forEach(b => b.addEventListener('click', () => { ls.tab = b.dataset.lapTab; renderLaporanView(); }));
    el.querySelector('#btnExportExcel').addEventListener('click', () => window.SimExport.exportLaporanExcel(ls.data, ls.tab));
    el.querySelector('#btnPrintPdf').addEventListener('click', () => window.SimExport.printLaporanPdfResmi(ls.data, APP.boot.pengaturan));
  }

  // ==========================================================================
  // MODAL TAMBAH / EDIT DATA SISWA + KESEDIAAN MBG + SURAT PERNYATAAN (ADMIN & WALI KELAS)
  // ==========================================================================
  function openSiswaFormModal(siswaObj = null) {
    const isEdit = !!siswaObj;
    const isWali = APP.user.Role === 'Wali Kelas' && !!APP.user.ID_Kelas_Binaan;
    const klsList = APP.boot.masterKelas || [];
    const s = siswaObj || {
      ID_Siswa: '', NISN: '', Nama_Siswa: '', Jenis_Kelamin: 'L',
      ID_Kelas: isWali ? APP.user.ID_Kelas_Binaan : (klsList[0]?.ID_Kelas || ''),
      Status_Penerima: 'Aktif', Catatan_Khusus: '',
      Status_Kesediaan: 'Menerima', Alasan_Penolakan: '',
      Nama_Ortu: '', No_HP_Ortu: '', Status_Surat_Pernyataan: 'Belum Ada', Foto_Surat_URL: ''
    };
    let fotoSuratBase64 = '';
    const isMenolakInit = String(s.Status_Kesediaan || 'Menerima') === 'Menolak';

    openModal(isEdit ? `Edit Siswa — ${s.Nama_Siswa}` : 'Tambah Siswa Baru', `
      <form id="modalSiswaForm" class="flex flex-col gap-3.5">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Nama Lengkap Siswa</span>
            <input name="Nama_Siswa" required value="${esc(s.Nama_Siswa)}" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-semibold">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">NISN</span>
            <input name="NISN" value="${esc(s.NISN)}" ${isWali && isEdit ? 'readonly' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono">
          </label>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">L / P</span>
            <select name="Jenis_Kelamin" ${isWali && isEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
              <option value="L" ${s.Jenis_Kelamin !== 'P' ? 'selected' : ''}>Laki-laki (L)</option>
              <option value="P" ${s.Jenis_Kelamin === 'P' ? 'selected' : ''}>Perempuan (P)</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Kelas</span>
            <select name="ID_Kelas" required ${isWali ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
              ${klsList.map(k => `<option value="${esc(k.ID_Kelas)}" ${k.ID_Kelas === s.ID_Kelas ? 'selected' : ''}>${esc(k.Nama_Kelas)}</option>`).join('')}
            </select>
          </label>
          ${!isWali ? `
            <label class="col-span-2 sm:col-span-1 flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Status Siswa</span>
              <select name="Status_Penerima" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
                ${['Aktif', 'Pindah', 'Nonaktif'].map(st => `<option ${s.Status_Penerima === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </label>
          ` : ''}
        </div>

        <label class="flex flex-col gap-1">
          <span class="font-label text-xs font-semibold">Catatan Alergi / Pantangan Makanan</span>
          <input name="Catatan_Khusus" value="${esc(s.Catatan_Khusus || '')}" placeholder="Contoh: Alergi Kacang, Alergi Udang, Intoleransi Susu..." class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
        </label>

        <!-- Pendataan Kesediaan MBG (Menerima / Menolak) -->
        <div class="p-3.5 rounded-xl border border-outline-variant bg-canvas flex flex-col gap-3">
          <div class="flex flex-col gap-1.5">
            <span class="font-label text-xs font-bold text-navy-shell dark:text-white">Pendataan Kesediaan Program MBG</span>
            <input type="hidden" name="Status_Kesediaan" id="inpStatusKesediaan" value="${isMenolakInit ? 'Menolak' : 'Menerima'}">
            <div class="grid grid-cols-2 gap-2">
              <button type="button" data-kesediaan-opt="Menerima"
                class="min-h-[44px] rounded-xl font-label text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 border transition-colors ${!isMenolakInit ? 'bg-primary text-white border-primary' : 'bg-surface text-on-surface-muted border-outline-variant'}">
                <span class="material-symbols-outlined text-lg">check_circle</span>
                <span>Menerima MBG</span>
              </button>
              <button type="button" data-kesediaan-opt="Menolak"
                class="min-h-[44px] rounded-xl font-label text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 border transition-colors ${isMenolakInit ? 'bg-error text-white border-error' : 'bg-surface text-on-surface-muted border-outline-variant'}">
                <span class="material-symbols-outlined text-lg">cancel</span>
                <span>Menolak MBG</span>
              </button>
            </div>
          </div>

          <label id="wrapAlasanTolak" class="${isMenolakInit ? '' : 'hidden'} flex flex-col gap-1">
            <span class="font-label text-xs font-semibold text-error">Alasan Menolak Program MBG</span>
            <input name="Alasan_Penolakan" value="${esc(s.Alasan_Penolakan || '')}" placeholder="Contoh: Alergi berat / Membawa bekal khusus dari rumah..." class="min-h-[42px] px-3 rounded-xl border border-coral-red/60 bg-surface text-sm">
          </label>

          <!-- Identitas Orang Tua / Wali & Surat Pernyataan -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-outline-variant">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Nama Orang Tua / Wali Siswa</span>
              <input name="Nama_Ortu" value="${esc(s.Nama_Ortu || '')}" placeholder="Untuk kolom TTD surat pernyataan..." class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-surface text-sm">
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">No. HP Orang Tua (Opsional)</span>
              <input name="No_HP_Ortu" value="${esc(s.No_HP_Ortu || '')}" placeholder="08xxxxxxxxxx" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-surface text-sm font-mono">
            </label>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Status Surat Pernyataan (TTD Siswa & Ortu)</span>
              <select name="Status_Surat_Pernyataan" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-surface text-sm">
                ${['Belum Ada', 'Sudah Dicetak', 'Sudah Ditandatangani'].map(st => `<option ${(s.Status_Surat_Pernyataan || 'Belum Ada') === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </label>
            <button id="btnCetakSuratModal" type="button" class="min-h-[42px] px-3.5 rounded-xl bg-secondary hover:bg-navy-shell text-white font-label text-xs font-semibold inline-flex items-center justify-center gap-1.5">
              <span class="material-symbols-outlined text-base">print</span>
              <span>Cetak Surat Pernyataan</span>
            </button>
          </div>

          <div class="flex flex-col gap-1.5">
            <span class="font-label text-xs font-semibold">Unggah Foto/Scan Surat Pernyataan Bertanda Tangan (Opsional)</span>
            <div id="previewSuratWrap" class="${s.Foto_Surat_URL ? '' : 'hidden'}">
              <img id="previewSuratImg" src="${esc(s.Foto_Surat_URL || '')}" alt="Bukti Surat Pernyataan" class="w-full max-h-40 object-contain rounded-lg border border-outline-variant bg-white">
            </div>
            <label class="min-h-[42px] px-3 rounded-xl border border-dashed border-outline hover:border-primary bg-surface flex items-center justify-center gap-2 cursor-pointer text-xs font-label font-semibold text-on-surface-muted">
              <span class="material-symbols-outlined text-base text-primary">upload_file</span>
              <span id="lblFotoSurat">Ambil Foto / Pilih Scan Surat Bertanda Tangan</span>
              <input id="inpFotoSurat" type="file" accept="image/*" capture="environment" class="hidden">
            </label>
          </div>
        </div>

        <button id="btnSubmitSiswa" type="submit" class="min-h-[46px] rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-sm font-semibold inline-flex items-center justify-center gap-2">
          <span class="material-symbols-outlined text-lg">save</span>
          <span>Simpan Perubahan Siswa</span>
        </button>
      </form>
    `);

    const form = document.getElementById('modalSiswaForm');

    // Toggle Menerima vs Menolak instan 0ms
    form.querySelectorAll('[data-kesediaan-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.kesediaanOpt;
        form.querySelector('#inpStatusKesediaan').value = val;
        const isTolak = val === 'Menolak';
        form.querySelector('#wrapAlasanTolak').classList.toggle('hidden', !isTolak);
        form.querySelectorAll('[data-kesediaan-opt]').forEach(b => {
          const active = b.dataset.kesediaanOpt === val;
          b.className = `min-h-[44px] rounded-xl font-label text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 border transition-colors ${active ? (val === 'Menolak' ? 'bg-error text-white border-error' : 'bg-primary text-white border-primary') : 'bg-surface text-on-surface-muted border-outline-variant'}`;
        });
      });
    });

    // Kompresi foto surat di browser sebelum kirim
    form.querySelector('#inpFotoSurat').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        fotoSuratBase64 = await window.SimApi.compressImageFile(f, 1200, 0.78);
        form.querySelector('#previewSuratImg').src = fotoSuratBase64;
        form.querySelector('#previewSuratWrap').classList.remove('hidden');
        form.querySelector('#lblFotoSurat').textContent = `Scan surat siap diunggah (~${Math.round(fotoSuratBase64.length * 0.75 / 1024)} KB)`;
        form.querySelector('[name="Status_Surat_Pernyataan"]').value = 'Sudah Ditandatangani';
      } catch {
        toast('Gagal memproses foto surat.', 'error');
      }
    });

    // Cetak Surat Pernyataan langsung dengan data form terkini
    form.querySelector('#btnCetakSuratModal').addEventListener('click', () => {
      const fd = new FormData(form);
      const previewSiswa = {
        ...s,
        ...Object.fromEntries(fd.entries()),
        ID_Kelas: isWali ? APP.user.ID_Kelas_Binaan : (fd.get('ID_Kelas') || s.ID_Kelas)
      };
      const kObj = klsList.find(k => k.ID_Kelas === previewSiswa.ID_Kelas) || {};
      if (form.querySelector('[name="Status_Surat_Pernyataan"]').value === 'Belum Ada') {
        form.querySelector('[name="Status_Surat_Pernyataan"]').value = 'Sudah Dicetak';
      }
      window.SimExport.printSuratPernyataanSiswa(previewSiswa, kObj, APP.boot.pengaturan);
    });

    // Submit Simpan
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const payload = Object.fromEntries(fd.entries());
      payload.ID_Siswa = s.ID_Siswa || '';
      payload.ID_Kelas = isWali ? APP.user.ID_Kelas_Binaan : (payload.ID_Kelas || s.ID_Kelas);
      payload.Foto_Surat_URL = s.Foto_Surat_URL || '';
      if (fotoSuratBase64) payload.Foto_Surat_Base64 = fotoSuratBase64;

      const btn = form.querySelector('#btnSubmitSiswa');
      btn.disabled = true;
      btn.innerHTML = '<span>Menyimpan...</span>';

      const res = await window.SimApi.api('mbg.master.siswa.save', payload);
      toast(res.message, res.success ? 'success' : 'error');
      if (res.success) {
        closeModal();
        APP.checklistDraft = {};
        await loadBoot(true);
      } else {
        btn.disabled = false;
        btn.innerHTML = '<span class="material-symbols-outlined text-lg">save</span><span>Simpan Perubahan Siswa</span>';
      }
    });
  }

  // ==========================================================================
  // VIEW 6: MASTER DATA & PENDATAAN KESEDIAAN SISWA (ADMIN, OPERATOR & WALI KELAS)
  // ==========================================================================
  async function renderMasterView() {
    const el = document.getElementById('view-master');
    const isAdmin = APP.user.Role === 'Admin Sekolah';
    const isWali = APP.user.Role === 'Wali Kelas' && !!APP.user.ID_Kelas_Binaan;
    const canEditSiswa = ['Admin Sekolah', 'Operator MBG', 'Wali Kelas'].includes(APP.user.Role);

    if (isWali) APP.masterTab = 'siswa';
    if (isAdmin && !APP.usersCache) {
      const ur = await window.SimApi.api('mbg.users.list', {});
      APP.usersCache = ur.data || [];
    }

    const allSiswa = APP.boot.masterSiswa || [];
    const tabs = [
      { id: 'siswa', label: isWali ? `Siswa Kelas Binaan (${allSiswa.length})` : `Data Siswa & Surat (${allSiswa.length})`, icon: 'school' },
      ...(!isWali ? [{ id: 'kelas', label: `Data Kelas (${(APP.boot.masterKelas || []).length})`, icon: 'meeting_room' }] : []),
      ...(isAdmin ? [{ id: 'users', label: `Akun Pengguna (${(APP.usersCache || []).length})`, icon: 'manage_accounts' }] : [])
    ];

    el.innerHTML = `
      <div class="flex flex-col gap-5">
        ${tabs.length > 1 ? `
          <div class="bg-surface rounded-2xl border border-outline-variant p-2 flex flex-wrap gap-1.5 shadow-sm">
            ${tabs.map(t => `
              <button type="button" data-ms-tab="${t.id}"
                class="min-h-[42px] px-4 rounded-xl font-label text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 ${APP.masterTab === t.id ? 'bg-navy-shell text-white' : 'text-on-surface-muted hover:bg-surface-muted'}">
                <span class="material-symbols-outlined text-lg">${t.icon}</span>
                <span>${t.label}</span>
              </button>
            `).join('')}
          </div>
        ` : ''}
        <div id="masterTabBody"></div>
      </div>
    `;

    el.querySelectorAll('[data-ms-tab]').forEach(b => b.addEventListener('click', () => { APP.masterTab = b.dataset.msTab; renderMasterView(); }));
    const body = el.querySelector('#masterTabBody');

    if (APP.masterTab === 'siswa') {
      const klsList = APP.boot.masterKelas || [];
      const kMap = {}; klsList.forEach(k => { kMap[k.ID_Kelas] = k; });
      const mf = APP.masterFilter;
      if (isWali) mf.idKelas = APP.user.ID_Kelas_Binaan;

      const scopedSiswa = allSiswa.filter(s => !mf.idKelas || s.ID_Kelas === mf.idKelas);
      const cntMenerima = scopedSiswa.filter(s => String(s.Status_Kesediaan || 'Menerima') !== 'Menolak').length;
      const cntMenolak = scopedSiswa.filter(s => String(s.Status_Kesediaan || 'Menerima') === 'Menolak').length;
      const cntSuratTtd = scopedSiswa.filter(s => s.Status_Surat_Pernyataan === 'Sudah Ditandatangani').length;

      const filtered = scopedSiswa.filter(s => {
        const q = mf.search.toLowerCase().trim();
        if (q && !String(s.Nama_Siswa).toLowerCase().includes(q) && !String(s.NISN || '').toLowerCase().includes(q) && !String(s.Catatan_Khusus || '').toLowerCase().includes(q)) return false;
        if (mf.kesediaan && String(s.Status_Kesediaan || 'Menerima') !== mf.kesediaan) return false;
        if (mf.surat && String(s.Status_Surat_Pernyataan || 'Belum Ada') !== mf.surat) return false;
        return true;
      });

      body.innerHTML = `
        <div class="flex flex-col gap-4">
          <!-- 4 Kartu Ringkasan Kesediaan & Surat Pernyataan -->
          <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm">
              <p class="text-xs text-on-surface-muted">Total Siswa</p>
              <p class="font-headline text-2xl font-bold text-on-surface mt-0.5">${scopedSiswa.length}</p>
            </div>
            <div class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm">
              <p class="text-xs text-on-surface-muted">Menerima MBG</p>
              <p class="font-headline text-2xl font-bold text-primary mt-0.5">${cntMenerima}</p>
            </div>
            <div class="bg-surface rounded-2xl border ${cntMenolak > 0 ? 'border-coral-red' : 'border-outline-variant'} p-4 shadow-sm">
              <p class="text-xs text-on-surface-muted">Menolak MBG</p>
              <p class="font-headline text-2xl font-bold text-error mt-0.5">${cntMenolak}</p>
            </div>
            <div class="bg-surface rounded-2xl border border-outline-variant p-4 shadow-sm">
              <p class="text-xs text-on-surface-muted">Surat Pernyataan TTD</p>
              <p class="font-headline text-2xl font-bold text-secondary mt-0.5">${cntSuratTtd} <span class="text-xs font-normal text-outline">/ ${scopedSiswa.length}</span></p>
            </div>
          </div>

          <div class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-hidden">
            <div class="p-4 border-b border-outline-variant flex flex-col gap-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 class="font-headline text-base font-bold">${isWali ? `Pendataan Siswa & Surat Pernyataan — Kelas ${esc(kMap[APP.user.ID_Kelas_Binaan]?.Nama_Kelas || APP.user.ID_Kelas_Binaan)}` : 'Master Data Siswa, Kesediaan MBG & Surat Pernyataan'}</h2>
                  <p class="text-xs text-on-surface-muted">Klik <strong>Edit</strong> untuk mengubah nama, alergi, status menerima/menolak, atau unggah scan surat bertanda tangan siswa & orang tua.</p>
                </div>
                <div class="flex flex-wrap gap-2">
                  ${isAdmin ? `<button id="btnImporCsv" type="button" class="min-h-[40px] px-3.5 rounded-xl bg-secondary-container text-on-secondary-container font-label text-xs font-semibold inline-flex items-center gap-1.5"><span class="material-symbols-outlined text-base">upload_file</span>Impor Massal CSV</button>` : ''}
                  ${isAdmin ? `<button id="btnAddSiswa" type="button" class="min-h-[40px] px-4 rounded-xl bg-primary text-white font-label text-xs font-semibold inline-flex items-center gap-1.5"><span class="material-symbols-outlined text-base">person_add</span>Tambah Siswa</button>` : ''}
                </div>
              </div>

              <!-- Filter Bar -->
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <input id="msSearch" type="search" value="${esc(mf.search)}" placeholder="Cari nama, NISN, atau alergi..." class="min-h-[40px] px-3 rounded-xl border border-outline-variant bg-canvas text-xs sm:text-sm">
                ${!isWali ? `
                  <select id="msFilterKelas" class="min-h-[40px] px-3 rounded-xl border border-outline-variant bg-canvas text-xs sm:text-sm">
                    <option value="">Semua Kelas</option>
                    ${klsList.map(k => `<option value="${esc(k.ID_Kelas)}" ${mf.idKelas === k.ID_Kelas ? 'selected' : ''}>Kelas ${esc(k.Nama_Kelas)}</option>`).join('')}
                  </select>
                ` : ''}
                <select id="msFilterKesediaan" class="min-h-[40px] px-3 rounded-xl border border-outline-variant bg-canvas text-xs sm:text-sm">
                  <option value="" ${!mf.kesediaan ? 'selected' : ''}>Semua Status Kesediaan</option>
                  <option value="Menerima" ${mf.kesediaan === 'Menerima' ? 'selected' : ''}>Menerima MBG</option>
                  <option value="Menolak" ${mf.kesediaan === 'Menolak' ? 'selected' : ''}>Menolak MBG</option>
                </select>
                <select id="msFilterSurat" class="min-h-[40px] px-3 rounded-xl border border-outline-variant bg-canvas text-xs sm:text-sm">
                  <option value="" ${!mf.surat ? 'selected' : ''}>Semua Status Surat</option>
                  <option value="Belum Ada" ${mf.surat === 'Belum Ada' ? 'selected' : ''}>Belum Ada Surat</option>
                  <option value="Sudah Dicetak" ${mf.surat === 'Sudah Dicetak' ? 'selected' : ''}>Sudah Dicetak</option>
                  <option value="Sudah Ditandatangani" ${mf.surat === 'Sudah Ditandatangani' ? 'selected' : ''}>Sudah Ditandatangani</option>
                </select>
              </div>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-sm">
                <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                  <tr>
                    <th class="px-4 py-3">Siswa & NISN</th>
                    <th class="px-4 py-3">Kelas</th>
                    <th class="px-4 py-3">Alergi / Catatan</th>
                    <th class="px-4 py-3">Kesediaan MBG</th>
                    <th class="px-4 py-3">Surat Pernyataan (Siswa & Ortu)</th>
                    <th class="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-outline-variant">
                  ${filtered.length ? filtered.map(s => {
                    const isMenolak = String(s.Status_Kesediaan || 'Menerima') === 'Menolak';
                    const stSurat = s.Status_Surat_Pernyataan || 'Belum Ada';
                    const suratCls = stSurat === 'Sudah Ditandatangani'
                      ? 'bg-primary-container text-on-primary-container'
                      : stSurat === 'Sudah Dicetak'
                        ? 'bg-secondary-container text-on-secondary-container'
                        : 'bg-tertiary-container text-on-tertiary-container';
                    return `
                      <tr class="hover:bg-canvas/60 ${isMenolak ? 'bg-error-container/20' : ''}">
                        <td class="px-4 py-3">
                          <div class="font-label font-bold text-on-surface">${esc(s.Nama_Siswa)} <span class="text-xs font-normal text-outline">(${esc(s.Jenis_Kelamin)})</span></div>
                          <div class="font-mono text-xs text-outline">${esc(s.NISN || '-')} ${s.Nama_Ortu ? `· Wali: ${esc(s.Nama_Ortu)}` : ''}</div>
                        </td>
                        <td class="px-4 py-3 font-label text-xs font-bold">${esc(kMap[s.ID_Kelas]?.Nama_Kelas || s.ID_Kelas)}</td>
                        <td class="px-4 py-3 text-xs">${s.Catatan_Khusus ? `<span class="px-2 py-0.5 rounded-full bg-tertiary-container text-on-tertiary-container font-semibold">${esc(s.Catatan_Khusus)}</span>` : '<span class="text-outline">—</span>'}</td>
                        <td class="px-4 py-3">
                          <span class="px-2.5 py-0.5 rounded-full text-xs font-label font-semibold ${isMenolak ? 'bg-error-container text-on-error-container' : 'bg-primary-container text-on-primary-container'}">
                            ${isMenolak ? 'Menolak MBG' : 'Menerima MBG'}
                          </span>
                          ${isMenolak && s.Alasan_Penolakan ? `<div class="text-[11px] text-error mt-1 max-w-[200px] truncate" title="${esc(s.Alasan_Penolakan)}">${esc(s.Alasan_Penolakan)}</div>` : ''}
                        </td>
                        <td class="px-4 py-3">
                          <div class="flex items-center gap-1.5">
                            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-label font-semibold ${suratCls}">${esc(stSurat)}</span>
                            ${s.Foto_Surat_URL ? `<button type="button" data-view-surat="${esc(s.ID_Siswa)}" title="Lihat Foto Surat Bertanda Tangan" class="text-secondary hover:underline inline-flex items-center"><span class="material-symbols-outlined text-base">image</span></button>` : ''}
                          </div>
                        </td>
                        <td class="px-4 py-3 text-right">
                          <div class="inline-flex items-center justify-end gap-1.5">
                            ${canEditSiswa ? `<button type="button" data-edit-siswa="${esc(s.ID_Siswa)}" class="min-h-[36px] px-3 rounded-lg bg-surface-muted hover:bg-primary-container hover:text-on-primary-container font-label text-xs font-semibold inline-flex items-center gap-1"><span class="material-symbols-outlined text-base">edit</span>Edit</button>` : ''}
                            <button type="button" data-cetak-surat="${esc(s.ID_Siswa)}" class="min-h-[36px] px-3 rounded-lg bg-secondary text-white hover:bg-navy-shell font-label text-xs font-semibold inline-flex items-center gap-1"><span class="material-symbols-outlined text-base">print</span>Surat</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('') : '<tr><td colspan="6" class="px-4 py-8 text-center text-sm text-on-surface-muted">Tidak ada data siswa yang cocok dengan filter.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      // Filter listeners (instan 0ms)
      const inpMsSearch = body.querySelector('#msSearch');
      inpMsSearch.addEventListener('input', () => {
        mf.search = inpMsSearch.value;
        const pos = inpMsSearch.selectionStart;
        renderMasterView();
        const ref = document.getElementById('msSearch');
        if (ref) { ref.focus(); ref.setSelectionRange(pos, pos); }
      });
      const selK = body.querySelector('#msFilterKelas');
      if (selK) selK.addEventListener('change', () => { mf.idKelas = selK.value; renderMasterView(); });
      body.querySelector('#msFilterKesediaan').addEventListener('change', (e) => { mf.kesediaan = e.target.value; renderMasterView(); });
      body.querySelector('#msFilterSurat').addEventListener('change', (e) => { mf.surat = e.target.value; renderMasterView(); });

      // Edit Siswa button
      body.querySelectorAll('[data-edit-siswa]').forEach(btn => {
        btn.addEventListener('click', () => {
          const target = allSiswa.find(s => s.ID_Siswa === btn.dataset.editSiswa);
          if (target) openSiswaFormModal(target);
        });
      });

      // Cetak Surat Pernyataan button (TTD Siswa & Orang Tua/Wali)
      body.querySelectorAll('[data-cetak-surat]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const target = allSiswa.find(s => s.ID_Siswa === btn.dataset.cetakSurat);
          if (!target) return;
          window.SimExport.printSuratPernyataanSiswa(target, kMap[target.ID_Kelas] || {}, APP.boot.pengaturan);
          if ((target.Status_Surat_Pernyataan || 'Belum Ada') === 'Belum Ada' && canEditSiswa) {
            const res = await window.SimApi.api('mbg.master.siswa.save', { ...target, Status_Surat_Pernyataan: 'Sudah Dicetak' });
            if (res.success) await loadBoot(true);
          }
        });
      });

      // Pratinjau Foto Surat Bertanda Tangan
      body.querySelectorAll('[data-view-surat]').forEach(btn => {
        btn.addEventListener('click', () => {
          const target = allSiswa.find(s => s.ID_Siswa === btn.dataset.viewSurat);
          if (!target || !target.Foto_Surat_URL) return;
          openModal(`Bukti Surat Pernyataan — ${target.Nama_Siswa}`, `
            <div class="flex flex-col gap-3 items-center">
              <img src="${esc(target.Foto_Surat_URL)}" alt="Surat Pernyataan" class="w-full max-h-[65vh] object-contain rounded-xl border border-outline-variant">
              <p class="text-xs text-on-surface-muted">Status: <strong>${esc(target.Status_Kesediaan || 'Menerima')} MBG</strong> · Surat: <strong>${esc(target.Status_Surat_Pernyataan)}</strong></p>
            </div>
          `);
        });
      });

      const btnAdd = body.querySelector('#btnAddSiswa');
      if (btnAdd) btnAdd.addEventListener('click', () => openSiswaFormModal(null));

      const btnCsv = body.querySelector('#btnImporCsv');
      if (btnCsv) btnCsv.addEventListener('click', () => {
        openModal('Impor Massal Siswa (Copy-Paste CSV)', `
          <form id="modalCsvForm" class="flex flex-col gap-3">
            <p class="text-xs text-on-surface-muted">Tempelkan data siswa dengan format per baris:<br><code class="font-mono">NISN,Nama Siswa,L/P,ID_Kelas,Catatan Alergi,Menerima/Menolak,Nama Ortu</code><br>Contoh: <code class="font-mono">0124589901,Rina Kusuma,P,KLS-7A,Alergi Udang,Menerima,Bpk. Kusuma</code></p>
            <textarea name="csvText" rows="6" required placeholder="0124589901,Rina Kusuma,P,KLS-7A,,Menerima,Bpk. Kusuma&#10;0124589902,Bima Sakti,L,KLS-7A,Alergi Susu,Menolak,Ibu Santi" class="rounded-xl border border-outline-variant bg-canvas font-mono text-xs p-3"></textarea>
            <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Impor Sekarang</button>
          </form>
        `);
        document.getElementById('modalCsvForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const lines = String(new FormData(e.target).get('csvText') || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          const rows = lines.map(ln => {
            const p = ln.split(/[,;\t]/).map(x => x.trim());
            return {
              NISN: p[0] || '', Nama_Siswa: p[1] || '', Jenis_Kelamin: p[2] || 'L',
              ID_Kelas: p[3] || klsList[0]?.ID_Kelas || '', Catatan_Khusus: p[4] || '',
              Status_Kesediaan: p[5] || 'Menerima', Nama_Ortu: p[6] || ''
            };
          }).filter(r => r.Nama_Siswa);
          const res = await window.SimApi.api('mbg.master.siswa.import', { rows });
          toast(res.message, res.success ? 'success' : 'error');
          if (res.success) { closeModal(); await loadBoot(true); }
        });
      });
    } else if (APP.masterTab === 'kelas') {
      const klsList = APP.boot.masterKelas || [];
      body.innerHTML = `
        <div class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-hidden">
          <div class="p-4 border-b border-outline-variant flex items-center justify-between">
            <h2 class="font-headline text-base font-bold">Master Kelas</h2>
            ${isAdmin ? '<button id="btnAddKelas" type="button" class="min-h-[40px] px-4 rounded-xl bg-primary text-white font-label text-xs font-semibold">+ Tambah Kelas</button>' : ''}
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                <tr><th class="px-4 py-3">ID Kelas</th><th class="px-4 py-3">Nama Kelas</th><th class="px-4 py-3">Tingkat</th><th class="px-4 py-3">Wali Kelas</th><th class="px-4 py-3 text-right">Siswa Aktif</th></tr>
              </thead>
              <tbody class="divide-y divide-outline-variant">
                ${klsList.map(k => `<tr><td class="px-4 py-3 font-mono text-xs">${esc(k.ID_Kelas)}</td><td class="px-4 py-3 font-label font-bold">${esc(k.Nama_Kelas)}</td><td class="px-4 py-3">${esc(k.Tingkat)}</td><td class="px-4 py-3">${esc(k.Nama_Wali_Kelas)}</td><td class="px-4 py-3 text-right tabular-nums font-semibold">${k.Jumlah_Siswa_Aktif}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
      const btnK = body.querySelector('#btnAddKelas');
      if (btnK) btnK.addEventListener('click', () => {
        openModal('Tambah Kelas Baru', `
          <form id="modalAddKelasForm" class="flex flex-col gap-3">
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Nama Kelas (Contoh: IX-C)</span><input name="Nama_Kelas" required class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Tingkat</span><input name="Tingkat" required value="9" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Wali Kelas</span><select name="ID_Wali_Kelas" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"><option value="">— Pilih Wali Kelas —</option>${(APP.usersCache || []).filter(u => u.Role === 'Wali Kelas').map(u => `<option value="${esc(u.ID_User)}">${esc(u.Nama)}</option>`).join('')}</select></label>
            <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Simpan Kelas</button>
          </form>
        `);
        document.getElementById('modalAddKelasForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const res = await window.SimApi.api('mbg.master.kelas.save', Object.fromEntries(new FormData(e.target).entries()));
          toast(res.message, res.success ? 'success' : 'error');
          if (res.success) { closeModal(); await loadBoot(true); }
        });
      });
    } else if (APP.masterTab === 'users' && isAdmin) {
      const users = APP.usersCache || [];
      body.innerHTML = `
        <div class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-hidden">
          <div class="p-4 border-b border-outline-variant flex items-center justify-between">
            <h2 class="font-headline text-base font-bold">Manajemen Akun Pengguna (RBAC 5 Peran)</h2>
            <button id="btnAddUser" type="button" class="min-h-[40px] px-4 rounded-xl bg-primary text-white font-label text-xs font-semibold">+ Tambah Pengguna</button>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
                <tr><th class="px-4 py-3">Nama</th><th class="px-4 py-3">Username</th><th class="px-4 py-3">Peran</th><th class="px-4 py-3">Kelas Binaan</th><th class="px-4 py-3">Status</th></tr>
              </thead>
              <tbody class="divide-y divide-outline-variant">
                ${users.map(u => `<tr><td class="px-4 py-3 font-label font-semibold">${esc(u.Nama)}</td><td class="px-4 py-3 font-mono text-xs">${esc(u.Username)}</td><td class="px-4 py-3"><span class="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-label text-xs font-semibold">${esc(u.Role)}</span></td><td class="px-4 py-3 font-mono text-xs">${esc(u.ID_Kelas_Binaan || '-')}</td><td class="px-4 py-3 text-xs font-semibold text-primary">${esc(u.Status_Aktif)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
      body.querySelector('#btnAddUser').addEventListener('click', () => {
        openModal('Tambah Akun Pengguna', `
          <form id="modalAddUserForm" class="flex flex-col gap-3">
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Nama Lengkap</span><input name="Nama" required class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Username</span><input name="Username" required class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono"></label>
              <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Sandi (Kosong = Acak)</span><input name="Password" type="password" minlength="6" placeholder="Min. 6 karakter" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Peran (Role)</span><select name="Role" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"><option>Admin Sekolah</option><option>Petugas MBG</option><option>Wali Kelas</option><option>Kepala Sekolah</option><option>Operator MBG</option></select></label>
              <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Kelas Binaan (Wali Kelas)</span><select name="ID_Kelas_Binaan" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"><option value="">—</option>${(APP.boot.masterKelas || []).map(k => `<option value="${esc(k.ID_Kelas)}">${esc(k.Nama_Kelas)}</option>`).join('')}</select></label>
            </div>
            <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Buat Akun</button>
          </form>
        `);
        document.getElementById('modalAddUserForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const res = await window.SimApi.api('mbg.users.save', Object.fromEntries(new FormData(e.target).entries()));
          toast(res.message, res.success ? 'success' : 'error');
          if (res.success) { closeModal(); APP.usersCache = null; renderMasterView(); }
        });
      });
    }
  }

  // ==========================================================================
  // VIEW 7: PENGATURAN, RAHASIA SCRIPT PROPERTIES, MIGRASI DB & AUDIT LOG
  // ==========================================================================
  async function renderPengaturanView() {
    const el = document.getElementById('view-pengaturan');
    const isAdmin = APP.user.Role === 'Admin Sekolah';
    const tabs = [
      { id: 'profil', label: 'Profil Sekolah', icon: 'apartment' },
      ...(isAdmin ? [{ id: 'rahasia', label: 'Rahasia & Keamanan', icon: 'shield_lock' }] : []),
      ...(isAdmin ? [{ id: 'migrasi', label: 'Migrasi Database', icon: 'database' }] : []),
      { id: 'audit', label: 'Jejak Audit', icon: 'history' }
    ];

    el.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="bg-surface rounded-2xl border border-outline-variant p-2 flex flex-wrap gap-1.5 shadow-sm">
          ${tabs.map(t => `
            <button type="button" data-pg-tab="${t.id}"
              class="min-h-[42px] px-4 rounded-xl font-label text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 ${APP.pengaturanTab === t.id ? 'bg-navy-shell text-white' : 'text-on-surface-muted hover:bg-surface-muted'}">
              <span class="material-symbols-outlined text-lg">${t.icon}</span>
              <span>${t.label}</span>
            </button>
          `).join('')}
        </div>
        <div id="pengaturanBody"></div>
      </div>
    `;

    el.querySelectorAll('[data-pg-tab]').forEach(b => b.addEventListener('click', () => { APP.pengaturanTab = b.dataset.pgTab; renderPengaturanView(); }));
    const body = el.querySelector('#pengaturanBody');

    if (APP.pengaturanTab === 'profil') {
      const p = APP.boot.pengaturan || {};
      const canEdit = ['Admin Sekolah', 'Operator MBG'].includes(APP.user.Role);
      body.innerHTML = `
        <form id="formProfilSekolah" class="max-w-2xl bg-surface rounded-2xl border border-outline-variant p-5 lg:p-6 shadow-sm flex flex-col gap-4">
          <h2 class="font-headline text-base font-bold">Identitas Sekolah & Kop Laporan Resmi</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Nama Sekolah</span><input name="NAMA_SEKOLAH" value="${esc(p.NAMA_SEKOLAH || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">NPSN</span><input name="NPSN" value="${esc(p.NPSN || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono"></label>
            <label class="sm:col-span-2 flex flex-col gap-1"><span class="font-label text-xs font-semibold">Alamat Sekolah</span><input name="ALAMAT_SEKOLAH" value="${esc(p.ALAMAT_SEKOLAH || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Nama Kepala Sekolah</span><input name="NAMA_KEPALA_SEKOLAH" value="${esc(p.NAMA_KEPALA_SEKOLAH || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">NIP Kepala Sekolah</span><input name="NIP_KEPALA_SEKOLAH" value="${esc(p.NIP_KEPALA_SEKOLAH || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Nama Koordinator MBG</span><input name="NAMA_KOORDINATOR_MBG" value="${esc(p.NAMA_KOORDINATOR_MBG || '')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
            <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Batas Jam Pengingat Verifikasi</span><input name="BATAS_JAM_VERIFIKASI" type="time" value="${esc(p.BATAS_JAM_VERIFIKASI || '10:30')}" ${!canEdit ? 'disabled' : ''} class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
          </div>
          ${canEdit ? '<button type="submit" class="self-end min-h-[44px] px-6 rounded-xl bg-primary text-white font-label text-sm font-semibold">Simpan Pengaturan</button>' : ''}
        </form>
      `;
      body.querySelector('#formProfilSekolah').addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await window.SimApi.api('mbg.pengaturan.save', Object.fromEntries(new FormData(e.target).entries()));
        toast(res.message, res.success ? 'success' : 'error');
        if (res.success) await loadBoot(true);
      });
    } else if (APP.pengaturanTab === 'rahasia' && isAdmin) {
      const rr = await window.SimApi.api('mbg.rahasia.get', {});
      const map = rr.data || {};
      body.innerHTML = `
        <form id="formRahasia" class="max-w-2xl bg-surface rounded-2xl border border-outline-variant p-5 lg:p-6 shadow-sm flex flex-col gap-4">
          <div>
            <h2 class="font-headline text-base font-bold">Script Properties Aman (Zero Literal Secrets)</h2>
            <p class="text-xs text-on-surface-muted mt-0.5">Nilai rahasia hanya disimpan di Script Properties GAS & tampil tersamar. Biarkan kosong jika tidak diubah, atau ketik <code class="font-mono">__HAPUS__</code> untuk menghapus.</p>
          </div>
          ${Object.keys(map).map(k => `
            <label class="flex flex-col gap-1">
              <div class="flex items-center justify-between">
                <span class="font-mono text-xs font-bold text-on-surface">${esc(k)}</span>
                <span class="text-[11px] font-label font-semibold ${map[k].ada ? 'text-primary' : 'text-outline'}">${map[k].ada ? 'Tersimpan: ' + esc(map[k].tersamar) : 'Belum Diatur'}</span>
              </div>
              <input name="${esc(k)}" type="text" placeholder="Masukkan nilai baru atau kosongkan..." class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono">
            </label>
          `).join('')}
          <button type="submit" class="self-end min-h-[44px] px-6 rounded-xl bg-secondary text-white font-label text-sm font-semibold">Simpan ke Script Properties</button>
        </form>
      `;
      body.querySelector('#formRahasia').addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await window.SimApi.api('mbg.rahasia.save', Object.fromEntries(new FormData(e.target).entries()));
        toast(res.message, res.success ? 'success' : 'error');
        if (res.success) renderPengaturanView();
      });
    } else if (APP.pengaturanTab === 'migrasi' && isAdmin) {
      body.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div class="lg:col-span-6 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-4">
            <div>
              <h2 class="font-headline text-base font-bold">Migrasi & Delta-Sync Database (gas-migrasi-database)</h2>
              <p class="text-xs text-on-surface-muted mt-0.5">Impor aman dari Spreadsheet SIM-MBG lama tanpa menyentuh file sumber. Gunakan <strong>Pindai (Dry-Run)</strong> terlebih dahulu sebelum menulis nyata.</p>
            </div>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">URL atau ID Spreadsheet Sumber (Lama)</span>
              <input id="migSourceId" type="text" placeholder="https://docs.google.com/spreadsheets/d/..." class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono">
            </label>
            <div class="flex flex-wrap gap-2">
              <button id="btnMigScan" type="button" class="min-h-[44px] px-5 rounded-xl bg-secondary text-white font-label text-sm font-semibold inline-flex items-center gap-1.5">
                <span class="material-symbols-outlined text-lg">search</span>Pindai (Dry-Run)
              </button>
              <button id="btnMigRun" type="button" class="min-h-[44px] px-5 rounded-xl bg-primary text-white font-label text-sm font-semibold inline-flex items-center gap-1.5">
                <span class="material-symbols-outlined text-lg">sync</span>Jalankan Delta-Sync
              </button>
            </div>
            <div id="migResultBox" class="hidden"></div>
          </div>

          <div class="lg:col-span-6 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3.5">
            <h2 class="font-headline text-base font-bold">Arsip Log Per Semester</h2>
            <p class="text-xs text-on-surface-muted">Pindahkan baris <code class="font-mono">Log_Penerima_Siswa</code> lama ke Spreadsheet arsip di Drive agar performa tetap kilat sepanjang tahun.</p>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Arsipkan Log Sebelum Tanggal:</span>
              <input id="arsipDate" type="date" value="${APP.tanggal}" class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
            </label>
            <button id="btnRunArsip" type="button" class="self-start min-h-[44px] px-5 rounded-xl bg-tertiary text-white font-label text-sm font-semibold">Arsipkan Data Lama</button>
          </div>
        </div>
      `;

      const runMig = async (dryRun) => {
        const src = body.querySelector('#migSourceId').value.trim();
        if (!src) { toast('Masukkan URL atau ID Spreadsheet sumber terlebih dahulu.', 'warning'); return; }
        const res = await window.SimApi.api(dryRun ? 'migrasi.pindai' : 'migrasi.jalankan', { sourceIdOrUrl: src });
        toast(res.message, res.success ? 'success' : 'error');
        if (res.success && res.data) {
          const box = body.querySelector('#migResultBox');
          box.classList.remove('hidden');
          box.innerHTML = `
            <div class="rounded-xl border border-outline-variant overflow-hidden text-xs">
              <div class="bg-surface-muted px-3 py-2 font-label font-bold">${res.data.dryRun ? 'Hasil Simulasi Dry-Run' : 'Hasil Migrasi Nyata'}: ${esc(res.data.sourceName)}</div>
              <table class="w-full text-left border-collapse tabular-nums">
                <thead><tr class="border-b border-outline-variant text-outline"><th class="p-2">Sheet</th><th class="p-2 text-right">Baru</th><th class="p-2 text-right">Update</th><th class="p-2 text-right">Lewat</th></tr></thead>
                <tbody class="divide-y divide-outline-variant">
                  ${(res.data.reports || []).map(r => `<tr><td class="p-2 font-mono">${esc(r.sheet)}</td><td class="p-2 text-right text-primary font-bold">+${r.inserted}</td><td class="p-2 text-right text-secondary">~${r.updated}</td><td class="p-2 text-right text-outline">${r.skipped}</td></tr>`).join('')}
                </tbody>
              </table>
            </div>
          `;
          if (!dryRun) await loadBoot(true);
        }
      };
      body.querySelector('#btnMigScan').addEventListener('click', () => runMig(true));
      body.querySelector('#btnMigRun').addEventListener('click', () => runMig(false));
      body.querySelector('#btnRunArsip').addEventListener('click', async () => {
        const dt = body.querySelector('#arsipDate').value;
        const res = await window.SimApi.api('mbg.arsip.run', { batasTanggal: dt });
        toast(res.message, res.success ? 'success' : 'error');
      });
    } else {
      const ar = await window.SimApi.api('mbg.audit.list', { limit: 80 });
      const rows = ar.data || [];
      body.innerHTML = `
        <div class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-x-auto">
          <div class="p-4 border-b border-outline-variant"><h2 class="font-headline text-base font-bold">Jejak Audit Aktivitas Sistem (Terredaksi Otomatis)</h2></div>
          <table class="w-full text-left border-collapse text-xs sm:text-sm">
            <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
              <tr><th class="px-4 py-3">Waktu</th><th class="px-4 py-3">Pengguna</th><th class="px-4 py-3">Aksi</th><th class="px-4 py-3">Ringkasan</th></tr>
            </thead>
            <tbody class="divide-y divide-outline-variant">
              ${rows.map(r => `<tr><td class="px-4 py-2.5 font-mono text-xs text-outline">${new Date(r.Timestamp).toLocaleString('id-ID')}</td><td class="px-4 py-2.5 font-label font-semibold">${esc(r.Nama_User)} <span class="text-outline font-normal">(${esc(r.Role)})</span></td><td class="px-4 py-2.5 font-mono text-xs text-secondary">${esc(r.Aksi)}</td><td class="px-4 py-2.5 text-xs">${esc(r.Ringkasan_Perubahan)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
    }
  }

  // ==========================================================================
  // LOGIN, LOGOUT & EVENT GLOBAL
  // ==========================================================================
  function enterApp(user) {
    APP.user = user;
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');
    document.getElementById('globalDatePicker').value = APP.tanggal;

    // Wali Kelas langsung masuk ke Checklist Siswa agar 1 klik selesai!
    const startView = user.Role === 'Wali Kelas' ? 'checklist' : user.Role === 'Petugas MBG' ? 'penerimaan' : 'dashboard';
    navigateTo(startView);
    loadBoot(false);
    startAdaptivePolling();
  }

  async function handleLogout() {
    try { await window.SimApi.api('auth.logout', {}); } catch {}
    window.SimApi.clearSession();
    APP.user = null;
    APP.boot = null;
    if (APP.pollTimer) clearTimeout(APP.pollTimer);
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('authScreen').classList.remove('hidden');
  }

  function openChangePasswordModal() {
    openModal('Ubah Kata Sandi Mandiri', `
      <form id="modalPassForm" class="flex flex-col gap-3">
        <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Kata Sandi Lama</span><input name="oldPassword" type="password" required class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
        <label class="flex flex-col gap-1"><span class="font-label text-xs font-semibold">Kata Sandi Baru (Min. 6 karakter)</span><input name="newPassword" type="password" minlength="6" required class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm"></label>
        <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Simpan Sandi Baru</button>
      </form>
    `);
    document.getElementById('modalPassForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const res = await window.SimApi.api('auth.changePassword', { oldPassword: fd.get('oldPassword'), newPassword: fd.get('newPassword') });
      toast(res.message, res.success ? 'success' : 'error');
      if (res.success && res.data?.token) {
        window.SimApi.setSession(res.data.token, APP.user);
        closeModal();
      }
    });
  }

  function bootstrap() {
    initDarkMode();
    initPwa();

    // Tampilkan petunjuk Mode Demo jika GAS_URL belum diisi
    if (window.SimApi.IS_DEMO) {
      document.getElementById('demoModeBadge').classList.remove('hidden');
      document.getElementById('demoQuickRoles').classList.remove('hidden');
    }

    // Event login form
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('loginError');
      errEl.classList.add('hidden');
      const btn = document.getElementById('btnLoginSubmit');
      btn.disabled = true;
      btn.innerHTML = '<span>Memverifikasi...</span>';

      const res = await window.SimApi.api('auth.login', {
        username: document.getElementById('loginUsername').value,
        password: document.getElementById('loginPassword').value
      });

      btn.disabled = false;
      btn.innerHTML = '<span class="material-symbols-outlined text-lg">login</span><span>Masuk ke SIM-MBG</span>';

      if (res && res.success && res.data) {
        window.SimApi.setSession(res.data.token, res.data.user);
        toast(res.message, 'success');
        enterApp(res.data.user);
      } else {
        errEl.textContent = res?.message || 'Gagal masuk. Periksa username/sandi.';
        errEl.classList.remove('hidden');
      }
    });

    // Quick Demo Role Login Buttons
    document.querySelectorAll('[data-demo-role]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const res = await window.SimApi.api('auth.login', { username: btn.dataset.demoRole, password: 'demo' });
        if (res.success) {
          window.SimApi.setSession(res.data.token, res.data.user);
          toast(res.message, 'success');
          enterApp(res.data.user);
        }
      });
    });

    // Verifikasi QR Publik tanpa Login
    document.getElementById('btnOpenPublicVerify').addEventListener('click', () => {
      openModal('Verifikasi Keaslian Dokumen SIM-MBG', '<div id="publicVerifyHost"></div>');
      window.SimDocEngine.renderVerifikasiPublic(document.getElementById('publicVerifyHost'), appCtx());
    });

    // Cek apakah URL membawa parameter ?verify=KODE&sig=SIG (dari scan QR)
    const qs = new URLSearchParams(location.search);
    if (qs.get('verify') || qs.get('kode')) {
      openModal('Verifikasi Keaslian Dokumen SIM-MBG', '<div id="publicVerifyHost"></div>');
      window.SimDocEngine.renderVerifikasiPublic(document.getElementById('publicVerifyHost'), appCtx(), qs.get('verify') || qs.get('kode'), qs.get('sig') || '');
    }

    // Event Shell Controls
    document.getElementById('globalDatePicker').addEventListener('change', (e) => {
      APP.tanggal = e.target.value || window.SimApi.todayStr();
      APP.checklistDraft = {};
      loadBoot(false);
    });
    document.getElementById('btnQuickSync').addEventListener('click', () => loadBoot(false));
    document.getElementById('btnLogout').addEventListener('click', handleLogout);
    document.getElementById('btnDrawerLogout').addEventListener('click', handleLogout);
    document.getElementById('btnChangePass').addEventListener('click', openChangePasswordModal);
    document.getElementById('btnDrawerChangePass').addEventListener('click', () => { document.getElementById('mobileDrawer').classList.add('hidden'); openChangePasswordModal(); });
    document.getElementById('btnMobileMenu').addEventListener('click', () => document.getElementById('mobileDrawer').classList.remove('hidden'));
    document.getElementById('btnCloseDrawer').addEventListener('click', () => document.getElementById('mobileDrawer').classList.add('hidden'));
    document.getElementById('mobileDrawerBackdrop').addEventListener('click', () => document.getElementById('mobileDrawer').classList.add('hidden'));
    document.getElementById('btnCloseModal').addEventListener('click', closeModal);
    document.getElementById('modalBackdrop').addEventListener('click', closeModal);

    document.getElementById('btnNotif').addEventListener('click', () => {
      const alerts = APP.boot?.dashboard?.alerts || [];
      openModal('Notifikasi & Peringatan Distribusi', alerts.length
        ? `<div class="flex flex-col gap-3">${alerts.map(a => `<div class="p-3.5 rounded-xl border ${a.level === 'error' ? 'bg-error-container border-coral-red text-on-error-container' : 'bg-tertiary-container border-amber-citrus text-on-tertiary-container'} text-xs"><p class="font-label font-bold">${esc(a.title)}</p><p class="mt-0.5">${esc(a.desc)}</p></div>`).join('')}</div>`
        : '<p class="text-sm text-on-surface-muted text-center py-6">Tidak ada peringatan aktif hari ini. Semua distribusi sesuai!</p>'
      );
    });

    // Track aktivitas user untuk adaptive polling
    ['click', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, () => { APP.lastActivity = Date.now(); }, { passive: true }));

    // Pulihkan sesi otomatis jika token tersimpan
    const savedUser = window.SimApi.getSavedUser();
    if (window.SimApi.getToken() && savedUser) {
      enterApp(savedUser);
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
