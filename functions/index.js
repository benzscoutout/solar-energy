const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const crypto = require('crypto');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const SESSION_DOC = db.collection('solar_config').doc('default');

const app = express();
app.use(cors({ origin: true }));
app.use(express.json());

const ALLOWED_GOOGLE_EMAIL = (process.env.ALLOWED_GOOGLE_EMAIL || 'benz.mercidez@gmail.com').trim().toLowerCase();

// ==================== FIREBASE GOOGLE AUTH GUARD ====================
async function requireGoogleAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({
      success: false,
      authRequired: true,
      message: 'กรุณาเข้าสู่ระบบด้วย Google ก่อนใช้งาน'
    });
  }

  try {
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const email = (decoded.email || '').toLowerCase();
    if (!email || email !== ALLOWED_GOOGLE_EMAIL || decoded.email_verified === false) {
      return res.status(403).json({
        success: false,
        authDenied: true,
        message: `บัญชี ${email || 'นี้'} ไม่ได้รับอนุญาตให้เข้าถึงข้อมูล`
      });
    }
    req.authUser = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      authRequired: true,
      message: 'เซสชัน Google หมดอายุ กรุณาเข้าสู่ระบบใหม่'
    });
  }
}

app.use('/api', requireGoogleAuth);

const SISELI_DEFAULT_LOGIN_URL = 'https://solar.siseli.com/apis/login/account';
const SISELI_DEFAULT_ENERGY_URL =
  'https://solar.siseli.com/apis/ownerOverView/station/stateAttributeSummary/category/daily?summaryCategoryKey=pvInverterElectricityQuantityClass';
const SISELI_DEFAULT_RECORD_URL =
  'https://solar.siseli.com/apis/deviceState/simple/attribute/record/list/v1';
const SISELI_DEVICE_ID = '303454115090890752';

const CARRIER_BASE_URL = 'https://mobileapi.toshibahomeaccontrols.com';
const CARRIER_BRAND_ID = '6323a1fd-f0b8-4e56-881b-8b7c45121ff0';
const CARRIER_DEFAULT_DEVICE_ID = '88c42651fc16885b';
const CARRIER_DEFAULT_AC_ID = 'c90e8b07-0355-4506-89b6-8accc4ed92d9';

let carrierSession = {
  username: (process.env.CARRIER_USERNAME || '').trim(),
  password: (process.env.CARRIER_PASSWORD || '').trim(),
  token: (process.env.CARRIER_TOKEN || '').trim(),
  consumerId: (process.env.CARRIER_CONSUMER_ID || '').trim(),
  deviceId: (process.env.CARRIER_DEVICE_ID || CARRIER_DEFAULT_DEVICE_ID).trim(),
  acDevices: process.env.CARRIER_AC_ID
    ? [{ id: process.env.CARRIER_AC_ID.trim(), name: 'Carrier AC' }]
    : [{ id: CARRIER_DEFAULT_AC_ID, name: 'Carrier AC' }]
};

async function performCarrierLogin(username, password) {
  const res = await axios.post(
    `${CARRIER_BASE_URL}/api/Consumer/Login`,
    {
      Username: username,
      Password: password,
      BrandId: CARRIER_BRAND_ID
    },
    {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Device-ID': carrierSession.deviceId,
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 14; Mobile)'
      },
      timeout: 12000
    }
  );

  if (!res.data?.IsSuccess || !res.data?.ResObj?.access_token) {
    throw new Error(res.data?.Message || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  }

  const obj = res.data.ResObj;
  carrierSession.username = username;
  carrierSession.password = password;
  carrierSession.token = obj.access_token;
  carrierSession.consumerId = obj.consumerId || obj.ConsumerId || '';

  // Auto-discover AC devices for this account
  if (carrierSession.consumerId) {
    try {
      const mapRes = await axios.get(
        `${CARRIER_BASE_URL}/api/AC/GetConsumerACMappingV2?consumerId=${encodeURIComponent(carrierSession.consumerId)}`,
        {
          headers: {
            Authorization: `Bearer ${carrierSession.token}`,
            'Device-ID': carrierSession.deviceId,
            'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 14; Mobile)'
          },
          timeout: 10000
        }
      );
      const groups = mapRes.data?.ResObj || [];
      const found = [];
      for (const g of groups) {
        const list = g.ACList || [];
        for (const ac of list) {
          const uid = ac.DeviceUniqueId || ac.ACDeviceUniqueId;
          if (uid) {
            found.push({
              id: uid,
              name: ac.Name || ac.ACName || g.GroupName || 'แอร์ Carrier'
            });
          }
        }
      }
      if (found.length > 0) carrierSession.acDevices = found;
    } catch {
      // keep default/existing acDevices
    }
  }

  return carrierSession;
}

function getBangkokUtcBounds(dateStr) {
  // dateStr YYYY-MM-DD in UTC+7 -> FromUtcTime = (date - 1d) 17:00:00Z, ToUtcTime = date 16:59:59Z
  const d = new Date(`${dateStr}T00:00:00Z`);
  const prev = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
  return {
    fromUtc: `${prev}T17:00:00.0000000Z`,
    toUtc: `${dateStr}T16:59:59.0000000Z`
  };
}

