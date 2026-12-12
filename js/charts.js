/**
 * ============================================================================
 * SIM-MBG — Chart.js Manager (Update In-Place Tanpa .destroy() Berulang)
 * ============================================================================
 */
(function () {
  const instances = {};

  function getTextColor() {
    return document.documentElement.classList.contains('dark') ? '#CBD5E1' : '#475569';
  }
  function getGridColor() {
    return document.documentElement.classList.contains('dark') ? 'rgba(148,163,184,0.15)' : 'rgba(226,232,240,0.8)';
  }

  function renderDashboardCharts(chartsData) {
    if (!window.Chart || !chartsData) return;

    const textColor = getTextColor();
    const gridColor = getGridColor();

    // 1. Tren Distribusi 7 Hari
    const trendCanvas = document.getElementById('trendChart');
    if (trendCanvas) {
      const t = chartsData.trend || { labels: [], diterima: [], menerima: [], sisa: [] };
      if (instances.trend && instances.trend.canvas === trendCanvas) {
        instances.trend.data.labels = t.labels;
        instances.trend.data.datasets[0].data = t.diterima;
        instances.trend.data.datasets[1].data = t.menerima;
        instances.trend.data.datasets[2].data = t.sisa;
        instances.trend.options.scales.x.ticks.color = textColor;
        instances.trend.options.scales.y.ticks.color = textColor;
        instances.trend.options.scales.y.grid.color = gridColor;
        instances.trend.options.plugins.legend.labels.color = textColor;
        instances.trend.update('none');
      } else {
        if (instances.trend) instances.trend.destroy();
        instances.trend = new Chart(trendCanvas, {
          type: 'bar',
          data: {
            labels: t.labels,
            datasets: [
              { label: 'Diterima', data: t.diterima, backgroundColor: '#1E3A8A', borderRadius: 5 },
              { label: 'Siswa Menerima', data: t.menerima, backgroundColor: '#10B981', borderRadius: 5 },
              { label: 'Sisa', data: t.sisa, backgroundColor: '#F59E0B', borderRadius: 5 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 180 },
            plugins: { legend: { position: 'bottom', labels: { color: textColor, boxWidth: 12, font: { family: 'Plus Jakarta Sans', size: 11 } } } },
            scales: {
              x: { grid: { display: false }, ticks: { color: textColor, font: { size: 11 } } },
              y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: textColor, font: { size: 11 } } }
            }
          }
        });
      }
    }

    // 2. Persentase Penerimaan Per Kelas (Horizontal Bar)
    const classCanvas = document.getElementById('classChart');
    if (classCanvas) {
      const c = chartsData.perKelas || { labels: [], pct: [] };
      if (instances.perKelas && instances.perKelas.canvas === classCanvas) {
        instances.perKelas.data.labels = c.labels;
        instances.perKelas.data.datasets[0].data = c.pct;
        instances.perKelas.options.scales.x.ticks.color = textColor;
        instances.perKelas.options.scales.y.ticks.color = textColor;
        instances.perKelas.options.scales.x.grid.color = gridColor;
        instances.perKelas.update('none');
      } else {
        if (instances.perKelas) instances.perKelas.destroy();
        instances.perKelas = new Chart(classCanvas, {
          type: 'bar',
          data: {
            labels: c.labels,
            datasets: [{ label: '% Penerimaan', data: c.pct, backgroundColor: '#047857', borderRadius: 5 }]
          },
          options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 180 },
            plugins: { legend: { display: false } },
            scales: {
              x: { max: 100, beginAtZero: true, grid: { color: gridColor }, ticks: { color: textColor, callback: v => v + '%', font: { size: 11 } } },
              y: { grid: { display: false }, ticks: { color: textColor, font: { family: 'Plus Jakarta Sans', size: 11, weight: '600' } } }
            }
          }
        });
      }
    }

    // 3. Alasan Tidak Menerima (Doughnut)
    const reasonCanvas = document.getElementById('reasonChart');
    if (reasonCanvas) {
      const r = chartsData.alasan || { labels: ['Sakit', 'Izin', 'Alpa', 'Alergi/Menolak'], data: [0, 0, 0, 0] };
      const sum = (r.data || []).reduce((a, b) => a + b, 0);
      const displayData = sum > 0 ? r.data : [1];
      const displayLabels = sum > 0 ? r.labels : ['Semua Menerima (100%)'];
      const displayColors = sum > 0 ? ['#F59E0B', '#1E3A8A', '#EF4444', '#10B981'] : ['#D1FAE5'];

      if (instances.alasan && instances.alasan.canvas === reasonCanvas) {
        instances.alasan.data.labels = displayLabels;
        instances.alasan.data.datasets[0].data = displayData;
        instances.alasan.data.datasets[0].backgroundColor = displayColors;
        instances.alasan.options.plugins.legend.labels.color = textColor;
        instances.alasan.update('none');
      } else {
        if (instances.alasan) instances.alasan.destroy();
        instances.alasan = new Chart(reasonCanvas, {
          type: 'doughnut',
          data: {
            labels: displayLabels,
            datasets: [{ data: displayData, backgroundColor: displayColors, borderWidth: 0 }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            animation: { duration: 180 },
            plugins: { legend: { position: 'bottom', labels: { color: textColor, boxWidth: 12, font: { family: 'Plus Jakarta Sans', size: 11 } } } }
          }
        });
      }
    }
  }

  window.SimCharts = { renderDashboardCharts };
})();
