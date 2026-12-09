import { join } from 'node:path';
import { walkFiles, readText, writeAtomic, writeJSON } from '../util/fs.js';
import { importGraph, isTestFile } from '../analysis/imports.js';
import { risksForPaths, RISK_CATEGORIES } from '../plan/risk.js';
import { topAuthors } from '../core/git.js';
import { matchGlob } from '../util/glob.js';
import { sigilDir } from '../core/config.js';

function moduleOf(file, depth) {
  const parts = file.split('/');
  if (parts.length === 1) return '(root)';
  return parts.slice(0, Math.min(depth, parts.length - 1)).join('/');
}

function codeowners(root) {
  const text = readText(join(root, 'CODEOWNERS'), null) ?? readText(join(root, '.github', 'CODEOWNERS'), null) ?? readText(join(root, 'docs', 'CODEOWNERS'), '');
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [pattern, ...owners] = l.split(/\s+/);
      const glob = pattern.startsWith('/') ? pattern.slice(1) : `**/${pattern}`;
      return { glob: glob.endsWith('/') ? glob + '**' : glob, owners };
    });
}

/**
 * Build the architecture map: modules (folders), how they depend on each
 * other through imports, who owns them, and which are risky.
 */
export function buildMap(root, { depth = 2 } = {}) {
  const files = walkFiles(root);
  const graph = importGraph(root, files);
  const owners = codeowners(root);
  const modules = new Map();
  const mod = (name) => {
    if (!modules.has(name)) modules.set(name, { name, files: 0, tests: 0, lines: 0, risks: new Set(), owners: new Set(), dependsOn: new Map() });
    return modules.get(name);
  };
  for (const f of graph.files) {
    const m = mod(moduleOf(f, depth));
    m.files++;
    if (isTestFile(f)) m.tests++;
    m.lines += (readText(join(root, f), '') || '').split('\n').length;
    for (const r of risksForPaths([f])) m.risks.add(r);
    for (let i = owners.length - 1; i >= 0; i--) {
      if (matchGlob(owners[i].glob, f)) {
        owners[i].owners.forEach((o) => m.owners.add(o));
        break;
      }
    }
  }
  for (const [from, tos] of graph.edges) {
    const a = moduleOf(from, depth);
    for (const to of tos) {
      const b = moduleOf(to, depth);
      if (a !== b) mod(a).dependsOn.set(b, (mod(a).dependsOn.get(b) || 0) + 1);
    }
  }
  const list = [...modules.values()]
    .filter((m) => m.files > 0)
    .map((m) => ({
      name: m.name,
      files: m.files,
      tests: m.tests,
      lines: m.lines,
      risks: [...m.risks],
      owners: m.owners.size ? [...m.owners] : topAuthors(root, m.name === '(root)' ? '.' : m.name, 2).map((a) => `${a.name} (${a.commits} commits)`),
      ownersFrom: m.owners.size ? 'CODEOWNERS' : 'git history',
      dependsOn: Object.fromEntries([...m.dependsOn.entries()].sort((x, y) => y[1] - x[1])),
    }))
    .sort((a, b) => b.files - a.files)
    .slice(0, 60);
  const names = new Set(list.map((m) => m.name));
  for (const m of list) m.dependsOn = Object.fromEntries(Object.entries(m.dependsOn).filter(([k]) => names.has(k)));
  return { generatedAt: new Date().toISOString(), depth, modules: list, totalFiles: files.length, codeFiles: graph.files.length };
}