function decodeAcStateData(hex) {
  if (!hex || typeof hex !== 'string' || hex.length < 20) return null;
  const h = hex.toLowerCase();
  const powerByte = h.slice(0, 2);
  const modeByte = h.slice(2, 4);
  const targetTemp = parseInt(h.slice(4, 6), 16);
  const indoorTemp = parseInt(h.slice(16, 18), 16);
  const outdoorTemp = parseInt(h.slice(18, 20), 16);
  const modeMap = { '41': 'Auto', '42': 'Cool', '43': 'Heat', '44': 'Dry', '45': 'Fan' };

  return {
    isOn: powerByte === '30',
    mode: modeMap[modeByte] || 'Cool',
    targetTemp: targetTemp >= 15 && targetTemp <= 35 ? targetTemp : null,
    indoorTemp: indoorTemp > 0 && indoorTemp < 60 ? indoorTemp : null,
    outdoorTemp: outdoorTemp > 0 && outdoorTemp < 70 ? outdoorTemp : null
  };
}

async function fetchCarrierLiveState(consumerIdOverride = '') {
  const cid = consumerIdOverride || carrierSession.consumerId;
  if (!cid || !carrierSession.token) return null;
  try {
    const mapRes = await axios.get(
      `${CARRIER_BASE_URL}/api/AC/GetConsumerACMappingV2?consumerId=${encodeURIComponent(cid)}`,
      {
        headers: {
          Authorization: `Bearer ${carrierSession.token}`,
          'Device-ID': carrierSession.deviceId,
          'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 14; Mobile)'
        },
        timeout: 10000
      }
    );
    const groups = mapRes.data?.ResObj || [];
    for (const g of groups) {
      for (const ac of g.ACList || []) {
        const decoded = decodeAcStateData(ac.ACStateData);
        if (decoded) {
          return {
            name: ac.Name || ac.ACName || 'แอร์ Carrier',
            ...decoded
          };
        }
      }
    }
  } catch {
    // ignore live state errors silently
  }
  return null;
}

async function fetchCarrierDailyEnergy(dateStr, tokenOverride = '', consumerIdOverride = '') {
  if (tokenOverride && !carrierSession.token) {
    carrierSession.token = tokenOverride;
  }
  if (consumerIdOverride && !carrierSession.consumerId) {
    carrierSession.consumerId = consumerIdOverride;
  }
  if (!carrierSession.token && carrierSession.username && carrierSession.password) {
    await performCarrierLogin(carrierSession.username, carrierSession.password);
  }
  if (!carrierSession.token) {
    const err = new Error('CARRIER_NOT_CONNECTED');
    err.notConnected = true;
    throw err;
  }

  const { fromUtc, toUtc } = getBangkokUtcBounds(dateStr);
  const body = {
    ACDeviceUniqueIdList: carrierSession.acDevices.map((d) => d.id),
    Timezone: 'SE Asia Standard Time',
    Type: 'EnergyDay',
    FromUtcTime: fromUtc,
    ToUtcTime: toUtc,
    IsEstia: false,
    IsSunday: false
  };

  const callApi = () =>
    axios.post(`${CARRIER_BASE_URL}/api/AC/GetGroupACEnergyConsumption`, body, {
      headers: {
        Authorization: `Bearer ${carrierSession.token}`,
        'Content-Type': 'application/json; charset=utf-8',
        'Device-ID': carrierSession.deviceId,
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 14; Mobile)'
      },
      timeout: 12000
    });

  let res;
  try {
    res = await callApi();
  } catch (err) {
    if ((err.response?.status === 401 || err.response?.status === 403) && carrierSession.username && carrierSession.password) {
      await performCarrierLogin(carrierSession.username, carrierSession.password);
      res = await callApi();
    } else {
      throw err;
    }
  }

  const list = res.data?.ResObj || [];
  const hourlyTotalsWh = Array(24).fill(0);
  const devices = list.map((item) => {
    const match = carrierSession.acDevices.find((d) => d.id === item.ACDeviceUniqueId);
    const pts = item.EnergyConsumption || [];
    let devWh = 0;
    pts.forEach((p) => {
      const h = Number(p.Time);
      const wh = Number(p.Energy || 0);
      devWh += wh;
      if (h >= 0 && h < 24) hourlyTotalsWh[h] += wh;
    });
    return {
      id: item.ACDeviceUniqueId,
      name: item.ACName || match?.name || 'Carrier AC',
      totalKwh: Number((devWh / 1000).toFixed(2))
    };
  });

  const totalWh = hourlyTotalsWh.reduce((a, b) => a + b, 0);
  const hourly = hourlyTotalsWh.map((wh, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    wh,
    kwh: Number((wh / 1000).toFixed(3))
  }));

  const liveState = await fetchCarrierLiveState(consumerIdOverride);

  return {
    date: dateStr,
    totalKwh: Number((totalWh / 1000).toFixed(2)),
    totalWh,
    liveState,
    devices,
    hourly
  };
}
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
  const sign = crypto.createHash('md5').update(hmacBuf).digest('hex').toLowerCase();

  return {
    'IOT-Open-AppID': SISELI_APP_ID,
    'IOT-Open-Nonce': nonce,
    'IOT-Open-Sign': sign
  };
}

