/* ==========================================================
   ZUUP SPEED TEST | app.js
   Speed test engine + Canvas renders + UI orchestration
   Brand: #FF3D7F / #050505 / #FFFFFF
   ========================================================== */

'use strict';

/* ── Config ──────────────────────────────────────────────── */
const CFG = {
  CF_BASE:          'https://speed.cloudflare.com',
  IP_API:           'https://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query',
  PING_COUNT:       15,
  DL_BYTES_PER_STREAM: 25_000_000,  // 25 MB per stream
  UL_BYTES_PER_STREAM:  5_000_000,  //  5 MB per stream
  HISTORY_KEY:      'zuup_speed_history',
  MAX_HISTORY:      10,
  GRAPH_POINTS:     120,
};

/* ── Global State ────────────────────────────────────────── */
const ST = {
  phase:        'idle',     // idle | ping | download | upload | done
  ping:         null,
  jitter:       null,
  download:     null,
  upload:       null,
  pingTimes:    [],
  dlHistory:    [],         // [{t, mbps}]
  ulHistory:    [],
  totalDlBytes: 0,
  totalUlBytes: 0,
  testStart:    0,
  testEnd:      0,
  streams:      4,
  duration:     10,
  unit:         'Mbps',
  networkInfo:  {},
  failedPings:  0,
  maxGaugeSpeed: 100,       // auto-scales
  gaugeAnimVal: 0,
  gaugeAnimTarget: 0,
  gaugeAnimRaf:  null,
  graphAnimRaf:  null,
};

/* ── DOM Refs ─────────────────────────────────────────────── */
const $  = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);

const DOM = {
  bgCanvas:       $('bg-canvas'),
  gaugeWrap:      $('gauge-wrap'),
  gaugeCanvas:    $('gauge-canvas'),
  gaugeSpeed:     $('gauge-speed'),
  gaugePhase:     $('gauge-phase'),
  unitToggle:     $('unit-toggle'),
  startBtn:       $('start-btn'),
  startBtnText:   $('start-btn-text'),
  chipPing:       $('chip-ping'),
  chipJitter:     $('chip-jitter'),
  chipDl:         $('chip-download'),
  chipUl:         $('chip-upload'),
  valPing:        $('val-ping'),
  valJitter:      $('val-jitter'),
  valDownload:    $('val-download'),
  valUpload:      $('val-upload'),
  phaseIdle:      $('phase-idle'),
  phasePing:      $('phase-ping-item'),
  phaseDl:        $('phase-dl-item'),
  phaseUl:        $('phase-ul-item'),
  phaseDone:      $('phase-done-item'),
  liveSection:    $('live-section'),
  graphCanvas:    $('graph-canvas'),
  resultsSection: $('results-section'),
  gradeLetter:    $('grade-letter'),
  gradeTitle:     $('grade-title'),
  gradeDesc:      $('grade-desc'),
  resDl:          $('res-download'),
  resUl:          $('res-upload'),
  resPing:        $('res-ping'),
  resJitter:      $('res-jitter'),
  resDlUnit:      $('res-dl-unit'),
  resUlUnit:      $('res-ul-unit'),
  rcBarDl:        $('rc-bar-dl'),
  rcBarUl:        $('rc-bar-ul'),
  rcBarPing:      $('rc-bar-ping'),
  rcBarJitter:    $('rc-bar-jitter'),
  dvLoss:         $('dv-loss'),
  dvDlData:       $('dv-dl-data'),
  dvUlData:       $('dv-ul-data'),
  dvDuration:     $('dv-duration'),
  dvStreams:      $('dv-streams'),
  dvServer:       $('dv-server'),
  dvProto:        $('dv-protocol'),
  dvTime:         $('dv-time'),
  barDl:          $('bar-dl'),
  barUl:          $('bar-ul'),
  barPing:        $('bar-ping'),
  barJitter:      $('bar-jitter'),
  icIp:           $('ic-ip'),
  icIsp:          $('ic-isp'),
  icLoc:          $('ic-loc'),
  icConnType:     $('ic-conn-type'),
  icEtype:        $('ic-etype'),
  icRtt:          $('ic-rtt'),
  icNat:          $('ic-nat'),
  icProto:        $('ic-proto'),
  icBrowser:      $('ic-browser'),
  icCpu:          $('ic-cpu'),
  icRam:          $('ic-ram'),
  icAsn:          $('ic-asn'),
  histTbody:      $('hist-tbody'),
  shareCopyBtn:   $('share-copy-btn'),
  shareTweetBtn:  $('share-tweet-btn'),
  retestBtn:      $('retest-btn'),
  clearHistBtn:   $('clear-history-btn'),
  exportCsvBtn:   $('export-csv-btn'),
  settingsFab:    $('settings-fab'),
  settingsDrawer: $('settings-drawer'),
  settingsClose:  $('settings-close'),
  navSettingsBtn: $('nav-settings-btn'),
  navStartBtn:    $('nav-start-btn'),
  navMenu:        $('nav-menu'),
  navHamburger:   $('nav-hamburger'),
  navTelemetry:   $('nav-link-telemetry'),
  toast:          $('toast'),
};

/* ── Helpers ──────────────────────────────────────────────── */
const sleep   = ms => new Promise(r => setTimeout(r, ms));
const avg     = arr => arr.reduce((s, x) => s + x, 0) / arr.length;
const stddev  = arr => { const m = avg(arr); return Math.sqrt(avg(arr.map(x => (x - m) ** 2))); };
const clamp   = (v, mn, mx) => Math.min(Math.max(v, mn), mx);
const fmtNum  = (n, d = 1) => Number.isFinite(n) ? n.toFixed(d) : '--';
const fmtBytes = bytes => {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(0) + ' KB';
  return bytes + ' B';
};

function toDisplayUnit(mbps) {
  if (ST.unit === 'MB/s') return (mbps / 8).toFixed(2);
  if (ST.unit === 'Kbps') return (mbps * 1000).toFixed(0);
  return mbps.toFixed(1);
}