/** Mermaid source for the module graph. */
export function mapMermaid(map) {
  const id = (n) => 'm_' + n.replace(/[^A-Za-z0-9]/g, '_');
  const lines = ['graph LR'];
  for (const m of map.modules) lines.push(`  ${id(m.name)}["${m.name.replace(/"/g, "'")}<br/>${m.files} files${m.risks.length ? ' ⚠' : ''}"]`);
  for (const m of map.modules) for (const [to, n] of Object.entries(m.dependsOn)) lines.push(`  ${id(m.name)} -->|${n}| ${id(to)}`);
  return lines.join('\n');
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Layered layout: modules that nothing depends on go left, foundations go right. */
function layout(map) {
  const names = map.modules.map((m) => m.name);
  const deps = new Map(map.modules.map((m) => [m.name, Object.keys(m.dependsOn)]));
  const level = new Map();
  const visiting = new Set();
  const depthOf = (n) => {
    if (level.has(n)) return level.get(n);
    if (visiting.has(n)) return 0;
    visiting.add(n);
    const d = Math.max(0, ...(deps.get(n) || []).map((x) => depthOf(x) + 1));
    visiting.delete(n);
    level.set(n, d);
    return d;
  };
  names.forEach(depthOf);
  const maxL = Math.max(0, ...level.values());
  const cols = new Map();
  for (const n of names) {
    const c = maxL - level.get(n);
    if (!cols.has(c)) cols.set(c, []);
    cols.get(c).push(n);
  }
  const pos = new Map();
  const W = 190;
  const H = 64;
  for (const [c, list] of cols) list.forEach((n, i) => pos.set(n, { x: 20 + c * (W + 70), y: 20 + i * (H + 26), w: W, h: H }));
  const width = 40 + (maxL + 1) * (W + 70);
  const height = 40 + Math.max(...[...cols.values()].map((l) => l.length)) * (H + 26);
  return { pos, width, height };
}

/** A self-contained HTML page with the map drawn as SVG and a module table. */
export function mapHTML(map) {
  const { pos, width, height } = layout(map);
  const byName = new Map(map.modules.map((m) => [m.name, m]));
  const edges = [];
  for (const m of map.modules) {
    for (const [to, n] of Object.entries(m.dependsOn)) {
      const a = pos.get(m.name);
      const b = pos.get(to);
      if (!a || !b) continue;
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const mx = (x1 + x2) / 2;
      edges.push(`<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" class="edge" stroke-width="${Math.min(1 + Math.log2(n + 1), 5).toFixed(1)}"><title>${esc(m.name)} imports ${esc(to)} (${n})</title></path>`);
    }
  }
  const nodes = [...pos.entries()].map(([n, p]) => {
    const m = byName.get(n);
    const risky = m.risks.length > 0;
    return `<g class="node${risky ? ' risky' : ''}" tabindex="0"><title>${esc(n)}: ${m.files} files, ${m.tests} test files${risky ? `, risky: ${m.risks.join(', ')}` : ''}</title><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8"/><text x="${p.x + 10}" y="${p.y + 24}" class="name">${esc(n.length > 24 ? '…' + n.slice(-23) : n)}</text><text x="${p.x + 10}" y="${p.y + 46}" class="meta">${m.files} files · ${m.tests} tests${risky ? ' · ⚠ ' + esc(m.risks.join(', ')) : ''}</text></g>`;
  });
  const rows = map.modules.map((m) => `<tr><td><code>${esc(m.name)}</code></td><td>${m.files}</td><td>${m.tests}</td><td>${m.lines}</td><td>${esc(m.owners.join(', ') || 'unknown')} <span class="muted">(${m.ownersFrom})</span></td><td>${m.risks.map((r) => esc(RISK_CATEGORIES[r]?.label || r)).join(', ') || ''}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Architecture map</title><style>
:root{--bg:#fbfaf7;--fg:#1c1b19;--muted:#6b675f;--line:#d9d4ca;--card:#fff;--risk:#b3261e;--edge:#9a958b;--accent:#5b4bd6}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe7;--muted:#a19d94;--line:#34322e;--card:#1c1b19;--risk:#f2867d;--edge:#6f6b63;--accent:#a99cff}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 4px}.muted{color:var(--muted)}.scroll{overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--card);margin:16px 0}
.edge{fill:none;stroke:var(--edge);opacity:.7}.node rect{fill:var(--bg);stroke:var(--line);stroke-width:1.5}.node.risky rect{stroke:var(--risk)}
.node:focus rect,.node:hover rect{stroke:var(--accent);stroke-width:2.5}.name{font-weight:600;fill:var(--fg);font-size:13px}.meta{fill:var(--muted);font-size:11px}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}code{font-size:12px}
</style></head><body><main><h1>Architecture map</h1><p class="muted">${map.modules.length} modules from ${map.codeFiles} code files · generated ${esc(map.generatedAt)} by sigil · arrows point from a module to what it imports; red outlines mark risky areas.</p>
<div class="scroll"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Module dependency graph">${edges.join('')}${nodes.join('')}</svg></div>
<table><thead><tr><th>Module</th><th>Files</th><th>Test files</th><th>Lines</th><th>Owners</th><th>Risk areas</th></tr></thead><tbody>${rows}</tbody></table></main></body></html>`;
}

/** Build the map and write map.json, map.md (Mermaid) and map.html into .sigil/. */
export function writeMap(root, opts = {}) {
  const map = buildMap(root, opts);
  const dir = sigilDir(root);
  writeJSON(join(dir, 'map.json'), map);
  writeAtomic(join(dir, 'map.md'), `# Architecture map\n\n\`\`\`mermaid\n${mapMermaid(map)}\n\`\`\`\n`);
  writeAtomic(join(dir, 'map.html'), mapHTML(map));
  return { map, files: [join(dir, 'map.html'), join(dir, 'map.md'), join(dir, 'map.json')] };
}