// ==================== RUNTIME + FIRESTORE SESSION STORE ====================
let cachedSession = null;

function defaultSessionFromEnv() {
  return {
    token: (process.env.SISELI_TOKEN || '').trim(),
    apiUrl: (process.env.SISELI_API_URL || '').trim(),
    dailyUrl: (process.env.SISELI_DAILY_URL || '').trim(),
    energyUrl: (process.env.SISELI_ENERGY_URL || SISELI_DEFAULT_ENERGY_URL).trim(),
    loginUrl: (process.env.SISELI_LOGIN_URL || SISELI_DEFAULT_LOGIN_URL).trim(),
    method: (process.env.SISELI_METHOD || 'GET').toUpperCase(),
    tokenHeader: process.env.SISELI_TOKEN_HEADER || 'Iot-Token',
    deviceSn: process.env.DEVICE_SN || 'LIBI1P06EEE7B405',
    plantId: process.env.PLANT_ID || '',
    username: (process.env.SISELI_USERNAME || '').trim(),
    password: (process.env.SISELI_PASSWORD || '').trim()
  };
}

async function getSession() {
  if (cachedSession) return cachedSession;
  const base = defaultSessionFromEnv();
  try {
    const snap = await SESSION_DOC.get();
    if (snap.exists) {
      const saved = snap.data() || {};
      cachedSession = {
        token: saved.token ?? base.token,
        apiUrl: saved.apiUrl || base.apiUrl,
        dailyUrl: saved.dailyUrl || base.dailyUrl,
        energyUrl: saved.energyUrl || base.energyUrl,
        loginUrl: saved.loginUrl || base.loginUrl,
        method: (saved.method || base.method).toUpperCase(),
        tokenHeader: saved.tokenHeader || base.tokenHeader,
        deviceSn: saved.deviceSn || base.deviceSn,
        plantId: saved.plantId || base.plantId,
        username: saved.username || base.username,
        password: saved.password || base.password
      };
      return cachedSession;
    }
  } catch (err) {
    console.warn('Firestore session read skipped:', err.message);
  }
  cachedSession = base;
  return cachedSession;
}