function parseUA() {
  const ua = navigator.userAgent;
  let browser = 'Unknown Browser', os = 'Unknown OS';
  if (/Chrome\//.test(ua) && !/Edg\//.test(ua))   browser = `Chrome ${ua.match(/Chrome\/([\d.]+)/)?.[1] || ''}`;
  else if (/Firefox\//.test(ua))                   browser = `Firefox ${ua.match(/Firefox\/([\d.]+)/)?.[1] || ''}`;
  else if (/Edg\//.test(ua))                       browser = `Edge ${ua.match(/Edg\/([\d.]+)/)?.[1] || ''}`;
  else if (/Safari\//.test(ua) && !/Chrome/.test(ua)) browser = `Safari ${ua.match(/Version\/([\d.]+)/)?.[1] || ''}`;
  if (/Windows/.test(ua))      os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad/.test(ua)) os = 'iOS';
  else if (/Linux/.test(ua))   os = 'Linux';
  return `${browser} · ${os}`;
}

function getGrade(dlMbps) {
  if (dlMbps >= 500) return { g:'S', title:'Blazing Fast', cls:'grade-S', desc:'Elite-tier gigabit speed. Seamless 8K streaming, high-throughput downloads, and optimal latency.' };
  if (dlMbps >= 200) return { g:'A', title:'Excellent',    cls:'grade-A', desc:'Exceptional speeds for multi-user 4K streaming, low-latency gaming, and instant file transfers.' };
  if (dlMbps >= 100) return { g:'A', title:'Very Good',    cls:'grade-A', desc:'High-performance connection. Demanding workloads and simultaneous streams run with ease.' };
  if (dlMbps >=  50) return { g:'B', title:'Good',         cls:'grade-B', desc:'Solid everyday bandwidth. HD streaming, remote conferencing, and web browsing run reliably.' };
  if (dlMbps >=  25) return { g:'C', title:'Average',      cls:'grade-B', desc:'Adequate for standard use. Individual browsing and single HD streams run smoothly.' };
  if (dlMbps >=  10) return { g:'C', title:'Below Average',cls:'grade-C', desc:'Functional but slow. High-bitrate media may buffer; large downloads will experience delay.' };
  if (dlMbps >=   5) return { g:'D', title:'Slow',         cls:'grade-D', desc:'Basic browsing is functional, but heavy data streams will experience lag.' };
  return                      { g:'F', title:'Poor Connection', cls:'grade-D', desc:'Critical network degradation. High packet loss or restricted throughput detected.' };
}

function showToast(msg, dur = 2800) {
  DOM.toast.textContent = msg;
  DOM.toast.classList.add('show');
  setTimeout(() => DOM.toast.classList.remove('show'), dur);
}

/* ── Speed Test Engine ────────────────────────────────────── */

async function fetchNetworkInfo() {
  try {
    const r = await fetch(CFG.IP_API);
    const d = await r.json();
    if (d.status === 'success') {
      ST.networkInfo = d;
      DOM.icIp.textContent   = d.query      || '--';
      DOM.icIsp.textContent  = d.isp        || d.org || '--';
      DOM.icLoc.textContent  = [d.city, d.regionName, d.country].filter(Boolean).join(', ');
      DOM.icAsn.textContent  = d.as         || '--';
    }
  } catch {}
  // Browser APIs
  const nc = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (nc) {
    DOM.icConnType.textContent = nc.type        || 'unknown';
    DOM.icEtype.textContent    = nc.effectiveType ? nc.effectiveType.toUpperCase() : '--';
    DOM.icRtt.textContent      = nc.rtt !== undefined ? `${nc.rtt} ms` : '--';
  } else {
    DOM.icConnType.textContent = 'N/A (API not supported)';
    DOM.icEtype.textContent    = 'N/A';
  }
  DOM.icBrowser.textContent = parseUA();
  DOM.icCpu.textContent = navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} threads` : 'N/A';
  DOM.icRam.textContent = navigator.deviceMemory ? `≥ ${navigator.deviceMemory} GB` : 'N/A';
  DOM.icProto.textContent = location.protocol === 'https:' ? 'HTTPS / TLS (Encrypted)' : 'HTTP (Unencrypted)';

  // Protocol hint via timing
  try {
    const t0 = performance.now();
    await fetch(`${CFG.CF_BASE}/__down?bytes=0`, { cache:'no-store' });
    const ttfb = performance.now() - t0;
    const entries = performance.getEntriesByType('resource');
    const cf = entries.find(e => e.name.includes('cloudflare'));
    if (cf && cf.nextHopProtocol) {
      DOM.dvProto.textContent = cf.nextHopProtocol.toUpperCase();
    } else {
      DOM.dvProto.textContent = ttfb < 60 ? 'h2 (likely)' : 'http/1.1 (likely)';
    }
  } catch {
    DOM.dvProto.textContent = 'HTTPS';
  }

  // NAT type via WebRTC
  detectNAT().then(nat => { DOM.icNat.textContent = nat; });
}

async function detectNAT() {
  return new Promise(resolve => {
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      const types = new Set();
      pc.createDataChannel('');
      pc.createOffer().then(o => pc.setLocalDescription(o));
      pc.onicecandidate = e => {
        if (!e.candidate) {
          pc.close();
          if (types.has('srflx') && types.has('relay')) resolve('Full Cone NAT');
          else if (types.has('srflx'))                   resolve('Symmetric NAT');
          else if (types.has('host'))                    resolve('Open / No NAT');
          else                                           resolve('Restricted NAT');
          return;
        }
        types.add(e.candidate.type);
      };
      setTimeout(() => { try { pc.close(); } catch {} resolve('Detection timeout'); }, 6000);
    } catch { resolve('WebRTC unavailable'); }
  });
}

async function runPingTest(onUpdate) {
  const times = [];
  const failed = 0;
  for (let i = 0; i < CFG.PING_COUNT; i++) {
    const t0 = performance.now();
    try {
      await fetch(`${CFG.CF_BASE}/__down?bytes=0`, { cache:'no-store', signal: AbortSignal.timeout(3000) });
    } catch { ST.failedPings++; continue; }
    const t = performance.now() - t0;
    times.push(t);
    onUpdate(times);
    await sleep(80);
  }
  if (times.length === 0) throw new Error('Ping test failed');
  return { ping: avg(times), jitter: stddev(times), times };
}

async function runDownloadTest(onProgress, onChunk) {
  ST.totalDlBytes = 0;
  ST.dlHistory = [];
  const startTime = performance.now();
  const streams = ST.streams;
  const bytesPerStream = CFG.DL_BYTES_PER_STREAM;

  const runners = Array.from({ length: streams }, () =>
    (async () => {
      const url = `${CFG.CF_BASE}/__down?bytes=${bytesPerStream}&_=${Math.random()}`;
      let res;
      try { res = await fetch(url, { cache:'no-store', signal: AbortSignal.timeout(30000) }); }
      catch { return; }
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ST.totalDlBytes += value.byteLength;
        const elapsed  = (performance.now() - startTime) / 1000;
        const mbps     = (ST.totalDlBytes * 8) / (elapsed * 1_000_000);
        onChunk(mbps);
        ST.dlHistory.push({ t: elapsed, mbps });
      }
    })()
  );

  // Time-cap the test
  await Promise.race([
    Promise.all(runners),
    sleep(ST.duration * 1000 + 2000)
  ]);

  const elapsed = (performance.now() - startTime) / 1000;
  return (ST.totalDlBytes * 8) / (elapsed * 1_000_000);
}

function generateRandomBuffer(bytes) {
  const buf = new ArrayBuffer(bytes);
  const view = new Uint32Array(buf);
  for (let i = 0; i < view.length; i += 256) {
    view[i] = Math.random() * 0xFFFFFFFF >>> 0;
  }
  return new Blob([buf]);
}

async function runUploadTest(onChunk) {
  ST.totalUlBytes = 0;
  ST.ulHistory = [];
  const startTime = performance.now();
  const streams = Math.max(1, Math.floor(ST.streams / 2));
  const data = generateRandomBuffer(CFG.UL_BYTES_PER_STREAM);

  const runners = Array.from({ length: streams }, () =>
    new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      let prev = 0;
      xhr.upload.addEventListener('progress', e => {
        const delta = e.loaded - prev; prev = e.loaded;
        ST.totalUlBytes += delta;
        const elapsed = (performance.now() - startTime) / 1000;
        const mbps = (ST.totalUlBytes * 8) / (elapsed * 1_000_000);
        onChunk(mbps);
        ST.ulHistory.push({ t: elapsed, mbps });
      });
      xhr.addEventListener('load',  resolve);
      xhr.addEventListener('error', resolve);
      xhr.addEventListener('abort', resolve);
      xhr.open('POST', `${CFG.CF_BASE}/__up`);
      xhr.send(data);
      setTimeout(() => xhr.abort(), (ST.duration + 3) * 1000);
    })
  );

  await Promise.race([Promise.all(runners), sleep(ST.duration * 1000 + 3000)]);
  const elapsed = (performance.now() - startTime) / 1000;
  return (ST.totalUlBytes * 8) / (elapsed * 1_000_000);
}

/* ── Main Test Orchestrator ───────────────────────────────── */
async function startTest() {
  if (ST.phase !== 'idle' && ST.phase !== 'done') return;

  // Reset state
  ST.phase = 'ping';
  ST.ping = ST.jitter = ST.download = ST.upload = null;
  ST.pingTimes = []; ST.dlHistory = []; ST.ulHistory = [];
  ST.totalDlBytes = 0; ST.totalUlBytes = 0;
  ST.failedPings = 0;
  ST.maxGaugeSpeed = 100;
  ST.gaugeAnimVal = 0; ST.gaugeAnimTarget = 0;
  ST.testStart = performance.now();

  // UI reset
  resetUI();
  setPhaseActive('ping');
  DOM.startBtn.classList.add('running');
  DOM.startBtnText.textContent = '⏳ TESTING…';
  DOM.liveSection.classList.add('show');
  DOM.liveSection.scrollIntoView({ behavior:'smooth', block:'nearest' });

  // ── PING ──
  DOM.gaugePhase.textContent = 'MEASURING PING…';
  setGaugeTarget(0);
  try {
    const { ping, jitter, times } = await runPingTest(times => {
      const cur = times[times.length - 1];
      DOM.valPing.textContent   = fmtNum(cur, 0) + ' ms';
      DOM.valJitter.textContent = times.length > 1 ? fmtNum(stddev(times), 1) + ' ms' : '--';
      DOM.valPing.classList.add('live');
      DOM.chip_ping?.classList.add('active');
    });
    ST.ping   = ping;
    ST.jitter = jitter;
    ST.pingTimes = times;
    DOM.valPing.textContent   = fmtNum(ping, 1) + ' ms';
    DOM.valJitter.textContent = fmtNum(jitter, 1) + ' ms';
    DOM.valPing.classList.remove('live'); DOM.valPing.classList.add('set');
    DOM.valJitter.classList.remove('live'); DOM.valJitter.classList.add('set');
    DOM.chipPing.classList.remove('active'); DOM.chipPing.classList.add('done');
    DOM.chipJitter.classList.remove('active'); DOM.chipJitter.classList.add('done');
  } catch { showToast('Ping test failed. Please check connection.'); }

  setPhaseActive('download');
  setPhaseStatus('ping', 'done');

  // ── DOWNLOAD ──
  DOM.gaugePhase.textContent = 'MEASURING DOWNLOAD…';
  DOM.chipDl.classList.add('active');
  let peakDl = 0;
  try {
    const dlFinal = await runDownloadTest(
      () => {},
      mbps => {
        if (mbps > peakDl) peakDl = mbps;
        if (mbps > ST.maxGaugeSpeed * 0.85) ST.maxGaugeSpeed = mbps * 1.5;
        setGaugeTarget(mbps);
        updateGaugeSpeed(mbps);
        DOM.valDownload.textContent = toDisplayUnit(mbps) + ' ' + ST.unit;
        DOM.valDownload.classList.add('live');
        drawGraph();
      }
    );
    ST.download = dlFinal;
    DOM.valDownload.textContent = toDisplayUnit(dlFinal) + ' ' + ST.unit;
    DOM.valDownload.classList.remove('live'); DOM.valDownload.classList.add('set');
    DOM.chipDl.classList.remove('active'); DOM.chipDl.classList.add('done');
  } catch (e) { console.error(e); showToast('Download test failed.'); }

  setPhaseActive('upload');
  setPhaseStatus('download', 'done');
  setGaugeTarget(0);

  // ── UPLOAD ──
  DOM.gaugePhase.textContent = 'MEASURING UPLOAD…';
  DOM.chipUl.classList.add('active');
  let peakUl = 0;
  try {
    const ulFinal = await runUploadTest(mbps => {
      if (mbps > peakUl) peakUl = mbps;
      setGaugeTarget(mbps);
      updateGaugeSpeed(mbps);
      DOM.valUpload.textContent = toDisplayUnit(mbps) + ' ' + ST.unit;
      DOM.valUpload.classList.add('live');
      drawGraph();
    });
    ST.upload = ulFinal;
    DOM.valUpload.textContent = toDisplayUnit(ulFinal) + ' ' + ST.unit;
    DOM.valUpload.classList.remove('live'); DOM.valUpload.classList.add('set');
    DOM.chipUl.classList.remove('active'); DOM.chipUl.classList.add('done');
  } catch { showToast('Upload test failed.'); }

  // ── DONE ──
  ST.testEnd = performance.now();
  ST.phase = 'done';
  setPhaseStatus('upload', 'done');
  setPhaseStatus('done', 'done');
  DOM.gaugePhase.textContent = 'COMPLETE';
  DOM.startBtn.classList.remove('running');
  DOM.startBtnText.textContent = 'START TEST';
  setGaugeTarget(ST.download || 0);
  updateGaugeSpeed(ST.download || 0);

  showResults();
  saveHistory();
  renderHistory();
}

/* ── UI Rendering ─────────────────────────────────────────── */
function resetUI() {
  ['chip-ping','chip-jitter','chip-download','chip-upload'].forEach(id => {
    const el = $(id); if (el) { el.className = 'stat-chip'; }
  });
  ['val-ping','val-jitter','val-download','val-upload'].forEach(id => {
    const el = $(id); if (el) { el.textContent = '--'; el.className = 'chip-value'; }
  });
  ['phase-idle','phase-ping-item','phase-dl-item','phase-ul-item','phase-done-item'].forEach(id => {
    const el = $(id); if (el) el.className = 'phase-item';
  });
  DOM.resultsSection.classList.remove('show');
  DOM.gaugeSpeed.textContent = '--';
  DOM.chipPing = $('chip-ping');
  DOM.chipJitter = $('chip-jitter');
  DOM.chipDl = $('chip-download');
  DOM.chipUl = $('chip-upload');
}

function setPhaseActive(phase) {
  const map = { ping:'phase-ping-item', download:'phase-dl-item', upload:'phase-ul-item', done:'phase-done-item' };
  if (map[phase]) $( map[phase]).classList.add('active');
  $('phase-idle').classList.remove('active');
}

function setPhaseStatus(phase, status) {
  const map = { ping:'phase-ping-item', download:'phase-dl-item', upload:'phase-ul-item', done:'phase-done-item' };
  if (!map[phase]) return;
  const el = $(map[phase]);
  el.classList.remove('active');
  if (status === 'done') el.classList.add('done');
}

function updateGaugeSpeed(mbps) {
  DOM.gaugeSpeed.textContent = mbps > 0 ? toDisplayUnit(mbps) : '--';
  DOM.unitToggle.textContent = ST.unit;
}

function setGaugeTarget(mbps) {
  ST.gaugeAnimTarget = mbps;
  if (!ST.gaugeAnimRaf) animateGauge();
}

function animateGauge() {
  const diff = ST.gaugeAnimTarget - ST.gaugeAnimVal;
  if (Math.abs(diff) < 0.05) {
    ST.gaugeAnimVal = ST.gaugeAnimTarget;
    ST.gaugeAnimRaf = null;
    drawGauge(ST.gaugeAnimVal);
    return;
  }
  ST.gaugeAnimVal += diff * 0.12;
  drawGauge(ST.gaugeAnimVal);
  ST.gaugeAnimRaf = requestAnimationFrame(animateGauge);
}

function showResults() {
  const dl = ST.download || 0;
  const ul = ST.upload   || 0;
  const pi = ST.ping     || 0;
  const ji = ST.jitter   || 0;

  // Grade
  const grade = getGrade(dl);
  DOM.gradeLetter.textContent = grade.g;
  DOM.gradeLetter.className   = `grade-letter ${grade.cls}`;
  DOM.gradeTitle.textContent  = grade.title;
  DOM.gradeDesc.textContent   = grade.desc;

  // Result cards
  DOM.resDl.textContent     = toDisplayUnit(dl);
  DOM.resUl.textContent     = toDisplayUnit(ul);
  DOM.resPing.textContent   = fmtNum(pi, 1);
  DOM.resJitter.textContent = fmtNum(ji, 2);
  DOM.resDlUnit.textContent = ST.unit;
  DOM.resUlUnit.textContent = ST.unit;

  // Progress bars (relative)
  const maxSpeed = Math.max(dl, ul, 1);
  setTimeout(() => {
    DOM.rcBarDl.style.width     = `${clamp((dl / maxSpeed) * 100, 2, 100)}%`;
    DOM.rcBarUl.style.width     = `${clamp((ul / maxSpeed) * 100, 2, 100)}%`;
    DOM.rcBarPing.style.width   = `${clamp(100 - (pi / 300) * 100, 2, 100)}%`;
    DOM.rcBarJitter.style.width = `${clamp(100 - (ji / 100) * 100, 2, 100)}%`;
  }, 400);

  // Detail table
  const lossEstimate = ST.failedPings / CFG.PING_COUNT;
  DOM.dvLoss.textContent     = `${(lossEstimate * 100).toFixed(0)}% (estimated)`;
  DOM.dvLoss.className       = lossEstimate > 0.05 ? 'dv danger' : 'dv success';
  DOM.dvDlData.textContent   = fmtBytes(ST.totalDlBytes);
  DOM.dvUlData.textContent   = fmtBytes(ST.totalUlBytes);
  DOM.dvDuration.textContent = `${((ST.testEnd - ST.testStart) / 1000).toFixed(1)} s`;
  DOM.dvStreams.textContent   = `${ST.streams} parallel streams`;
  DOM.dvTime.textContent      = new Date().toLocaleString();

  // Bar chart
  const chartMax = Math.max(dl, ul, 0.1);
  const pingMax  = Math.max(pi, ji, 1);
  setTimeout(() => {
    DOM.barDl.style.height    = `${clamp((dl / chartMax) * 100, 2, 100)}%`;
    DOM.barDl.dataset.label   = toDisplayUnit(dl) + ' ' + ST.unit;
    DOM.barUl.style.height    = `${clamp((ul / chartMax) * 100, 2, 100)}%`;
    DOM.barUl.dataset.label   = toDisplayUnit(ul) + ' ' + ST.unit;
    DOM.barPing.style.height  = `${clamp(100 - (pi / 300) * 100, 2, 100)}%`;
    DOM.barPing.dataset.label = fmtNum(pi, 0) + ' ms';
    DOM.barJitter.style.height = `${clamp(100 - (ji / 100) * 100, 2, 100)}%`;
    DOM.barJitter.dataset.label = fmtNum(ji, 1) + ' ms';
  }, 600);

  DOM.resultsSection.classList.add('show');
  setTimeout(() => {
    DOM.resultsSection.scrollIntoView({ behavior:'smooth', block:'start' });
  }, 200);
}

/* ── History ──────────────────────────────────────────────── */
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(CFG.HISTORY_KEY) || '[]'); }
  catch { return []; }
}

function saveHistory() {
  const hist = loadHistory();
  const entry = {
    ts:       new Date().toISOString(),
    grade:    getGrade(ST.download || 0).g,
    download: ST.download,
    upload:   ST.upload,
    ping:     ST.ping,
    jitter:   ST.jitter,
    isp:      ST.networkInfo?.isp || '--',
    location: [ST.networkInfo?.city, ST.networkInfo?.country].filter(Boolean).join(', ') || '--',
    unit:     ST.unit,
  };
  hist.unshift(entry);
  hist.splice(CFG.MAX_HISTORY);
  localStorage.setItem(CFG.HISTORY_KEY, JSON.stringify(hist));
}

function renderHistory() {
  const hist = loadHistory();
  if (!hist.length) {
    DOM.histTbody.innerHTML = '<tr class="empty"><td colspan="8">No tests recorded yet. Run a speed test above to log your metrics.</td></tr>';
    return;
  }
  DOM.histTbody.innerHTML = hist.map(e => {
    const dt  = new Date(e.ts);
    const fdt = dt.toLocaleDateString() + ' ' + dt.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
    const u   = e.unit || 'Mbps';
    const toU = mbps => {
      if (u === 'MB/s') return (mbps / 8).toFixed(2) + ' MB/s';
      if (u === 'Kbps') return (mbps * 1000).toFixed(0) + ' Kbps';
      return (mbps || 0).toFixed(1) + ' Mbps';
    };
    return `<tr>
      <td>${fdt}</td>
      <td><span class="grade-pill gp-${e.grade}">${e.grade}</span></td>
      <td>${toU(e.download)}</td>
      <td>${toU(e.upload)}</td>
      <td>${e.ping ? e.ping.toFixed(1) + ' ms' : '--'}</td>
      <td>${e.jitter ? e.jitter.toFixed(2) + ' ms' : '--'}</td>
      <td>${e.isp}</td>
      <td>${e.location}</td>
    </tr>`;
  }).join('');
}

function exportCSV() {
  const hist = loadHistory();
  if (!hist.length) { showToast('No history to export'); return; }
  const header = 'Date,Grade,Download,Upload,Ping (ms),Jitter (ms),ISP,Location\n';
  const rows = hist.map(e => {
    const dt = new Date(e.ts).toLocaleString();
    const u  = e.unit || 'Mbps';
    const toU = mbps => {
      if (u === 'MB/s') return (mbps / 8).toFixed(2);
      if (u === 'Kbps') return (mbps * 1000).toFixed(0);
      return (mbps || 0).toFixed(1);
    };
    return [dt, e.grade, toU(e.download), toU(e.upload),
            (e.ping || 0).toFixed(1), (e.jitter || 0).toFixed(2),
            `"${e.isp}"`, `"${e.location}"`].join(',');
  }).join('\n');
  const blob = new Blob([header + rows], { type:'text/csv' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `zuup-speed-${Date.now()}.csv`,
  });
  a.click();
  showToast('CSV export downloaded.');
}

/* ── Canvas: Background Circuit Board ──────────────────────── */
(function initBg() {
  const canvas = DOM.bgCanvas;
  const ctx    = canvas.getContext('2d');
  const PINK   = '#FF3D7F';
  let W, H, nodes = [], packets = [];
  const NODE_SPACING = 80;

  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
    buildNodes();
  }

  function buildNodes() {
    nodes = [];
    const cols = Math.ceil(W / NODE_SPACING) + 1;
    const rows = Math.ceil(H / NODE_SPACING) + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (Math.random() > 0.55) continue;
        nodes.push({
          x: c * NODE_SPACING + (Math.random() - 0.5) * 20,
          y: r * NODE_SPACING + (Math.random() - 0.5) * 20,
          glow: Math.random(),
          glowDir: Math.random() > 0.5 ? 1 : -1,
          active: Math.random() > 0.7,
        });
      }
    }
    packets = [];
    // spawn some packets
    for (let i = 0; i < 12; i++) spawnPacket();
  }

  function spawnPacket() {
    if (nodes.length < 2) return;
    const from = nodes[Math.floor(Math.random() * nodes.length)];
    const to   = nodes[Math.floor(Math.random() * nodes.length)];
    if (from === to) return;
    packets.push({ from, to, t: 0, speed: 0.004 + Math.random() * 0.008 });
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);

    // Draw grid lines (traces)
    ctx.lineWidth = 0.6;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > NODE_SPACING * 1.6) continue;
        const alpha = (1 - dist / (NODE_SPACING * 1.6)) * 0.18;
        ctx.strokeStyle = `rgba(255,61,127,${alpha})`;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }

    // Draw nodes
    nodes.forEach(n => {
      n.glow += 0.008 * n.glowDir;
      if (n.glow > 1 || n.glow < 0) n.glowDir *= -1;
      const alpha = n.active ? 0.3 + n.glow * 0.5 : 0.08;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.active ? 2.5 : 1.5, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,61,127,${alpha})`;
      ctx.fill();
    });

    // Animate packets
    packets.forEach((p, idx) => {
      p.t += p.speed;
      if (p.t >= 1) { packets.splice(idx, 1); spawnPacket(); return; }
      const x = p.from.x + (p.to.x - p.from.x) * p.t;
      const y = p.from.y + (p.to.y - p.from.y) * p.t;
      ctx.save();
      ctx.shadowBlur = 8; ctx.shadowColor = PINK;
      ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = PINK; ctx.fill();
      ctx.restore();
    });

    requestAnimationFrame(draw);
  }

  window.addEventListener('resize', resize);
  resize();
  draw();
})();

