const CF = "https://speed.cloudflare.com";
const CIRC = 2 * Math.PI * 90;
const MAX_GAUGE = 500;

const goBtn = document.getElementById("goBtn");
const statusEl = document.getElementById("status");
const gaugeArc = document.getElementById("gaugeArc");
const gaugeNumber = document.getElementById("gaugeNumber");
const gaugeUnit = document.getElementById("gaugeUnit");
const pingVal = document.getElementById("pingVal");
const downVal = document.getElementById("downVal");
const upVal = document.getElementById("upVal");
const serverMeta = document.getElementById("serverMeta");
const ipMeta = document.getElementById("ipMeta");
const cookieBanner = document.getElementById("cookieBanner");
const navToggle = document.querySelector(".nav-toggle");
const navLinks = document.getElementById("speed-navigation");
const modeButtons = document.querySelectorAll("[data-test-mode]");
const heroGoBtn = document.getElementById("heroGoBtn");
const methodGoBtn = document.getElementById("methodGoBtn");
const modeHint = document.getElementById("modeHint");
const resultsPanel = document.getElementById("resultsPanel");
const resultSubline = document.getElementById("resultSubline");
const gradeValue = document.getElementById("gradeValue");
const gradeScore = document.getElementById("gradeScore");
const gradeCopy = document.getElementById("gradeCopy");
const resultPing = document.getElementById("resultPing");
const resultJitter = document.getElementById("resultJitter");
const resultContext = document.getElementById("resultContext");
const historyBody = document.getElementById("historyBody");
const copyBtn = document.getElementById("copyBtn");
const shareBtn = document.getElementById("shareBtn");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const HISTORY_KEY = "zuup-speed-history-v1";

const modals = {
  privacy: document.getElementById("privacyModal"),
  terms: document.getElementById("termsModal"),
  cookies: document.getElementById("cookiesModal"),
};

let running = false;
let testMode = "quick";
let latestResult = null;

const TEST_MODES = {
  quick: {
    label: "Quick",
    hint: "A fast read, under 20 seconds.",
    samples: 4,
    downloadBytes: 10 * 1024 * 1024,
    uploadBytes: 1 * 1024 * 1024,
    downloadStreams: 3,
    uploadStreams: 2,
    durationMs: 3500,
  },
  deep: {
    label: "Deep",
    hint: "More samples for a steadier result.",
    samples: 8,
    downloadBytes: 25 * 1024 * 1024,
    uploadBytes: 2 * 1024 * 1024,
    downloadStreams: 4,
    uploadStreams: 3,
    durationMs: 8000,
  },
};

navToggle?.addEventListener("click", () => {
  const open = navLinks?.classList.toggle("open") ?? false;
  navToggle.setAttribute("aria-expanded", String(open));
});

navLinks?.querySelectorAll("a").forEach((link) => {
  link.addEventListener("click", () => {
    navLinks.classList.remove("open");
    navToggle?.setAttribute("aria-expanded", "false");
  });
});

