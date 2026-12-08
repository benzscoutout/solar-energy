# คู่มือการสร้างเว็บ Solar Monitor ส่วนตัว (ระบบ Energy Lib / Siseli Cloud)

คู่มือนี้ออกแบบมาสำหรับดึงข้อมูลจากแพลตฟอร์ม **`https://solar.siseli.com`** (ซึ่งใช้บัญชีเดียวกับแอป **Energy Lib**) เพื่อนำมาสร้างหน้าเว็บ Dashboard ส่วนตัวที่สวยงาม ดูง่าย และปรับแต่งได้เอง

---

## 1. สถาปัตยกรรมระบบ (System Architecture)

เพื่อความปลอดภัย (ไม่เปิดเผย Email/Password หรือ Token บนหน้าเว็บ) และแก้ปัญหาเรื่อง CORS (การบล็อกการดึงข้อมูลข้ามโดเมนของเบราว์เซอร์) เราจะแบ่งระบบออกเป็น 2 ส่วน:

1. **Backend (Node.js + Express):** ทำหน้าที่เก็บ Token หรือจำลองการล็อกอินเพื่อดึงข้อมูล JSON จาก API ของ `solar.siseli.com` ทุกๆ 1-5 นาที แล้วส่งต่อให้หน้าเว็บของเรา
2. **Frontend (HTML + Tailwind CSS + Lucide Icons):** หน้าเว็บ Dashboard แบบ Modern Dark Mode แสดงกำลังการผลิตไฟ (PV), สถานะแบตเตอรี่ (ถ้ามี), การใช้ไฟในบ้าน (Load) และการซื้อ/ขายไฟ (Grid)

---

## 2. ขั้นตอนที่ 1: ดักจับ API Endpoint จากเว็บ Siseli

เนื่องจากระบบ Siseli ใช้ Internal API ในการดึงข้อมูลมาแสดงบนหน้า Dashboard ให้ทำตามขั้นตอนนี้เพื่อหา URL และ Token จริงของเครื่องคุณ:

1. เปิด Google Chrome แล้วไปที่ **`https://solar.siseli.com/#/dashboard`** และล็อกอินให้เรียบร้อย
2. กดปุ่ม **`F12`** (หรือคลิกขวา -> **Inspect**) เพื่อเปิดหน้าต่าง Developer Tools
3. ไปที่แท็บ **`Network`** แล้วคลิกเลือกตัวกรอง **`Fetch/XHR`**
4. กด **`F5`** (Refresh หน้าเว็บ) 1 ครั้ง
5. มองหา Request ที่วิ่งไปดึงข้อมูลตัวเลข (มักจะชื่อประมาณ `getPlantInfo`, `realTimeData`, `deviceData` หรือลงท้ายด้วย `/list` / `/info`)
6. คลิกที่ Request นั้น แล้วจดค่า 3 อย่างจากแท็บ **`Headers`** และ **`Payload`**:
   * **Request URL:** (เช่น `https://solar.siseli.com/api/...`)
   * **Authorization / Token:** (ดูในส่วน Request Headers มักจะชื่อ `Authorization`, `token` หรือ `Cookie`)
   * **Request Payload:** (ดูในแท็บ Payload เช่น `{"plantId": "12345", "sn": "77488203258"}`)
7. คลิกดูแท็บ **`Response`** เพื่อดูชื่อตัวแปร JSON ที่ส่งกลับมา (เช่น `pvPower`, `gridPower`, `todayEnergy`) เพื่อนำไป Map ค่าในโค้ดด้านล่าง

---

## 3. ขั้นตอนที่ 2: สร้าง Backend API (Node.js)

สร้างโฟลเดอร์โปรเจกต์ใหม่ เช่น `my-solar-dashboard` แล้วรันคำสั่งติดตั้งแพ็กเกจ:

```bash
mkdir my-solar-dashboard
cd my-solar-dashboard
npm init -y
npm install express axios cors dotenv
```

สร้างไฟล์ชื่อ **`.env`** เพื่อเก็บค่าลับที่ได้จากขั้นตอนที่ 1:

```env
PORT=3000
SISELI_API_URL=ใส่_Request_URL_ที่ได้จาก_F12
SISELI_TOKEN=ใส่_Token_ที่ได้จาก_Headers
DEVICE_SN=77488203258
PLANT_ID=ใส่_Plant_ID_ของคุณ
```

สร้างไฟล์ชื่อ **`server.js`** สำหรับเป็นตัวกลางดึงข้อมูลและเสิร์ฟหน้าเว็บ:

```javascript
require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

// สร้าง Endpoint ให้หน้าเว็บของเราเรียกใช้
app.get('/api/solar-status', async (req, res) => {
  try {
    // ปรับ Method (get/post), Headers และ Body ให้ตรงกับที่เห็นในแท็บ Network (F12)
    const response = await axios.post(
      process.env.SISELI_API_URL,
      {
        sn: process.env.DEVICE_SN,
        plantId: process.env.PLANT_ID
      },
      {
        headers: {
          'Authorization': process.env.SISELI_TOKEN, // หรือเปลี่ยนชื่อ Key ตามที่เห็นใน Headers
          'Content-Type': 'application/json'
        }
      }
    );

    // ส่งข้อมูล JSON กลับไปให้หน้าเว็บ
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      raw: response.data
    });
  } catch (error) {
    console.error('Error fetching Siseli data:', error.message);
    res.status(500).json({
      success: false,
      message: 'ไม่สามารถดึงข้อมูลจาก Siseli Cloud ได้',
      error: error.response ? error.response.data : error.message
    });
  }
});

app.listen(process.env.PORT, () => {
  console.log(`Solar Dashboard Server ทำงานที่ http://localhost:${process.env.PORT}`);
});
```

---

## 4. ขั้นตอนที่ 3: สร้างหน้าเว็บ Dashboard สวยๆ (Frontend)

สร้างโฟลเดอร์ชื่อ **`public`** ไว้ในโฟลเดอร์โปรเจกต์ แล้วสร้างไฟล์ **`public/index.html`** โดยวางโค้ดด้านล่างนี้ (ออกแบบเป็น Modern Dark Glassmorphism UI พร้อมแอนิเมชันการไหลของกระแสไฟ):

```html
<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>My Home Solar Monitor</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://unpkg.com/lucide@latest"></script>
  <link href="https://fonts.googleapis.com/css2?family=Prompt:wght@300;400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body {
      font-family: 'Prompt', sans-serif;
      background: radial-gradient(circle at top right, #0f172a, #020617);
      color: #f8fafc;
    }
    .glass-card {
      background: rgba(30, 41, 59, 0.5);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(148, 163, 184, 0.1);
    }
    @keyframes pulse-glow {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.4; }
    }
    .live-dot {
      animation: pulse-glow 2s infinite;
    }
  </style>
