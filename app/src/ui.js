'use strict';

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Self-contained landing page (no external assets). Served only to browsers (Accept: text/html). */
function renderHome({ version, environment }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PulseOps</title>
<meta name="description" content="PulseOps service status">
<meta name="color-scheme" content="dark light">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 100 100%27%3E%3Crect width=%27100%27 height=%27100%27 rx=%2722%27 fill=%27%237c9cff%27/%3E%3Ctext x=%2750%27 y=%2772%27 font-size=%2762%27 text-anchor=%27middle%27%3E%E2%9A%A1%3C/text%3E%3C/svg%3E">
<style>
  :root { --bg:#0b1020; --card:#131a2e; --line:#243050; --text:#eef2ff; --muted:#9aa7c7; --ok:#34d399; --bad:#f87171; --accent:#7c9cff; }
  @media (prefers-color-scheme: light) { :root { --bg:#f4f6fb; --card:#fff; --line:#dde3f0; --text:#101828; --muted:#5b6785; --accent:#4b6bff; } body { background:var(--bg) !important; } code { background:#eef1fa !important; } a.primary { color:#fff !important; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
         font:17px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; color:var(--text);
         background: radial-gradient(1200px 600px at 20% -10%, #1d2b5e55, transparent), var(--bg); }
  main { width:min(960px,100%); }
  header { display:flex; align-items:center; gap:14px; margin-bottom:28px; }
  .logo { width:46px; height:46px; border-radius:12px; display:grid; place-items:center; font-size:26px;
          background:linear-gradient(135deg,var(--accent),#a78bfa); }
  h1 { font-size:2.4rem; margin:0; letter-spacing:-.02em; }
  .sub { color:var(--muted); font-size:1.1rem; margin:4px 0 0; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:22px; }
  .label { color:var(--muted); font-size:.85rem; text-transform:uppercase; letter-spacing:.08em; }
  .value { font-size:1.9rem; font-weight:700; margin-top:6px; font-variant-numeric:tabular-nums; }
  .spark { display:block; width:100%; height:36px; margin-top:8px; }
  .spark polyline { fill:none; stroke:var(--accent); stroke-width:2; stroke-linejoin:round; stroke-linecap:round; }
  .meta { color:var(--muted); font-size:.85rem; margin-top:4px; }
  a:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
  @media (prefers-reduced-motion: reduce) { .up .dot { animation:none; } a.btn { transition:none; } }
  @media (max-width:480px) { h1 { font-size:1.9rem; } }
  .pill { display:inline-flex; align-items:center; gap:10px; }
  .dot { width:14px; height:14px; border-radius:50%; background:var(--muted); box-shadow:0 0 0 0 transparent; }
  .up .dot { background:var(--ok); animation:pulse 2s infinite; } .down .dot { background:var(--bad); }
  @keyframes pulse { 0%{box-shadow:0 0 0 0 #34d39966} 70%{box-shadow:0 0 0 12px transparent} 100%{box-shadow:0 0 0 0 transparent} }
  .links { margin-top:24px; display:flex; flex-wrap:wrap; gap:12px; }
  a.btn { color:var(--text); text-decoration:none; padding:12px 20px; border-radius:12px; border:1px solid var(--line);
          background:var(--card); font-weight:600; transition:.15s; }
  a.btn:hover { border-color:var(--accent); transform:translateY(-2px); }
  .logo { box-shadow:0 6px 24px #7c9cff44; }
  a.primary { background:var(--accent); border-color:var(--accent); color:#0b1020; }
  code { background:#0b1020; padding:2px 6px; margin:0 2px; border-radius:6px; color:var(--accent); font-size:.95rem; }
  footer { margin-top:28px; color:var(--muted); font-size:.95rem; }
</style>
</head>
<body>
<main>
  <header>
    <div class="logo">&#9889;</div>
    <div><h1>PulseOps</h1><p class="sub" id="msg">Hello from DevOps Task!</p></div>
  </header>
  <section class="grid" aria-live="polite">
    <div class="card"><div class="label">Service status</div>
      <div class="value pill" id="state"><span class="dot"></span><span id="statetext">checking&hellip;</span></div></div>
    <div class="card"><div class="label">Version</div><div class="value" id="ver">${escape(version)}</div></div>
    <div class="card"><div class="label">Environment</div><div class="value">${escape(environment)}</div></div>
    <div class="card"><div class="label">Response time</div><div class="value" id="lat">&ndash;</div>
      <svg class="spark" id="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline id="line" points=""/></svg>
      <div class="meta" id="checked">waiting for first check&hellip;</div></div>
  </section>
  <div class="links">
    <a class="btn primary" id="grafana" href="http://localhost:3000" target="_blank" rel="noopener">Open Grafana</a>
    <a class="btn" href="/metrics">Metrics</a>
    <a class="btn" href="/health">Health</a>
    <a class="btn" href="/?format=json">JSON</a>
  </div>
  <footer>API clients receive JSON from <code>GET /</code>; this page is shown to browsers. Auto-refreshes every 5s.</footer>
</main>
<script>
  document.getElementById('grafana').href = location.protocol + '//' + location.hostname + ':3000';
  const hist = [];
  const box = document.getElementById('state'), txt = document.getElementById('statetext');
  async function poll() {
    const t0 = performance.now();
    try {
      const r = await fetch('/health', { cache: 'no-store' });
      const ok = r.ok;
      box.className = 'value pill ' + (ok ? 'up' : 'down');
      txt.textContent = ok ? 'Running' : 'Unavailable';
      const ms = Math.round(performance.now() - t0);
      document.getElementById('lat').textContent = ms + ' ms';
      hist.push(ms); if (hist.length > 20) hist.shift();
      const max = Math.max(...hist, 1);
      document.getElementById('line').setAttribute('points',
        hist.map((v, i) => (hist.length > 1 ? i * 100 / (hist.length - 1) : 100) + ',' + (28 - v / max * 26)).join(' '));
      document.getElementById('checked').textContent = 'checked ' + new Date().toLocaleTimeString();
      const j = await (await fetch('/?format=json', { cache: 'no-store' })).json();
      document.getElementById('ver').textContent = j.version;
      document.getElementById('msg').textContent = j.message;
    } catch (e) { box.className = 'value pill down'; txt.textContent = 'Unreachable'; }
  }
  poll(); setInterval(poll, 5000);
</script>
</body>
</html>`;
}

module.exports = { renderHome };