/* ── Canvas: Gauge ────────────────────────────────────────── */
const gaugeCtx  = DOM.gaugeCanvas.getContext('2d');
const DPR = Math.min(window.devicePixelRatio || 1, 2);

function resizeGauge() {
  if (!DOM.gaugeWrap || !DOM.gaugeCanvas) return;
  const rect = DOM.gaugeWrap.getBoundingClientRect();
  const size = Math.max(200, Math.min(380, Math.round(rect.width || 360)));
  DOM.gaugeCanvas.width  = size * DPR;
  DOM.gaugeCanvas.height = size * DPR;
  drawGauge(ST.gaugeAnimVal || 0);
}

function drawGauge(speedMbps) {
  const canvas = DOM.gaugeCanvas;
  const ctx    = gaugeCtx;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2, cy = H / 2;
  const R  = Math.min(W, H) * 0.40;

  const toRad     = deg => (deg * Math.PI) / 180;
  const START_DEG = 135, TOTAL_DEG = 270;
  const startRad  = toRad(START_DEG);
  const endRad    = toRad(START_DEG + TOTAL_DEG);

  // Outer decorative rings
  [R + 30 * DPR, R + 44 * DPR].forEach((r, i) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = i === 0 ? 'rgba(255,61,127,0.06)' : 'rgba(255,255,255,0.02)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  });

  // Track arc (background)
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, startRad, endRad);
  ctx.strokeStyle = 'rgba(255,61,127,0.10)';
  ctx.lineWidth   = 14 * DPR;
  ctx.lineCap     = 'round';
  ctx.stroke();
  ctx.restore();

  // Speed arc
  const maxSpeed = ST.maxGaugeSpeed || 100;
  const fraction = clamp(speedMbps / maxSpeed, 0, 1);
  const speedRad = startRad + toRad(TOTAL_DEG * fraction);

  if (fraction > 0.002) {
    // Gradient: green → yellow → orange → pink
    const x1 = cx + Math.cos(startRad) * R, y1 = cy + Math.sin(startRad) * R;
    const x2 = cx + Math.cos(speedRad) * R, y2 = cy + Math.sin(speedRad) * R;
    const arcGrad = ctx.createLinearGradient(x1, y1, x2, y2);
    arcGrad.addColorStop(0,   '#00E87A');
    arcGrad.addColorStop(0.35,'#FFB800');
    arcGrad.addColorStop(0.65,'#FF6B35');
    arcGrad.addColorStop(1,   '#FF3D7F');

    ctx.save();
    ctx.shadowBlur  = 22 * DPR;
    ctx.shadowColor = '#FF3D7F';
    ctx.beginPath();
    ctx.arc(cx, cy, R, startRad, speedRad);
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth   = 14 * DPR;
    ctx.lineCap     = 'round';
    ctx.stroke();
    ctx.restore();

    // Tip glow dot
    const tx = cx + Math.cos(speedRad) * R;
    const ty = cy + Math.sin(speedRad) * R;
    ctx.save();
    ctx.shadowBlur  = 28 * DPR;
    ctx.shadowColor = '#FF3D7F';
    ctx.beginPath();
    ctx.arc(tx, ty, 7 * DPR, 0, Math.PI * 2);
    ctx.fillStyle = '#FF3D7F';
    ctx.fill();
    ctx.restore();
  }

  // Tick marks + labels
  const NUM_MAJOR = 10, NUM_MINOR = 5;
  const TOTAL_TICKS = NUM_MAJOR * NUM_MINOR;
  for (let i = 0; i <= TOTAL_TICKS; i++) {
    const angle   = toRad(START_DEG + (TOTAL_DEG * i / TOTAL_TICKS));
    const isMaj   = i % NUM_MINOR === 0;
    const isMed   = i % Math.ceil(NUM_MINOR / 2) === 0;
    const outerR  = R - 22 * DPR;
    const innerR  = outerR - (isMaj ? 14 : isMed ? 9 : 5) * DPR;
    const cos     = Math.cos(angle), sin = Math.sin(angle);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
    ctx.lineTo(cx + cos * outerR, cy + sin * outerR);
    ctx.strokeStyle = isMaj
      ? 'rgba(255,255,255,0.55)'
      : isMed ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.09)';
    ctx.lineWidth = (isMaj ? 2 : 1) * DPR;
    ctx.stroke();
    ctx.restore();

    // Speed labels on major ticks
    if (isMaj) {
      const labelR = R - 44 * DPR;
      const lx = cx + Math.cos(angle) * labelR;
      const ly = cy + Math.sin(angle) * labelR;
      const val = Math.round(maxSpeed * (i / TOTAL_TICKS));
      ctx.save();
      ctx.font        = `${11 * DPR}px Inter, sans-serif`;
      ctx.fillStyle   = 'rgba(255,255,255,0.38)';
      ctx.textAlign   = 'center';
      ctx.textBaseline= 'middle';
      ctx.fillText(val > 1000 ? (val / 1000).toFixed(0) + 'k' : val, lx, ly);
      ctx.restore();
    }
  }

  // Centre ring decoration
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.22, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,61,127,0.12)';
  ctx.lineWidth   = 1.5 * DPR;
  ctx.stroke();
  ctx.restore();

  // Phase indicator dot
  if (ST.phase !== 'idle' && ST.phase !== 'done') {
    const now = Date.now();
    const blink = 0.5 + 0.5 * Math.sin(now / 300);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy + R * 0.58, 5 * DPR, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,61,127,${blink})`;
    ctx.shadowBlur  = 10 * DPR; ctx.shadowColor = '#FF3D7F';
    ctx.fill();
    ctx.restore();
    requestAnimationFrame(() => drawGauge(ST.gaugeAnimVal));
  }
}

// Init gauge
window.addEventListener('resize', resizeGauge, { passive: true });
resizeGauge();

/* ── Canvas: Live Speed Graph ─────────────────────────────── */
function drawGraph() {
  const canvas = DOM.graphCanvas;
  if (!canvas) return;
  const W = canvas.clientWidth || 800;
  const H = canvas.clientHeight || 180;
  if (canvas.width !== W * DPR) { canvas.width = W * DPR; canvas.height = H * DPR; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save(); ctx.scale(DPR, DPR);

  const pad = { t:24, r:16, b:32, l:48 };
  const iW  = W - pad.l - pad.r;
  const iH  = H - pad.t - pad.b;

  // Find max
  const allPts = [...ST.dlHistory, ...ST.ulHistory];
  const maxMbps = allPts.length ? Math.max(...allPts.map(p => p.mbps), 1) : 100;

  // Grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth   = 1;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (iH / 4) * i;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + iW, y); ctx.stroke();
    const label = ((maxMbps * (1 - i / 4))).toFixed(0);
    ctx.fillStyle   = 'rgba(255,255,255,0.25)';
    ctx.font        = '11px Inter, sans-serif';
    ctx.textAlign   = 'right';
    ctx.textBaseline= 'middle';
    ctx.fillText(label, pad.l - 6, y);
  }

  // Draw line function
  function drawLine(data, color, shadowColor) {
    if (!data.length) return;
    const totalT = data[data.length - 1].t || 1;
    const pts = data.map(p => ({
      x: pad.l + (p.t / totalT) * iW,
      y: pad.t + (1 - clamp(p.mbps / maxMbps, 0, 1)) * iH,
    }));

    // Fill
    const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + iH);
    grad.addColorStop(0, shadowColor.replace(')', ',0.3)').replace('rgb', 'rgba'));
    grad.addColorStop(1, shadowColor.replace(')', ',0)').replace('rgb', 'rgba'));
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i-1].x + pts[i].x) / 2;
      ctx.bezierCurveTo(mx, pts[i-1].y, mx, pts[i].y, pts[i].x, pts[i].y);
    }
    ctx.lineTo(pts[pts.length-1].x, pad.t + iH);
    ctx.lineTo(pts[0].x, pad.t + iH);
    ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();

    // Line
    ctx.save();
    ctx.shadowBlur  = 8; ctx.shadowColor = color;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i-1].x + pts[i].x) / 2;
      ctx.bezierCurveTo(mx, pts[i-1].y, mx, pts[i].y, pts[i].x, pts[i].y);
    }
    ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.restore();
  }

  drawLine(ST.dlHistory, '#FF3D7F', 'rgb(255,61,127)');
  drawLine(ST.ulHistory, '#7C5CFF', 'rgb(124,92,255)');

  ctx.restore();
}

/* ── Settings ─────────────────────────────────────────────── */
function initSettings() {
  DOM.settingsFab.addEventListener('click', () => {
    DOM.settingsDrawer.classList.toggle('open');
    DOM.settingsDrawer.setAttribute('aria-hidden',
      DOM.settingsDrawer.classList.contains('open') ? 'false' : 'true');
  });
  DOM.settingsClose.addEventListener('click', () => {
    DOM.settingsDrawer.classList.remove('open');
    DOM.settingsDrawer.setAttribute('aria-hidden', 'true');
  });
  document.addEventListener('click', e => {
    if (!DOM.settingsDrawer.contains(e.target) && !DOM.settingsFab.contains(e.target)) {
      DOM.settingsDrawer.classList.remove('open');
    }
  });

  // Streams
  $$('#opt-streams .s-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#opt-streams .s-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      ST.streams = +btn.dataset.val;
    });
  });

  // Duration
  $$('#opt-duration .s-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#opt-duration .s-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      ST.duration = +btn.dataset.val;
    });
  });

  // Unit
  $$('#opt-unit .s-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#opt-unit .s-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      ST.unit = btn.dataset.val;
      DOM.unitToggle.textContent = ST.unit;
      // Refresh displayed values
      if (ST.download) {
        DOM.valDownload.textContent = toDisplayUnit(ST.download) + ' ' + ST.unit;
        DOM.valUpload.textContent   = toDisplayUnit(ST.upload || 0) + ' ' + ST.unit;
      }
    });
  });
}

/* ── Share ────────────────────────────────────────────────── */
function copyResults() {
  const dl = toDisplayUnit(ST.download || 0);
  const ul = toDisplayUnit(ST.upload   || 0);
  const pi = fmtNum(ST.ping,   1);
  const ji = fmtNum(ST.jitter, 2);
  const gr = getGrade(ST.download || 0);
  const text = [
    `Zuup Speed Test Results | speed.zuup.dev`,
    `----------------------------------------`,
    `Grade:     ${gr.g} (${gr.title})`,
    `Download:  ${dl} ${ST.unit}`,
    `Upload:    ${ul} ${ST.unit}`,
    `Ping:      ${pi} ms`,
    `Jitter:    ${ji} ms`,
    `ISP:       ${ST.networkInfo?.isp || 'Unknown'}`,
    `Location:  ${[ST.networkInfo?.city, ST.networkInfo?.country].filter(Boolean).join(', ') || 'Unknown'}`,
    `Timestamp: ${new Date().toLocaleString()}`,
    `----------------------------------------`,
    `speed.zuup.dev`,
  ].join('\n');
  navigator.clipboard.writeText(text).then(() => showToast('Results copied to clipboard.')).catch(() => showToast('Copy failed.'));
}

function shareTweet() {
  const dl = toDisplayUnit(ST.download || 0);
  const ul = toDisplayUnit(ST.upload   || 0);
  const pi = fmtNum(ST.ping, 0);
  const gr = getGrade(ST.download || 0);
  const text = `Tested my internet speed on speed.zuup.dev:\n\nGrade: ${gr.g} (${gr.title})\nDownload: ${dl} ${ST.unit} | Upload: ${ul} ${ST.unit} | Ping: ${pi} ms\n\nspeed.zuup.dev`;
  window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`, '_blank');
}

