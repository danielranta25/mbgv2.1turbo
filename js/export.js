/**
 * ============================================================================
 * SIM-MBG — Ekspor Excel/CSV Instan & Cetak PDF Resmi A4 Berkop Sekolah
 * ============================================================================
 */
(function () {
  function escCsv(val) {
    const s = String(val === undefined || val === null ? '' : val);
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function downloadCsv(filename, headers, rows) {
    const bom = '\uFEFF'; // UTF-8 BOM agar Microsoft Excel Indonesia membaca sempurna
    const lines = [headers.map(escCsv).join(',')].concat(
      rows.map(r => r.map(escCsv).join(','))
    );
    const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportLaporanExcel(laporanData, tabMode) {
    if (!laporanData) return;
    const per = laporanData.periode || {};
    const suffix = `${per.tglMulai || 'hari'}_sd_${per.tglAkhir || 'hari'}`;

    if (tabMode === 'siswa') {
      const headers = ['Tanggal', 'Kelas', 'NISN', 'Nama Siswa', 'Status Terima', 'Keterangan'];
      const rows = (laporanData.logSiswa || []).map(r => [
        r.Tanggal, r.Nama_Kelas, r.NISN, r.Nama_Siswa, r.Status_Terima, r.Keterangan
      ]);
      downloadCsv(`SIM-MBG_Riwayat_Siswa_${suffix}.csv`, headers, rows);
    } else {
      const headers = ['Tanggal', 'Kelas', 'Disalurkan', 'Siswa Menerima', 'Tidak Menerima', 'Porsi Sisa', 'Selisih', 'Tindak Lanjut Sisa', 'Status Verifikasi', 'Waktu Verifikasi'];
      const rows = (laporanData.distribusi || []).map(d => [
        d.Tanggal, d.Nama_Kelas, d.Porsi_Disalurkan, d.Total_Menerima, d.Total_Tidak_Menerima,
        d.Porsi_Sisa, d.Selisih, d.Tindak_Lanjut_Sisa, d.Status_Verifikasi, d.Waktu_Verifikasi
      ]);
      downloadCsv(`SIM-MBG_Rekap_Distribusi_${suffix}.csv`, headers, rows);
    }
  }

  function formatTanggalIndo(tglStr) {
    if (!tglStr) return '-';
    try {
      const d = new Date(tglStr.length === 10 ? tglStr + 'T00:00:00' : tglStr);
      return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    } catch { return tglStr; }
  }

  function printLaporanPdfResmi(laporanData, pengaturan, docMeta) {
    const printEl = document.getElementById('printArea');
    if (!printEl || !laporanData) return;
    const p = pengaturan || {};
    const r = laporanData.ringkasan || {};
    const per = laporanData.periode || {};
    const rows = laporanData.distribusi || [];

    const qrImgUrl = (docMeta && docMeta.kodeVerifikasi)
      ? `https://quickchart.io/qr?size=110&margin=1&text=${encodeURIComponent(docMeta.urlVerifikasi || docMeta.kodeVerifikasi)}`
      : '';

    printEl.innerHTML = `
      <div style="font-family:'Instrument Sans', Arial, sans-serif; color:#0F172A; padding:18px 24px; max-width:900px; margin:0 auto;">
        <!-- Kop Sekolah Resmi -->
        <div style="display:flex; align-items:center; gap:16px; border-bottom:3px solid #162454; padding-bottom:12px; margin-bottom:16px;">
          <img src="./icon-192.png" alt="Logo" style="width:64px; height:64px; object-fit:contain;">
          <div style="flex:1;">
            <div style="font-size:18px; font-weight:800; color:#162454; letter-spacing:0.3px;">${(p.NAMA_SEKOLAH || 'SEKOLAH PELAKSANA MBG').toUpperCase()}</div>
            <div style="font-size:12px; color:#334155;">NPSN: ${p.NPSN || '-'} · Tahun Ajaran ${p.TAHUN_AJARAN || '2026/2027'}</div>
            <div style="font-size:11px; color:#475569;">${p.ALAMAT_SEKOLAH || ''}</div>
          </div>
          ${qrImgUrl ? `<div style="text-align:center;">
            <img src="${qrImgUrl}" alt="QR Verifikasi" style="width:74px; height:74px; border:1px solid #CBD5E1; padding:2px;">
            <div style="font-size:8px; font-family:monospace; color:#334155; margin-top:2px;">${docMeta.kodeVerifikasi}</div>
          </div>` : ''}
        </div>

        <!-- Judul Laporan -->
        <div style="text-align:center; margin-bottom:16px;">
          <div style="font-size:15px; font-weight:700; text-transform:uppercase; color:#0F172A;">
            ${docMeta && docMeta.judul ? docMeta.judul : 'LAPORAN & BERITA ACARA REKONSILIASI DISTRIBUSI MBG'}
          </div>
          ${docMeta && docMeta.nomor ? `<div style="font-size:12px; font-family:monospace; margin-top:2px;">Nomor: ${docMeta.nomor}</div>` : ''}
          <div style="font-size:12px; color:#475569; margin-top:4px;">
            Periode: ${formatTanggalIndo(per.tglMulai)} ${per.tglMulai !== per.tglAkhir ? ' s.d. ' + formatTanggalIndo(per.tglAkhir) : ''}
          </div>
        </div>

        <!-- Ringkasan Rekonsiliasi -->
        <table style="width:100%; border-collapse:collapse; margin-bottom:16px; font-size:12px;">
          <tr>
            <td style="border:1px solid #CBD5E1; padding:8px; background:#F8FAFC;"><strong>Porsi Diterima</strong><br><span style="font-size:15px; font-weight:700;">${r.porsiDiterima || 0}</span> (Rusak: ${r.porsiRusakAwal || 0})</td>
            <td style="border:1px solid #CBD5E1; padding:8px; background:#F8FAFC;"><strong>Disalurkan ke Kelas</strong><br><span style="font-size:15px; font-weight:700;">${r.porsiDisalurkan || 0}</span></td>
            <td style="border:1px solid #CBD5E1; padding:8px; background:#F8FAFC;"><strong>Siswa Menerima</strong><br><span style="font-size:15px; font-weight:700; color:#047857;">${r.siswaMenerima || 0}</span> (Tidak: ${r.tidakMenerima || 0})</td>
            <td style="border:1px solid #CBD5E1; padding:8px; background:#F8FAFC;"><strong>Porsi Sisa / Selisih</strong><br><span style="font-size:15px; font-weight:700;">${r.porsiSisa || 0}</span> / <span style="color:${(r.totalSelisihKelas || r.selisihSekolah) ? '#DC2626' : '#047857'}; font-weight:700;">${(r.totalSelisihKelas || 0) + Math.abs(r.selisihSekolah || 0)}</span></td>
          </tr>
        </table>

        <!-- Tabel Rincian Per Kelas -->
        <table style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:24px;">
          <thead>
            <tr style="background:#162454; color:#FFFFFF;">
              <th style="border:1px solid #162454; padding:7px; text-align:left;">Tanggal</th>
              <th style="border:1px solid #162454; padding:7px; text-align:left;">Kelas</th>
              <th style="border:1px solid #162454; padding:7px; text-align:right;">Disalurkan</th>
              <th style="border:1px solid #162454; padding:7px; text-align:right;">Menerima</th>
              <th style="border:1px solid #162454; padding:7px; text-align:right;">Tidak Terima</th>
              <th style="border:1px solid #162454; padding:7px; text-align:right;">Sisa</th>
              <th style="border:1px solid #162454; padding:7px; text-align:left;">Tindak Lanjut Sisa</th>
              <th style="border:1px solid #162454; padding:7px; text-align:center;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(d => `
              <tr>
                <td style="border:1px solid #CBD5E1; padding:6px;">${d.Tanggal}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; font-weight:600;">${d.Nama_Kelas}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; text-align:right;">${d.Porsi_Disalurkan}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; text-align:right;">${d.Total_Menerima}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; text-align:right;">${d.Total_Tidak_Menerima}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; text-align:right;">${d.Porsi_Sisa}</td>
                <td style="border:1px solid #CBD5E1; padding:6px;">${d.Tindak_Lanjut_Sisa || '-'}</td>
                <td style="border:1px solid #CBD5E1; padding:6px; text-align:center; font-weight:600;">${d.Status_Verifikasi}${d.Selisih ? ' (' + d.Selisih + ')' : ''}</td>
              </tr>
            `).join('') : '<tr><td colspan="8" style="border:1px solid #CBD5E1; padding:12px; text-align:center;">Belum ada data distribusi pada periode ini.</td></tr>'}
          </tbody>
        </table>

        <!-- Blok Tanda Tangan Resmi -->
        <table style="width:100%; margin-top:28px; font-size:12px;">
          <tr>
            <td style="width:50%; text-align:center; vertical-align:top;">
              <div>Mengetahui,</div>
              <div style="font-weight:700;">Kepala Sekolah</div>
              <div style="height:64px;"></div>
              <div style="font-weight:700; text-decoration:underline;">${p.NAMA_KEPALA_SEKOLAH || '................................'}</div>
              <div style="font-size:11px; color:#475569;">NIP. ${p.NIP_KEPALA_SEKOLAH || '-'}</div>
            </td>
            <td style="width:50%; text-align:center; vertical-align:top;">
              <div>Dicetak tanggal ${formatTanggalIndo(window.SimApi.todayStr())}</div>
              <div style="font-weight:700;">Koordinator / Pengelola MBG</div>
              <div style="height:64px;"></div>
              <div style="font-weight:700; text-decoration:underline;">${p.NAMA_KOORDINATOR_MBG || '................................'}</div>
              <div style="font-size:11px; color:#475569;">NIP. ${p.NIP_KOORDINATOR_MBG || '-'}</div>
            </td>
          </tr>
        </table>
      </div>
    `;

    printEl.classList.remove('hidden');
    setTimeout(() => {
      window.print();
      printEl.classList.add('hidden');
    }, 150);
  }

  /**
   * Cetak Surat Pernyataan Penerimaan / Penolakan Program MBG (TTD Siswa & Orang Tua/Wali)
   */
  function printSuratPernyataanSiswa(siswa, kelasObj, pengaturan) {
    const printEl = document.getElementById('printArea');
    if (!printEl || !siswa) return;
    const p = pengaturan || {};
    const k = kelasObj || {};
    const isMenolak = String(siswa.Status_Kesediaan || 'Menerima') === 'Menolak';
    const tglCetak = formatTanggalIndo(window.SimApi.todayStr());
    const escHtml = (s) => String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    printEl.innerHTML = `
      <div style="font-family:'Instrument Sans', Arial, sans-serif; color:#0F172A; padding:24px 36px; max-width:820px; margin:0 auto; line-height:1.6; font-size:13px;">
        <!-- Kop Sekolah Resmi -->
        <div style="display:flex; align-items:center; gap:16px; border-bottom:3px solid #162454; padding-bottom:12px; margin-bottom:20px;">
          <img src="./icon-192.png" alt="Logo" style="width:62px; height:62px; object-fit:contain;">
          <div style="flex:1; text-align:center;">
            <div style="font-size:17px; font-weight:800; color:#162454; letter-spacing:0.3px;">${escHtml((p.NAMA_SEKOLAH || 'SEKOLAH PELAKSANA MBG').toUpperCase())}</div>
            <div style="font-size:12px; color:#334155;">NPSN: ${escHtml(p.NPSN || '-')} · Tahun Ajaran ${escHtml(p.TAHUN_AJARAN || '2026/2027')}</div>
            <div style="font-size:11px; color:#475569;">${escHtml(p.ALAMAT_SEKOLAH || '')}</div>
          </div>
          <div style="width:62px;"></div>
        </div>

        <!-- Judul Surat -->
        <div style="text-align:center; margin-bottom:20px;">
          <div style="font-size:15px; font-weight:800; text-decoration:underline; text-transform:uppercase; color:#0F172A;">
            SURAT PERNYATAAN ${isMenolak ? 'PENOLAKAN' : 'KESEDIAAN PENERIMAAN'} PROGRAM MAKAN BERGIZI GRATIS (MBG)
          </div>
          <div style="font-size:11.5px; color:#475569; margin-top:4px;">Tahun Ajaran ${escHtml(p.TAHUN_AJARAN || '2026/2027')}</div>
        </div>

        <p style="margin-bottom:10px;">Yang bertanda tangan di bawah ini:</p>

        <!-- Identitas Orang Tua / Wali -->
        <table style="width:100%; border-collapse:collapse; margin-bottom:14px; font-size:13px;">
          <tr><td style="width:210px; padding:3px 0;">Nama Orang Tua / Wali Siswa</td><td style="width:14px;">:</td><td style="font-weight:600;">${escHtml(siswa.Nama_Ortu || '................................................................')}</td></tr>
          <tr><td style="padding:3px 0;">Nomor HP / WhatsApp</td><td>:</td><td>${escHtml(siswa.No_HP_Ortu || '................................................................')}</td></tr>
        </table>

        <p style="margin-bottom:10px;">Selaku Orang Tua / Wali dari peserta didik:</p>

        <!-- Identitas Peserta Didik -->
        <table style="width:100%; border-collapse:collapse; margin-bottom:16px; font-size:13px;">
          <tr><td style="width:210px; padding:3px 0;">Nama Peserta Didik</td><td style="width:14px;">:</td><td style="font-weight:700;">${escHtml(siswa.Nama_Siswa)}</td></tr>
          <tr><td style="padding:3px 0;">NISN / ID Siswa</td><td>:</td><td style="font-family:monospace;">${escHtml(siswa.NISN || siswa.ID_Siswa || '-')}</td></tr>
          <tr><td style="padding:3px 0;">Kelas</td><td>:</td><td style="font-weight:600;">${escHtml(k.Nama_Kelas || siswa.ID_Kelas || '-')}</td></tr>
          <tr><td style="padding:3px 0;">Jenis Kelamin</td><td>:</td><td>${siswa.Jenis_Kelamin === 'P' ? 'Perempuan' : 'Laki-laki'}</td></tr>
          <tr><td style="padding:3px 0;">Catatan Alergi / Kesehatan</td><td>:</td><td style="font-weight:600; color:${siswa.Catatan_Khusus ? '#B45309' : '#0F172A'};">${escHtml(siswa.Catatan_Khusus || 'Tidak ada catatan alergi')}</td></tr>
        </table>

        <!-- Kotak Pernyataan -->
        <div style="border:1.5px solid ${isMenolak ? '#DC2626' : '#047857'}; background:${isMenolak ? '#FEF2F2' : '#ECFDF5'}; border-radius:10px; padding:14px 16px; margin-bottom:16px;">
          <p style="margin:0 0 8px 0;">Dengan penuh kesadaran dan tanpa paksaan dari pihak mana pun, menyatakan bahwa kami:</p>
          <div style="display:flex; gap:24px; margin:8px 0; font-size:13.5px; font-weight:700;">
            <span>[${!isMenolak ? ' ✓ ' : ' &nbsp; '}] MENERIMA / BERSEDIA mengikuti Program MBG</span>
            <span>[${isMenolak ? ' ✓ ' : ' &nbsp; '}] MENOLAK / TIDAK MENGIKUTI Program MBG</span>
          </div>
          ${isMenolak ? `
            <div style="margin-top:8px; font-size:12.5px;">
              <strong>Alasan Penolakan / Keterangan:</strong> ${escHtml(siswa.Alasan_Penolakan || '................................................................')}
            </div>
          ` : `
            <div style="margin-top:8px; font-size:12.5px;">
              <strong>Catatan Khusus Makanan:</strong> ${escHtml(siswa.Catatan_Khusus || 'Sesuai menu standar program MBG sekolah.')}
            </div>
          `}
        </div>

        <p style="margin-bottom:24px; text-align:justify;">
          Demikian surat pernyataan ini kami buat dengan sebenar-benarnya sebagai dasar pendataan dan pengaturan distribusi Program Makan Bergizi Gratis (MBG) di ${escHtml(p.NAMA_SEKOLAH || 'sekolah')}. Apabila di kemudian hari terdapat perubahan kesediaan atau kondisi kesehatan/alergi peserta didik, kami bersedia memberitahukan secara tertulis kepada Wali Kelas.
        </p>

        <!-- Blok Tanda Tangan: Siswa & Orang Tua/Wali -->
        <div style="text-align:right; margin-bottom:14px; font-size:12.5px;">${escHtml(tglCetak)}</div>
        <table style="width:100%; border-collapse:collapse; font-size:12.5px; margin-bottom:24px;">
          <tr>
            <td style="width:50%; text-align:center; vertical-align:top; padding:0 12px;">
              <div>Peserta Didik (Siswa),</div>
              <div style="height:68px;"></div>
              <div style="font-weight:700; text-decoration:underline;">${escHtml(siswa.Nama_Siswa)}</div>
              <div style="font-size:11px; color:#475569;">NISN. ${escHtml(siswa.NISN || '-')}</div>
            </td>
            <td style="width:50%; text-align:center; vertical-align:top; padding:0 12px;">
              <div>Orang Tua / Wali Siswa,</div>
              <div style="height:68px; display:flex; align-items:center; justify-content:center;">
                <span style="border:1px dashed #94A3B8; color:#94A3B8; font-size:10px; padding:4px 10px;">Materai / TTD</span>
              </div>
              <div style="font-weight:700; text-decoration:underline;">${escHtml(siswa.Nama_Ortu || '( .................................... )')}</div>
              <div style="font-size:11px; color:#475569;">Orang Tua / Wali</div>
            </td>
          </tr>
        </table>

        <!-- Mengetahui Wali Kelas -->
        <table style="width:100%; border-collapse:collapse; font-size:12.5px;">
          <tr>
            <td style="text-align:center; vertical-align:top;">
              <div>Mengetahui,</div>
              <div style="font-weight:700;">Wali Kelas ${escHtml(k.Nama_Kelas || '')}</div>
              <div style="height:58px;"></div>
              <div style="font-weight:700; text-decoration:underline;">${escHtml(k.Nama_Wali_Kelas || '( .................................... )')}</div>
            </td>
          </tr>
        </table>
      </div>
    `;

    printEl.classList.remove('hidden');
    setTimeout(() => {
      window.print();
      printEl.classList.add('hidden');
    }, 150);
  }

  window.SimExport = {
    downloadCsv,
    exportLaporanExcel,
    printLaporanPdfResmi,
    printSuratPernyataanSiswa,
    formatTanggalIndo
  };
})();
