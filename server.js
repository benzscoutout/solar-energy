require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const SISELI_DEFAULT_LOGIN_URL = 'https://solar.siseli.com/apis/login/account';
const SISELI_APP_ID = 'rBrTRfAPXz';
const SISELI_APP_SECRET_ENC = 'I4D0KRr2339z3pQ/at91V9BpFAOe54DaTafwSm6suIQ=';

function getSiseliAppSecret() {
  const md5AppId = crypto.createHash('md5').update(SISELI_APP_ID).digest('hex').toLowerCase();
  const decipher = crypto.createDecipheriv(
    'aes-128-cbc',
    Buffer.from(md5AppId.slice(0, 16), 'utf8'),
    Buffer.from(md5AppId.slice(16), 'utf8')
  );
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(Buffer.from(SISELI_APP_SECRET_ENC, 'base64')), decipher.final()])
    .toString('utf8')
    .replace(/\0+$/g, '')
    .trim();
}

function buildSiseliLoginSignHeaders(bodyStr) {
  const secret = getSiseliAppSecret();
  const nonce = crypto.randomBytes(16).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(bodyStr, 'utf8').digest('hex').toLowerCase();
  const params = {
    'IOT-Open-AppID': SISELI_APP_ID,
    'IOT-Open-Body-Hash': bodyHash,
    'IOT-Open-Nonce': nonce
  };
  const sorted = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const base64Query = Buffer.from(sorted, 'utf8').toString('base64');
  const hmacBuf = crypto.createHmac('sha256', secret).update(base64Query, 'utf8').digest();
  const sign = crypto.createHash('md5').update(hmacBuf).digest("hex").toLowerCase();

  return {
    'IOT-Open-AppID': SISELI_APP_ID,
    'IOT-Open-Nonce': nonce,
    'IOT-Open-Sign': sign
  };
}