/* ── Event Listeners ──────────────────────────────────────── */
DOM.startBtn.addEventListener('click', startTest);
DOM.retestBtn.addEventListener('click', () => {
  DOM.resultsSection.classList.remove('show');
  window.scrollTo({ top: 0, behavior:'smooth' });
  setTimeout(startTest, 600);
});
DOM.unitToggle.addEventListener('click', () => {
  const units = ['Mbps', 'MB/s', 'Kbps'];
  const idx = units.indexOf(ST.unit);
  ST.unit = units[(idx + 1) % units.length];
  DOM.unitToggle.textContent = ST.unit;
  $$('#opt-unit .s-opt').forEach(b => {
    b.classList.toggle('active', b.dataset.val === ST.unit);
  });
  if (ST.download) {
    DOM.gaugeSpeed.textContent  = toDisplayUnit(ST.gaugeAnimVal);
    DOM.valDownload.textContent = toDisplayUnit(ST.download) + ' ' + ST.unit;
    DOM.valUpload.textContent   = toDisplayUnit(ST.upload || 0) + ' ' + ST.unit;
    DOM.resDl.textContent = toDisplayUnit(ST.download);
    DOM.resUl.textContent = toDisplayUnit(ST.upload || 0);
    DOM.resDlUnit.textContent = DOM.resUlUnit.textContent = ST.unit;
  }
});
DOM.shareCopyBtn.addEventListener('click',  copyResults);
DOM.shareTweetBtn.addEventListener('click', shareTweet);
DOM.clearHistBtn.addEventListener('click', () => {
  localStorage.removeItem(CFG.HISTORY_KEY);
  renderHistory();
  showToast('History cleared.');
});
DOM.exportCsvBtn.addEventListener('click', exportCSV);

