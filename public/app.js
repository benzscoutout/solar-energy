lucide.createIcons();

const ALLOWED_OWNER_EMAIL = 'benz.mercidez@gmail.com';
const IS_LOCAL_DEV = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
let firebaseAuth = null;
let currentGoogleUser = null;
let dashboardBooted = false;

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (currentGoogleUser) {
    const idToken = await currentGoogleUser.getIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 || res.status === 403) {
    try {
      const clone = res.clone();
      const body = await clone.json();
      if (body.authRequired || body.authDenied) {
        lockAppGate(body.message || 'กรุณาเข้าสู่ระบบด้วย Google');
      }
    } catch {
      // ignore
    }
  }
  return res;
}

const MAX_PV_CAPACITY_KW = 5.5;
let currentScenario = 'auto';
let lastRawJson = '';
const displayedValues = {
  pv: 0,
  load: 0,
  grid: 0,
  today: 0
};

// ==================== MEA / PEA TARIFF ENGINE (2569) ====================
let tariffConfig = {
  meterType: localStorage.getItem('solar-meter-type') || 'normal', // 'normal' | 'tou'
  ft: Number(localStorage.getItem('solar-ft-rate') || '0.1623') // Sep-Dec 2569 Ft
};

function getCurrentTariffInfo() {
  const ft = Number.isFinite(tariffConfig.ft) ? tariffConfig.ft : 0.1623;
  if (tariffConfig.meterType === 'tou') {
    const now = new Date();
    const day = now.getDay(); // 0 = Sun, 6 = Sat
    const hour = now.getHours();
    const isWeekday = day >= 1 && day <= 5;
    const isOnPeak = isWeekday && hour >= 9 && hour < 22;
    const base = isOnPeak ? 5.7982 : 2.6369;
    const rate = (base + ft) * 1.07;
    return {
      rate,
      ft,
      label: isOnPeak ? 'TOU On-Peak' : 'TOU Off-Peak',
      isOnPeak
    };
  }
  // Normal Residential >150 units tier (base 4.2218 + Ft + VAT 7%)
  const rate = (4.2218 + ft) * 1.07;
  return {
    rate,
    ft,
    label: 'อัตราก้าวหน้า',
    isOnPeak: false
  };
}

function setMeterType(type) {
  tariffConfig.meterType = type;
  localStorage.setItem('solar-meter-type', type);
  document.querySelectorAll('[data-meter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.meter === type);
  });
  if (window.latestEnergyState) {
    updateTariffUI(window.latestEnergyState);
  }
}

function promptEditFt() {
  const input = window.prompt('ระบุค่า Ft ล่าสุด (บาท/หน่วย ก่อน VAT 7%):', String(tariffConfig.ft));
  if (input === null) return;
  const val = Number(input.trim());
  if (Number.isFinite(val) && val >= -1 && val <= 5) {
    tariffConfig.ft = val;
    localStorage.setItem('solar-ft-rate', String(val));
    if (window.latestEnergyState) {
      updateTariffUI(window.latestEnergyState);
    }
  }
}

function accumulateLocalGridPurchase(gridKw) {
  const todayKey = `solar-purchase-${formatDateYmd(0)}`;
  const now = Date.now();
  let saved = { kwh: 0, lastTs: now };
  try {
    const raw = localStorage.getItem(todayKey);
    if (raw) saved = JSON.parse(raw);
  } catch {
    // ignore
  }
  const dtHours = Math.min(0.1, Math.max(0, (now - (saved.lastTs || now)) / 3600000));
  if (gridKw > 0.03 && dtHours > 0) {
    saved.kwh = Number((saved.kwh + gridKw * dtHours).toFixed(4));
  }
  saved.lastTs = now;
  try {
    localStorage.setItem(todayKey, JSON.stringify(saved));
  } catch {
    // ignore
  }
  return saved.kwh;
}

function updateTariffUI(state) {
  const { rate, ft, label } = getCurrentTariffInfo();
  const gridKw = Number(state.gridKw ?? 0);
  const todayKwh = Number(state.todayKwh ?? 0);
  const siseliPurchaseKwh = Number(state.dayPurchaseKwh ?? 0);
  const hasSiseliPurchase = Boolean(state.hasRealDailyPurchase) || siseliPurchaseKwh > 0;
  const displayPurchaseKwh = hasSiseliPurchase
    ? siseliPurchaseKwh
    : accumulateLocalGridPurchase(gridKw);

  const badge = document.getElementById('tariff-period-badge');
  const ftDisplay = document.getElementById('ft-display');
  const summarySolarEl = document.getElementById('summary-solar-kwh');
  const rateNowEl = document.getElementById('tariff-rate-now');
  const hourlyEl = document.getElementById('grid-cost-hourly');
  const gridKwNowEl = document.getElementById('grid-kw-now');
  const gridTodayEl = document.getElementById('grid-cost-today');
  const gridKwhEl = document.getElementById('grid-kwh-today');
  const gridNoteEl = document.getElementById('grid-purchase-note');
  const solarSavingsEl = document.getElementById('solar-savings-baht');
  const solarKwhEl = document.getElementById('solar-kwh-today');

  if (badge) badge.textContent = label;
  if (ftDisplay) ftDisplay.textContent = ft.toFixed(4);
  if (summarySolarEl) summarySolarEl.textContent = `${todayKwh.toFixed(2)} kWh`;
  if (rateNowEl) rateNowEl.textContent = `เรท ${rate.toFixed(2)} ฿/หน่วย`;

  const importingKw = Math.max(0, gridKw);
  const hourlyBaht = importingKw * rate;
  if (hourlyEl) {
    hourlyEl.textContent = importingKw > 0.03 ? `฿${hourlyBaht.toFixed(1)} / ชม.` : '฿0.0 / ชม.';
  }
  if (gridKwNowEl) {
    gridKwNowEl.textContent = importingKw > 0.03 ? `กำลังดึง ${importingKw.toFixed(2)} kW` : 'ไม่ดึงไฟการไฟฟ้า';
  }

  const purchaseBaht = displayPurchaseKwh * rate;
  if (gridTodayEl) {
    gridTodayEl.textContent = hasSiseliPurchase
      ? `฿${Math.round(purchaseBaht).toLocaleString()}`
      : `~฿${purchaseBaht.toFixed(1)}`;
  }
  if (gridKwhEl) gridKwhEl.textContent = `(${displayPurchaseKwh.toFixed(2)} kWh)`;
  if (gridNoteEl) {
    gridNoteEl.textContent = state.gridPurchaseSource === 'record_5min'
      ? `คำนวณจากข้อมูลทุก 5 นาที (${state.sampleCount || '--'} จุด)`
      : hasSiseliPurchase
        ? 'ยอดจากอินเวอร์เตอร์วันนี้'
        : 'กำลังสะสมยอดระหว่างเปิดเว็บ...';
  }

  const savingsBaht = todayKwh * rate;
  if (solarSavingsEl) solarSavingsEl.textContent = `฿${Math.round(savingsBaht).toLocaleString()}`;
  if (solarKwhEl) solarKwhEl.textContent = `(${todayKwh.toFixed(1)} kWh)`;

  // Also keep KPI card savings & Grid HUD synced with selected tariff
  const kpiSavings = document.getElementById('savings-thb');
  if (kpiSavings) kpiSavings.textContent = `฿${Math.round(savingsBaht).toLocaleString()}`;

  const gridSub = document.getElementById('svg-grid-sub');
  if (gridSub && gridKw > 0.04) {
    gridSub.textContent = `ซื้อไฟ • ฿${hourlyBaht.toFixed(1)}/ชม.`;
  }

  const gridDirText = document.getElementById('grid-direction-text');
  if (gridDirText && gridKw > 0.04) {
    gridDirText.textContent = `ซื้อไฟ ~฿${hourlyBaht.toFixed(1)}/ชม.`;
  }
}

