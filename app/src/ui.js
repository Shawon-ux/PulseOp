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
<style>
  :root { --bg:#0b1020; --card:#131a2e; --line:#243050; --text:#eef2ff; --muted:#9aa7c7; --ok:#34d399; --bad:#f87171; --accent:#7c9cff; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
         font:18px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; color:var(--text);
         background: radial-gradient(1200px 600px at 20% -10%, #1d2b5e55, transparent), var(--bg); }
  main { width:min(880px,100%); }
  header { display:flex; align-items:center; gap:14px; margin-bottom:28px; }
  .logo { width:46px; height:46px; border-radius:12px; display:grid; place-items:center; font-size:26px;
          background:linear-gradient(135deg,var(--accent),#a78bfa); }
  h1 { font-size:2.4rem; margin:0; letter-spacing:-.02em; }
  .sub { color:var(--muted); font-size:1.1rem; margin:4px 0 0; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:22px; }
  .label { color:var(--muted); font-size:.85rem; text-transform:uppercase; letter-spacing:.08em; }
  .value { font-size:2rem; font-weight:700; margin-top:6px; }
  .pill { display:inline-flex; align-items:center; gap:10px; }
  .dot { width:14px; height:14px; border-radius:50%; background:var(--muted); box-shadow:0 0 0 0 transparent; }
  .up .dot { background:var(--ok); animation:pulse 2s infinite; } .down .dot { background:var(--bad); }
  @keyframes pulse { 0%{box-shadow:0 0 0 0 #34d39966} 70%{box-shadow:0 0 0 12px transparent} 100%{box-shadow:0 0 0 0 transparent} }
  .links { margin-top:24px; display:flex; flex-wrap:wrap; gap:12px; }
  a.btn { color:var(--text); text-decoration:none; padding:12px 20px; border-radius:12px; border:1px solid var(--line);
          background:var(--card); font-weight:600; transition:.15s; }
  a.btn:hover { border-color:var(--accent); transform:translateY(-2px); }
  a.primary { background:var(--accent); border-color:var(--accent); color:#0b1020; }
  code { background:#0b1020; padding:3px 8px; border-radius:6px; color:var(--accent); font-size:.95rem; }
  footer { margin-top:28px; color:var(--muted); font-size:.95rem; }
</style>
</head>
<body>
<main>
  <header>
    <div class="logo">&#9889;</div>
    <div><h1>PulseOps</h1><p class="sub" id="msg">Hello from DevOps Task!</p></div>
  </header>
  <section class="grid">
    <div class="card"><div class="label">Service status</div>
      <div class="value pill" id="state"><span class="dot"></span><span id="statetext">checking&hellip;</span></div></div>
    <div class="card"><div class="label">Version</div><div class="value" id="ver">${escape(version)}</div></div>
    <div class="card"><div class="label">Environment</div><div class="value">${escape(environment)}</div></div>
    <div class="card"><div class="label">Last response time</div><div class="value" id="lat">&ndash;</div></div>
  </section>
  <div class="links">
    <a class="btn primary" href="http://localhost:3000" target="_blank" rel="noopener">Open Grafana</a>
    <a class="btn" href="/metrics">Metrics</a>
    <a class="btn" href="/health">Health</a>
    <a class="btn" href="/?format=json">JSON</a>
  </div>
  <footer>API clients receive JSON from <code>GET /</code>; this page is shown to browsers. Auto-refreshes every 5s.</footer>
</main>
<script>
  const box = document.getElementById('state'), txt = document.getElementById('statetext');
  async function poll() {
    const t0 = performance.now();
    try {
      const r = await fetch('/health', { cache: 'no-store' });
      const ok = r.ok;
      box.className = 'value pill ' + (ok ? 'up' : 'down');
      txt.textContent = ok ? 'Running' : 'Unavailable';
      document.getElementById('lat').textContent = Math.round(performance.now() - t0) + ' ms';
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
