/**
 * The console page: one self-contained HTML document with inline CSS and
 * a nonce'd script. All data is rendered with textContent, never as HTML.
 */
import { markSVG, faviconLink } from './brand.js';

export function consolePage({ token, nonce, version }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="sigil-token" content="${token}">
<title>sigil console</title>
${faviconLink()}
<style>
:root{--bg:#f7f5f0;--panel:#fffdf9;--fg:#1d1b18;--muted:#6f6a61;--line:#e2ddd3;--accent:#4f3fd1;--ok:#1f7a4d;--warn:#9a6200;--bad:#b3261e;--chip:#efebe3;--focus:#4f3fd1}
@media (prefers-color-scheme:dark){:root{--bg:#121211;--panel:#1a1917;--fg:#ecebe6;--muted:#a29e95;--line:#2e2c29;--accent:#a99cff;--ok:#5cc28c;--warn:#e5b45c;--bad:#f2867d;--chip:#26241f;--focus:#a99cff}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
button,textarea,input{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
header{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg);z-index:2;flex-wrap:wrap}
.brand{font-weight:800;letter-spacing:.01em;color:var(--fg);font-size:17px;display:inline-flex;align-items:center;gap:8px}
.spacer{flex:1}.muted{color:var(--muted)}.small{font-size:12px}
.btn{border:1px solid var(--line);background:var(--panel);border-radius:8px;padding:6px 12px;cursor:pointer;min-height:34px}
.btn:hover{border-color:var(--muted)}.btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
.btn.danger{color:var(--bad);border-color:var(--bad)}.btn.danger.on{background:var(--bad);color:#fff}
main{display:grid;grid-template-columns:320px 1fr;min-height:calc(100vh - 60px)}
@media (max-width:820px){main{grid-template-columns:1fr}#list{max-height:40vh;border-right:0;border-bottom:1px solid var(--line)}}
#list{border-right:1px solid var(--line);overflow:auto}
.run{display:block;width:100%;text-align:left;border:0;border-bottom:1px solid var(--line);background:none;padding:10px 16px;cursor:pointer}
.run[aria-current="true"]{background:var(--panel);box-shadow:inset 3px 0 0 var(--accent)}
.run .t{font-weight:600;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip{display:inline-block;padding:1px 8px;border-radius:999px;background:var(--chip);font-size:12px;margin-right:4px}
.s-done{color:var(--ok)}.s-failed,.s-conflict,.s-stuck,.s-stopped{color:var(--bad)}.s-running,.s-verifying{color:var(--accent)}.s-needs_approval,.s-waiting,.s-planned,.s-paused,.s-partial{color:var(--warn)}
#detail{padding:16px 20px 64px;overflow:auto}
h1{font-size:20px;margin:0 0 4px;line-height:1.3}h2{font-size:14px;text-transform:none;margin:24px 0 8px;color:var(--muted);font-weight:600}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:8px 0}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.meter{height:8px;background:var(--chip);border-radius:999px;overflow:hidden;min-width:160px;flex:1}.meter>div{height:100%;background:var(--accent)}
.meter.over>div{background:var(--bad)}
table{width:100%;border-collapse:collapse}td,th{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}th{font-weight:600;color:var(--muted);font-size:12px}
.map{overflow:auto}.map svg text{fill:var(--fg);font-size:13px;font-weight:600}.map svg text.sub{fill:var(--muted);font-weight:400;font-size:12px}.map .box{fill:var(--panel);stroke:var(--line);stroke-width:1.5}
.map .box.done{stroke:var(--ok)}.map .box.failed,.map .box.stuck,.map .box.conflict{stroke:var(--bad)}.map .box.running{stroke:var(--accent);stroke-width:2.5}.map .box.needs_approval{stroke:var(--warn)}
.map path{fill:none;stroke:var(--muted);opacity:.6}
.timeline{max-height:320px;overflow:auto;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
.timeline div{padding:2px 0;border-bottom:1px dotted var(--line)}
textarea{width:100%;min-height:60px;border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--bg)}
iframe{width:100%;height:70vh;border:1px solid var(--line);border-radius:10px;background:#fff}
#toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:var(--fg);color:var(--bg);padding:8px 14px;border-radius:8px;display:none}
dialog{border:1px solid var(--line);border-radius:12px;background:var(--panel);color:var(--fg);max-width:420px}
kbd{border:1px solid var(--line);border-radius:4px;padding:0 5px;font-size:12px}
</style>
</head>
<body>
<header>
  <span class="brand">${markSVG({ size: 22 })}sigil</span><span class="muted small">console v${version}</span>
  <span class="spacer"></span>
  <span id="spend" class="small muted" aria-live="polite"></span>
  <button id="kill" class="btn danger" aria-pressed="false" title="Block every agent action immediately">Kill switch</button>
  <button id="help" class="btn" aria-label="Keyboard shortcuts">?</button>
</header>
<main>
  <nav id="list" aria-label="Runs"></nav>
  <section id="detail" aria-live="polite"><p class="muted">Select a run.</p></section>
</main>
<div id="toast" role="status"></div>
<dialog id="helpDialog"><h2>Keyboard shortcuts</h2><p><kbd>j</kbd>/<kbd>k</kbd> next/previous run · <kbd>a</kbd> approve run · <kbd>s</kbd> stop run · <kbd>r</kbd> resume · <kbd>?</kbd> this help</p><button class="btn" id="closeHelp">Close</button></dialog>
<script nonce="${nonce}">
(() => {
  const TOKEN = document.querySelector('meta[name="sigil-token"]').content;
  let selected = null, overview = null, detail = null;
  const $ = (s) => document.querySelector(s);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  const svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const usd = (n) => n == null ? 'n/a' : '$' + (n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2));
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => (t.style.display = 'none'), 2600); }
  async function api(path, body) {
    const res = await fetch('/api' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-sigil-token': TOKEN }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }
  async function act(path, body, ok) { try { await api(path, body); toast(ok); refresh(); } catch (e) { toast('Error: ' + e.message); } }

  function renderList() {
    const list = $('#list'); list.replaceChildren();
    if (!overview.runs.length) list.append(h('p', { class: 'muted', style: 'padding:16px' }, 'No runs yet. Start one with sigil run "your goal".'));
    for (const r of overview.runs) {
      list.append(h('button', { class: 'run', 'aria-current': String(r.id === selected), onclick: () => { selected = r.id; refresh(); } },
        h('span', { class: 't' }, r.brief),
        h('span', { class: 'chip s-' + r.status }, r.status), h('span', { class: 'small muted' }, r.done + '/' + r.tasks + ' · ' + usd(r.costUsd)),
        r.needsApproval ? h('span', { class: 'chip s-needs_approval' }, 'needs you') : null, r.stuck ? h('span', { class: 'chip s-stuck' }, r.stuck + ' stuck') : null, r.alive ? h('span', { class: 'chip s-running' }, 'live') : null));
    }
    $('#spend').textContent = 'Today ' + usd(overview.spentToday) + (overview.budgets.perDayUsd != null ? ' of ' + usd(overview.budgets.perDayUsd) : '') + ' · Total ' + usd(overview.spentTotal);
    const k = $('#kill'); k.classList.toggle('on', overview.killSwitch); k.setAttribute('aria-pressed', String(overview.killSwitch)); k.textContent = overview.killSwitch ? 'Kill switch ON' : 'Kill switch';
  }

  function briefTitle(b) {
    const line = String(b || '').split('\\n').map((l) => l.trim()).find(Boolean) || '';
    return line.replace(/^(?:[-*]\\s+(?:\\[[ xX]\\]\\s+)?|\\d+[.)]\\s+)/, '').slice(0, 160);
  }
  function fit(text, max) {
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 1); const sp = cut.lastIndexOf(' ');
    return (sp > max * 0.5 ? cut.slice(0, sp) : cut) + '…';
  }

  function dagMap(run) {
    const waves = detail.ghost ? detail.ghost.waves : [run.plan.tasks.map((t) => t.id)];
    const W = 232, H = 58, GX = 56, GY = 16;
    const pos = {};
    waves.forEach((wave, c) => wave.forEach((id, i) => (pos[id] = { x: 10 + c * (W + GX), y: 10 + i * (H + GY) })));
    const width = 20 + waves.length * (W + GX), height = 20 + Math.max(...waves.map((w) => w.length)) * (H + GY);
    const s = svg('svg', { width, height, viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': 'Task dependency map' });
    for (const t of run.plan.tasks) for (const d of t.deps) {
      const a = pos[d], b = pos[t.id]; if (!a || !b) continue;
      const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
      s.append(svg('path', { d: 'M' + x1 + ',' + y1 + ' C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2 }));
    }
    for (const t of run.plan.tasks) {
      const p = pos[t.id]; if (!p) continue; const st = run.tasks[t.id];
      const g = svg('g', {}); const title = svg('title', {}); title.textContent = t.id + ' ' + t.title + ' (' + st.status + ')'; g.append(title);
      g.append(svg('rect', { x: p.x, y: p.y, width: W, height: H, rx: 8, class: 'box ' + st.status }));
      const t1 = svg('text', { x: p.x + 10, y: p.y + 21 }); t1.textContent = fit(t.id + ' ' + t.title, 32); g.append(t1);
      const t2 = svg('text', { x: p.x + 10, y: p.y + 42, class: 'sub' }); t2.textContent = st.status + (st.reviewScore != null ? ' · ' + st.reviewScore + '/10' : ''); g.append(t2);
      s.append(g);
    }
    return h('div', { class: 'card map' }, s);
  }

  function renderDetail() {
    const box = $('#detail'); box.replaceChildren();
    if (!detail) { box.append(h('p', { class: 'muted' }, 'Select a run.')); return; }
    const run = detail.run;
    const cost = run.totals?.costUsd || 0, budget = run.budget?.perRunUsd;
    const pct = budget ? Math.min(100, (cost / budget) * 100) : 0;
    box.append(h('h1', {}, briefTitle(run.brief)));
    box.append(h('div', { class: 'row' }, h('span', { class: 'chip s-' + run.status }, run.status), h('span', { class: 'small muted' }, run.id + ' · ' + run.plan.tasks.length + ' tasks · planner ' + run.plan.planner + (detail.alive ? ' · engine live' : ''))));
    box.append(h('div', { class: 'card row' }, h('span', {}, 'Spent ' + usd(cost) + (budget != null ? ' of ' + usd(budget) : '')), h('div', { class: 'meter' + (pct >= 100 ? ' over' : ''), role: 'meter', 'aria-valuenow': pct.toFixed(0), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': 'Budget used' }, h('div', { style: 'width:' + pct + '%' })), h('span', { class: 'small muted' }, 'Estimate ' + usd(run.estimate?.expected))));
    const controls = h('div', { class: 'row' });
    if (!run.approved) controls.append(h('button', { class: 'btn primary', onclick: () => act('/runs/' + run.id + '/approve', {}, 'Run approved') }, 'Approve run'));
    if (run.approved && !detail.alive && !['done', 'cancelled'].includes(run.status)) controls.append(h('button', { class: 'btn primary', onclick: () => act('/runs/' + run.id + '/resume', {}, 'Starting') }, run.status === 'planned' ? 'Start' : 'Resume'));
    if (detail.alive) { controls.append(h('button', { class: 'btn', onclick: () => act('/runs/' + run.id + '/pause', {}, 'Pausing after current tasks') }, 'Pause')); controls.append(h('button', { class: 'btn danger', onclick: () => act('/runs/' + run.id + '/stop', {}, 'Stopping') }, 'Stop')); }
    box.append(controls);

    const pending = run.plan.tasks.filter((t) => run.tasks[t.id].status === 'needs_approval');
    if (pending.length) {
      box.append(h('h2', {}, 'Waiting for your approval'));
      for (const t of pending) box.append(h('div', { class: 'card' }, h('strong', {}, t.id + ' ' + t.title), h('div', { class: 'small muted' }, 'Touches: ' + t.needsApproval.join(', ') + ' · files: ' + (t.files.join(', ') || 'unknown')),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => act('/runs/' + run.id + '/approve', { taskIds: [t.id] }, 'Approved ' + t.id) }, 'Approve'), h('button', { class: 'btn', onclick: () => act('/runs/' + run.id + '/reject', { taskIds: [t.id] }, 'Rejected ' + t.id) }, 'Reject'))));
    }
    box.append(h('h2', {}, 'Agent map'));
    box.append(dagMap(run));
    box.append(h('h2', {}, 'Tasks'));
    const tbl = h('table', {}, h('thead', {}, h('tr', {}, ['Task', 'Status', 'Model', 'Cost', 'Review', 'Receipt'].map((x) => h('th', {}, x)))));
    const tb = h('tbody');
    for (const t of run.plan.tasks) {
      const st = run.tasks[t.id];
      const steer = ['stuck', 'running', 'failed'].includes(st.status) ? h('details', {}, h('summary', { class: 'small' }, 'Steer this task'), (() => { const ta = h('textarea', { 'aria-label': 'Guidance for ' + t.id, placeholder: 'Tell the agent what to do differently' }); return h('div', {}, ta, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => act('/runs/' + run.id + '/steer', { taskId: t.id, guidance: ta.value }, 'Guidance sent') }, 'Send guidance'), h('button', { class: 'btn', onclick: () => act('/runs/' + run.id + '/skip', { taskId: t.id }, 'Skipped') }, 'Skip task'))); })()) : null;
      tb.append(h('tr', {}, h('td', {}, h('strong', {}, t.id + ' '), t.title, st.question ? h('div', { class: 'small s-stuck' }, 'Question: ' + st.question) : null, st.note ? h('div', { class: 'small muted' }, st.note) : null, steer),
        h('td', {}, h('span', { class: 'chip s-' + st.status }, st.status)), h('td', { class: 'small' }, st.model || ''), h('td', {}, st.costUsd != null ? usd(st.costUsd) : ''), h('td', {}, st.reviewScore != null ? st.reviewScore + '/10' : ''),
        h('td', {}, st.receipt ? h('button', { class: 'btn', onclick: () => showReceipt(run.id, st.receipt) }, 'Open') : '')));
    }
    tbl.append(tb); box.append(h('div', { class: 'card' }, tbl));
    if (['done', 'partial', 'failed', 'stopped'].includes(run.status)) box.append(h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => showReceipt(run.id, 'run') }, 'Run receipt'), h('span', { class: 'small muted' }, 'Result branch: ' + run.resultBranch)));
    box.append(h('div', { id: 'receipt' }));
    box.append(h('h2', {}, 'Timeline'));
    const tl = h('div', { class: 'card timeline' });
    for (const e of detail.events.slice().reverse()) tl.append(h('div', {}, e.ts.slice(11, 19) + '  ' + e.type + (e.taskId ? '  ' + e.taskId : '') + (e.tool ? '  ' + e.tool + (e.target ? ' ' + e.target : '') : '') + (e.label ? '  ' + e.label : '') + (e.sha ? '  ' + e.sha.slice(0, 10) : '') + (e.reason ? '  ' + e.reason : '')));
    box.append(tl);
  }
  function showReceipt(runId, name) {
    const el = $('#receipt'); el.replaceChildren(h('h2', {}, 'Receipt ' + name), h('iframe', { src: '/api/runs/' + runId + '/receipts/' + name, title: 'Receipt ' + name, sandbox: '' }));
    el.scrollIntoView({ behavior: 'smooth' });
  }
  async function refresh() {
    try {
      overview = await api('/overview');
      if (!selected && overview.runs[0]) selected = overview.runs[0].id;
      renderList();
      if (selected) { detail = await api('/runs/' + selected); renderDetail(); }
    } catch (e) { toast('Error: ' + e.message); }
  }
  $('#kill').addEventListener('click', () => { const on = !overview.killSwitch; if (on && !confirm('Turn the kill switch on? Every agent action will be blocked immediately.')) return; act('/kill', { on, reason: 'from the console' }, on ? 'Kill switch ON' : 'Kill switch off'); });
  $('#help').addEventListener('click', () => $('#helpDialog').showModal());
  $('#closeHelp').addEventListener('click', () => $('#helpDialog').close());
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('textarea, input') || e.metaKey || e.ctrlKey) return;
    const ids = (overview?.runs || []).map((r) => r.id); const i = ids.indexOf(selected);
    if (e.key === 'j' && i < ids.length - 1) { selected = ids[i + 1]; refresh(); }
    else if (e.key === 'k' && i > 0) { selected = ids[i - 1]; refresh(); }
    else if (e.key === 'a' && detail && !detail.run.approved) act('/runs/' + selected + '/approve', {}, 'Run approved');
    else if (e.key === 's' && detail?.alive) act('/runs/' + selected + '/stop', {}, 'Stopping');
    else if (e.key === 'r' && detail && !detail.alive) act('/runs/' + selected + '/resume', {}, 'Starting');
    else if (e.key === '?') $('#helpDialog').showModal();
  });
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 2500);
})();
</script>
</body>
</html>`;
}
