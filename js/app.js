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

const modals = {
  privacy: document.getElementById("privacyModal"),
  terms: document.getElementById("termsModal"),
  cookies: document.getElementById("cookiesModal"),
};

let running = false;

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

async function measurePing() {
  const samples = [];
  for (let i = 0; i < 8; i += 1) {
    const t0 = performance.now();
    const res = await fetch(`${CF}/__down?bytes=0&r=${Math.random()}`, {
      cache: "no-store",
    });
    await res.arrayBuffer();
    samples.push(performance.now() - t0);
    pingVal.textContent = median(samples).toFixed(0);
    setGauge(0);
    gaugeUnit.textContent = "ms";
    gaugeNumber.textContent = median(samples).toFixed(0);
  }
  const ping = median(samples);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const jitter = Math.sqrt(
    samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length
  );
  pingVal.textContent = ping.toFixed(0);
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

  try {
    setStatus("Warming up the edge…");
    await fetch(`${CF}/__down?bytes=1024&r=${Math.random()}`, { cache: "no-store" });

    setStatus("Measuring ping…");
    gaugeUnit.textContent = "ms";
    const { ping, jitter } = await measurePing();
    pingVal.textContent = ping.toFixed(0);
    setStatus(`Ping ${ping.toFixed(0)} ms · jitter ${jitter.toFixed(0)} ms`);

    setStatus("Downloading…");
    gaugeUnit.textContent = "Mbps";
    const down = await throughput({
      kind: "download",
      bytes: 25 * 1024 * 1024,
      streams: 4,
      durationMs: 8000,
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
      bytes: 2 * 1024 * 1024,
      streams: 3,
      durationMs: 8000,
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
  } catch (err) {
    console.error(err);
    setStatus("Couldn’t finish the test. Check your connection and try again.");
  } finally {
    running = false;
    goBtn.disabled = false;
    goBtn.textContent = "GO";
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

goBtn.addEventListener("click", runTest);
setGauge(0);
loadTrace();
showCookieBannerIfNeeded();