// Floating Navbar Actions
if (DOM.navStartBtn) {
  DOM.navStartBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (ST.phase === 'idle' || ST.phase === 'done') {
      setTimeout(startTest, 300);
    }
  });
}
if (DOM.navSettingsBtn) {
  DOM.navSettingsBtn.addEventListener('click', () => {
    DOM.settingsDrawer.classList.toggle('open');
  });
}
if (DOM.navTelemetry) {
  DOM.navTelemetry.addEventListener('click', (e) => {
    e.preventDefault();
    DOM.liveSection.classList.add('show');
    const target = $('live-section');
    if (target) target.scrollIntoView({ behavior: 'smooth' });
  });
}
if (DOM.navHamburger && DOM.navMenu) {
  DOM.navHamburger.addEventListener('click', () => {
    DOM.navMenu.classList.toggle('open');
  });
  $$('.nav-link').forEach(link => {
    link.addEventListener('click', () => {
      DOM.navMenu.classList.remove('open');
    });
  });
}

// Scroll spy for active navbar link
window.addEventListener('scroll', () => {
  const scrollPos = window.scrollY + 140;
  const sections = [
    { id: 'hero', idx: 0 },
    { id: 'live-section', idx: 1 },
    { id: 'diagnostics', idx: 2 },
    { id: 'history', idx: 3 },
  ];
  const links = $$('.nav-link');
  for (let i = sections.length - 1; i >= 0; i--) {
    const el = $(sections[i].id);
    if (el && el.offsetTop <= scrollPos) {
      links.forEach(l => l.classList.remove('active'));
      if (links[sections[i].idx]) links[sections[i].idx].classList.add('active');
      break;
    }
  }
}, { passive: true });

/* ── Graph canvas resize ──────────────────────────────────── */
const graphResizer = new ResizeObserver(() => {
  const canvas = DOM.graphCanvas;
  if (!canvas) return;
  canvas.width  = canvas.clientWidth  * DPR;
  canvas.height = canvas.clientHeight * DPR;
  drawGraph();
});
if (DOM.graphCanvas) graphResizer.observe(DOM.graphCanvas);

/* ── Init ─────────────────────────────────────────────────── */
initSettings();
renderHistory();
fetchNetworkInfo();
drawGauge(0);

// Subtle gauge idle animation (tick marks glow)
(function idleAnim() {
  if (ST.phase === 'idle' || ST.phase === 'done') {
    drawGauge(0);
    requestAnimationFrame(idleAnim);
  }
})();
