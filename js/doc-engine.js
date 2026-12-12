/**
 * ============================================================================
 * SIM-MBG — Antarmuka GAS Doc Engine (Template Scanner, Form Builder, TTD PIN, QR)
 * ============================================================================
 */
(function () {
  let state = {
    loaded: false,
    activeTab: 'dokumen', // dokumen | buat | template | pejabat | verifikasi
    templates: [],
    pejabat: [],
    dokumen: [],
    persetujuan: [],
    selectedTemplateId: ''
  };

  function esc(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function ensureLoaded(force) {
    if (state.loaded && !force) return;
    const res = await window.SimApi.api('de.bootstrap', {});
    if (res && res.success && res.data) {
      state.templates = res.data.templates || [];
      state.pejabat = res.data.pejabat || [];
      state.dokumen = res.data.dokumen || [];
      state.persetujuan = res.data.persetujuan || [];
      if (!state.selectedTemplateId && state.templates.length) {
        state.selectedTemplateId = state.templates[0].id;
      }
      state.loaded = true;
    }
  }

  function statusBadge(st) {
    if (st === 'TERBIT') return '<span class="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container font-label text-xs font-semibold">TERBIT (Beku)</span>';
    if (st === 'MENUNGGU_TTD') return '<span class="px-2.5 py-0.5 rounded-full bg-tertiary-container text-on-tertiary-container font-label text-xs font-semibold">Menunggu TTD PIN</span>';
    if (st === 'DITARIK') return '<span class="px-2.5 py-0.5 rounded-full bg-error-container text-on-error-container font-label text-xs font-semibold">Ditarik</span>';
    return '<span class="px-2.5 py-0.5 rounded-full bg-surface-muted text-on-surface-muted font-label text-xs font-semibold">Draf</span>';
  }

  async function render(container, appCtx) {
    if (!container) return;
    await ensureLoaded(false);

    const role = (appCtx.user && appCtx.user.Role) || '';
    const canManage = ['Admin Sekolah', 'Operator MBG'].includes(role);
    const canCreate = ['Admin Sekolah', 'Operator MBG', 'Petugas MBG'].includes(role);
    const canApprove = ['Admin Sekolah', 'Kepala Sekolah', 'Operator MBG'].includes(role);

    const tabs = [
      { id: 'dokumen', label: 'Daftar Dokumen', icon: 'description' },
      ...(canCreate ? [{ id: 'buat', label: 'Buat Dokumen', icon: 'post_add' }] : []),
      ...(canManage ? [{ id: 'template', label: 'Template Scanner', icon: 'document_scanner' }] : []),
      ...(canManage ? [{ id: 'pejabat', label: 'Pejabat & PIN', icon: 'verified_user' }] : []),
      { id: 'verifikasi', label: 'Verifikasi QR/HMAC', icon: 'qr_code_2' }
    ];

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <!-- Sub-Nav Tabs -->
        <div class="bg-surface rounded-2xl border border-outline-variant p-2 flex flex-wrap gap-1.5 shadow-sm">
          ${tabs.map(t => `
            <button type="button" data-de-tab="${t.id}"
              class="min-h-[42px] px-4 rounded-xl font-label text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors ${state.activeTab === t.id ? 'bg-navy-shell text-white' : 'text-on-surface-muted hover:bg-surface-muted'}">
              <span class="material-symbols-outlined text-lg">${t.icon}</span>
              <span>${t.label}</span>
            </button>
          `).join('')}
        </div>

        <div id="deTabContent"></div>
      </div>
    `;

    container.querySelectorAll('[data-de-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.deTab;
        render(container, appCtx);
      });
    });

    const content = container.querySelector('#deTabContent');
    if (state.activeTab === 'dokumen') renderDokumenList(content, appCtx, canCreate, canApprove, canManage);
    else if (state.activeTab === 'buat') renderFormBuilder(content, appCtx);
    else if (state.activeTab === 'template') renderTemplateScanner(content, appCtx);
    else if (state.activeTab === 'pejabat') renderPejabatTab(content, appCtx);
    else renderVerifikasiTab(content, appCtx);
  }

  function renderDokumenList(el, appCtx, canCreate, canApprove, canManage) {
    const tplMap = {};
    state.templates.forEach(t => { tplMap[t.id] = t; });

    el.innerHTML = `
      <div class="bg-surface rounded-2xl border border-outline-variant shadow-sm overflow-hidden">
        <div class="px-5 py-4 border-b border-outline-variant flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-headline text-base font-bold text-on-surface">Dokumen Resmi Ber-QR (GAS Doc Engine)</h2>
            <p class="text-xs text-on-surface-muted">Dokumen berstatus TERBIT bersifat beku, bernomor otomatis, ber-QR, dan terverifikasi HMAC SHA-256.</p>
          </div>
          ${canCreate ? `
            <button id="deBtnQuickCreate" type="button" class="min-h-[42px] px-4 rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-xs font-semibold inline-flex items-center gap-1.5">
              <span class="material-symbols-outlined text-lg">add</span>
              <span>Terbitkan Dokumen Baru</span>
            </button>
          ` : ''}
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-sm">
            <thead class="bg-surface-muted border-b border-outline-variant text-xs font-label text-on-surface-muted">
              <tr>
                <th class="px-4 py-3">Nomor / ID</th>
                <th class="px-4 py-3">Jenis Dokumen</th>
                <th class="px-4 py-3">Status</th>
                <th class="px-4 py-3">Kode Verifikasi QR</th>
                <th class="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-outline-variant">
              ${state.dokumen.length ? state.dokumen.map(d => {
                const tpl = tplMap[d.templateId] || { nama: d.templateId };
                return `
                  <tr class="hover:bg-canvas/60">
                    <td class="px-4 py-3">
                      <div class="font-mono text-xs font-semibold text-on-surface">${esc(d.nomor || '(Belum Bernomor)')}</div>
                      <div class="font-mono text-[11px] text-outline">${esc(d.id)}</div>
                    </td>
                    <td class="px-4 py-3">
                      <div class="font-label font-semibold text-on-surface">${esc(tpl.nama)}</div>
                      <div class="text-xs text-on-surface-muted">${(d.penandatanganObj || []).map(p => esc(p.nama)).join(', ') || 'Belum ada penanda tangan'}</div>
                    </td>
                    <td class="px-4 py-3">${statusBadge(d.status)}</td>
                    <td class="px-4 py-3">
                      ${d.kodeVerifikasi
                        ? `<button type="button" data-de-qr="${esc(d.id)}" class="font-mono text-xs text-secondary hover:underline inline-flex items-center gap-1"><span class="material-symbols-outlined text-base">qr_code</span>${esc(d.kodeVerifikasi)}</button>`
                        : '<span class="text-xs text-outline">—</span>'}
                    </td>
                    <td class="px-4 py-3 text-right">
                      <div class="inline-flex flex-wrap justify-end gap-1.5">
                        ${d.status === 'DRAF' && canCreate ? `<button type="button" data-de-submit="${esc(d.id)}" class="px-3 py-1.5 rounded-lg bg-secondary text-white font-label text-xs font-semibold">Ajukan TTD</button>` : ''}
                        ${d.status === 'MENUNGGU_TTD' && canApprove ? `<button type="button" data-de-approve="${esc(d.id)}" class="px-3 py-1.5 rounded-lg bg-primary text-white font-label text-xs font-semibold">Setujui (PIN)</button>` : ''}
                        ${(d.status === 'DRAF' || d.status === 'MENUNGGU_TTD') && appCtx.user.Role === 'Admin Sekolah' ? `<button type="button" data-de-bypass="${esc(d.id)}" class="px-3 py-1.5 rounded-lg bg-tertiary text-white font-label text-xs font-semibold">Bypass</button>` : ''}
                        ${d.status === 'TERBIT' ? `<button type="button" data-de-print="${esc(d.id)}" class="px-3 py-1.5 rounded-lg bg-primary-container text-on-primary-container font-label text-xs font-semibold inline-flex items-center gap-1"><span class="material-symbols-outlined text-sm">print</span>PDF/QR</button>` : ''}
                        ${d.status === 'TERBIT' && canManage ? `<button type="button" data-de-tarik="${esc(d.id)}" class="px-3 py-1.5 rounded-lg bg-error-container text-on-error-container font-label text-xs font-semibold">Tarik</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('') : '<tr><td colspan="5" class="px-4 py-10 text-center text-sm text-on-surface-muted">Belum ada dokumen resmi. Klik "Terbitkan Dokumen Baru" untuk membuat BAST atau laporan ber-QR.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const btnQuick = el.querySelector('#deBtnQuickCreate');
    if (btnQuick) btnQuick.addEventListener('click', () => {
      state.activeTab = 'buat';
      render(document.getElementById('view-dokumen'), appCtx);
    });

    el.querySelectorAll('[data-de-submit]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const res = await window.SimApi.api('de.dokumen.submit', { dokumenId: btn.dataset.deSubmit });
        appCtx.toast(res.message, res.success ? 'success' : 'error');
        if (res.success) { await ensureLoaded(true); render(document.getElementById('view-dokumen'), appCtx); }
      });
    });

    el.querySelectorAll('[data-de-approve]').forEach(btn => {
      btn.addEventListener('click', () => openApproveModal(btn.dataset.deApprove, appCtx));
    });

    el.querySelectorAll('[data-de-bypass]').forEach(btn => {
      btn.addEventListener('click', () => openBypassModal(btn.dataset.deBypass, appCtx));
    });

    el.querySelectorAll('[data-de-tarik]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const alasan = prompt('Masukkan alasan penarikan dokumen (dokumen akan ditandai tidak berlaku):');
        if (alasan === null) return;
        const res = await window.SimApi.api('de.dokumen.tarik', { dokumenId: btn.dataset.deTarik, alasan });
        appCtx.toast(res.message, res.success ? 'success' : 'error');
        if (res.success) { await ensureLoaded(true); render(document.getElementById('view-dokumen'), appCtx); }
      });
    });

    el.querySelectorAll('[data-de-qr]').forEach(btn => {
      btn.addEventListener('click', () => {
        const d = state.dokumen.find(x => x.id === btn.dataset.deQr);
        if (!d) return;
        const qrUrl = `https://quickchart.io/qr?size=220&margin=1&text=${encodeURIComponent(d.berkasObj?.urlVerifikasi || d.kodeVerifikasi)}`;
        appCtx.openModal('QR & Integritas Dokumen', `
          <div class="flex flex-col items-center gap-3 text-center">
            <img src="${qrUrl}" alt="QR Verifikasi" class="w-48 h-48 rounded-xl border border-outline-variant p-2 bg-white">
            <div class="font-mono text-sm font-bold text-navy-shell">${esc(d.nomor)}</div>
            <div class="px-3 py-1.5 rounded-lg bg-surface-muted font-mono text-xs">Kode: ${esc(d.kodeVerifikasi)}</div>
            <div class="text-[11px] font-mono text-outline break-all">SHA-256: ${esc(d.hashPdf || '-')}</div>
            ${d.berkasObj?.pdfUrl ? `<a href="${esc(d.berkasObj.pdfUrl)}" target="_blank" rel="noopener" class="min-h-[42px] px-5 rounded-xl bg-primary text-white font-label text-xs font-semibold inline-flex items-center gap-1.5">Buka PDF di Google Drive</a>` : ''}
          </div>
        `);
      });
    });

    el.querySelectorAll('[data-de-print]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const d = state.dokumen.find(x => x.id === btn.dataset.dePrint);
        if (!d) return;
        if (d.berkasObj && d.berkasObj.pdfUrl) {
          window.open(d.berkasObj.pdfUrl, '_blank', 'noopener');
          return;
        }
        // Fallback cetak A4 berkop sekolah + QR verifikasi
        const lapRes = await window.SimApi.api('mbg.laporan.get', { mode: 'harian', tanggal: d.dataIsianObj?.TANGGAL_DISTRIBUSI || appCtx.tanggal });
        window.SimExport.printLaporanPdfResmi(lapRes.data, appCtx.boot.pengaturan, {
          judul: (tplMap[d.templateId]?.nama) || 'BERITA ACARA RESMI SIM-MBG',
          nomor: d.nomor,
          kodeVerifikasi: d.kodeVerifikasi,
          urlVerifikasi: d.berkasObj?.urlVerifikasi || d.kodeVerifikasi
        });
      });
    });
  }

  function renderFormBuilder(el, appCtx) {
    const activeTpls = state.templates.filter(t => String(t.aktif) !== 'false');
    const selectedTpl = activeTpls.find(t => t.id === state.selectedTemplateId) || activeTpls[0];
    const dashKpi = (appCtx.boot && appCtx.boot.dashboard && appCtx.boot.dashboard.kpi) || {};
    const trm0 = (appCtx.boot && appCtx.boot.penerimaanHariIni && appCtx.boot.penerimaanHariIni[0]) || {};

    const autoPrefill = {
      TANGGAL_DISTRIBUSI: appCtx.tanggal,
      TANGGAL_KEGIATAN: appCtx.tanggal,
      PENYEDIA_SPPG: trm0.Penyedia_SPPG || 'SPPG Mitra Sehat Nusantara',
      MENU_HARI_INI: trm0.Menu_Makanan || '-',
      PORSI_DITERIMA: dashKpi.porsiDiterima || 0,
      JUMLAH_PORSI: dashKpi.porsiDiterima || 0,
      SISWA_MENERIMA: dashKpi.siswaMenerima || 0,
      PORSI_SISA: dashKpi.porsiSisa || 0,
      PERIHAL: 'Berita Acara Distribusi MBG Harian ' + appCtx.tanggal
    };

    el.innerHTML = `
      <div class="bg-surface rounded-2xl border border-outline-variant p-5 lg:p-6 shadow-sm flex flex-col gap-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-headline text-base font-bold text-on-surface">Form Builder Otomatis dari Template</h2>
            <p class="text-xs text-on-surface-muted">Bidang isian dibentuk otomatis dari hasil pemindaian placeholder <code class="font-mono">{{...}}</code>.</p>
          </div>
          <label class="flex items-center gap-2 text-xs font-label">
            <span>Pilih Template:</span>
            <select id="deSelectTpl" class="min-h-[40px] rounded-xl border border-outline-variant bg-canvas text-xs font-semibold">
              ${activeTpls.map(t => `<option value="${esc(t.id)}" ${selectedTpl && t.id === selectedTpl.id ? 'selected' : ''}>${esc(t.nama)} (${esc(t.kode)})</option>`).join('')}
            </select>
          </label>
        </div>

        ${!selectedTpl ? '<p class="text-sm text-on-surface-muted">Belum ada template aktif. Pindai template Google Docs/Sheets/Slides di tab Template Scanner.</p>' : `
          <form id="deCreateDocForm" class="flex flex-col gap-4">
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              ${(selectedTpl.bidangObj || []).map(f => {
                const defVal = autoPrefill[f.kunci] !== undefined ? autoPrefill[f.kunci] : '';
                if (f.tipe === 'textarea') {
                  return `
                    <label class="md:col-span-2 flex flex-col gap-1">
                      <span class="font-label text-xs font-semibold text-on-surface">${esc(f.label)} <span class="font-mono text-[10px] text-outline">{{${esc(f.kunci)}}}</span></span>
                      <textarea name="${esc(f.kunci)}" rows="3" ${f.wajib ? 'required' : ''} class="rounded-xl border border-outline-variant bg-canvas text-sm p-3">${esc(defVal)}</textarea>
                    </label>
                  `;
                }
                return `
                  <label class="flex flex-col gap-1">
                    <span class="font-label text-xs font-semibold text-on-surface">${esc(f.label)} <span class="font-mono text-[10px] text-outline">{{${esc(f.kunci)}}}</span></span>
                    <input type="${esc(f.tipe || 'text')}" name="${esc(f.kunci)}" value="${esc(defVal)}" ${f.wajib ? 'required' : ''}
                      class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-canvas text-sm">
                  </label>
                `;
              }).join('')}
            </div>

            <!-- Slot Pejabat Penanda Tangan -->
            <div class="border-t border-outline-variant pt-4 flex flex-col gap-3">
              <h3 class="font-label text-xs font-bold uppercase tracking-wider text-secondary">Penanda Tangan Dokumen (${(selectedTpl.slotTtdObj || []).length || 1} Slot)</h3>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                ${((selectedTpl.slotTtdObj && selectedTpl.slotTtdObj.length) ? selectedTpl.slotTtdObj : [{ slot: 1, label: 'Penanda Tangan 1' }]).map((s, idx) => `
                  <label class="flex flex-col gap-1">
                    <span class="font-label text-xs font-semibold text-on-surface">${esc(s.label)}</span>
                    <select data-de-slot="${s.slot}" class="min-h-[44px] rounded-xl border border-outline-variant bg-canvas text-sm">
                      ${state.pejabat.map((p, pi) => `<option value="${esc(p.id)}" ${pi === idx ? 'selected' : ''}>${esc(p.nama)}${p.gelar ? ', ' + esc(p.gelar) : ''} — ${esc(p.jabatan)}</option>`).join('')}
                    </select>
                  </label>
                `).join('')}
              </div>
            </div>

            <div class="flex flex-wrap justify-end gap-2 pt-2">
              <button type="submit" class="min-h-[44px] px-6 rounded-xl bg-primary hover:bg-on-primary-container text-white font-label text-sm font-semibold inline-flex items-center gap-2">
                <span class="material-symbols-outlined text-lg">save</span>
                <span>Simpan Draf Dokumen</span>
              </button>
            </div>
          </form>
        `}
      </div>
    `;

    const sel = el.querySelector('#deSelectTpl');
    if (sel) sel.addEventListener('change', () => {
      state.selectedTemplateId = sel.value;
      renderFormBuilder(el, appCtx);
    });

    const form = el.querySelector('#deCreateDocForm');
    if (form && selectedTpl) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const dataIsian = {};
        for (const [k, v] of fd.entries()) dataIsian[k] = v;

        const penandatangan = [];
        form.querySelectorAll('[data-de-slot]').forEach(sEl => {
          const pjb = state.pejabat.find(p => p.id === sEl.value);
          if (pjb) penandatangan.push({ slot: Number(sEl.dataset.deSlot), pejabatId: pjb.id, nama: pjb.nama, jabatan: pjb.jabatan, nip: pjb.nip });
        });

        const res = await window.SimApi.api('de.dokumen.create', {
          templateId: selectedTpl.id,
          dataIsian,
          penandatangan
        });
        appCtx.toast(res.message, res.success ? 'success' : 'error');
        if (res.success) {
          await ensureLoaded(true);
          state.activeTab = 'dokumen';
          render(document.getElementById('view-dokumen'), appCtx);
        }
      });
    }
  }

  function renderTemplateScanner(el, appCtx) {
    el.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <form id="deScanForm" class="lg:col-span-5 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3.5">
          <h2 class="font-headline text-base font-bold text-on-surface">Pindai Template Baru</h2>
          <p class="text-xs text-on-surface-muted">Tempelkan URL/ID Google Docs, Sheets, atau Slides yang memuat placeholder seperti <code class="font-mono">{{NOMOR}}</code>, <code class="font-mono">{{PORSI_DITERIMA | ribuan}}</code>, <code class="font-mono">{{NAMA_PEJABAT_1}}</code>, dan <code class="font-mono">{{QR}}</code>.</p>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">URL atau File ID Google Drive</span>
            <input name="fileId" type="text" required placeholder="https://docs.google.com/document/d/..." class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Kode Penomoran</span>
              <input name="kode" type="text" required value="BAST-MBG" class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono uppercase">
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Engine</span>
              <select name="engine" class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
                <option value="docs">Google Docs</option>
                <option value="sheets">Google Sheets</option>
                <option value="slides">Google Slides</option>
              </select>
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Nama Template</span>
            <input name="nama" type="text" required placeholder="Contoh: Berita Acara Distribusi Harian" class="min-h-[44px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
          </label>
          <button type="submit" class="min-h-[44px] rounded-xl bg-secondary hover:bg-navy-shell text-white font-label text-sm font-semibold inline-flex items-center justify-center gap-1.5">
            <span class="material-symbols-outlined text-lg">document_scanner</span>
            <span>Pindai Placeholder Otomatis</span>
          </button>
        </form>

        <div class="lg:col-span-7 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
          <h2 class="font-headline text-base font-bold text-on-surface">Daftar Template Terdaftar (${state.templates.length})</h2>
          <div class="flex flex-col gap-2.5">
            ${state.templates.map(t => `
              <div class="p-4 rounded-xl border border-outline-variant bg-canvas flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div class="flex items-center gap-2">
                    <span class="font-label text-sm font-bold text-on-surface">${esc(t.nama)}</span>
                    <span class="px-2 py-0.5 rounded-md bg-secondary-container text-on-secondary-container font-mono text-[11px]">${esc(t.kode)} · v${t.versi}</span>
                  </div>
                  <p class="text-xs text-on-surface-muted mt-1">
                    Engine: <strong class="uppercase">${esc(t.engine)}</strong> · ${(t.bidangObj || []).length} field isian · ${(t.slotTtdObj || []).length} slot TTD
                  </p>
                </div>
                <span class="px-2.5 py-1 rounded-full text-xs font-label font-semibold ${String(t.aktif) !== 'false' ? 'bg-primary-container text-on-primary-container' : 'bg-surface-muted text-outline'}">
                  ${String(t.aktif) !== 'false' ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    el.querySelector('#deScanForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const res = await window.SimApi.api('de.template.scan', Object.fromEntries(fd.entries()));
      appCtx.toast(res.message, res.success ? 'success' : 'error');
      if (res.success) { await ensureLoaded(true); renderTemplateScanner(el, appCtx); }
    });
  }

  function renderPejabatTab(el, appCtx) {
    el.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <form id="dePejabatForm" class="lg:col-span-5 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
          <h2 class="font-headline text-base font-bold text-on-surface">Tambah / Edit Pejabat Penanda Tangan</h2>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Nama Lengkap</span>
            <input name="nama" type="text" required placeholder="Drs. Hendra Wijaya" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">Gelar</span>
              <input name="gelar" type="text" placeholder="M.Pd" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-label text-xs font-semibold">NIP</span>
              <input name="nip" type="text" placeholder="19720514..." class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono">
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Jabatan</span>
            <input name="jabatan" type="text" required placeholder="Kepala Sekolah" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">Email Google (Opsional OAuth)</span>
            <input name="email" type="email" placeholder="kepsek@sekolah.sch.id" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-xs font-semibold">PIN Tanda Tangan (6 Digit Angka)</span>
            <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required placeholder="••••••" class="min-h-[42px] px-3 rounded-xl border border-outline-variant bg-canvas text-sm font-mono tracking-widest">
          </label>
          <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Simpan Pejabat & Hash PIN</button>
        </form>

        <div class="lg:col-span-7 bg-surface rounded-2xl border border-outline-variant p-5 shadow-sm flex flex-col gap-3">
          <h2 class="font-headline text-base font-bold text-on-surface">Daftar Pejabat Penanda Tangan (${state.pejabat.length})</h2>
          <div class="flex flex-col gap-2.5">
            ${state.pejabat.map(p => `
              <div class="p-4 rounded-xl border border-outline-variant bg-canvas flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p class="font-label text-sm font-bold text-on-surface">${esc(p.nama)}${p.gelar ? ', ' + esc(p.gelar) : ''}</p>
                  <p class="text-xs text-on-surface-muted">${esc(p.jabatan)} · <span class="font-mono">NIP: ${esc(p.nip || '-')}</span></p>
                </div>
                <span class="px-2.5 py-1 rounded-full text-xs font-label font-semibold ${p.pinAda ? 'bg-primary-container text-on-primary-container' : 'bg-error-container text-on-error-container'}">
                  ${p.pinAda ? 'PIN 6-Digit Aktif' : 'PIN Belum Diatur'}
                </span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    el.querySelector('#dePejabatForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const res = await window.SimApi.api('de.pejabat.save', Object.fromEntries(fd.entries()));
      appCtx.toast(res.message, res.success ? 'success' : 'error');
      if (res.success) { e.target.reset(); await ensureLoaded(true); renderPejabatTab(el, appCtx); }
    });
  }

  function renderVerifikasiTab(el, appCtx, prefillKode = '', prefillSig = '') {
    el.innerHTML = `
      <div class="max-w-xl mx-auto bg-surface rounded-2xl border border-outline-variant p-6 shadow-sm flex flex-col gap-4">
        <div class="flex items-center gap-3">
          <div class="w-12 h-12 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center">
            <span class="material-symbols-outlined text-2xl">verified_user</span>
          </div>
          <div>
            <h2 class="font-headline text-base font-bold text-on-surface">Verifikasi Keaslian Dokumen Ber-QR & HMAC</h2>
            <p class="text-xs text-on-surface-muted">Masukkan 20 karakter kode verifikasi yang tertera di bawah QR dokumen resmi SIM-MBG.</p>
          </div>
        </div>

        <form id="deVerifyForm" class="flex flex-col sm:flex-row gap-2.5">
          <input id="deVerifyKode" type="text" required value="${esc(prefillKode)}" placeholder="Contoh: MBG2026VERIFY98765AB"
            class="flex-1 min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-canvas font-mono text-sm uppercase">
          <input id="deVerifySig" type="hidden" value="${esc(prefillSig)}">
          <button type="submit" class="min-h-[44px] px-5 rounded-xl bg-primary text-white font-label text-sm font-semibold shrink-0">Cek Keaslian</button>
        </form>

        <div id="deVerifyResult" class="hidden"></div>
      </div>
    `;

    const doCheck = async (kode, sig) => {
      const res = await window.SimApi.api('de.dokumen.verify', { kode, sig });
      const box = el.querySelector('#deVerifyResult');
      box.classList.remove('hidden');
      if (res.success && res.data && res.data.valid) {
        const d = res.data;
        box.innerHTML = `
          <div class="p-4 rounded-xl bg-primary-container border border-emerald-fresh text-on-primary-container flex flex-col gap-2 text-xs">
            <div class="font-label text-sm font-bold flex items-center gap-1.5">
              <span class="material-symbols-outlined text-lg">check_circle</span>
              ${esc(res.message)}
            </div>
            <div class="grid grid-cols-2 gap-1.5 pt-1">
              <span>Nomor Dokumen:</span><strong class="font-mono">${esc(d.nomor)}</strong>
              <span>Jenis:</span><strong>${esc(d.namaTemplate)}</strong>
              <span>Instansi:</span><strong>${esc(d.institusi)}</strong>
              <span>Terbit:</span><strong>${new Date(d.terbit).toLocaleString('id-ID')}</strong>
              <span>Penanda Tangan:</span><strong>${(d.penandatangan || []).map(p => esc(p.nama)).join(', ') || '-'}</strong>
            </div>
            <div class="font-mono text-[10px] opacity-80 break-all pt-1 border-t border-primary/20">SHA-256 PDF: ${esc(d.hashPdf || '-')}</div>
          </div>
        `;
      } else {
        box.innerHTML = `
          <div class="p-4 rounded-xl bg-error-container border border-coral-red text-on-error-container text-xs font-label font-semibold flex items-center gap-2">
            <span class="material-symbols-outlined text-lg">cancel</span>
            <span>${esc(res.message || 'Dokumen tidak valid.')}</span>
          </div>
        `;
      }
    };

    el.querySelector('#deVerifyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      doCheck(el.querySelector('#deVerifyKode').value, el.querySelector('#deVerifySig').value);
    });

    if (prefillKode) doCheck(prefillKode, prefillSig);
  }

  function openApproveModal(dokumenId, appCtx) {
    appCtx.openModal('Persetujuan Tanda Tangan Pejabat (PIN 6 Digit)', `
      <form id="modalApproveForm" class="flex flex-col gap-3.5">
        <p class="text-xs text-on-surface-muted">Masukkan PIN 6 digit penanda tangan untuk mengesahkan dokumen. Setelah semua slot menyetujui, dokumen otomatis <strong>TERBIT (Beku)</strong> dan diberi nomor + QR verifikasi.${window.SimApi.IS_DEMO ? ' <em>(PIN Demo: 123456)</em>' : ''}</p>
        <label class="flex flex-col gap-1">
          <span class="font-label text-xs font-semibold">Pilih Pejabat</span>
          <select name="pejabatId" class="min-h-[44px] rounded-xl border border-outline-variant bg-canvas text-sm">
            ${state.pejabat.map(p => `<option value="${esc(p.id)}">${esc(p.nama)} — ${esc(p.jabatan)}</option>`).join('')}
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-label text-xs font-semibold">PIN 6 Digit</span>
          <input name="pin" type="password" inputmode="numeric" maxlength="6" required placeholder="••••••" class="min-h-[44px] px-3.5 rounded-xl border border-outline-variant bg-canvas font-mono text-base tracking-widest">
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-label text-xs font-semibold">Catatan (Opsional)</span>
          <input name="catatan" type="text" placeholder="Disetujui untuk diterbitkan" class="min-h-[42px] px-3.5 rounded-xl border border-outline-variant bg-canvas text-sm">
        </label>
        <button type="submit" class="min-h-[44px] rounded-xl bg-primary text-white font-label text-sm font-semibold">Sahkan & Tanda Tangani</button>
      </form>
    `);

    document.getElementById('modalApproveForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const res = await window.SimApi.api('de.dokumen.approve', {
        dokumenId,
        pejabatId: fd.get('pejabatId'),
        pin: fd.get('pin'),
        catatan: fd.get('catatan')
      });
      appCtx.toast(res.message, res.success ? 'success' : 'error');
      if (res.success) {
        appCtx.closeModal();
        await ensureLoaded(true);
        render(document.getElementById('view-dokumen'), appCtx);
      }
    });
  }

  function openBypassModal(dokumenId, appCtx) {
    appCtx.openModal('Bypass Penerbitan Dokumen (Admin Sekolah)', `
      <form id="modalBypassForm" class="flex flex-col gap-3.5">
        <div class="p-3 rounded-xl bg-tertiary-container text-on-tertiary-container text-xs">
          <strong>Perhatian Audit:</strong> Penerbitan via Bypass Admin wajib menyertakan alasan resmi dan dicatat permanen di <code class="font-mono">DE_Persetujuan</code> & <code class="font-mono">Log_Audit</code>.
        </div>
        <label class="flex flex-col gap-1">
          <span class="font-label text-xs font-semibold">Alasan Wajib Bypass</span>
          <textarea name="alasan" rows="3" required minlength="5" placeholder="Contoh: Pejabat sedang dinas luar, dokumen mendesak untuk laporan SPPG..." class="rounded-xl border border-outline-variant bg-canvas text-sm p-3"></textarea>
        </label>
        <button type="submit" class="min-h-[44px] rounded-xl bg-tertiary text-white font-label text-sm font-semibold">Terbitkan via Bypass Admin</button>
      </form>
    `);

    document.getElementById('modalBypassForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const alasan = new FormData(e.target).get('alasan');
      const res = await window.SimApi.api('de.dokumen.bypass', { dokumenId, alasan });
      appCtx.toast(res.message, res.success ? 'success' : 'error');
      if (res.success) {
        appCtx.closeModal();
        await ensureLoaded(true);
        render(document.getElementById('view-dokumen'), appCtx);
      }
    });
  }

  window.SimDocEngine = {
    render,
    renderVerifikasiPublic: (container, appCtx, kode, sig) => renderVerifikasiTab(container, appCtx, kode, sig),
    invalidate: () => { state.loaded = false; }
  };
})();