async function persistSession(session) {
  cachedSession = session;
  try {
    await SESSION_DOC.set(
      {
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
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('Firestore session write skipped:', err.message);
  }
}

function isSiseliConfigured(session) {
  return Boolean(
    session.apiUrl &&
    session.token &&
    !session.apiUrl.includes('ใส่_') &&
    !session.token.includes('ใส่_')
  );
}

function buildSiseliHeaders(session, tokenOverride) {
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
  if (typeof data === 'string' && data.length > 10) return data;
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
  const targetUrl = (loginUrl || SISELI_DEFAULT_LOGIN_URL).trim();
  // Siseli login/account expects lowercase MD5 hex of the password
  const hashedPassword = /^[a-f0-9]{32}$/i.test(password)
    ? password.toLowerCase()
    : crypto.createHash('md5').update(password, 'utf8').digest('hex').toLowerCase();
  const payloadObj = {
    account: username,
    password: hashedPassword
  };
  const bodyStr = JSON.stringify(payloadObj);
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
    throw new Error('ไม่พบ Token ในผลลัพธ์การเข้าสู่ระบบ');
  }
  return { token, raw: res.data };
}

async function tryAutoRelogin(session) {
  if (!session.username || !session.password) return false;
  try {
    const refreshed = await performSiseliLogin({
      username: session.username,
      password: session.password,
      loginUrl: session.loginUrl
    });
    session.token = refreshed.token;
    await persistSession(session);
    return true;
  } catch (err) {
    console.warn('Auto-relogin failed:', err.message);
    return false;
  }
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

function normalizeSiseliData(raw, session) {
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

  if (root.deviceAttributeState?.fields) {
    const pvKw = Number(root.pvPanelFlow?.value?.value ?? getVal('generationPower', 0));
    const loadKw = Number(root.loadFlow?.value?.value ?? getVal('totalLoadPower', 0));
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
      pv1: {
        power: getVal('pv1Power', 0),
        voltage: getVal('pv1Voltage', 0),
        current: getVal('pv1Current', 0)
      },
      pv2: {
        power: getVal('pv2Power', 0),
        voltage: getVal('pv2Voltage', 0),
        current: getVal('pv2Current', 0)
      },
      deviceTime: root.deviceAttributeState?.time || null
    };
  }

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
    inverterTemp: root.inverterTemp ?? null
  };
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

function normalizeElectricitySummary(raw) {
  const props = raw?.data?.properties || [];
  const totals = {};
  for (const item of props) {
    const key = item?.property?.key;
    if (!key) continue;
    const pts = Array.isArray(item.timePoints) ? item.timePoints : [];
    const sum = pts.reduce((acc, p) => acc + Number(p.value ?? 0), 0);
    totals[key] = Number(sum.toFixed(3));
  }

  const pick = (...keys) => {
    for (const k of keys) {
      if (totals[k] !== undefined && totals[k] > 0) return totals[k];
    }
    for (const k of keys) {
      if (totals[k] !== undefined) return totals[k];
    }
    return null;
  };

  return {
    pvKwh: pick('pvGeneratedEnergy', 'generationEnergy', 'pvEnergy', 'generationPower', 'pvGeneratedEnergyOfDay'),
    gridPurchaseKwh: pick('buyEnergy', 'purchaseEnergy', 'gridPurchaseEnergy', 'dayPurchaseElectricityConsumption', 'gridPower', 'importEnergy'),
    gridFeedInKwh: pick('sellEnergy', 'feedInEnergy', 'exportEnergy', 'gridFeedInEnergy'),
    loadKwh: pick('loadEnergy', 'useEnergy', 'consumptionEnergy', 'totalLoadEnergy', 'loadPower'),
    rawTotals: totals
  };
}

function generateDemoData(scenario = 'auto', session = { deviceSn: 'LIBI1P06EEE7B405' }) {
  const now = new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  let pvW = scenario === 'evening' ? 0 : scenario === 'cloudy' ? 1420 : 4680;
  let loadW = scenario === 'export' ? 1240 : 1850;
  if (scenario === 'auto') {
    pvW = hour >= 6 && hour <= 18 ? Math.round(5000 * Math.sin(((hour - 6) / 12) * Math.PI)) : 0;
  }
  const soc = 80;
  const batteryW = pvW > loadW ? 900 : -600;
  const gridW = Math.round(loadW + batteryW - pvW);
  const hourlyCurve = [];
  for (let h = 6; h <= 20; h++) {
    const f = h <= 18 ? Math.sin(((h - 6) / 12) * Math.PI) : 0;
    hourlyCurve.push({
      hour: `${String(h).padStart(2, '0')}:00`,
      pv: Number((5.0 * f).toFixed(2)),
      load: Number((1.4 + Math.sin(h * 0.6) * 0.4).toFixed(2))
    });
  }
  return {
    data: {
      sn: session.deviceSn,
      pvPower: pvW,
      loadPower: loadW,
      gridPower: gridW,
      batteryPower: batteryW,
      soc,
      todayEnergy: 22.4,
      totalEnergy: 7798.6,
      savingsThb: 94,
      co2SavedKg: 10.8,
      inverterTemp: 41.2,
      gridVoltage: 230.1,
      gridFrequency: 50.0,
      hourlyCurve
    }
  };
}

// ==================== ROUTES ====================
app.get('/api/auth/status', async (req, res) => {
  const session = await getSession();
  res.json({
    configured: isSiseliConfigured(session),
    hasToken: Boolean(session.token),
    hasSavedCredentials: Boolean(session.username && session.password),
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
  const session = await getSession();
  const { mode = 'credentials', username, password, token, apiUrl, loginUrl, method } = req.body || {};
  if (apiUrl !== undefined && apiUrl.trim()) session.apiUrl = apiUrl.trim();
  if (loginUrl !== undefined && loginUrl.trim()) session.loginUrl = loginUrl.trim();
  if (method) session.method = method.toUpperCase();

  try {
    if (mode === 'token') {
      const cleanToken = (token || '').trim();
      if (!cleanToken) return res.status(400).json({ success: false, message: 'กรุณาระบุ Iot-Token' });
      session.token = cleanToken;
      await persistSession(session);
      return res.json({ success: true, message: 'บันทึก Token เรียบร้อยแล้ว', configured: isSiseliConfigured(session) });
    }

    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'กรุณากรอกอีเมลและรหัสผ่าน' });
    }
    const result = await performSiseliLogin({
      username: username.trim(),
      password,
      loginUrl: (loginUrl || session.loginUrl || SISELI_DEFAULT_LOGIN_URL).trim()
    });
    session.token = result.token;
    session.username = username.trim();
    session.password = password;
    await persistSession(session);
    return res.json({
      success: true,
      message: 'เข้าสู่ระบบและจดจำบัญชีเรียบร้อย (ต่ออายุอัตโนมัติ)',
      configured: isSiseliConfigured(session)
    });
  } catch (error) {
    const detail = error.response?.data?.message || error.response?.data?.localMessage || error.message;
    return res.status(401).json({ success: false, message: `เข้าสู่ระบบไม่สำเร็จ: ${detail}` });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const session = await getSession();
  session.token = '';
  session.password = '';
  await persistSession(session);
  res.json({ success: true, message: 'ออกจากระบบแล้ว' });
});

async function callSiseliApi(session) {
  const headers = buildSiseliHeaders(session);
  if (session.method === 'GET') {
    return axios.get(session.apiUrl, { headers, timeout: 10000 });
  }
  const payload = {};
  if (session.deviceSn) payload.sn = session.deviceSn;
  if (session.plantId) payload.plantId = session.plantId;
  return axios.post(session.apiUrl, payload, { headers, timeout: 10000 });
}

function integrateDailyRecords(recordRes) {
  const payload = recordRes?.data?.payload || {};
  const times = Array.isArray(payload.timeSeries) ? payload.timeSeries : [];
  const fields = payload.fields || {};
  const gridArr = fields.aPhaseFeederPower || [];
  const loadArr = fields.totalLoadPower || [];
  const pvArr = fields.generationPower || [];

  if (times.length === 0) return null;

  let gridPurchaseKwh = 0;
  let onPeakPurchaseKwh = 0;
  let offPeakPurchaseKwh = 0;
  let gridExportKwh = 0;
  let totalLoadKwh = 0;
  let pvIntegratedKwh = 0;
  const points = [];

  for (let i = 0; i < times.length; i++) {
    const tMs = Date.parse(times[i]);
    const prevMs = i > 0 ? Date.parse(times[i - 1]) : tMs - 300000;
    // Cap each interval at 15 minutes (0.25h) in case of offline gaps; default 5 min (1/12 h)
    const rawHours = (tMs - prevMs) / 3600000;
    const dtHours = i === 0 ? 5 / 60 : Math.min(0.25, Math.max(0, rawHours));

    // In Siseli: aPhaseFeederPower < 0 = importing from Grid, > 0 = exporting to Grid
    const rawGridKw = Number(gridArr[i]?.vd ?? 0);
    const loadKw = Number(loadArr[i]?.vd ?? 0);
    const pvKw = Number(pvArr[i]?.vd ?? 0);

    // Format HH:mm & weekday in Asia/Bangkok for exact TOU On-Peak / Off-Peak split
    const d = new Date(tMs);
    const bkkParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.SISELI_TIMEZONE || 'Asia/Bangkok',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(d);
    const wk = bkkParts.find((p) => p.type === 'weekday')?.value || 'Mon';
    const hh = Number(bkkParts.find((p) => p.type === 'hour')?.value || 0);
    const mm = bkkParts.find((p) => p.type === 'minute')?.value || '00';
    const hhmm = `${String(hh).padStart(2, '0')}:${mm}`;
    const isWeekday = wk !== 'Sat' && wk !== 'Sun';
    const isOnPeak = isWeekday && hh >= 9 && hh < 22;

    if (rawGridKw < 0) {
      const importKwh = Math.abs(rawGridKw) * dtHours;
      gridPurchaseKwh += importKwh;
      if (isOnPeak) onPeakPurchaseKwh += importKwh;
      else offPeakPurchaseKwh += importKwh;
    } else if (rawGridKw > 0) {
      gridExportKwh += rawGridKw * dtHours;
    }

    if (loadKw > 0) totalLoadKwh += loadKw * dtHours;
    if (pvKw > 0) pvIntegratedKwh += pvKw * dtHours;

    points.push({
      hour: hhmm,
      pv: Number(pvKw.toFixed(2)),
      load: Number(loadKw.toFixed(2)),
      grid: Number((-rawGridKw).toFixed(2))
    });
  }

  return {
    gridPurchaseKwh: Number(gridPurchaseKwh.toFixed(2)),
    onPeakPurchaseKwh: Number(onPeakPurchaseKwh.toFixed(2)),
    offPeakPurchaseKwh: Number(offPeakPurchaseKwh.toFixed(2)),
    gridExportKwh: Number(gridExportKwh.toFixed(2)),
    totalLoadKwh: Number(totalLoadKwh.toFixed(2)),
    pvIntegratedKwh: Number(pvIntegratedKwh.toFixed(2)),
    sampleCount: times.length,
    points
  };
}

async function fetchDayAnalytics(session, dateStr) {
  const headers = buildSiseliHeaders(session);
  const [powerRes, energyRes, recordRes] = await Promise.all([
    axios.post(session.dailyUrl, { time: dateStr }, { headers, timeout: 10000 }).catch(() => null),
    session.energyUrl
      ? axios.post(session.energyUrl, { time: dateStr }, { headers, timeout: 10000 }).catch(() => null)
      : Promise.resolve(null),
    axios
      .post(
        SISELI_DEFAULT_RECORD_URL,
        {
          deviceId: process.env.SISELI_DEVICE_ID || SISELI_DEVICE_ID,
          count: 350,
          page: 1,
          fromTime: `${dateStr}T00:00:00+07:00`,
          toTime: `${dateStr}T23:59:59+07:00`,
          orderByTimeAsc: true
        },
        { headers, timeout: 12000 }
      )
      .catch(() => null)
  ]);

  const tokenExpired =
    (powerRes && isTokenExpiredResponse(powerRes.status, powerRes.data)) ||
    (recordRes && isTokenExpiredResponse(recordRes.status, recordRes.data));

  if (tokenExpired) {
    const err = new Error('TOKEN_EXPIRED');
    err.tokenExpired = true;
    throw err;
  }

  const summary = powerRes?.data ? normalizeDailySummary(powerRes.data) : { hasPv: false, hasLoad: false, peakPvKw: 0, points: [] };
  const energySummary = energyRes?.data ? normalizeElectricitySummary(energyRes.data) : {};
  const recordSummary = recordRes?.data ? integrateDailyRecords(recordRes.data) : null;

  if (recordSummary) {
    if (!energySummary.gridPurchaseKwh && recordSummary.gridPurchaseKwh >= 0) {
      energySummary.gridPurchaseKwh = recordSummary.gridPurchaseKwh;
      energySummary.gridPurchaseSource = 'record_5min';
    }
    if (!energySummary.loadKwh && recordSummary.totalLoadKwh > 0) {
      energySummary.loadKwh = recordSummary.totalLoadKwh;
    }
    if ((energySummary.pvKwh === null || energySummary.pvKwh === undefined) && recordSummary.pvIntegratedKwh >= 0) {
      energySummary.pvKwh = recordSummary.pvIntegratedKwh;
    }
    energySummary.onPeakPurchaseKwh = recordSummary.onPeakPurchaseKwh;
    energySummary.offPeakPurchaseKwh = recordSummary.offPeakPurchaseKwh;
    energySummary.sampleCount = recordSummary.sampleCount;

    if (recordSummary.points.length >= 2) {
      summary.hasLoad = true;
      const step = Math.max(1, Math.floor(recordSummary.points.length / 48));
      const sampled = recordSummary.points.filter((_, idx) => idx % step === 0 || idx === recordSummary.points.length - 1);
      summary.points = sampled;
      summary.peakPvKw = Math.max(summary.peakPvKw || 0, ...sampled.map((p) => p.pv || 0));
    }
  }

  return {
    date: dateStr,
    pvKwh: Number(energySummary.pvKwh ?? 0),
    gridPurchaseKwh: Number(energySummary.gridPurchaseKwh ?? 0),
    onPeakPurchaseKwh: Number(energySummary.onPeakPurchaseKwh ?? 0),
    offPeakPurchaseKwh: Number(energySummary.offPeakPurchaseKwh ?? 0),
    loadKwh: Number(energySummary.loadKwh ?? 0),
    peakPvKw: Number(summary.peakPvKw ?? 0),
    sampleCount: Number(energySummary.sampleCount ?? 0),
    summary,
    energySummary,
    raw: powerRes?.data
  };
}

app.get('/api/solar-range', async (req, res) => {
  const session = await getSession();
  const toStr = (req.query.to || getBangkokDateString(0)).trim();
  const fromStr = (req.query.from || getBangkokDateString(-6)).trim();

  const fromDate = new Date(`${fromStr}T00:00:00Z`);
  const toDate = new Date(`${toStr}T00:00:00Z`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
    return res.status(400).json({ success: false, message: 'ช่วงวันที่ไม่ถูกต้อง' });
  }

  const dates = [];
  for (let d = new Date(fromDate); d <= toDate && dates.length < 31; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(d.toISOString().slice(0, 10));
  }

  if (!session.dailyUrl || (!session.token && !(session.username && session.password))) {
    const days = dates.map((dt, idx) => ({
      date: dt,
      pvKwh: Number((18 + Math.sin(idx) * 4).toFixed(1)),
      gridPurchaseKwh: Number((11 + Math.cos(idx) * 3).toFixed(1)),
      loadKwh: Number((29 + Math.sin(idx) * 2).toFixed(1)),
      peakPvKw: Number((4.4 + Math.sin(idx) * 0.5).toFixed(2)),
      sampleCount: 144
    }));
    return res.json({ success: true, mode: 'demo', from: fromStr, to: toStr, days });
  }

  try {
    if (!session.token && session.username && session.password) {
      await tryAutoRelogin(session);
    }

    const fetchBatch = async () => {
      const results = [];
      for (let i = 0; i < dates.length; i += 5) {
        const slice = dates.slice(i, i + 5);
        const batch = await Promise.all(slice.map((dt) => fetchDayAnalytics(session, dt)));
        results.push(...batch);
      }
      return results;
    };

    let results;
    try {
      results = await fetchBatch();
    } catch (err) {
      if (err.tokenExpired && (await tryAutoRelogin(session))) {
        results = await fetchBatch();
      } else {
        throw err;
      }
    }

    const days = results.map((r) => ({
      date: r.date,
      pvKwh: r.pvKwh,
      gridPurchaseKwh: r.gridPurchaseKwh,
      onPeakPurchaseKwh: r.onPeakPurchaseKwh,
      offPeakPurchaseKwh: r.offPeakPurchaseKwh,
      loadKwh: r.loadKwh,
      peakPvKw: r.peakPvKw,
      sampleCount: r.sampleCount
    }));

    return res.json({ success: true, mode: 'live', from: fromStr, to: toStr, days });
  } catch (error) {
    if (error.tokenExpired || isTokenExpiredResponse(error.response?.status, error.response?.data)) {
      return res.status(401).json({ success: false, tokenExpired: true, message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่' });
    }
    return res.status(500).json({ success: false, message: 'ไม่สามารถดึงข้อมูลช่วงวันที่ได้', error: error.message });
  }
});

app.get('/api/solar-daily', async (req, res) => {
  const session = await getSession();
  const dateStr = (req.query.date || getBangkokDateString()).trim();
  if (!session.dailyUrl || (!session.token && !(session.username && session.password))) {
    const demo = generateDemoData(req.query.scenario || 'auto', session);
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
    const fetchDailyTriple = async () => {
      const headers = buildSiseliHeaders(session);
      const powerPromise = axios.post(
        session.dailyUrl,
        { time: dateStr },
        { headers, timeout: 10000 }
      );
      const energyPromise = session.energyUrl
        ? axios
            .post(session.energyUrl, { time: dateStr }, { headers, timeout: 10000 })
            .catch(() => null)
        : Promise.resolve(null);
      const recordPromise = axios
        .post(
          SISELI_DEFAULT_RECORD_URL,
          {
            deviceId: process.env.SISELI_DEVICE_ID || SISELI_DEVICE_ID,
            count: 350,
            page: 1,
            fromTime: `${dateStr}T00:00:00+07:00`,
            toTime: `${dateStr}T23:59:59+07:00`,
            orderByTimeAsc: true
          },
          { headers, timeout: 12000 }
        )
        .catch(() => null);
      return Promise.all([powerPromise, energyPromise, recordPromise]);
    };

    let [response, energyRes, recordRes] = await fetchDailyTriple();
    if (isTokenExpiredResponse(response.status, response.data)) {
      if (await tryAutoRelogin(session)) {
        [response, energyRes, recordRes] = await fetchDailyTriple();
      } else {
        return res.status(401).json({ success: false, tokenExpired: true, message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่' });
      }
    }

    const summary = normalizeDailySummary(response.data);
    const energySummary = energyRes?.data ? normalizeElectricitySummary(energyRes.data) : {};
    const recordSummary = recordRes?.data ? integrateDailyRecords(recordRes.data) : null;

    if (recordSummary) {
      if (!energySummary.gridPurchaseKwh && recordSummary.gridPurchaseKwh >= 0) {
        energySummary.gridPurchaseKwh = recordSummary.gridPurchaseKwh;
        energySummary.gridPurchaseSource = 'record_5min';
      }
      if (!energySummary.loadKwh && recordSummary.totalLoadKwh > 0) {
        energySummary.loadKwh = recordSummary.totalLoadKwh;
      }
      energySummary.onPeakPurchaseKwh = recordSummary.onPeakPurchaseKwh;
    energySummary.offPeakPurchaseKwh = recordSummary.offPeakPurchaseKwh;
    energySummary.sampleCount = recordSummary.sampleCount;
      // Merge Load curve into summary.points if recordSummary has points
      if (recordSummary.points.length >= 2) {
        summary.hasLoad = true;
        // Downsample or use record points directly for smooth PV + Load comparison
        const step = Math.max(1, Math.floor(recordSummary.points.length / 40));
        const sampled = recordSummary.points.filter((_, idx) => idx % step === 0 || idx === recordSummary.points.length - 1);
        summary.points = sampled;
        summary.peakPvKw = Math.max(summary.peakPvKw || 0, ...sampled.map((p) => p.pv || 0));
      }
    }

    return res.json({
      success: true,
      mode: 'live',
      date: dateStr,
      summary,
      energySummary,
      raw: response.data
    });
  } catch (error) {
    if (isTokenExpiredResponse(error.response?.status, error.response?.data)) {
      if (await tryAutoRelogin(session)) {
        try {
          const headers = buildSiseliHeaders(session);
          const [retryRes, energyRes, recordRes] = await Promise.all([
            axios.post(session.dailyUrl, { time: dateStr }, { headers, timeout: 10000 }),
            session.energyUrl
              ? axios.post(session.energyUrl, { time: dateStr }, { headers, timeout: 10000 }).catch(() => null)
              : Promise.resolve(null),
            axios
              .post(
                SISELI_DEFAULT_RECORD_URL,
                {
                  deviceId: process.env.SISELI_DEVICE_ID || SISELI_DEVICE_ID,
                  count: 350,
                  page: 1,
                  fromTime: `${dateStr}T00:00:00+07:00`,
                  toTime: `${dateStr}T23:59:59+07:00`,
                  orderByTimeAsc: true
                },
                { headers, timeout: 12000 }
              )
              .catch(() => null)
          ]);
          const summary = normalizeDailySummary(retryRes.data);
          const energySummary = energyRes?.data ? normalizeElectricitySummary(energyRes.data) : {};
          const recordSummary = recordRes?.data ? integrateDailyRecords(recordRes.data) : null;
          if (recordSummary) {
            if (!energySummary.gridPurchaseKwh && recordSummary.gridPurchaseKwh >= 0) {
              energySummary.gridPurchaseKwh = recordSummary.gridPurchaseKwh;
              energySummary.gridPurchaseSource = 'record_5min';
            }
            if (!energySummary.loadKwh && recordSummary.totalLoadKwh > 0) {
              energySummary.loadKwh = recordSummary.totalLoadKwh;
            }
            energySummary.onPeakPurchaseKwh = recordSummary.onPeakPurchaseKwh;
    energySummary.offPeakPurchaseKwh = recordSummary.offPeakPurchaseKwh;
    energySummary.sampleCount = recordSummary.sampleCount;
          }
          return res.json({
            success: true,
            mode: 'live',
            date: dateStr,
            summary,
            energySummary,
            raw: retryRes.data
          });
        } catch {
          // fall through to 401
        }
      }
      return res.status(401).json({ success: false, tokenExpired: true, message: 'Token หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่' });
    }
    return res.status(500).json({
      success: false,
      message: 'ไม่สามารถดึงกราฟรายวันจาก Siseli Cloud ได้',
      error: error.response?.data || error.message
    });
  }
});

app.get('/api/solar-status', async (req, res) => {
  const session = await getSession();
  const forceDemo = req.query.mode === 'demo';
  const scenario = req.query.scenario || 'auto';
  const hasCredentials = Boolean(session.username && session.password);
  const configured = isSiseliConfigured(session) || Boolean(session.apiUrl && hasCredentials);

  if (forceDemo || !configured) {
    const demoRaw = generateDemoData(scenario, session);
    return res.json({
      success: true,
      mode: 'demo',
      configured,
      deviceSn: session.deviceSn,
      timestamp: new Date().toISOString(),
      normalized: normalizeSiseliData(demoRaw, session),
      raw: demoRaw
    });
  }

  try {
    if (!session.token && hasCredentials) {
      await tryAutoRelogin(session);
    }

    let response = await callSiseliApi(session);
    if (isTokenExpiredResponse(response.status, response.data)) {
      if (await tryAutoRelogin(session)) {
        response = await callSiseliApi(session);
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

    const normalized = normalizeSiseliData(response.data, session);
    return res.json({
      success: true,
      mode: 'live',
      configured: true,
      deviceSn: normalized.sn || session.deviceSn,
      timestamp: new Date().toISOString(),
      normalized,
      raw: response.data
    });
  } catch (error) {
    if (isTokenExpiredResponse(error.response?.status, error.response?.data)) {
      if (await tryAutoRelogin(session)) {
        try {
          const retryRes = await callSiseliApi(session);
          const normalized = normalizeSiseliData(retryRes.data, session);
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
        } catch {
          // fall through to 401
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
    return res.status(500).json({
      success: false,
      mode: 'live',
      configured: true,
      deviceSn: session.deviceSn,
      message: 'ไม่สามารถดึงข้อมูลจาก Siseli Cloud ได้',
      error: error.response?.data || error.message
    });
  }
});

// ==================== CARRIER IN THE AIR ROUTES ====================
app.get('/api/carrier/status', (req, res) => {
  res.json({
    connected: Boolean(carrierSession.token || (carrierSession.username && carrierSession.password)),
    username: carrierSession.username,
    devices: carrierSession.acDevices
  });
});

app.post('/api/carrier/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'กรุณากรอก Username และ Password ของแอป Carrier In The Air' });
  }
  try {
    await performCarrierLogin(username.trim(), password);
    return res.json({
      success: true,
      message: `เชื่อมต่อแอร์ Carrier สำเร็จ (${carrierSession.acDevices.length} เครื่อง)`,
      token: carrierSession.token,
      consumerId: carrierSession.consumerId,
      devices: carrierSession.acDevices
    });
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: `เข้าสู่ระบบ Carrier ไม่สำเร็จ: ${err.response?.data?.Message || err.message}`
    });
  }
});

app.post('/api/carrier/logout', (req, res) => {
  carrierSession.token = '';
  carrierSession.password = '';
  res.json({ success: true });
});

app.get('/api/carrier/energy', async (req, res) => {
  const dateStr = (req.query.date || getBangkokDateString(0)).trim();
  const headerToken = (req.headers['x-carrier-token'] || '').trim();
  const headerConsumerId = (req.headers['x-carrier-consumer-id'] || '').trim();
  try {
    const energy = await fetchCarrierDailyEnergy(dateStr, headerToken, headerConsumerId);
    return res.json({ success: true, ...energy });
  } catch (err) {
    if (err.notConnected) {
      return res.status(401).json({ success: false, notConnected: true, message: 'ยังไม่ได้เชื่อมต่อบัญชี Carrier' });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/carrier/range', async (req, res) => {
  const headerToken = (req.headers['x-carrier-token'] || '').trim();
  if (headerToken && !carrierSession.token) {
    carrierSession.token = headerToken;
  }
  if (!carrierSession.token && !(carrierSession.username && carrierSession.password)) {
    return res.status(401).json({ success: false, notConnected: true, message: 'ยังไม่ได้เชื่อมต่อบัญชี Carrier' });
  }

  const toStr = (req.query.to || getBangkokDateString(0)).trim();
  const fromStr = (req.query.from || getBangkokDateString(-6)).trim();
  const fromDate = new Date(`${fromStr}T00:00:00Z`);
  const toDate = new Date(`${toStr}T00:00:00Z`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
    return res.status(400).json({ success: false, message: 'ช่วงวันที่ไม่ถูกต้อง' });
  }

  const dates = [];
  for (let d = new Date(fromDate); d <= toDate && dates.length < 31; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(d.toISOString().slice(0, 10));
  }

  try {
    const days = [];
    for (let i = 0; i < dates.length; i += 5) {
      const slice = dates.slice(i, i + 5);
      const batch = await Promise.all(
        slice.map((dt) =>
          fetchCarrierDailyEnergy(dt)
            .then((r) => ({ date: dt, totalKwh: r.totalKwh }))
            .catch(() => ({ date: dt, totalKwh: 0 }))
        )
      );
      days.push(...batch);
    }
    return res.json({ success: true, from: fromStr, to: toStr, days });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

exports.solarCentroApi = onRequest(
  {
    region: 'asia-southeast1',
    memory: '256MiB',
    timeoutSeconds: 30,
    invoker: 'public'
  },
  app
);
