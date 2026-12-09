import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJSON, readText } from '../util/fs.js';
import { VERSION } from '../version.js';

function purlNpm(name, version) {
  const n = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${n}@${version}`;
}

/**
 * Generate a CycloneDX 1.5 SBOM for a project from its lockfiles
 * (npm package-lock v2/v3, pinned requirements.txt, go.mod, Cargo.lock).
 */
export function generateSbom(root, { name = null, version = null } = {}) {
  const components = [];
  const pkg = readJSON(join(root, 'package.json'), null);
  const lock = readJSON(join(root, 'package-lock.json'), null);
  if (lock?.packages) {
    for (const [path, info] of Object.entries(lock.packages)) {
      if (!path || !info.version) continue;
      const pname = info.name || path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
      components.push({ type: 'library', name: pname, version: info.version, purl: purlNpm(pname, info.version), scope: info.dev ? 'excluded' : 'required', ...(info.license ? { licenses: [{ license: { id: info.license } }] } : {}) });
    }
  }
  const reqs = readText(join(root, 'requirements.txt'), '');
  for (const line of reqs.split('\n')) {
    const m = line.trim().match(/^([A-Za-z0-9_.-]+)==([^\s;#]+)/);
    if (m) components.push({ type: 'library', name: m[1], version: m[2], purl: `pkg:pypi/${m[1].toLowerCase()}@${m[2]}` });
  }
  const gomod = readText(join(root, 'go.mod'), '');
  for (const m of gomod.matchAll(/^\s*(?:require\s+)?([\w./-]+\.[\w./-]+)\s+(v[\w.+-]+)/gm)) {
    if (m[1] !== 'module') components.push({ type: 'library', name: m[1], version: m[2], purl: `pkg:golang/${m[1]}@${m[2]}` });
  }
  const cargo = readText(join(root, 'Cargo.lock'), '');
  for (const m of cargo.matchAll(/\[\[package\]\]\s*\nname = "([^"]+)"\s*\nversion = "([^"]+)"/g)) {
    components.push({ type: 'library', name: m[1], version: m[2], purl: `pkg:cargo/${m[1]}@${m[2]}` });
  }
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: 'application', name: 'sigil', version: VERSION }] },
      component: { type: 'application', name: name || pkg?.name || root.split(/[\\/]/).pop(), version: version || pkg?.version || '0.0.0' },
    },
    components,
  };
}