const app = express();
const PORT = process.env.PORT || 3030;
const SESSION_FILE = path.join(__dirname, '.session.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ==================== RUNTIME SESSION STORE ====================
function loadSession() {
  let saved = {};
  try {
    if (fs.existsSync(SESSION_FILE)) {
      saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    }
  } catch (err) {
    console.warn('Warning: could not read .session.json:', err.message);
  }

  return {
    token: saved.token || (process.env.SISELI_TOKEN || '').trim(),
    apiUrl: saved.apiUrl || (process.env.SISELI_API_URL || '').trim(),
    dailyUrl: saved.dailyUrl || (process.env.SISELI_DAILY_URL || '').trim(),
    loginUrl: saved.loginUrl || (process.env.SISELI_LOGIN_URL || SISELI_DEFAULT_LOGIN_URL).trim(),
    method: (saved.method || process.env.SISELI_METHOD || 'GET').toUpperCase(),
    tokenHeader: saved.tokenHeader || process.env.SISELI_TOKEN_HEADER || 'Iot-Token',
    deviceSn: saved.deviceSn || process.env.DEVICE_SN || '77488203258',
    plantId: saved.plantId || process.env.PLANT_ID || '',
    username: saved.username || (process.env.SISELI_USERNAME || '').trim(),
    password: saved.password || (process.env.SISELI_PASSWORD || '').trim(),
    updatedAt: saved.updatedAt || null
  };
}

let session = loadSession();

function persistSession() {
  try {
    const toSave = {
      token: session.token,
      apiUrl: session.apiUrl,
      dailyUrl: session.dailyUrl,
      loginUrl: session.loginUrl,
      method: session.method,
      tokenHeader: session.tokenHeader,
      deviceSn: session.deviceSn,
      plantId: session.plantId,
      username: session.username,
      password: session.password,
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(SESSION_FILE, JSON.stringify(toSave, null, 2), 'utf8');
  } catch (err) {
    console.warn('Warning: could not persist .session.json:', err.message);
  }
}

function isSiseliConfigured() {
  return Boolean(
    session.apiUrl &&
    session.token &&
    !session.apiUrl.includes('ใส่_') &&
    !session.token.includes('ใส่_')
  );
}

function buildSiseliHeaders(tokenOverride) {
  return {
    [session.tokenHeader || 'Iot-Token']: tokenOverride ?? session.token,
    'Iot-Time-Zone': process.env.SISELI_TIMEZONE || 'Asia/Bangkok',
    Accept: 'application/json',
    'Accept-Language': 'en',
    Referer: 'https://solar.siseli.com/',
    'Content-Type': 'application/json'
  };
}

function isTokenExpiredResponse(httpStatus, body) {
  if (httpStatus === 401 || httpStatus === 403) return true;
  if (!body || typeof body !== 'object') return false;
  const code = Number(body.code);
  const msg = String(body.message || body.localMessage || body.msg || '').toLowerCase();
  if (code === 401 || code === 1001 || code === 1002 || code === 2001) return true;
  if (
    code !== 0 &&
    !Number.isNaN(code) &&
    (msg.includes('token') || msg.includes('expire') || msg.includes('login') || msg.includes('unauth'))
  ) {
    return true;
  }
  return false;
}

function extractTokenFromLoginResponse(res) {
  const headerToken = res.headers?.['iot-token'] || res.headers?.['authorization'];
  const data = res.data?.data ?? res.data ?? {};
  return (
    headerToken ||
    data.token ||
    data.iotToken ||
    data.accessToken ||
    data.access_token ||
    res.data?.token ||
    ''
  );
}

async function performSiseliLogin({ username, password, loginUrl }) {
  const targetUrl = (loginUrl || session.loginUrl || SISELI_DEFAULT_LOGIN_URL).trim();
  const hashedPassword = /^[a-f0-9]{32}$/i.test(password)
    ? password.toLowerCase()
    : crypto.createHash('md5').update(password, 'utf8').digest('hex').toLowerCase();
  const bodyStr = JSON.stringify({
    account: username,
    password: hashedPassword
  });
  const signHeaders = buildSiseliLoginSignHeaders(bodyStr);

  const res = await axios.post(targetUrl, bodyStr, {
    headers: {
      'Iot-Time-Zone': process.env.SISELI_TIMEZONE || 'Asia/Bangkok',
      Accept: 'application/json',
      'Accept-Language': 'en',
      Referer: 'https://solar.siseli.com/',
      'Content-Type': 'application/json',
      ...signHeaders
    },
    timeout: 12000
  });

  if (res.data && Number(res.data.code) !== 0) {
    throw new Error(res.data.localMessage || res.data.message || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  }

  const token = extractTokenFromLoginResponse(res);
  if (!token) {
    const serverMsg = res.data?.message || res.data?.localMessage || 'ไม่พบ Token ในผลลัพธ์การเข้าสู่ระบบ';
    throw new Error(serverMsg);
  }
  return { token, raw: res.data };
}

// ==================== DEMO DATA GENERATOR ====================
function generateDemoData(scenario = 'auto') {
  const now = new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  const jitter = () => (Math.random() - 0.5) * 180;

  let pvW = 0;
  let loadW = 1450;
  let soc = 78;
  let batteryW = 0;
  let activeScenario = scenario;

  if (scenario === 'sunny') {
    pvW = 4680 + jitter();
    loadW = 1820 + jitter() * 0.5;
    soc = 86;
    batteryW = 1200;
  } else if (scenario === 'export') {
    pvW = 5320 + jitter();
    loadW = 1240 + jitter() * 0.4;
    soc = 100;
    batteryW = 0;
  } else if (scenario === 'cloudy') {
    pvW = 1420 + jitter();
    loadW = 2480 + jitter() * 0.6;
    soc = 64;
    batteryW = -450;
  } else if (scenario === 'evening') {
    pvW = 0;
    loadW = 2650 + jitter() * 0.6;
    soc = 52;
    batteryW = -1400;
  } else {
    activeScenario = 'auto';
    if (hour >= 6 && hour <= 18.5) {
      const sunFactor = Math.sin(((hour - 6) / 12.5) * Math.PI);
      pvW = Math.max(0, Math.round(5200 * Math.pow(sunFactor, 1.15) + jitter()));
    } else {
      pvW = 0;
    }
    const baseLoad = hour >= 18 || hour < 6 ? 2100 : 1650;
    loadW = Math.max(400, Math.round(baseLoad + Math.sin(hour) * 350 + jitter() * 0.5));
    soc = Math.min(100, Math.max(20, Math.round(55 + (pvW > loadW ? 32 : -12))));
    if (pvW > loadW + 400 && soc < 98) {
      batteryW = Math.min(1500, Math.round((pvW - loadW) * 0.45));
    } else if (pvW < loadW && soc > 25) {
      batteryW = -Math.min(1200, Math.round((loadW - pvW) * 0.55));
    }
  }

  pvW = Math.max(0, Math.round(pvW));
  loadW = Math.max(200, Math.round(loadW));
  const gridW = Math.round(loadW + batteryW - pvW);

  const todayEnergy = Number(
    (scenario === 'evening' ? 28.4 : scenario === 'cloudy' ? 14.2 : 24.8 + Math.random() * 0.4).toFixed(1)
  );
  const totalEnergy = 4862.5;
  const electricityRateThb = 4.18;
  const savingsThb = Number((todayEnergy * electricityRateThb).toFixed(0));
  const co2SavedKg = Number((todayEnergy * 0.48).toFixed(1));

  const hourlyCurve = [];
  for (let h = 5; h <= 22; h++) {
    const label = `${String(h).padStart(2, '0')}:00`;
    let pvPoint = 0;
    if (h >= 6 && h <= 18) {
      const factor = Math.sin(((h - 6) / 12) * Math.PI);
      const scale = scenario === 'cloudy' ? 0.48 : 1.0;
      pvPoint = Number((5.2 * Math.pow(factor, 1.15) * scale).toFixed(2));
    }
    const loadPoint = Number(
      (1.1 + (h >= 8 && h <= 17 ? 0.65 : 0) + (h >= 18 && h <= 21 ? 1.45 : 0) + Math.sin(h * 0.7) * 0.25).toFixed(2)
    );
    hourlyCurve.push({ hour: label, pv: pvPoint, load: Math.max(0.5, loadPoint) });
  }

  return {
    data: {
      sn: session.deviceSn,
      pvPower: pvW,
      loadPower: loadW,
      gridPower: gridW,
      batteryPower: batteryW,
      soc,
      todayEnergy,
      totalEnergy,
      savingsThb,
      co2SavedKg,
      inverterTemp: Number((36.5 + (pvW / 5500) * 11).toFixed(1)),
      gridVoltage: Number((228.4 + (Math.random() - 0.5) * 3.2).toFixed(1)),
      gridFrequency: 50.0,
      scenario: activeScenario,
      hourlyCurve
    }
  };
}

// ==================== AUTH ENDPOINTS ====================
app.get('/api/auth/status', (req, res) => {
  res.json({
    configured: isSiseliConfigured(),
    hasToken: Boolean(session.token),
    hasApiUrl: Boolean(session.apiUrl),
    hasLoginUrl: Boolean(session.loginUrl),
    apiUrl: session.apiUrl,
    loginUrl: session.loginUrl,
    method: session.method,
    username: session.username,
    deviceSn: session.deviceSn,
    tokenPreview: session.token ? `${session.token.slice(0, 6)}••••${session.token.slice(-4)}` : ''
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { mode = 'credentials', username, password, token, apiUrl, loginUrl, method } = req.body || {};

  if (apiUrl !== undefined && apiUrl.trim()) session.apiUrl = apiUrl.trim();
  if (loginUrl !== undefined && loginUrl.trim()) session.loginUrl = loginUrl.trim();
  if (method) session.method = method.toUpperCase();

  try {
    if (mode === 'token') {
      const cleanToken = (token || '').trim();
      if (!cleanToken) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุ Iot-Token' });
      }
      session.token = cleanToken;
      persistSession();
      return res.json({
        success: true,
        message: 'บันทึก Token เรียบร้อยแล้ว',
        configured: isSiseliConfigured()
      });
    }

    // Credentials mode -> call Siseli Login API
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
    }

    const result = await performSiseliLogin({
      username: username.trim(),
      password,
      loginUrl: (loginUrl || '').trim()
    });

    session.token = result.token;
    session.username = username.trim();
    session.password = password; // stored only in RAM for silent auto-relogin
    persistSession();

    return res.json({
      success: true,
      message: 'เข้าสู่ระบบ Siseli Cloud สำเร็จ',
      configured: isSiseliConfigured()
    });
  } catch (error) {
    const detail = error.response?.data?.message || error.response?.data?.localMessage || error.message;
    return res.status(401).json({
      success: false,
      message: `เข้าสู่ระบบไม่สำเร็จ: ${detail}`
    });
  }
});

app.post('/api/auth/logout', (req, res) => {
  session.token = '';
  session.password = '';
  persistSession();
  res.json({ success: true, message: 'ออกจากระบบแล้ว' });
});

// ==================== LIVE DATA NORMALIZER & HISTORY ====================
const liveHistory = [];

function recordLivePoint(pvKw, loadKw) {
  const now = new Date();
  const label = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  const last = liveHistory[liveHistory.length - 1];
  if (!last || last.hour !== label) {
    liveHistory.push({
      hour: label,
      pv: Number(pvKw.toFixed(2)),
      load: Number(loadKw.toFixed(2))
    });
    if (liveHistory.length > 48) liveHistory.shift();
  } else {
    last.pv = Number(pvKw.toFixed(2));
    last.load = Number(loadKw.toFixed(2));
  }
}

function normalizeSiseliData(raw) {
  const root = raw?.data || raw || {};
  const fields = root.deviceAttributeState?.fields || {};
  const getVal = (key, fallback = 0) => {
    const f = fields[key];
    if (f && f.value !== undefined && f.value !== null && f.value !== '') {
      return Number(f.value);
    }
    return fallback;
  };
  const getStr = (key, fallback = '') => {
    const f = fields[key];
    return f?.valueDisplay ?? f?.value ?? fallback;
  };

  // Detect Siseli energy/flow/v1 schema
  if (root.deviceAttributeState?.fields) {
    const pvKw = Number(root.pvPanelFlow?.value?.value ?? getVal('generationPower', 0));
    const loadKw = Number(root.loadFlow?.value?.value ?? getVal('totalLoadPower', 0));
    // In Siseli: aPhaseFeederPower < 0 means Importing from Grid, > 0 means Exporting to Grid.
    // Our dashboard convention: gridKw > 0 = Importing, gridKw < 0 = Exporting.
    const rawGridKw = Number(root.gridFlow?.value?.value ?? getVal('aPhaseFeederPower', 0));
    const gridKw = -rawGridKw;

    const hasBattery = Boolean(root.batteryFlow && root.batteryFlow.isEnabled);
    const batteryKw = hasBattery ? Number(root.batteryFlow?.value?.value ?? 0) : 0;
    const soc = hasBattery ? getVal('soc', getVal('batterySoc', 0)) : null;

    const todayEnergy = getVal('pvGeneratedEnergyOfDay', 0);
    const dayPurchaseKwh = getVal('dayPurchaseElectricityConsumption', 0);
    const totalEnergy = getVal('totalPowerGeneration', 0);
    const powerRatingKw = getVal('powerRating', 6);
    const gridVoltage = getVal('gridVoltage', 0);
    const serialNumber = getStr('productSerialNumber', session.deviceSn);
    const firmwareVersion = getStr('firmwareVersion', '');
    const safetyReg = getStr('typeOfSafetyFegulations', '');
    const totalHours = getVal('totalGenerationTime', 0);

    const pv1 = {
      power: getVal('pv1Power', 0),
      voltage: getVal('pv1Voltage', 0),
      current: getVal('pv1Current', 0)
    };
    const pv2 = {
      power: getVal('pv2Power', 0),
      voltage: getVal('pv2Voltage', 0),
      current: getVal('pv2Current', 0)
    };

    recordLivePoint(pvKw, loadKw);

    return {
      sn: serialNumber,
      pvKw,
      loadKw,
      gridKw,
      hasBattery,
      batteryKw,
      soc,
      todayEnergy,
      dayPurchaseKwh,
      totalEnergy,
      powerRatingKw,
      savingsThb: Math.round(todayEnergy * 4.18),
      co2SavedKg: Number((todayEnergy * 0.48).toFixed(1)),
      gridVoltage,
      gridFrequency: 50.0,
      firmwareVersion,
      safetyReg,
      totalHours,
      pv1,
      pv2,
      deviceTime: root.deviceAttributeState?.time || null,
      hourlyCurve: liveHistory.length >= 2 ? [...liveHistory] : null
    };
  }

  // Fallback for generic/demo schema (values in Watts)
  const pvKw = Number(root.pvPower ?? root.pac ?? 0) / 1000;
  const loadKw = Number(root.loadPower ?? 0) / 1000;
  const gridKw = Number(root.gridPower ?? 0) / 1000;
  const batteryKw = Number(root.batteryPower ?? 0) / 1000;
  const todayEnergy = Number(root.todayEnergy ?? root.eToday ?? 0);

  return {
    sn: root.sn || session.deviceSn,
    pvKw,
    loadKw,
    gridKw,
    hasBattery: root.soc !== undefined && root.soc !== null,
    batteryKw,
    soc: root.soc ?? null,
    todayEnergy,
    totalEnergy: Number(root.totalEnergy ?? root.eTotal ?? 0),
    powerRatingKw: 5.5,
    savingsThb: root.savingsThb ?? Math.round(todayEnergy * 4.18),
    co2SavedKg: root.co2SavedKg ?? Number((todayEnergy * 0.48).toFixed(1)),
    gridVoltage: root.gridVoltage ?? 228,
    gridFrequency: root.gridFrequency ?? 50.0,
    inverterTemp: root.inverterTemp ?? null,
    hourlyCurve: root.hourlyCurve || null
  };
}

function getBangkokDateString(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.SISELI_TIMEZONE || 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  const d = parts.find((p) => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function normalizeDailySummary(raw) {
  const props = raw?.data?.properties || [];
  const byKey = {};
  for (const item of props) {
    const key = item?.property?.key;
    if (key && item.hasRealTimePoints && Array.isArray(item.timePoints) && item.timePoints.length > 0) {
      byKey[key] = item.timePoints;
    }
  }

  const timeSet = new Set();
  Object.values(byKey).forEach((pts) => pts.forEach((p) => timeSet.add(p.timeDisplay || p.time)));
  const sortedTimes = Array.from(timeSet).sort();

  const lookup = (key) => {
    const map = new Map();
    (byKey[key] || []).forEach((p) => map.set(p.timeDisplay || p.time, Number(p.value ?? 0)));
    return map;
  };

  const pvMap = lookup('generationPower');
  const loadMap = lookup('loadPower');
  const gridMap = lookup('gridPower');
  const batMap = lookup('batteryPower');

  const points = sortedTimes.map((t) => ({
    hour: t,
    pv: pvMap.has(t) ? pvMap.get(t) : null,
    load: loadMap.has(t) ? loadMap.get(t) : null,
    grid: gridMap.has(t) ? gridMap.get(t) : null,
    battery: batMap.has(t) ? batMap.get(t) : null
  }));

  return {
    hasPv: Boolean(byKey.generationPower),
    hasLoad: Boolean(byKey.loadPower),
    hasGrid: Boolean(byKey.gridPower),
    hasBattery: Boolean(byKey.batteryPower),
    peakPvKw: byKey.generationPower
      ? Math.max(...byKey.generationPower.map((p) => Number(p.value ?? 0)))
      : 0,
    points
  };
}

app.get('/api/solar-daily', async (req, res) => {
  const dateStr = (req.query.date || getBangkokDateString()).trim();

  if (!session.dailyUrl || !session.token) {
    const demo = generateDemoData(req.query.scenario || 'auto');
    return res.json({
      success: true,
      mode: 'demo',
      date: dateStr,
      summary: {
        hasPv: true,
        hasLoad: true,
        hasGrid: false,
        hasBattery: false,
        peakPvKw: Math.max(...demo.data.hourlyCurve.map((p) => p.pv)),
        points: demo.data.hourlyCurve
      }
    });
  }

  try {
    const response = await axios.post(
      session.dailyUrl,
      { time: dateStr },
      { headers: buildSiseliHeaders(), timeout: 10000 }
    );

    if (isTokenExpiredResponse(response.status, response.data)) {
      return res.status(401).json({
        success: false,
        tokenExpired: true,
        message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่'
      });
    }

    return res.json({
      success: true,
      mode: 'live',
      date: dateStr,
      summary: normalizeDailySummary(response.data),
      raw: response.data
    });
  } catch (error) {
    const status = error.response?.status;
    if (isTokenExpiredResponse(status, error.response?.data)) {
      return res.status(401).json({
        success: false,
        tokenExpired: true,
        message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่'
      });
    }
    return res.status(500).json({
      success: false,
      message: 'ไม่สามารถดึงกราฟรายวันจาก Siseli Cloud ได้',
      error: error.response?.data || error.message
    });
  }
});

// ==================== SOLAR STATUS PROXY ====================
async function callSiseliApi() {
  const headers = buildSiseliHeaders();
  const payload = {};
  if (session.deviceSn) payload.sn = session.deviceSn;
  if (session.plantId) payload.plantId = session.plantId;

  if (session.method === 'GET') {
    return axios.get(session.apiUrl, { headers, timeout: 10000 });
  }
  return axios.post(session.apiUrl, payload, { headers, timeout: 10000 });
}

app.get('/api/solar-status', async (req, res) => {
  const forceDemo = req.query.mode === 'demo';
  const scenario = req.query.scenario || 'auto';
  const configured = isSiseliConfigured();

  if (forceDemo || !configured) {
    const demoRaw = generateDemoData(scenario);
    return res.json({
      success: true,
      mode: 'demo',
      configured,
      deviceSn: session.deviceSn,
      timestamp: new Date().toISOString(),
      normalized: normalizeSiseliData(demoRaw),
      raw: demoRaw
    });
  }

  try {
    let response = await callSiseliApi();

    // Check if Siseli returned a JSON-level token expiration
    if (isTokenExpiredResponse(response.status, response.data)) {
      if (session.username && session.password && session.loginUrl) {
        const refreshed = await performSiseliLogin({
          username: session.username,
          password: session.password,
          loginUrl: session.loginUrl
        });
        session.token = refreshed.token;
        persistSession();
        response = await callSiseliApi();
      } else {
        return res.status(401).json({
          success: false,
          tokenExpired: true,
          mode: 'live',
          configured: true,
          deviceSn: session.deviceSn,
          message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่',
          raw: response.data
        });
      }
    }

    const normalized = normalizeSiseliData(response.data);
    res.json({
      success: true,
      mode: 'live',
      configured: true,
      deviceSn: normalized.sn || session.deviceSn,
      timestamp: new Date().toISOString(),
      normalized,
      raw: response.data
    });
  } catch (error) {
    const status = error.response?.status;
    const data = error.response?.data;

    // Handle HTTP 401/403 with optional silent auto-relogin
    if (isTokenExpiredResponse(status, data)) {
      if (session.username && session.password && session.loginUrl) {
        try {
          const refreshed = await performSiseliLogin({
            username: session.username,
            password: session.password,
            loginUrl: session.loginUrl
          });
          session.token = refreshed.token;
          persistSession();
          const retryRes = await callSiseliApi();
          const normalized = normalizeSiseliData(retryRes.data);
          return res.json({
            success: true,
            mode: 'live',
            configured: true,
            reloggedIn: true,
            deviceSn: normalized.sn || session.deviceSn,
            timestamp: new Date().toISOString(),
            normalized,
            raw: retryRes.data
          });
        } catch (reloginErr) {
          console.error('Auto-relogin failed:', reloginErr.message);
        }
      }

      return res.status(401).json({
        success: false,
        tokenExpired: true,
        mode: 'live',
        configured: true,
        deviceSn: session.deviceSn,
        message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่'
      });
    }

    console.error('Error fetching Siseli data:', error.message);
    res.status(500).json({
      success: false,
      mode: 'live',
      configured: true,
      deviceSn: session.deviceSn,
      message: 'ไม่สามารถดึงข้อมูลจาก Siseli Cloud ได้',
      error: data || error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`Solar Dashboard Server ทำงานที่ http://localhost:${PORT}`);
  if (!isSiseliConfigured()) {
    console.log('ℹ️  ยังไม่ได้ตั้งค่า SISELI_API_URL / SISELI_TOKEN — กำลังทำงานใน Demo Mode');
  }
});