// ==================== THEME ====================
function initTheme() {
  const saved = localStorage.getItem('solar-theme');
  const theme = saved || 'light';
  document.documentElement.setAttribute('data-theme', theme);
  updateThemeIcon(theme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('solar-theme', next);
  updateThemeIcon(next);
  if (window.solar3d) window.solar3d.setTheme(next);
}

function updateThemeIcon(theme) {
  const btn = document.getElementById('theme-toggle');
  btn.innerHTML = `<i data-lucide="${theme === 'light' ? 'moon' : 'sun'}" class="w-4 h-4"></i>`;
  lucide.createIcons();
}

// ==================== NUMBER ANIMATION ====================
function animateValue(el, start, end, decimals = 2, duration = 650, suffix = '') {
  if (!el) return;
  const startTime = performance.now();
  const delta = end - start;

  function frame(now) {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const value = start + delta * eased;
    el.textContent = value.toFixed(decimals) + suffix;
    if (progress < 1) {
      requestAnimationFrame(frame);
    }
  }
  requestAnimationFrame(frame);
}

// ==================== 3D ENERGY FLOW & CHINT EV CONTROLLER ====================
let evPreviewActive = false;

function toggleEvPreview() {
  evPreviewActive = !evPreviewActive;
  const btn = document.getElementById('ev-sim-btn');
  const label = document.getElementById('ev-sim-label');
  if (btn) btn.classList.toggle('active', evPreviewActive);
  if (label) label.textContent = evPreviewActive ? 'กำลังชาร์จ Chint EV (7.4 kW)' : 'จำลองชาร์จ Chint EV';

  if (window.latestEnergyState) {
    updateEnergyDiagram(window.latestEnergyState);
  }
}

function estimateCloudiness(pvKw) {
  const now = new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  if (hour < 6.5 || hour > 17.8) return 0; // twilight/night
  const clearSkyKw = 5.2 * Math.pow(Math.sin(((hour - 6) / 12.2) * Math.PI), 1.15);
  if (clearSkyKw < 0.4) return 0;
  const ratio = pvKw / clearSkyKw;
  if (ratio >= 0.72) return 0;
  if (ratio >= 0.45) return 0.45;
  return 0.92;
}

function updateEnergyDiagram({ pvKw, pv1Kw = 0, pv2Kw = 0, loadKw, gridKw, evKw = 0, acKw = 0, todayKwh = 0, dayPurchaseKwh = 0 }) {
  const activeEvKw = evKw > 0 ? evKw : evPreviewActive ? 7.4 : 0;
  const activeAcKw = acKw > 0 ? acKw : Number(window.latestCarrierKw || 0);
  const cloudiness = currentScenario === 'cloudy' ? 0.92 : estimateCloudiness(pvKw);
  const theme = document.documentElement.getAttribute('data-theme') || 'light';

  window.latestEnergyState = { pvKw, pv1Kw, pv2Kw, loadKw, gridKw, evKw: activeEvKw, acKw: activeAcKw, cloudiness, todayKwh, dayPurchaseKwh, theme };

  // Push live state to Three.js 3D Scene
  if (window.solar3d) {
    window.solar3d.updateState(window.latestEnergyState);
  }

  // 1. Solar PV HUD + PV1 (East 5 panels) / PV2 (South 7 panels) + Weather
  const pvEl = document.getElementById('svg-pv-value');
  if (pvEl) pvEl.textContent = `${pvKw.toFixed(2)} kW`;
  const pv1El = document.getElementById('svg-pv1-val');
  const pv2El = document.getElementById('svg-pv2-val');
  if (pv1El) pv1El.textContent = pv1Kw.toFixed(2);
  if (pv2El) pv2El.textContent = pv2Kw.toFixed(2);

  const weatherBadge = document.getElementById('sky-weather-badge');
  if (weatherBadge) {
    const h = new Date().getHours();
    if (h < 6 || h >= 18) {
      weatherBadge.textContent = '🌙 กลางคืน';
      weatherBadge.style.color = 'var(--text-muted)';
    } else if (cloudiness >= 0.75) {
      weatherBadge.textContent = '☁️ เมฆครึ้ม';
      weatherBadge.style.color = 'var(--text-secondary)';
    } else if (cloudiness >= 0.3) {
      weatherBadge.textContent = '⛅ มีเมฆบางส่วน';
      weatherBadge.style.color = 'var(--solar)';
    } else {
      weatherBadge.textContent = '☀️ แดดจ้า';
      weatherBadge.style.color = 'var(--solar)';
    }
  }

  // 2. Home Load HUD
  const loadEl = document.getElementById('svg-load-value');
  if (loadEl) loadEl.textContent = `${loadKw.toFixed(2)} kW`;

  // 3. Chint EV Charger HUD
  const evVal = document.getElementById('svg-ev-value');
  const evSub = document.getElementById('svg-ev-sub');
  const evDot = document.getElementById('ev-status-dot');
  if (evVal && evSub && evDot) {
    if (activeEvKw > 0.05) {
      evVal.textContent = `${activeEvKw.toFixed(2)} kW`;
      evSub.textContent = evKw > 0 ? 'กำลังชาร์จรถ EV' : 'จำลองชาร์จ 32A';
      evSub.style.color = 'var(--battery)';
      evDot.style.background = 'var(--battery)';
      evDot.style.boxShadow = '0 0 8px var(--battery)';
    } else {
      evVal.textContent = 'Standby';
      evSub.textContent = 'พร้อมเชื่อมต่อ Chint EV';
      evSub.style.color = 'var(--text-muted)';
      evDot.style.background = '#94a3b8';
      evDot.style.boxShadow = 'none';
    }
  }

  // 4. Utility Grid HUD (positive = Import, negative = Export)
  const gridAbs = Math.abs(gridKw);
  const isExporting = gridKw < -0.04;
  const isImporting = gridKw > 0.04;
  const gridVal = document.getElementById('svg-grid-value');
  const gridSub = document.getElementById('svg-grid-sub');
  const gridDot = document.getElementById('grid-hud-dot');

  if (gridVal) gridVal.textContent = `${gridAbs.toFixed(2)} kW`;
  if (gridSub && gridDot) {
    if (isExporting) {
      gridSub.textContent = 'ขายไฟคืนการไฟฟ้า';
      gridSub.style.color = 'var(--export)';
      gridDot.style.background = 'var(--export)';
    } else if (isImporting) {
      gridSub.textContent = 'ซื้อไฟจากการไฟฟ้า';
      gridSub.style.color = 'var(--import)';
      gridDot.style.background = 'var(--import)';
    } else {
      gridSub.textContent = 'สมดุล (0 kW)';
      gridSub.style.color = 'var(--text-muted)';
      gridDot.style.background = '#94a3b8';
    }
  }

  // 5. Natural language flow summary
  const summaryEl = document.getElementById('flow-summary');
  if (summaryEl) {
    if (activeEvKw > 0.05) {
      summaryEl.textContent = `กำลังชาร์จรถ EV ผ่าน Chint Charger (${activeEvKw.toFixed(1)} kW) ร่วมกับพลังงานแสงอาทิตย์ ${pvKw.toFixed(2)} kW`;
    } else if (isExporting) {
      summaryEl.textContent = `โซลาร์เซลล์ผลิตไฟเกินความต้องการ กำลังจ่ายไฟเลี้ยงบ้านและขายคืนการไฟฟ้า ${gridAbs.toFixed(2)} kW`;
    } else if (pvKw > 0.05 && isImporting) {
      summaryEl.textContent = `โซลาร์เซลล์ช่วยจ่ายไฟ (${pvKw.toFixed(2)} kW) และดึงไฟจากการไฟฟ้าเสริม ${gridAbs.toFixed(2)} kW`;
    } else if (pvKw <= 0.05) {
      summaryEl.textContent = `ช่วงกลางคืน — บ้านรับพลังงานจากการไฟฟ้า ${gridAbs.toFixed(2)} kW`;
    } else {
      summaryEl.textContent = `โซลาร์เซลล์จ่ายไฟหล่อเลี้ยงบ้านอย่างสมดุล ${pvKw.toFixed(2)} kW`;
    }
  }
}

// ==================== 24H SVG AREA CHART ====================
let chartDayOffset = 0;

function formatDateYmd(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function updateChartDateLabel() {
  const label = document.getElementById('chart-date-label');
  const nextBtn = document.getElementById('chart-next-day');
  if (label) {
    if (chartDayOffset === 0) label.textContent = 'วันนี้';
    else if (chartDayOffset === -1) label.textContent = 'เมื่อวาน';
    else label.textContent = formatDateYmd(chartDayOffset);
  }
  if (nextBtn) {
    nextBtn.disabled = chartDayOffset >= 0;
  }
}

function shiftChartDate(delta) {
  const next = chartDayOffset + delta;
  if (next > 0) return;
  chartDayOffset = next;
  updateChartDateLabel();
  fetchDailyOverview();
}

async function fetchDailyOverview() {
  const dateStr = formatDateYmd(chartDayOffset);
  const legendAc = document.getElementById('legend-ac');
  try {
    const [res, carrierRes] = await Promise.all([
      apiFetch(`/api/solar-daily?date=${encodeURIComponent(dateStr)}&scenario=${encodeURIComponent(currentScenario)}`),
      apiFetch(`/api/carrier/energy?date=${encodeURIComponent(dateStr)}`, {
        headers: getCarrierHeaders()
      }).catch(() => null)
    ]);

    if (res.status === 401) return;
    const result = await res.json();

    let summary = result.success && result.summary ? result.summary : null;
    if (summary && carrierRes && carrierRes.ok) {
      const cData = await carrierRes.json();
      if (cData.success && Array.isArray(cData.hourly)) {
        const hourMap = new Map(cData.hourly.map((h) => [h.hour.slice(0, 2), Number(h.kwh || 0)]));
        const firstSolarHour = summary.points.length > 0 ? Number(String(summary.points[0].hour).slice(0, 2)) : 6;
        const earlyAcPoints = [];
        for (let h = 0; h < firstSolarHour; h++) {
          const hh = String(h).padStart(2, '0');
          const acVal = hourMap.get(hh) ?? 0;
          if (acVal > 0 || h === 0) {
            earlyAcPoints.push({ hour: `${hh}:00`, pv: 0, load: 0, ac: acVal });
          }
        }
        summary.hasAc = true;
        summary.points = [
          ...earlyAcPoints,
          ...summary.points.map((pt) => ({
            ...pt,
            ac: hourMap.get(String(pt.hour).slice(0, 2)) ?? 0
          }))
        ];
        if (legendAc) legendAc.classList.remove('hidden');
      }
    } else if (legendAc) {
      legendAc.classList.add('hidden');
    }

    if (summary) {
      renderPowerChart(summary);
    }

    if (result.success && result.energySummary && chartDayOffset === 0 && window.latestEnergyState) {
      const es = result.energySummary;
      if (es.gridPurchaseKwh !== null && es.gridPurchaseKwh !== undefined) {
        window.latestEnergyState.dayPurchaseKwh = es.gridPurchaseKwh;
        window.latestEnergyState.hasRealDailyPurchase = true;
        window.latestEnergyState.gridPurchaseSource = es.gridPurchaseSource || 'siseli';
        window.latestEnergyState.sampleCount = es.sampleCount;
      }
      if (es.pvKwh !== null && es.pvKwh !== undefined && es.pvKwh > window.latestEnergyState.todayKwh) {
        window.latestEnergyState.todayKwh = es.pvKwh;
      }
      updateTariffUI(window.latestEnergyState);
    }
  } catch (err) {
    console.warn('Daily chart fetch error:', err);
  }
}

function renderPowerChart(summary, svgId = 'power-chart', tooltipId = 'chart-tooltip', peakBadgeId = 'chart-peak-badge', loadLegendId = 'legend-load') {
  const svg = document.getElementById(svgId);
  const tooltip = document.getElementById(tooltipId);
  const peakBadge = peakBadgeId ? document.getElementById(peakBadgeId) : null;
  const loadLegend = loadLegendId ? document.getElementById(loadLegendId) : null;
  if (!svg) return;

  const curve = Array.isArray(summary) ? summary : summary?.points || [];
  const hasLoad = Array.isArray(summary)
    ? curve.some((d) => d.load !== null && d.load !== undefined)
    : Boolean(summary?.hasLoad);
  const hasAc = Boolean(summary?.hasAc) || curve.some((d) => d.ac !== null && d.ac !== undefined);

  if (loadLegend) loadLegend.classList.toggle('hidden', !hasLoad);

  if (peakBadge) {
    const peak = Array.isArray(summary)
      ? Math.max(0, ...curve.map((d) => Number(d.pv || 0)))
      : Number(summary?.peakPvKw || 0);
    if (peak > 0) {
      peakBadge.textContent = `Peak ${peak.toFixed(2)} kW`;
      peakBadge.classList.remove('hidden');
    } else {
      peakBadge.classList.add('hidden');
    }
  }

  if (curve.length < 2) {
    svg.innerHTML = `<text x="300" y="102" text-anchor="middle" font-size="12" fill="var(--text-muted)">ยังไม่มีข้อมูลกราฟสำหรับวันนี้</text>`;
    return;
  }

  const width = 600;
  const height = 200;
  const pad = { top: 14, right: 12, bottom: 26, left: 32 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxVal = Math.max(
    4,
    Math.ceil(Math.max(...curve.map((d) => Math.max(Number(d.pv || 0), hasLoad ? Number(d.load || 0) : 0))) + 0.5)
  );

  const xScale = (i) => pad.left + (i / (curve.length - 1)) * plotW;
  const yScale = (v) => pad.top + plotH - (Number(v || 0) / maxVal) * plotH;

  const buildSmoothPath = (points) => {
    if (points.length === 0) return '';
    let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const cx = ((p0.x + p1.x) / 2).toFixed(1);
      d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    return d;
  };

  const pvPts = curve.map((d, i) => ({ x: xScale(i), y: yScale(d.pv) }));
  const loadPts = hasLoad ? curve.map((d, i) => ({ x: xScale(i), y: yScale(d.load) })) : [];
  const acPts = hasAc ? curve.map((d, i) => ({ x: xScale(i), y: yScale(d.ac || 0) })) : [];

  const pvLine = buildSmoothPath(pvPts);
  const pvArea = `${pvLine} L ${pvPts[pvPts.length - 1].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)} L ${pvPts[0].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)} Z`;
  const loadLine = hasLoad ? buildSmoothPath(loadPts) : '';
  const acLine = hasAc ? buildSmoothPath(acPts) : '';

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const gridLinesHtml = yTicks
    .map((val) => {
      const y = yScale(val).toFixed(1);
      return `
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 4" />
        <text x="${pad.left - 8}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="var(--text-muted)" class="tabular-nums">${val}</text>
      `;
    })
    .join('');

  const labelStep = Math.max(1, Math.ceil(curve.length / 7));
  const xLabelsHtml = curve
    .map((d, i) => {
      if (i % labelStep !== 0 && i !== curve.length - 1) return '';
      return `<text x="${xScale(i).toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="10" fill="var(--text-muted)" class="tabular-nums">${d.hour}</text>`;
    })
    .join('');

  const stepW = plotW / (curve.length - 1);
  const hoverZonesHtml = curve
    .map((d, i) => {
      const cx = xScale(i);
      return `<rect
        x="${(cx - stepW / 2).toFixed(1)}"
        y="${pad.top}"
        width="${stepW.toFixed(1)}"
        height="${plotH}"
        fill="transparent"
        data-index="${i}"
        class="chart-hover-zone cursor-crosshair"
      />`;
    })
    .join('');

  svg.innerHTML = `
    <defs>
      <linearGradient id="pvAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.01" />
      </linearGradient>
    </defs>
    ${gridLinesHtml}
    ${xLabelsHtml}
    <path d="${pvArea}" fill="url(#pvAreaGrad)" />
    <path d="${pvLine}" fill="none" stroke="#F59E0B" stroke-width="2.4" stroke-linecap="round" />
    ${hasLoad ? `<path d="${loadLine}" fill="none" stroke="#0EA5E9" stroke-width="2" stroke-linecap="round" stroke-dasharray="5 4" />` : ''}
    ${hasAc ? `<path d="${acLine}" fill="none" stroke="#14B8A6" stroke-width="2" stroke-linecap="round" />` : ''}
    <line class="chart-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="var(--border-strong)" stroke-width="1" opacity="0" />
    <circle class="chart-dot-pv" r="4.5" fill="#F59E0B" stroke="var(--surface)" stroke-width="2" opacity="0" />
    ${hasLoad ? `<circle class="chart-dot-load" r="4" fill="#0EA5E9" stroke="var(--surface)" stroke-width="2" opacity="0" />` : ''}
    ${hasAc ? `<circle class="chart-dot-ac" r="4" fill="#14B8A6" stroke="var(--surface)" stroke-width="2" opacity="0" />` : ''}
    ${hoverZonesHtml}
  `;

  const crosshair = svg.querySelector('.chart-crosshair');
  const dotPv = svg.querySelector('.chart-dot-pv');
  const dotLoad = svg.querySelector('.chart-dot-load');
  const dotAc = svg.querySelector('.chart-dot-ac');

  svg.querySelectorAll('.chart-hover-zone').forEach((zone) => {
    zone.addEventListener('mouseenter', () => {
      const i = Number(zone.dataset.index);
      const item = curve[i];
      const px = pvPts[i].x;
      crosshair.setAttribute('x1', px);
      crosshair.setAttribute('x2', px);
      crosshair.setAttribute('opacity', '1');
      dotPv.setAttribute('cx', px);
      dotPv.setAttribute('cy', pvPts[i].y);
      dotPv.setAttribute('opacity', '1');
      if (dotLoad && loadPts[i]) {
        dotLoad.setAttribute('cx', px);
        dotLoad.setAttribute('cy', loadPts[i].y);
        dotLoad.setAttribute('opacity', '1');
      }
      if (dotAc && acPts[i]) {
        dotAc.setAttribute('cx', px);
        dotAc.setAttribute('cy', acPts[i].y);
        dotAc.setAttribute('opacity', '1');
      }

      tooltip.innerHTML = `
        <div class="font-medium mb-1" style="color: var(--text-primary);">${item.hour} น.</div>
        <div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span>PV: <strong>${Number(item.pv || 0).toFixed(2)} kW</strong></div>
        ${hasLoad ? `<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-sky-500"></span>Load: <strong>${Number(item.load || 0).toFixed(2)} kW</strong></div>` : ''}
        ${hasAc ? `<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-teal-500"></span>แอร์ Carrier: <strong>${Number(item.ac || 0).toFixed(2)} kW</strong></div>` : ''}
      `;
      tooltip.style.opacity = '1';
    });
  });

  svg.addEventListener('mouseleave', () => {
    crosshair.setAttribute('opacity', '0');
    dotPv.setAttribute('opacity', '0');
    if (dotLoad) dotLoad.setAttribute('opacity', '0');
    if (dotAc) dotAc.setAttribute('opacity', '0');
    tooltip.style.opacity = '0';
  });
}

// ==================== DATA FETCH & UI UPDATE ====================
function setScenario(scenario) {
  currentScenario = scenario;
  document.querySelectorAll('.scenario-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scenario === scenario);
  });
  fetchSolarData();
}

async function fetchSolarData() {
  const refreshIcon = document.getElementById('refresh-icon');
  if (refreshIcon) refreshIcon.classList.add('animate-spin');

  try {
    const res = await apiFetch(`/api/solar-status?scenario=${encodeURIComponent(currentScenario)}`);
    const result = await res.json();

    lastRawJson = JSON.stringify(result, null, 2);
    document.getElementById('raw-json').textContent = lastRawJson;

    // Auto-open Login Modal if backend detects Token Expired (401)
    if (res.status === 401 || result.tokenExpired) {
      openLoginModal(true);
      return;
    }

    if (result.deviceSn) {
      document.getElementById('device-sn').textContent = result.deviceSn;
    }

    // Show/hide Demo Mode UI helpers
    const isDemo = result.mode === 'demo';
    document.getElementById('mode-badge').classList.toggle('hidden', !isDemo);
    document.getElementById('scenario-switcher').classList.toggle('hidden', !isDemo);
    const authLabel = document.getElementById('auth-btn-label');
    if (authLabel) {
      authLabel.textContent = isDemo ? 'เข้าสู่ระบบ' : 'Siseli เชื่อมต่อแล้ว';
    }

    if (result.success && (result.normalized || result.raw)) {
      const n = result.normalized || {};
      const pvKw = Number(n.pvKw ?? 0);
      const loadKw = Number(n.loadKw ?? 0);
      const gridKw = Number(n.gridKw ?? 0); // + = Import, - = Export
      const hasBattery = Boolean(n.hasBattery);
      const batteryKw = Number(n.batteryKw ?? 0);
      const soc = n.soc;
      const todayKwh = Number(n.todayEnergy ?? 0);
      const totalKwh = Number(n.totalEnergy ?? 0);
      const maxCapKw = Number(n.powerRatingKw ?? MAX_PV_CAPACITY_KW);
      const savingsThb = n.savingsThb ?? Math.round(todayKwh * 4.18);
      const co2SavedKg = n.co2SavedKg ?? Number((todayKwh * 0.48).toFixed(1));

      // Animate KPI numbers
      animateValue(document.getElementById('pv-power'), displayedValues.pv, pvKw, 2);
      animateValue(document.getElementById('load-power'), displayedValues.load, loadKw, 2);
      animateValue(document.getElementById('grid-power'), displayedValues.grid, Math.abs(gridKw), 2);
      animateValue(document.getElementById('today-yield'), displayedValues.today, todayKwh, 1);

      displayedValues.pv = pvKw;
      displayedValues.load = loadKw;
      displayedValues.grid = Math.abs(gridKw);
      displayedValues.today = todayKwh;

      // PV capacity progress bar
      const pvPct = Math.min(100, Math.round((pvKw / maxCapKw) * 100));
      document.getElementById('pv-bar').style.width = `${pvPct}%`;
      document.getElementById('pv-cap-text').textContent = `${pvPct}% ของกำลังติดตั้ง ${maxCapKw} kW`;

      // Home load solar coverage
      const cleanSupply = Math.max(0, pvKw + Math.max(0, -batteryKw));
      const solarCoveragePct = loadKw > 0 ? Math.min(100, Math.round((cleanSupply / loadKw) * 100)) : 100;
      document.getElementById('load-bar').style.width = `${Math.min(100, Math.round((loadKw / Math.max(maxCapKw, loadKw)) * 100))}%`;
      document.getElementById('load-sub-text').textContent = `พึ่งพาพลังงานสะอาด ${solarCoveragePct}%`;

      // Grid card styling (Export vs Import)
      const gridBadge = document.getElementById('grid-badge');
      const gridIconBox = document.getElementById('grid-icon-box');
      const gridDirText = document.getElementById('grid-direction-text');
      if (gridKw < -0.04) {
        gridBadge.textContent = 'ขายไฟคืน';
        gridBadge.style.background = 'var(--export-soft)';
        gridBadge.style.color = 'var(--export)';
        gridIconBox.style.background = 'var(--export-soft)';
        gridIconBox.style.color = 'var(--export)';
        gridDirText.textContent = 'กำลังจ่ายไฟส่วนเกินคืนระบบ';
      } else if (gridKw > 0.04) {
        gridBadge.textContent = 'ซื้อไฟเข้า';
        gridBadge.style.background = 'var(--import-soft)';
        gridBadge.style.color = 'var(--import)';
        gridIconBox.style.background = 'var(--import-soft)';
        gridIconBox.style.color = 'var(--import)';
        gridDirText.textContent = 'กำลังดึงไฟจากการไฟฟ้า';
      } else {
        gridBadge.textContent = 'สมดุล';
        gridBadge.style.background = 'var(--surface-subtle)';
        gridBadge.style.color = 'var(--text-secondary)';
        gridIconBox.style.background = 'var(--surface-subtle)';
        gridIconBox.style.color = 'var(--text-secondary)';
        gridDirText.textContent = 'ไม่ดึงไฟจากการไฟฟ้า';
      }

      if (n.gridVoltage) {
        document.getElementById('grid-voltage-text').textContent = `${n.gridVoltage} V • ${n.gridFrequency || 50} Hz`;
      }

      // Daily savings & CO2
      document.getElementById('savings-thb').textContent = `฿${Number(savingsThb).toLocaleString()}`;
      document.getElementById('co2-saved').textContent = `${co2SavedKg} kg`;

      // Self-sufficiency ring gauge
      const circumference = 301.59;
      const offset = circumference - (solarCoveragePct / 100) * circumference;
      document.getElementById('self-ring').style.strokeDashoffset = offset.toFixed(2);
      document.getElementById('self-sufficiency-pct').textContent = `${solarCoveragePct}%`;

      // Vitals (PV1 / PV2 strings on live Siseli, or Inverter Temp on demo)
      const vitalLeftLabel = document.getElementById('vital-left-label');
      const vitalLeftVal = document.getElementById('inverter-temp');
      if (n.pv1 && n.pv2) {
        vitalLeftLabel.textContent = 'PV1 / PV2 Strings';
        vitalLeftVal.textContent = `${n.pv1.power.toFixed(2)} / ${n.pv2.power.toFixed(2)} kW`;
      } else {
        vitalLeftLabel.textContent = 'อุณหภูมิ Inverter';
        vitalLeftVal.textContent = n.inverterTemp ? `${n.inverterTemp} °C` : '-- °C';
      }
      document.getElementById('total-yield').textContent = totalKwh ? `${Math.round(totalKwh).toLocaleString()} kWh` : '-- kWh';

      // Update 3D Energy Scene & HUD
      updateEnergyDiagram({
        pvKw,
        pv1Kw: Number(n.pv1?.power ?? 0),
        pv2Kw: Number(n.pv2?.power ?? 0),
        loadKw,
        gridKw,
        evKw: Number(n.evKw ?? 0),
        todayKwh,
        dayPurchaseKwh: Number(n.dayPurchaseKwh ?? 0)
      });
      updateTariffUI(window.latestEnergyState);

      // Refresh Daily Overview Chart from Siseli daily endpoint (or demo curve)
      fetchDailyOverview();

      // Timestamp
      const timeSource = n.deviceTime ? new Date(n.deviceTime) : new Date();
      document.getElementById('last-updated').textContent = timeSource.toLocaleTimeString('th-TH');
    }
  } catch (err) {
    document.getElementById('raw-json').textContent = 'เกิดข้อผิดพลาดในการเชื่อมต่อ Backend: ' + err.message;
  } finally {
    if (refreshIcon) {
      setTimeout(() => refreshIcon.classList.remove('animate-spin'), 400);
    }
  }
}

// ==================== DEBUG ACCORDION ====================
function toggleDebugPanel() {
  const accordion = document.getElementById('debug-accordion');
  const chevron = document.getElementById('debug-chevron');
  const isOpen = accordion.classList.toggle('open');
  chevron.style.transform = isOpen ? 'rotate(180deg)' : 'rotate(0deg)';
}

async function copyRawJson() {
  if (!lastRawJson) return;
  try {
    await navigator.clipboard.writeText(lastRawJson);
    const btn = document.getElementById('copy-json-btn');
    btn.textContent = 'คัดลอกแล้ว ✓';
    setTimeout(() => (btn.textContent = 'คัดลอก JSON'), 1800);
  } catch {
    // fallback ignored
  }
}

// ==================== LOGIN MODAL & AUTH ====================
let activeAuthTab = 'credentials';

function switchAuthTab(tab) {
  activeAuthTab = tab;
  document.getElementById('tab-credentials').classList.toggle('active', tab === 'credentials');
  document.getElementById('tab-token').classList.toggle('active', tab === 'token');
  document.getElementById('fields-credentials').classList.toggle('hidden', tab !== 'credentials');
  document.getElementById('fields-token').classList.toggle('hidden', tab !== 'token');
  hideLoginFeedback();
}

function showLoginFeedback(msg, isError = false) {
  const el = document.getElementById('login-feedback');
  el.textContent = msg;
  el.classList.remove('hidden');
  el.style.background = isError ? 'rgba(239, 68, 68, 0.1)' : 'var(--export-soft)';
  el.style.color = isError ? '#ef4444' : 'var(--export)';
}

function hideLoginFeedback() {
  const el = document.getElementById('login-feedback');
  if (el) el.classList.add('hidden');
}

async function openLoginModal(isExpired = false) {
  const modal = document.getElementById('login-modal');
  const banner = document.getElementById('expired-banner');
  banner.classList.toggle('hidden', !isExpired);
  hideLoginFeedback();

  try {
    const res = await apiFetch('/api/auth/status');
    const info = await res.json();
    if (info.username) document.getElementById('login-username').value = info.username;
    if (info.loginUrl) document.getElementById('login-url').value = info.loginUrl;
    if (info.apiUrl) document.getElementById('login-api-url').value = info.apiUrl;
    if (info.method) document.getElementById('login-method').value = info.method;

    const preview = document.getElementById('auth-token-preview');
    preview.textContent = info.tokenPreview ? `Token: ${info.tokenPreview}` : '';
    document.getElementById('logout-btn').classList.toggle('hidden', !info.hasToken);
  } catch {
    // ignore
  }

  modal.classList.add('open');
  lucide.createIcons();
}

function closeLoginModal() {
  document.getElementById('login-modal').classList.remove('open');
}

async function submitLogin(e) {
  e.preventDefault();
  hideLoginFeedback();

  const btn = document.getElementById('login-submit-btn');
  btn.disabled = true;
  btn.style.opacity = '0.7';

  try {
    const body =
      activeAuthTab === 'credentials'
        ? {
            mode: 'credentials',
            username: document.getElementById('login-username').value.trim(),
            password: document.getElementById('login-password').value,
            loginUrl: document.getElementById('login-url').value.trim()
          }
        : {
            mode: 'token',
            token: document.getElementById('login-token').value.trim(),
            apiUrl: document.getElementById('login-api-url').value.trim(),
            method: document.getElementById('login-method').value
          };

    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();

    if (!res.ok || !data.success) {
      showLoginFeedback(data.message || 'ไม่สามารถเข้าสู่ระบบได้', true);
      return;
    }

    showLoginFeedback(data.message || 'เชื่อมต่อสำเร็จ ✓', false);
    document.getElementById('login-password').value = '';
    setTimeout(() => {
      closeLoginModal();
      fetchSolarData();
    }, 650);
  } catch (err) {
    showLoginFeedback('เกิดข้อผิดพลาด: ' + err.message, true);
  } finally {
    btn.disabled = false;
    btn.style.opacity = '1';
  }
}

async function logoutSession() {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    closeLoginModal();
    fetchSolarData();
  } catch {
    // ignore
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLoginModal();
});

// ==================== DAILY ANALYTICS DASHBOARD ====================
let activeMainView = 'live';
let analyticsLoadedOnce = false;
let selectedDetailDate = formatDateYmd(0);

function switchMainView(view) {
  activeMainView = view;
  document.getElementById('view-live').classList.toggle('hidden', view !== 'live');
  document.getElementById('view-analytics').classList.toggle('hidden', view !== 'analytics');
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });

  if (view === 'live' && window.solar3d) {
    setTimeout(() => window.solar3d.handleResize(), 40);
  } else if (view === 'analytics' && !analyticsLoadedOnce) {
    setAnalyticsPreset(7);
  }
}

function setAnalyticsPreset(days) {
  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.preset) === days);
  });
  const toInput = document.getElementById('analytics-to');
  const fromInput = document.getElementById('analytics-from');
  const toStr = formatDateYmd(0);
  const fromStr = formatDateYmd(-(days - 1));
  if (fromInput) fromInput.value = fromStr;
  if (toInput) toInput.value = toStr;
  loadAnalyticsRange();
}

async function loadAnalyticsRange() {
  const fromInput = document.getElementById('analytics-from');
  const toInput = document.getElementById('analytics-to');
  const fromStr = fromInput?.value || formatDateYmd(-6);
  const toStr = toInput?.value || formatDateYmd(0);

  const sub = document.getElementById('analytics-range-subtitle');
  if (sub) sub.textContent = `กำลังโหลดข้อมูล ${fromStr} ถึง ${toStr}...`;

  try {
    const [res, carrierRes] = await Promise.all([
      apiFetch(`/api/solar-range?from=${encodeURIComponent(fromStr)}&to=${encodeURIComponent(toStr)}`),
      apiFetch(`/api/carrier/range?from=${encodeURIComponent(fromStr)}&to=${encodeURIComponent(toStr)}`, {
        headers: getCarrierHeaders()
      }).catch(() => null)
    ]);

    if (res.status === 401) {
      openLoginModal(true);
      return;
    }
    const result = await res.json();
    if (!result.success || !Array.isArray(result.days)) {
      if (sub) sub.textContent = result.message || 'ไม่สามารถโหลดข้อมูลได้';
      return;
    }

    let carrierConnected = false;
    const carrierMap = new Map();
    if (carrierRes && carrierRes.ok) {
      const cJson = await carrierRes.json();
      if (cJson.success && Array.isArray(cJson.days)) {
        carrierConnected = true;
        cJson.days.forEach((d) => carrierMap.set(d.date, Number(d.totalKwh || 0)));
      }
    }

    analyticsLoadedOnce = true;
    const days = result.days.map((d) => ({
      ...d,
      acKwh: carrierConnected ? (carrierMap.get(d.date) ?? 0) : null
    }));
    const { rate, label } = getCurrentTariffInfo();

    const totalPv = days.reduce((s, d) => s + Number(d.pvKwh || 0), 0);
    const totalGrid = days.reduce((s, d) => s + Number(d.gridPurchaseKwh || 0), 0);
    const totalLoad = days.reduce((s, d) => s + Number(d.loadKwh || d.pvKwh + d.gridPurchaseKwh || 0), 0);
    const totalAc = carrierConnected ? days.reduce((s, d) => s + Number(d.acKwh || 0), 0) : 0;
    const cleanPct = totalLoad > 0 ? Math.min(100, Math.round((totalPv / totalLoad) * 100)) : 0;
    const totalGridBaht = totalGrid * rate;
    const totalSavingsBaht = totalPv * rate;

    document.getElementById('an-pv-kwh').textContent = `${totalPv.toFixed(1)} kWh`;
    document.getElementById('an-pv-sub').textContent = `เฉลี่ย ${(totalPv / Math.max(1, days.length)).toFixed(1)} kWh/วัน`;
    document.getElementById('an-grid-kwh').textContent = `${totalGrid.toFixed(1)} kWh`;
    document.getElementById('an-grid-baht').textContent = `ค่าไฟ ~฿${Math.round(totalGridBaht).toLocaleString()} (${label})`;
    document.getElementById('an-load-kwh').textContent = `${totalLoad.toFixed(1)} kWh`;
    document.getElementById('an-clean-pct').textContent = `พึ่งพาโซลาร์ ${cleanPct}%`;
    document.getElementById('an-savings-baht').textContent = `฿${Math.round(totalSavingsBaht).toLocaleString()}`;
    document.getElementById('an-co2-sub').textContent = `ลด CO₂ ${(totalPv * 0.48).toFixed(1)} kg`;

    const acKwhEl = document.getElementById('an-ac-kwh');
    const acBahtEl = document.getElementById('an-ac-baht');
    const barLegendAc = document.getElementById('an-bar-legend-ac');
    if (barLegendAc) barLegendAc.classList.toggle('hidden', !carrierConnected);
    if (acKwhEl && acBahtEl) {
      if (carrierConnected) {
        acKwhEl.textContent = `${totalAc.toFixed(1)} kWh`;
        acBahtEl.textContent = `ค่าไฟแอร์ ~฿${Math.round(totalAc * rate).toLocaleString()}`;
        acBahtEl.style.color = 'var(--battery)';
      } else {
        acKwhEl.textContent = '-- kWh';
        acBahtEl.textContent = 'กด "เชื่อมต่อแอร์" ด้านบน';
        acBahtEl.style.color = 'var(--text-muted)';
      }
    }

    if (sub) sub.textContent = `สรุปข้อมูล ${days.length} วัน (${fromStr} ถึง ${toStr}) • เรท ${rate.toFixed(2)} ฿/หน่วย`;

    latestAnalyticsDays = days;
    updateTouForecastUI();
    renderAnalyticsBarChart(days, rate, carrierConnected);
    renderAnalyticsTable(days, rate, carrierConnected);

    const lastDay = days[days.length - 1]?.date || toStr;
    loadAnalyticsDetailDay(lastDay);
  } catch (err) {
    if (sub) sub.textContent = 'เกิดข้อผิดพลาดในการโหลดข้อมูล: ' + err.message;
  }
}

let latestAnalyticsDays = [];

function calcNormalMonthlyBill(totalKwh, ft) {
  // MEA/PEA 1.2 Progressive Residential (>150 units/month)
  const tier1 = Math.min(totalKwh, 150) * 3.2484;
  const tier2 = Math.min(Math.max(0, totalKwh - 150), 250) * 4.2218;
  const tier3 = Math.max(0, totalKwh - 400) * 4.4217;
  const serviceFee = 38.22;
  const subtotal = tier1 + tier2 + tier3 + serviceFee + totalKwh * ft;
  return subtotal * 1.07;
}

function calcTouMonthlyBill(onPeakKwh, offPeakKwh, ft) {
  // MEA/PEA 1.3 TOU (<12kV)
  const totalKwh = onPeakKwh + offPeakKwh;
  const energyCost = onPeakKwh * 5.7982 + offPeakKwh * 2.6369;
  const serviceFee = 24.62;
  const subtotal = energyCost + serviceFee + totalKwh * ft;
  return subtotal * 1.07;
}

function updateTouForecastUI() {
  const days = latestAnalyticsDays;
  if (!Array.isArray(days) || days.length === 0) return;

  const { ft } = getCurrentTariffInfo();
  const nightKwhPerDay = Number(document.getElementById('tou-night-slider')?.value ?? 8);
  const evMonthlyKwh = Number(document.getElementById('tou-ev-slider')?.value ?? 150);
  const evPowerKw = Number(document.getElementById('ev-power-slider')?.value ?? 3.0);
  const evAmps = Math.round(evPowerKw / 0.23);

  const nightValEl = document.getElementById('tou-night-val');
  const evValEl = document.getElementById('tou-ev-val');
  const evPowerValEl = document.getElementById('ev-power-val');
  if (nightValEl) nightValEl.textContent = `${nightKwhPerDay} kWh/คืน`;
  if (evValEl) evValEl.textContent = `${evMonthlyKwh} kWh/ด.`;
  if (evPowerValEl) evPowerValEl.textContent = `${evPowerKw.toFixed(1)} kW (${evAmps}A)`;

  const usableDays = days.length > 1 ? days.filter((d) => (d.sampleCount || 0) >= 20 || d.gridPurchaseKwh > 1) : days;
  const activeDays = usableDays.length > 0 ? usableDays : days;
  const nDays = activeDays.length;

  let sumOnPeakDaytime = 0;
  let sumOffPeakDaytime = 0;
  let sumPv = 0;
  let sumLoad = 0;
  let sumPeakKw = 0;

  activeDays.forEach((d) => {
    sumPv += Number(d.pvKwh || 0);
    sumLoad += Number(d.loadKwh || d.pvKwh + d.gridPurchaseKwh || 0);
    sumPeakKw += Number(d.peakPvKw || 0);

    const onP = Number(d.onPeakPurchaseKwh ?? 0);
    const offP = Number(d.offPeakPurchaseKwh ?? 0);
    if (onP > 0 || offP > 0) {
      sumOnPeakDaytime += onP;
      sumOffPeakDaytime += offP;
    } else {
      const dow = new Date(`${d.date}T12:00:00+07:00`).getDay();
      const isWk = dow >= 1 && dow <= 5;
      if (isWk) sumOnPeakDaytime += Number(d.gridPurchaseKwh || 0) * 0.82;
      else sumOffPeakDaytime += Number(d.gridPurchaseKwh || 0);
    }
  });

  const scaleToMonth = 30 / Math.max(1, nDays);
  const avgPvDay = sumPv / Math.max(1, nDays);
  const avgLoadDay = sumLoad / Math.max(1, nDays);
  const avgPeakKw = sumPeakKw / Math.max(1, nDays);

  // Estimate daytime Solar headroom at midday (10:00-14:00) from real stats
  const middayPvKw = Math.max(0.2, avgPeakKw > 0 ? avgPeakKw * 0.72 : avgPvDay / 6.0);
  const middayHouseBaseKw = Math.max(0.3, (avgLoadDay / 11.5) * 0.75);
  const solarHeadroomKw = Math.max(0, middayPvKw - middayHouseBaseKw);

  // Plan A: Normal Meter + Charge EV during Daytime (Solar covers up to solarHeadroomKw, rest bought from Grid)
  const solarShareForEv = evPowerKw > 0 ? Math.min(1, solarHeadroomKw / evPowerKw) : 0;
  const evCoveredBySolarMonthly = evMonthlyKwh * solarShareForEv;
  const evExtraGridDaytimeMonthly = evMonthlyKwh - evCoveredBySolarMonthly;

  const baseHouseMonthlyGrid = (sumOnPeakDaytime + sumOffPeakDaytime) * scaleToMonth + nightKwhPerDay * 30;
  const planATotalGridKwh = baseHouseMonthlyGrid + evExtraGridDaytimeMonthly;
  const planABill = calcNormalMonthlyBill(planATotalGridKwh, ft);

  // Plan B: TOU Meter + Charge EV at Night / Weekends (Off-Peak)
  const planBOnPeakKwh = sumOnPeakDaytime * scaleToMonth;
  const planBOffPeakKwh = sumOffPeakDaytime * scaleToMonth + nightKwhPerDay * 30 + evMonthlyKwh;
  const planBTotalGridKwh = planBOnPeakKwh + planBOffPeakKwh;
  const planBBill = calcTouMonthlyBill(planBOnPeakKwh, planBOffPeakKwh, ft);

  // Positive = Plan B (TOU + Night EV) is cheaper than Plan A (Normal + Day Solar EV)
  const monthlySavings = planABill - planBBill;
  const yearlySavings = monthlySavings * 12;

  const solarSharePct = Math.round(solarShareForEv * 100);
  const onPeakPct = planBTotalGridKwh > 0 ? Math.round((planBOnPeakKwh / planBTotalGridKwh) * 100) : 0;
  const offPeakPct = Math.max(0, 100 - onPeakPct);

  const sampleNote = document.getElementById('tou-sample-note');
  if (sampleNote) sampleNote.textContent = `อ้างอิงสถิติจริง ${nDays} วัน (ขยายเป็น 30 วัน/เดือน)`;

  // Plan A Card
  document.getElementById('tou-normal-bill').innerHTML =
    `฿${Math.round(planABill).toLocaleString()} <span class="text-xs font-normal" style="color: var(--text-muted);">/ เดือน</span>`;
  document.getElementById('tou-normal-meta').textContent =
    `ซื้อไฟรวม ${Math.round(planATotalGridKwh).toLocaleString()} kWh (โซลาร์ช่วยรถ ~${Math.round(evCoveredBySolarMonthly)} kWh • ซื้อเพิ่มให้รถ ~${Math.round(evExtraGridDaytimeMonthly)} kWh)`;

  // Plan B Card
  document.getElementById('tou-bill').innerHTML =
    `฿${Math.round(planBBill).toLocaleString()} <span class="text-xs font-normal" style="color: var(--text-muted);">/ เดือน</span>`;
  document.getElementById('tou-meta').textContent =
    `ซื้อไฟรวม ${Math.round(planBTotalGridKwh).toLocaleString()} kWh • เฉลี่ย ${(planBTotalGridKwh > 0 ? planBBill / planBTotalGridKwh : 0).toFixed(2)} ฿/หน่วย (รวมค่าบริการ ฿24.62)`;

  // Bars
  document.getElementById('ev-sim-solar-pct').textContent = `${solarSharePct}%`;
  document.getElementById('ev-sim-solar-kwh').textContent = Math.round(evCoveredBySolarMonthly).toLocaleString();
  document.getElementById('ev-sim-grid-kwh').textContent = Math.round(evExtraGridDaytimeMonthly).toLocaleString();
  document.getElementById('ev-sim-solar-bar').style.width = `${solarSharePct}%`;
  document.getElementById('ev-sim-grid-bar').style.width = `${100 - solarSharePct}%`;

  document.getElementById('tou-onpeak-pct').textContent = `${onPeakPct}%`;
  document.getElementById('tou-onpeak-kwh').textContent = Math.round(planBOnPeakKwh).toLocaleString();
  document.getElementById('tou-offpeak-pct').textContent = `${offPeakPct}%`;
  document.getElementById('tou-offpeak-kwh').textContent = Math.round(planBOffPeakKwh).toLocaleString();
  document.getElementById('tou-onpeak-bar').style.width = `${onPeakPct}%`;
  document.getElementById('tou-offpeak-bar').style.width = `${offPeakPct}%`;

  // Verdict & Payback
  const badge = document.getElementById('tou-verdict-badge');
  const diffLabel = document.getElementById('tou-diff-label');
  const diffMonthlyEl = document.getElementById('tou-diff-monthly');
  const paybackEl = document.getElementById('tou-payback-meta');
  const adviceEl = document.getElementById('tou-advice-box');
  const meterSwitchCost = 6000;

  if (monthlySavings >= 250) {
    const paybackMonths = Math.max(1, Math.ceil(meterSwitchCost / monthlySavings));
    badge.textContent = 'ติด TOU + ชาร์จกลางคืน คุ้มกว่า!';
    badge.style.background = 'var(--export-soft)';
    badge.style.color = 'var(--export)';
    diffLabel.textContent = 'แผน B (TOU กลางคืน) ประหยัดกว่า แผน A';
    diffMonthlyEl.textContent = `ประหยัด ฿${Math.round(monthlySavings).toLocaleString()} / เดือน`;
    diffMonthlyEl.style.color = 'var(--export)';
    paybackEl.textContent = `ต่อปี ~฿${Math.round(yearlySavings).toLocaleString()} • คืนทุนค่ามิเตอร์ (~฿6,000) ใน ~${paybackMonths} เดือน`;
    adviceEl.innerHTML = `<strong style="color: var(--export);">สรุป: ติด TOU แล้วชาร์จกลางคืนคุ้มกว่าชาร์จกลางวัน!</strong> จากสถิติ ${nDays} วัน แดดกลางวันเฉลี่ย <strong>${middayPvKw.toFixed(2)} kW</strong> หักโหลดบ้าน (~${middayHouseBaseKw.toFixed(2)} kW) เหลือโซลาร์ให้รถได้ ~<strong>${solarHeadroomKw.toFixed(2)} kW</strong> — ถ้าชาร์จกลางวันที่ <strong>${evPowerKw.toFixed(1)} kW (${evAmps}A)</strong> ยังต้องซื้อไฟเพิ่มถึง <strong>~${Math.round(evExtraGridDaytimeMonthly)} kWh/เดือน</strong> การเปลี่ยนเป็น TOU และชาร์จช่วง Off-Peak (หลัง 22:00 น. / ส.–อา.) จึงถูกกว่าถึง <strong>฿${Math.round(monthlySavings).toLocaleString()}/เดือน</strong> ครับ`;
  } else if (monthlySavings > 0) {
    const paybackMonths = Math.ceil(meterSwitchCost / monthlySavings);
    badge.textContent = 'TOU ถูกกว่าเล็กน้อย (ใกล้เคียงกัน)';
    badge.style.background = 'var(--solar-soft)';
    badge.style.color = 'var(--solar)';
    diffLabel.textContent = 'แผน B (TOU กลางคืน) ประหยัดกว่า แผน A';
    diffMonthlyEl.textContent = `ประหยัด ฿${Math.round(monthlySavings).toLocaleString()} / เดือน`;
    diffMonthlyEl.style.color = 'var(--solar)';
    paybackEl.textContent = `ต่อปี ~฿${Math.round(yearlySavings).toLocaleString()} • คืนทุนค่ามิเตอร์ใน ~${paybackMonths} เดือน`;
    adviceEl.innerHTML = `<strong style="color: var(--solar);">สรุป: ใกล้เคียงกัน</strong> — ชาร์จกลางวัน (${evPowerKw.toFixed(1)} kW) โซลาร์ช่วยได้ <strong>${solarSharePct}%</strong> (ซื้อไฟเพิ่ม ~${Math.round(evExtraGridDaytimeMonthly)} kWh/ด.) แต่ถ้าเปลี่ยนเป็น TOU แล้วย้ายชาร์จไปหลัง 22:00 น. จะได้เรทถูกทั้งแอร์กลางคืนและรถ EV ประหยัดเพิ่ม <strong>฿${Math.round(monthlySavings).toLocaleString()}/เดือน</strong> ครับ`;
  } else {
    const extraCost = Math.abs(monthlySavings);
    badge.textContent = 'มิเตอร์ปกติ + ชาร์จกลางวันคุ้มกว่า!';
    badge.style.background = 'var(--solar-soft)';
    badge.style.color = 'var(--solar)';
    diffLabel.textContent = 'แผน A (ชาร์จ Solar กลางวัน) ถูกกว่า แผน B';
    diffMonthlyEl.textContent = `ถูกกว่า ฿${Math.round(extraCost).toLocaleString()} / เดือน`;
    diffMonthlyEl.style.color = 'var(--solar)';
    paybackEl.textContent = `ประหยัดกว่าปีละ ~฿${Math.round(extraCost * 12).toLocaleString()} โดยไม่ต้องเสียค่าเปลี่ยนมิเตอร์`;
    adviceEl.innerHTML = `<strong style="color: var(--solar);">สรุป: ยังไม่ต้องเปลี่ยนเป็น TOU!</strong> ที่ความแรงชาร์จ <strong>${evPowerKw.toFixed(1)} kW (${evAmps}A)</strong> โซลาร์กลางวันของบ้านคุณช่วยจ่ายให้รถได้ถึง <strong>${solarSharePct}%</strong> (ซื้อไฟเพิ่มแค่ ~<strong>${Math.round(evExtraGridDaytimeMonthly)} kWh/เดือน</strong>) ทำให้บิลรวมถูกกว่าการติด TOU ชาร์จกลางคืนอยู่ <strong>฿${Math.round(extraCost).toLocaleString()}/เดือน</strong> ครับ`;
  }
}

function renderAnalyticsBarChart(days, rate, carrierConnected = false) {
  const svg = document.getElementById('analytics-bar-chart');
  const tooltip = document.getElementById('analytics-bar-tooltip');
  if (!svg || days.length === 0) return;

  const width = 760;
  const height = 210;
  const pad = { top: 16, right: 16, bottom: 28, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxVal = Math.max(10, Math.ceil(Math.max(...days.map((d) => Math.max(d.pvKwh, d.gridPurchaseKwh, d.acKwh || 0))) * 1.15));
  const yScale = (v) => pad.top + plotH - (v / maxVal) * plotH;

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const gridHtml = yTicks
    .map((val) => {
      const y = yScale(val).toFixed(1);
      return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 4" />
              <text x="${pad.left - 8}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="var(--text-muted)" class="tabular-nums">${val}</text>`;
    })
    .join('');

  const groupW = plotW / days.length;
  const barCount = carrierConnected ? 3 : 2;
  const barW = Math.min(18, Math.max(4, (groupW * 0.68) / barCount));
  const gap = Math.max(2, barW * 0.16);
  const totalGroupBarsW = barCount * barW + (barCount - 1) * gap;

  const barsHtml = days
    .map((d, i) => {
      const cx = pad.left + (i + 0.5) * groupW;
      const startX = cx - totalGroupBarsW / 2;
      const pvH = Math.max(2, (d.pvKwh / maxVal) * plotH);
      const gridH = Math.max(2, (d.gridPurchaseKwh / maxVal) * plotH);
      const acH = carrierConnected ? Math.max(2, ((d.acKwh || 0) / maxVal) * plotH) : 0;
      const pvY = pad.top + plotH - pvH;
      const gridY = pad.top + plotH - gridH;
      const acY = pad.top + plotH - acH;
      const shortDate = d.date.slice(5);
      const showLabel = days.length <= 14 || i % 2 === 0 || i === days.length - 1;

      return `
        <g class="an-bar-group cursor-pointer" data-index="${i}" data-date="${d.date}">
          <rect x="${(cx - groupW / 2).toFixed(1)}" y="${pad.top}" width="${groupW.toFixed(1)}" height="${plotH}" fill="transparent" />
          <rect x="${startX.toFixed(1)}" y="${pvY.toFixed(1)}" width="${barW.toFixed(1)}" height="${pvH.toFixed(1)}" rx="3" fill="#F59E0B" opacity="0.9" />
          <rect x="${(startX + barW + gap).toFixed(1)}" y="${gridY.toFixed(1)}" width="${barW.toFixed(1)}" height="${gridH.toFixed(1)}" rx="3" fill="#6366F1" opacity="0.88" />
          ${carrierConnected ? `<rect x="${(startX + 2 * (barW + gap)).toFixed(1)}" y="${acY.toFixed(1)}" width="${barW.toFixed(1)}" height="${acH.toFixed(1)}" rx="3" fill="#14B8A6" opacity="0.9" />` : ''}
          ${showLabel ? `<text x="${cx.toFixed(1)}" y="${height - 7}" text-anchor="middle" font-size="10" fill="var(--text-muted)" class="tabular-nums">${shortDate}</text>` : ''}
        </g>
      `;
    })
    .join('');

  svg.innerHTML = `${gridHtml}${barsHtml}`;

  svg.querySelectorAll('.an-bar-group').forEach((g) => {
    g.addEventListener('mouseenter', () => {
      const d = days[Number(g.dataset.index)];
      tooltip.innerHTML = `
        <div class="font-medium mb-1" style="color: var(--text-primary);">${d.date}</div>
        <div class="flex items-center gap-2"><span class="w-2 h-2 rounded-sm bg-amber-500"></span>Solar: <strong>${d.pvKwh.toFixed(1)} kWh</strong> (ประหยัด ฿${Math.round(d.pvKwh * rate)})</div>
        <div class="flex items-center gap-2"><span class="w-2 h-2 rounded-sm bg-indigo-500"></span>การไฟฟ้า: <strong>${d.gridPurchaseKwh.toFixed(1)} kWh</strong> (฿${Math.round(d.gridPurchaseKwh * rate)})</div>
        ${carrierConnected ? `<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-sm bg-teal-500"></span>แอร์ Carrier: <strong>${Number(d.acKwh || 0).toFixed(2)} kWh</strong> (฿${Math.round((d.acKwh || 0) * rate)})</div>` : ''}
      `;
      tooltip.style.opacity = '1';
    });
    g.addEventListener('click', () => {
      loadAnalyticsDetailDay(g.dataset.date);
    });
  });

  svg.addEventListener('mouseleave', () => {
    tooltip.style.opacity = '0';
  });
}

function renderAnalyticsTable(days, rate, carrierConnected = false) {
  const tbody = document.getElementById('analytics-table-body');
  const tfoot = document.getElementById('analytics-table-foot');
  const pill = document.getElementById('analytics-table-summary-pill');
  if (!tbody) return;

  let sumPv = 0;
  let sumGrid = 0;
  let sumLoad = 0;
  let sumAc = 0;
  let sumCostBaht = 0;
  let sumSaveBaht = 0;

  tbody.innerHTML = [...days]
    .reverse()
    .map((d) => {
      const load = d.loadKwh > 0 ? d.loadKwh : d.pvKwh + d.gridPurchaseKwh;
      const cleanPct = load > 0 ? Math.min(100, Math.round((d.pvKwh / load) * 100)) : 0;
      const costBaht = Math.round(d.gridPurchaseKwh * rate);
      const saveBaht = Math.round(d.pvKwh * rate);
      const acKwh = Number(d.acKwh || 0);

      sumPv += d.pvKwh;
      sumGrid += d.gridPurchaseKwh;
      sumLoad += load;
      sumAc += acKwh;
      sumCostBaht += costBaht;
      sumSaveBaht += saveBaht;

      const acCell = carrierConnected
        ? `${acKwh.toFixed(2)} / ฿${Math.round(acKwh * rate)}`
        : '--';
      return `
        <tr onclick="loadAnalyticsDetailDay('${d.date}')" class="hover:bg-slate-500/5 cursor-pointer transition">
          <td class="py-2.5 pr-4 font-medium" style="color: var(--text-primary);">${d.date}</td>
          <td class="py-2.5 px-3 text-right" style="color: var(--solar);">${d.pvKwh.toFixed(1)}</td>
          <td class="py-2.5 px-3 text-right" style="color: var(--import);">${d.gridPurchaseKwh.toFixed(1)}</td>
          <td class="py-2.5 px-3 text-right" style="color: var(--text-primary);">${load.toFixed(1)}</td>
          <td class="py-2.5 px-3 text-right" style="color: var(--battery);">${acCell}</td>
          <td class="py-2.5 px-3 text-right" style="color: var(--text-secondary);">${cleanPct}%</td>
          <td class="py-2.5 px-3 text-right font-medium" style="color: var(--import);">฿${costBaht.toLocaleString()}</td>
          <td class="py-2.5 pl-3 text-right font-medium" style="color: var(--export);">฿${saveBaht.toLocaleString()}</td>
        </tr>
      `;
    })
    .join('');

  const totalCleanPct = sumLoad > 0 ? Math.min(100, Math.round((sumPv / sumLoad) * 100)) : 0;
  const totalAcCell = carrierConnected
    ? `${sumAc.toFixed(2)} / ฿${Math.round(sumAc * rate).toLocaleString()}`
    : '--';

  if (tfoot) {
    tfoot.innerHTML = `
      <tr style="background: var(--surface-subtle);">
        <td class="py-3 pr-4" style="color: var(--text-primary);">รวม (${days.length} วัน)</td>
        <td class="py-3 px-3 text-right" style="color: var(--solar);">${sumPv.toFixed(1)}</td>
        <td class="py-3 px-3 text-right" style="color: var(--import);">${sumGrid.toFixed(1)}</td>
        <td class="py-3 px-3 text-right" style="color: var(--text-primary);">${sumLoad.toFixed(1)}</td>
        <td class="py-3 px-3 text-right" style="color: var(--battery);">${totalAcCell}</td>
        <td class="py-3 px-3 text-right" style="color: var(--text-secondary);">${totalCleanPct}%</td>
        <td class="py-3 px-3 text-right" style="color: var(--import);">฿${sumCostBaht.toLocaleString()}</td>
        <td class="py-3 pl-3 text-right" style="color: var(--export);">฿${sumSaveBaht.toLocaleString()}</td>
      </tr>
    `;
  }

  if (pill) {
    pill.textContent = `รวม ${days.length} วัน • ต้องจ่ายการไฟฟ้า ฿${sumCostBaht.toLocaleString()}`;
  }
}

async function loadAnalyticsDetailDay(dateStr) {
  selectedDetailDate = dateStr;
  const titleEl = document.getElementById('an-detail-date');
  const carrierBadge = document.getElementById('an-detail-carrier');
  const detailLegendAc = document.getElementById('an-detail-legend-ac');
  if (titleEl) titleEl.textContent = dateStr;
  if (carrierBadge) carrierBadge.classList.add('hidden');
  if (detailLegendAc) detailLegendAc.classList.add('hidden');

  try {
    const [dailyRes, carrierRes] = await Promise.all([
      apiFetch(`/api/solar-daily?date=${encodeURIComponent(dateStr)}`),
      apiFetch(`/api/carrier/energy?date=${encodeURIComponent(dateStr)}`, {
        headers: getCarrierHeaders()
      }).catch(() => null)
    ]);

    let dailySummary = null;
    if (dailyRes.status !== 401) {
      const result = await dailyRes.json();
      if (result.success && result.summary) {
        dailySummary = result.summary;
      }
    }

    if (carrierRes && carrierRes.ok) {
      const cData = await carrierRes.json();
      if (cData.success) {
        if (carrierBadge) {
          const { rate } = getCurrentTariffInfo();
          const baht = Math.round(Number(cData.totalKwh || 0) * rate);
          carrierBadge.textContent = `แอร์ Carrier ${Number(cData.totalKwh || 0).toFixed(2)} kWh (~฿${baht})`;
          carrierBadge.classList.remove('hidden');
        }
        // Merge hourly Carrier kWh (~kW average per hour) into the detailed daily curve
        if (dailySummary && Array.isArray(dailySummary.points) && Array.isArray(cData.hourly)) {
          const hourMap = new Map(cData.hourly.map((h) => [h.hour.slice(0, 2), Number(h.kwh || 0)]));
          const firstSolarHour = dailySummary.points.length > 0 ? Number(String(dailySummary.points[0].hour).slice(0, 2)) : 6;
          const earlyAcPoints = [];
          for (let h = 0; h < firstSolarHour; h++) {
            const hh = String(h).padStart(2, '0');
            const acVal = hourMap.get(hh) ?? 0;
            if (acVal > 0 || h === 0) {
              earlyAcPoints.push({ hour: `${hh}:00`, pv: 0, load: 0, ac: acVal });
            }
          }
          dailySummary.hasAc = true;
          dailySummary.points = [
            ...earlyAcPoints,
            ...dailySummary.points.map((pt) => ({
              ...pt,
              ac: hourMap.get(String(pt.hour).slice(0, 2)) ?? 0
            }))
          ];
          if (detailLegendAc) detailLegendAc.classList.remove('hidden');
        }
      }
    }

    if (dailySummary) {
      renderPowerChart(dailySummary, 'analytics-detail-chart', 'analytics-detail-tooltip', 'an-detail-peak', null);
    }
  } catch (err) {
    console.warn('Detail day load error:', err);
  }
}

// ==================== CARRIER IN THE AIR CONTROLLER ====================
function openCarrierModal() {
  const modal = document.getElementById('carrier-modal');
  const fb = document.getElementById('carrier-feedback');
  if (fb) fb.classList.add('hidden');
  if (modal) modal.classList.add('open');
  lucide.createIcons();
}

function closeCarrierModal() {
  const modal = document.getElementById('carrier-modal');
  if (modal) modal.classList.remove('open');
}

function getCarrierHeaders() {
  const token = localStorage.getItem('carrier-token') || '';
  const cid = localStorage.getItem('carrier-consumer-id') || '';
  const headers = {};
  if (token) headers['X-Carrier-Token'] = token;
  if (cid) headers['X-Carrier-Consumer-Id'] = cid;
  return headers;
}

async function submitCarrierLogin(e) {
  e.preventDefault();
  const btn = document.getElementById('carrier-submit-btn');
  const fb = document.getElementById('carrier-feedback');
  const username = document.getElementById('carrier-username').value.trim();
  const password = document.getElementById('carrier-password').value;

  fb.classList.add('hidden');
  btn.disabled = true;
  btn.style.opacity = '0.7';

  try {
    const res = await apiFetch('/api/carrier/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      fb.textContent = data.message || 'ไม่สามารถเชื่อมต่อ Carrier ได้';
      fb.style.background = 'rgba(239, 68, 68, 0.1)';
      fb.style.color = '#ef4444';
      fb.classList.remove('hidden');
      return;
    }

    if (data.token) {
      localStorage.setItem('carrier-token', data.token);
    }
    if (data.consumerId) {
      localStorage.setItem('carrier-consumer-id', data.consumerId);
    }

    fb.textContent = data.message || 'เชื่อมต่อสำเร็จ ✓';
    fb.style.background = 'var(--export-soft)';
    fb.style.color = 'var(--export)';
    fb.classList.remove('hidden');
    document.getElementById('carrier-password').value = '';

    setTimeout(() => {
      closeCarrierModal();
      fetchCarrierToday();
      fetchDailyOverview();
      if (analyticsLoadedOnce) loadAnalyticsRange();
    }, 600);
  } catch (err) {
    fb.textContent = 'เกิดข้อผิดพลาด: ' + err.message;
    fb.style.background = 'rgba(239, 68, 68, 0.1)';
    fb.style.color = '#ef4444';
    fb.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.style.opacity = '1';
  }
}

async function fetchCarrierToday() {
  const badge = document.getElementById('carrier-status-badge');
  const sub = document.getElementById('carrier-subtitle');
  const btnLabel = document.getElementById('carrier-btn-label');
  const grid = document.getElementById('carrier-stats-grid');

  try {
    const res = await apiFetch(`/api/carrier/energy?date=${encodeURIComponent(formatDateYmd(0))}`, {
      headers: getCarrierHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('carrier-token');
      if (badge) badge.textContent = 'ยังไม่เชื่อมต่อ';
      if (grid) grid.classList.add('hidden');
      return;
    }
    const data = await res.json();
    if (!data.success) return;

    const { rate } = getCurrentTariffInfo();
    const totalKwh = Number(data.totalKwh || 0);
    const totalBaht = Math.round(totalKwh * rate);

    const ls = data.liveState;
    if (badge) {
      if (ls && ls.isOn) {
        badge.textContent = `เปิดอยู่ • ${ls.targetTemp ?? '--'}°C`;
        badge.style.background = 'var(--load-soft)';
        badge.style.color = 'var(--load)';
      } else if (ls) {
        badge.textContent = `ปิดอยู่ • ห้อง ${ls.indoorTemp ?? '--'}°C`;
        badge.style.background = 'var(--surface-subtle)';
        badge.style.color = 'var(--text-secondary)';
      } else {
        badge.textContent = 'เชื่อมต่อแล้ว';
        badge.style.background = 'var(--export-soft)';
        badge.style.color = 'var(--export)';
      }
    }
    if (sub) {
      const names = (ls?.name) || (data.devices || []).map((d) => d.name).join(', ') || 'แอร์ Carrier';
      const roomInfo = ls?.indoorTemp ? ` • อุณหภูมิห้อง ${ls.indoorTemp}°C` : '';
      sub.textContent = `${names}${roomInfo} (เรท ${rate.toFixed(2)} ฿/หน่วย)`;
    }
    if (btnLabel) btnLabel.textContent = 'ตั้งค่า Carrier';
    const headerCarrierLabel = document.getElementById('header-carrier-label');
    if (headerCarrierLabel) {
      headerCarrierLabel.textContent = ls?.isOn ? `แอร์เปิด ${ls.targetTemp ?? ''}°C` : 'แอร์ Carrier ✓';
    }
    if (grid) {
      grid.classList.remove('hidden');
      grid.classList.add('grid');
    }

    document.getElementById('carrier-today-baht').textContent = `฿${totalBaht.toLocaleString()}`;
    document.getElementById('carrier-today-kwh').textContent = `(${totalKwh.toFixed(2)} kWh)`;

    const hourly = data.hourly || [];
    const curHour = new Date().getHours();
    const latestSlot = hourly[curHour] || hourly[hourly.length - 1] || { wh: 0, kwh: 0 };
    document.getElementById('carrier-latest-wh').textContent = `${latestSlot.wh} Wh`;

    // Update 3D Scene & Carrier HUD Pill
    const acKwNow = ls?.isOn
      ? Math.max(0.35, Number(latestSlot.kwh || (latestSlot.wh || 0) / 1000))
      : Number(latestSlot.kwh || (latestSlot.wh || 0) / 1000);
    window.latestCarrierKw = acKwNow;
    const acHudVal = document.getElementById('svg-ac-value');
    const acHudSub = document.getElementById('svg-ac-sub');
    const acHudDot = document.getElementById('ac-hud-dot');
    if (acHudVal && acHudSub && acHudDot) {
      acHudVal.textContent = `${totalKwh.toFixed(2)} kWh`;
      if (ls) {
        const stateText = ls.isOn ? `เปิด ${ls.targetTemp ?? '--'}°C` : `ปิด (ห้อง ${ls.indoorTemp ?? '--'}°C)`;
        acHudSub.textContent = `${stateText} • ~฿${totalBaht}`;
        acHudSub.style.color = ls.isOn ? 'var(--load)' : 'var(--text-muted)';
        acHudDot.style.background = ls.isOn ? 'var(--load)' : '#94a3b8';
      } else {
        acHudSub.textContent = `วันนี้ ~฿${totalBaht} (${latestSlot.wh} Wh/ชม.)`;
        acHudSub.style.color = 'var(--load)';
        acHudDot.style.background = 'var(--load)';
      }
    }
    if (window.solar3d && window.latestEnergyState) {
      window.latestEnergyState.acKw = acKwNow;
      window.solar3d.updateState(window.latestEnergyState);
    }

    const spark = document.getElementById('carrier-sparkline');
    if (spark && hourly.length > 0) {
      const maxWh = Math.max(50, ...hourly.map((h) => h.wh));
      spark.innerHTML = hourly
        .map((h) => {
          const pct = Math.max(6, Math.round((h.wh / maxWh) * 100));
          const active = h.wh > 10;
          return `<div title="${h.hour}: ${h.wh} Wh" class="flex-1 rounded-t-sm transition-all" style="height:${pct}%; background:${active ? 'var(--load)' : 'var(--border)'}; opacity:${active ? 0.9 : 0.45};"></div>`;
        })
        .join('');
    }
  } catch {
    // ignore silently if not connected
  }
}

// ==================== GOOGLE SIGN-IN GATE & BOOT ====================
function unlockAppShell(isGoogleAuth = false) {
  const gate = document.getElementById('google-auth-gate');
  const shell = document.getElementById('app-shell');
  const signOutBtn = document.getElementById('google-signout-btn');
  if (gate) gate.classList.add('hidden');
  if (shell) shell.classList.remove('hidden');
  if (signOutBtn) signOutBtn.classList.toggle('hidden', !isGoogleAuth);

  if (!dashboardBooted) {
    dashboardBooted = true;
    setMeterType(tariffConfig.meterType);
    updateChartDateLabel();
    fetchSolarData();
    fetchCarrierToday();
    setInterval(fetchSolarData, 60000);
    setInterval(fetchCarrierToday, 300000);
  }
  if (window.solar3d) {
    setTimeout(() => window.solar3d.handleResize(), 50);
  }
  lucide.createIcons();
}

function lockAppGate(errorMsg = '') {
  const gate = document.getElementById('google-auth-gate');
  const shell = document.getElementById('app-shell');
  const errEl = document.getElementById('google-auth-error');
  const labelEl = document.getElementById('google-signin-label');

  if (shell) shell.classList.add('hidden');
  if (gate) gate.classList.remove('hidden');
  if (labelEl) labelEl.textContent = 'เข้าสู่ระบบด้วย Google';
  if (errEl) {
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }
  lucide.createIcons();
}

async function signInWithGoogle() {
  if (!firebaseAuth) return;
  const errEl = document.getElementById('google-auth-error');
  const labelEl = document.getElementById('google-signin-label');
  if (errEl) errEl.classList.add('hidden');
  if (labelEl) labelEl.textContent = 'กำลังเข้าสู่ระบบ...';

  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account', login_hint: ALLOWED_OWNER_EMAIL });
    await firebaseAuth.signInWithPopup(provider);
  } catch (err) {
    lockAppGate(`เข้าสู่ระบบไม่สำเร็จ: ${err.message}`);
  }
}

async function signOutGoogle() {
  if (firebaseAuth) {
    await firebaseAuth.signOut();
  }
  currentGoogleUser = null;
  lockAppGate('');
}

initTheme();

if (IS_LOCAL_DEV || typeof firebase === 'undefined') {
  unlockAppShell(false);
} else {
  const firebaseConfig = {
    apiKey: 'AIzaSyBHub5TbYGKiEARttJmhukMfn9eDhSBs6w',
    authDomain: 'ai-agency-d5cf5.firebaseapp.com',
    projectId: 'ai-agency-d5cf5',
    appId: '1:213920485342:web:2b252c2fc26438a571574f'
  };
  if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
  }
  firebaseAuth = firebase.auth();
  firebaseAuth.onAuthStateChanged(async (user) => {
    if (!user) {
      currentGoogleUser = null;
      lockAppGate('');
      return;
    }
    const email = (user.email || '').toLowerCase();
    if (email !== ALLOWED_OWNER_EMAIL) {
      await firebaseAuth.signOut();
      currentGoogleUser = null;
      lockAppGate(`บัญชี ${email} ไม่มีสิทธิ์เข้าถึง (อนุญาตเฉพาะ ${ALLOWED_OWNER_EMAIL} เท่านั้น)`);
      return;
    }
    currentGoogleUser = user;
    unlockAppShell(true);
  });
}