</head>
<body class="min-h-screen p-4 md:p-8">

  <div class="max-w-5xl mx-auto">
    <!-- Header -->
    <header class="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
      <div>
        <div class="flex items-center gap-2">
          <span class="w-3 h-3 rounded-full bg-emerald-400 live-dot"></span>
          <span class="text-xs uppercase tracking-wider text-emerald-400 font-semibold">System Online • SN: 77488203258</span>
        </div>
        <h1 class="text-2xl md:text-3xl font-bold mt-1 bg-gradient-to-r from-amber-300 via-orange-400 to-emerald-400 bg-clip-text text-transparent">
          Home Solar Energy Monitor
        </h1>
      </div>
      <div class="glass-card px-4 py-2 rounded-xl text-sm text-slate-300 flex items-center gap-2">
        <i data-lucide="clock" class="w-4 h-4 text-amber-400"></i>
        <span>อัปเดตล่าสุด: <strong id="last-updated" class="text-white">--:--:--</strong></span>
      </div>
    </header>

    <!-- Main Metrics Grid -->
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5 mb-8">
      
      <!-- Solar Generation -->
      <div class="glass-card rounded-2xl p-6 relative overflow-hidden">
        <div class="flex justify-between items-start mb-4">
          <div class="p-3 bg-amber-500/10 rounded-xl text-amber-400">
            <i data-lucide="sun" class="w-6 h-6"></i>
          </div>
          <span class="text-xs font-medium px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-300">กำลังผลิต</span>
        </div>
        <p class="text-slate-400 text-sm">แผงโซลาร์เซลล์ (PV)</p>
        <div class="flex items-baseline gap-2 mt-1">
          <h2 id="pv-power" class="text-3xl font-bold text-white">0.00</h2>
          <span class="text-slate-400 text-sm">kW</span>
        </div>
      </div>

      <!-- Home Load -->
      <div class="glass-card rounded-2xl p-6 relative overflow-hidden">
        <div class="flex justify-between items-start mb-4">
          <div class="p-3 bg-sky-500/10 rounded-xl text-sky-400">
            <i data-lucide="home" class="w-6 h-6"></i>
          </div>
          <span class="text-xs font-medium px-2.5 py-1 rounded-full bg-sky-500/10 text-sky-300">โหลดในบ้าน</span>
        </div>
        <p class="text-slate-400 text-sm">การใช้ไฟฟ้าปัจจุบัน</p>
        <div class="flex items-baseline gap-2 mt-1">
          <h2 id="load-power" class="text-3xl font-bold text-white">0.00</h2>
          <span class="text-slate-400 text-sm">kW</span>
        </div>
      </div>

      <!-- Grid Status -->
      <div class="glass-card rounded-2xl p-6 relative overflow-hidden">
        <div class="flex justify-between items-start mb-4">
          <div class="p-3 bg-purple-500/10 rounded-xl text-purple-400">
            <i data-lucide="zap" class="w-6 h-6"></i>
          </div>
          <span id="grid-badge" class="text-xs font-medium px-2.5 py-1 rounded-full bg-purple-500/10 text-purple-300">การไฟฟ้า</span>
        </div>
        <p class="text-slate-400 text-sm">ดึงไฟ / จ่ายคืน (Grid)</p>
        <div class="flex items-baseline gap-2 mt-1">
          <h2 id="grid-power" class="text-3xl font-bold text-white">0.00</h2>
          <span class="text-slate-400 text-sm">kW</span>
        </div>
      </div>

      <!-- Daily Yield -->
      <div class="glass-card rounded-2xl p-6 relative overflow-hidden">
        <div class="flex justify-between items-start mb-4">
          <div class="p-3 bg-emerald-500/10 rounded-xl text-emerald-400">
            <i data-lucide="leaf" class="w-6 h-6"></i>
          </div>
          <span class="text-xs font-medium px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-300">สะสมวันนี้</span>
        </div>
        <p class="text-slate-400 text-sm">ผลิตไฟได้รวมวันนี้</p>
        <div class="flex items-baseline gap-2 mt-1">
          <h2 id="today-yield" class="text-3xl font-bold text-emerald-400">0.0</h2>
          <span class="text-slate-400 text-sm">kWh</span>
        </div>
      </div>

    </div>

    <!-- Raw JSON Debug Panel (เปิดดูชื่อตัวแปรจริงจาก Siseli ได้จากตรงนี้) -->
    <div class="glass-card rounded-2xl p-6">
      <div class="flex justify-between items-center mb-3">
        <h3 class="text-sm font-semibold text-slate-300 flex items-center gap-2">
          <i data-lucide="terminal" class="w-4 h-4 text-slate-400"></i>
          ข้อมูล JSON ดิบจาก Siseli API (ใช้สำหรับเทียบชื่อตัวแปร)
        </h3>
        <button onclick="fetchSolarData()" class="text-xs bg-slate-700 hover:bg-slate-600 text-white px-3 py-1.5 rounded-lg transition">
          รีเฟรชทันที
        </button>
      </div>
      <pre id="raw-json" class="bg-slate-950/80 p-4 rounded-xl text-xs text-emerald-300 overflow-x-auto max-h-60">กำลังรอการเชื่อมต่อ API...</pre>
    </div>
  </div>

  <script>
    lucide.createIcons();

    async function fetchSolarData() {
      try {
        const res = await fetch('/api/solar-status');
        const result = await res.json();

        document.getElementById('raw-json').textContent = JSON.stringify(result, null, 2);

        if (result.success && result.raw) {
          const data = result.raw.data || result.raw; // ปรับตามโครงสร้าง JSON ของ Siseli

          // ⚠️ หมายเหตุ: เปลี่ยนชื่อคีย์ด้านล่าง (เช่น data.pac, data.eToday) ให้ตรงกับ JSON จริงที่แสดงในกล่องด้านล่าง
          const pvKw = ((data.pvPower || data.pac || 0) / 1000).toFixed(2);
          const loadKw = ((data.loadPower || 0) / 1000).toFixed(2);
          const gridKw = ((data.gridPower || 0) / 1000).toFixed(2);
          const todayKwh = Number(data.todayEnergy || data.eToday || 0).toFixed(1);

          document.getElementById('pv-power').textContent = pvKw;
          document.getElementById('load-power').textContent = loadKw;
          document.getElementById('grid-power').textContent = gridKw;
          document.getElementById('today-yield').textContent = todayKwh;

          const now = new Date();
          document.getElementById('last-updated').textContent = now.toLocaleTimeString('th-TH');
        }
      } catch (err) {
        document.getElementById('raw-json').textContent = 'เกิดข้อผิดพลาดในการเชื่อมต่อ Backend: ' + err.message;
      }
    }

    // ดึงข้อมูลครั้งแรกทันที และตั้งเวลาดึงใหม่ทุกๆ 60 วินาที
    fetchSolarData();
    setInterval(fetchSolarData, 60000);
  </script>
</body>
</html>
```

---

## 5. วิธีรันและต่อยอดระบบ

1. **รันเซิร์ฟเวอร์:** พิมพ์ `node server.js` ใน Terminal แล้วเปิดเบราว์เซอร์ไปที่ `http://localhost:3000`
2. **Map ชื่อตัวแปร:** ดูโครงสร้าง JSON ในกล่อง **ข้อมูล JSON ดิบจาก Siseli API** ด้านล่างของหน้าเว็บ แล้วนำชื่อตัวแปรจริงของระบบคุณ (เช่น `pac`, `eToday`, `soc`) ไปแก้ในไฟล์ `public/index.html` บรรทัดที่คอมเมนต์ไว้
3. **ระบบ Auto-Login (กรณี Token หมดอายุ):** หากใช้ไปหลายวันแล้ว Token หมดอายุ ให้ดักจับ Request ตอนกดปุ่ม **Login** บนหน้าเว็บ `solar.siseli.com` ในแท็บ Network (F12) แล้วเขียนฟังก์ชันใน `server.js` ให้ยิง API Login อัตโนมัติเมื่อได้ Status `401 Unauthorized`
4. **การนำขึ้นออนไลน์ (Deploy):** สามารถนำขึ้น **Vercel**, **Render**, **Railway** หรือรันบน **Raspberry Pi / Mini PC** ในบ้าน (ร่วมกับ Cloudflare Tunnel) เพื่อเปิดดูจากมือถือได้ทุกที่ครับ