modeButtons.forEach((button) => {
  button.addEventListener("click", () => {
    if (running) return;
    testMode = button.dataset.testMode === "deep" ? "deep" : "quick";
    modeButtons.forEach((item) => {
      const active = item.dataset.testMode === testMode;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    modeHint.textContent = TEST_MODES[testMode].hint;
  });
});

function setGauge(mbps) {
  const pct = Math.min(Math.max(mbps / MAX_GAUGE, 0), 1);
  gaugeArc.style.strokeDasharray = String(CIRC);
  gaugeArc.style.strokeDashoffset = String(CIRC * (1 - pct * 0.75));
  gaugeNumber.textContent = mbps < 10 ? mbps.toFixed(2) : mbps.toFixed(1);
}

function setStatus(text) {
  statusEl.textContent = text;
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function loadTrace() {
  try {
    const res = await fetch(`${CF}/cdn-cgi/trace`, { cache: "no-store" });
    const text = await res.text();
    const map = Object.fromEntries(
      text
        .trim()
        .split("\n")
        .map((line) => line.split("="))
        .filter((p) => p.length === 2)
    );
    const loc = [map.colo, map.loc].filter(Boolean).join(" · ");
    serverMeta.textContent = loc ? `Server: Cloudflare ${loc}` : "Server: Cloudflare";
    if (map.ip) ipMeta.textContent = `IP: ${map.ip}`;
  } catch {
    serverMeta.textContent = "Server: Cloudflare";
  }
}

async function measurePing(sampleCount = 8, updateDisplay = true) {
  const samples = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const t0 = performance.now();
    const res = await fetch(`${CF}/__down?bytes=0&r=${Math.random()}`, {
      cache: "no-store",
    });
    await res.arrayBuffer();
    samples.push(performance.now() - t0);
    if (updateDisplay) {
      pingVal.textContent = median(samples).toFixed(0);
      setGauge(0);
      gaugeUnit.textContent = "ms";
      gaugeNumber.textContent = median(samples).toFixed(0);
    }
  }
  const ping = median(samples);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const jitter = Math.sqrt(
    samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length
  );
  if (updateDisplay) pingVal.textContent = ping.toFixed(0);
  return { ping, jitter };
}

async function throughput({ kind, bytes, streams, durationMs, onLive }) {
  const controller = new AbortController();
  const started = performance.now();
  let transferred = 0;
  const payload = kind === "upload" ? new Uint8Array(bytes) : null;

  const runOne = async () => {
    while (performance.now() - started < durationMs) {
      if (kind === "download") {
        const res = await fetch(`${CF}/__down?bytes=${bytes}&r=${Math.random()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          transferred += value.byteLength;
          onLive(transferred, performance.now() - started);
          if (performance.now() - started >= durationMs) {
            controller.abort();
            break;
          }
        }
      } else {
        const res = await fetch(`${CF}/__up?r=${Math.random()}`, {
          method: "POST",
          body: payload,
          signal: controller.signal,
        });
        await res.arrayBuffer();
        transferred += bytes;
        onLive(transferred, performance.now() - started);
      }
    }
  };

  const jobs = Array.from({ length: streams }, () =>
    runOne().catch((err) => {
      if (err?.name !== "AbortError") throw err;
    })
  );
  await Promise.all(jobs);
  const elapsed = Math.max(performance.now() - started, 1) / 1000;
  return (transferred * 8) / elapsed / 1e6;
}

function readHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function renderHistory() {
  const items = readHistory();
  if (!items.length) {
    historyBody.innerHTML = '<p class="empty-history">Your readings stay on this device.</p>';
    return;
  }
  historyBody.innerHTML = items.map((item) => {
    const when = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(item.at));
    return `<div class="history-row"><strong>${item.grade} · ${item.score}/100</strong><span>↓ ${item.down.toFixed(1)} Mbps</span><span>↑ ${item.up.toFixed(1)} Mbps</span><span>${item.ping.toFixed(0)} ms</span><time>${when}</time></div>`;
  }).join("");
}

function scoreResult({ down, up, ping, jitter }) {
  const speed = Math.min(down / 100, 1) * 52 + Math.min(up / 25, 1) * 18;
  const latency = Math.max(0, 20 - Math.min(ping, 200) / 10);
  const stability = Math.max(0, 10 - Math.min(jitter, 50) / 5);
  const score = Math.round(Math.min(100, speed + latency + stability));
  if (score >= 85) return { score, grade: "Excellent", copy: "Strong enough for video calls, cloud work, gaming, and several busy devices." };
  if (score >= 70) return { score, grade: "Good", copy: "A solid everyday connection. Heavy downloads may still affect other devices." };
  if (score >= 50) return { score, grade: "Fair", copy: "Fine for basics, but latency or upload speed may show up in calls and games." };
  return { score, grade: "Needs attention", copy: "Try moving closer to your router or retest on a wired connection." };
}

function connectionContext() {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const parts = [];
  if (connection?.effectiveType) parts.push(connection.effectiveType.toUpperCase());
  if (connection?.rtt) parts.push(`browser RTT ${connection.rtt} ms`);
  parts.push("Cloudflare edge");
  return parts.join(" · ");
}

function summaryText(result) {
  return `Zuup Speed Test — ${result.grade} (${result.score}/100)\nDownload: ${result.down.toFixed(1)} Mbps\nUpload: ${result.up.toFixed(1)} Mbps\nPing: ${result.ping.toFixed(0)} ms\nJitter: ${result.jitter.toFixed(0)} ms`;
}

function saveResult(result) {
  try {
    const items = [{ ...result, at: new Date().toISOString() }, ...readHistory()].slice(0, 8);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
  } catch {
    /* Local history is optional and never blocks a measurement. */
  }
}

function showResults(result) {
  const quality = scoreResult(result);
  latestResult = { ...result, ...quality };
  gradeValue.textContent = quality.grade;
  gradeScore.textContent = `${quality.score}/100`;
  gradeCopy.textContent = quality.copy;
  resultPing.textContent = result.ping.toFixed(0);
  resultJitter.textContent = `Jitter ${result.jitter.toFixed(0)} ms`;
  resultContext.textContent = connectionContext();
  resultSubline.textContent = `${TEST_MODES[testMode].label} test · measured just now from this browser.`;
  resultsPanel.hidden = false;
  saveResult(latestResult);
  renderHistory();
}

async function copySummary() {
  if (!latestResult) return;
  const text = summaryText(latestResult);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    document.body.appendChild(field);
    field.select();
    document.execCommand("copy");
    field.remove();
  }
  copyBtn.textContent = "Copied";
  window.setTimeout(() => { copyBtn.textContent = "Copy summary"; }, 1600);
}

async function shareSummary() {
  if (!latestResult) return;
  if (navigator.share) {
    try {
      await navigator.share({ title: "My Zuup speed result", text: summaryText(latestResult), url: window.location.href });
      return;
    } catch {
      /* The user cancelled the native share sheet. */
    }
  }
  await copySummary();
}

async function runTest() {
  if (running) return;
  running = true;
  goBtn.disabled = true;
  goBtn.textContent = "…";
  pingVal.textContent = "—";
  downVal.textContent = "—";
  upVal.textContent = "—";
  gaugeUnit.textContent = "Mbps";
  setGauge(0);
  const config = TEST_MODES[testMode];

  try {
    setStatus("Warming up the edge…");
    await fetch(`${CF}/__down?bytes=1024&r=${Math.random()}`, { cache: "no-store" });

    setStatus("Measuring ping…");
    gaugeUnit.textContent = "ms";
    const { ping, jitter } = await measurePing(config.samples);
    pingVal.textContent = ping.toFixed(0);
    setStatus(`Ping ${ping.toFixed(0)} ms · jitter ${jitter.toFixed(0)} ms`);

    setStatus("Downloading…");
    gaugeUnit.textContent = "Mbps";
    const down = await throughput({
      kind: "download",
      bytes: config.downloadBytes,
      streams: config.downloadStreams,
      durationMs: config.durationMs,
      onLive: (bytes, ms) => {
        const mbps = (bytes * 8) / (ms / 1000) / 1e6;
        setGauge(mbps);
        downVal.textContent = mbps.toFixed(1);
      },
    });
    downVal.textContent = down.toFixed(1);
    setGauge(down);

    setStatus("Uploading…");
    const up = await throughput({
      kind: "upload",
      bytes: config.uploadBytes,
      streams: config.uploadStreams,
      durationMs: config.durationMs,
      onLive: (bytes, ms) => {
        const mbps = (bytes * 8) / (ms / 1000) / 1e6;
        setGauge(mbps);
        upVal.textContent = mbps.toFixed(1);
      },
    });
    upVal.textContent = up.toFixed(1);
    setGauge(down);
    gaugeUnit.textContent = "Mbps";
    setStatus(`Done. ${down.toFixed(1)} ↓  ${up.toFixed(1)} ↑  ${ping.toFixed(0)} ms`);
    showResults({ down, up, ping, jitter });
  } catch (err) {
    console.error(err);
    setStatus("Couldn’t finish the test. Check your connection and try again.");
  } finally {
    running = false;
    goBtn.disabled = false;
  goBtn.textContent = "Start";
  }
}

function openModal(name) {
  const el = modals[name];
  if (!el) return;
  Object.values(modals).forEach((m) => m.classList.remove("open"));
  el.classList.add("open");
  document.body.classList.add("modal-open");
}

function closeModals() {
  Object.values(modals).forEach((m) => m.classList.remove("open"));
  document.body.classList.remove("modal-open");
}

document.querySelectorAll("[data-open]").forEach((btn) => {
  btn.addEventListener("click", () => openModal(btn.getAttribute("data-open")));
});

Object.values(modals).forEach((modal) => {
  modal.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", closeModals);
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeModals();
});

function showCookieBannerIfNeeded() {
  try {
    if (!localStorage.getItem("zuup-speed-consent")) {
      cookieBanner.classList.add("show");
    }
  } catch {
    cookieBanner.classList.add("show");
  }
}

document.getElementById("cookieAccept").addEventListener("click", () => {
  try {
    localStorage.setItem("zuup-speed-consent", "1");
  } catch {
    /* ignore quota / private mode */
  }
  cookieBanner.classList.remove("show");
});

document.getElementById("cookieDecline").addEventListener("click", () => {
  cookieBanner.classList.remove("show");
});

copyBtn.addEventListener("click", copySummary);
shareBtn.addEventListener("click", shareSummary);
clearHistoryBtn.addEventListener("click", () => {
  try { localStorage.removeItem(HISTORY_KEY); } catch { /* optional */ }
  renderHistory();
});

goBtn.addEventListener("click", runTest);
heroGoBtn?.addEventListener("click", runTest);
methodGoBtn?.addEventListener("click", runTest);
setGauge(0);
loadTrace();
renderHistory();
showCookieBannerIfNeeded();
