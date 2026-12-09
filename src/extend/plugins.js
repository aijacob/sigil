import { join, basename, resolve } from 'node:path';
import { existsSync, readdirSync, cpSync, rmSync, readFileSync } from 'node:fs';
import { readJSON, writeJSON, writeAtomic, ensureDir } from '../util/fs.js';
import { isValidId } from '../util/ids.js';
import { splitCommand } from '../util/exec.js';
import { SigilError } from '../util/errors.js';
import { sigilDir } from '../core/config.js';
import { verifyTree, hashTree } from '../security/signing.js';
import { validateRecipe } from './recipes.js';
import { audit } from '../security/audit.js';
import { tryConfine } from '../util/paths.js';

export const MANIFEST = 'sigil-plugin.json';

/**
 * Plugin SDK. A sigil plugin is a folder with sigil-plugin.json listing
 * recipes, agents and extra checks. Plugins must be signed by a key you
 * trust (.sigil/trusted-keys/*.pem) unless you install with --allow-unsigned.
 */
export function scaffoldPlugin(dir, name) {
  if (!isValidId(name)) throw new SigilError('INVALID_NAME', 'Plugin names use lowercase letters, digits and dashes.');
  if (existsSync(dir) && readdirSync(dir).length) throw new SigilError('NOT_EMPTY', `${dir} is not empty.`);
  ensureDir(join(dir, 'recipes'));
  ensureDir(join(dir, 'agents'));
  writeJSON(join(dir, MANIFEST), {
    name,
    version: '0.1.0',
    description: `What ${name} does, in one sentence.`,
    author: '',
    recipes: ['recipes/example.json'],
    agents: ['agents/example.md'],
    checks: [],
  });
  writeJSON(join(dir, 'recipes', 'example.json'), {
    name: `${name}-example`,
    description: 'An example recipe. Replace it with your own.',
    params: { target: { description: 'What to work on', required: true } },
    tasks: [{ title: 'Example task for {{target}}', description: 'Describe what done looks like.', type: 'chore', complexity: 'small', acceptance: ['It is done'] }],
  });
  writeAtomic(join(dir, 'agents', 'example.md'), `---\nname: ${name}-example\ndescription: An example agent from the ${name} plugin.\ntools: Read, Glob, Grep\n---\n\nYou are an example agent. Replace this prompt.\n`);
  writeAtomic(join(dir, 'README.md'), `# ${name}\n\nA sigil plugin.\n\n- Validate: \`sigil plugin validate .\`\n- Sign: \`sigil plugin sign . --key your.key.pem\`\n`);
  return dir;
}

/** Validate a plugin folder. Returns problems; empty means valid. */
export function validatePlugin(dir) {
  const problems = [];
  const m = readJSON(join(dir, MANIFEST), null);
  if (!m) return [`${MANIFEST} is missing or not valid JSON`];
  if (!isValidId(m.name || '')) problems.push('name must be lowercase letters, digits and dashes');
  if (!/^\d+\.\d+\.\d+/.test(m.version || '')) problems.push('version must be semver, like 1.0.0');
  if (!m.description) problems.push('description is required');
  const checkFile = (rel, what) => {
    const full = tryConfine(dir, rel);
    if (!full) problems.push(`${what} path escapes the plugin folder: ${rel}`);
    else if (!existsSync(full)) problems.push(`${what} file not found: ${rel}`);
    return full;
  };
  for (const r of m.recipes || []) {
    const full = checkFile(r, 'recipe');
    if (full && existsSync(full)) {
      const recipe = readJSON(full, null);
      for (const p of validateRecipe(recipe)) problems.push(`${r}: ${p}`);
    }
  }
  for (const a of m.agents || []) {
    const full = checkFile(a, 'agent');
    if (full && existsSync(full) && !/^---[\s\S]*?name:\s*\S+[\s\S]*?---/.test(readFileSync(full, 'utf8'))) problems.push(`${a}: agent files need frontmatter with a name`);
  }
  for (const [i, c] of (m.checks || []).entries()) {
    if (!c.name || !c.command) problems.push(`checks[${i}] needs a name and a command`);
    else {
      try {
        splitCommand(c.command);
      } catch (err) {
        problems.push(`checks[${i}] command: ${err.message}`);
      }
    }
  }
  try {
    hashTree(dir);
  } catch (err) {
    problems.push(err.message);
  }
  return problems;
}

function trustedKeys(root) {
  const dir = join(sigilDir(root), 'trusted-keys');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.pem')).map((f) => readFileSync(join(dir, f), 'utf8'));
}

/** Install a plugin into .sigil/plugins/<name>, after validation and signature checks. */
export function installPlugin(root, src, { allowUnsigned = false } = {}) {
  const dir = resolve(src);
  const problems = validatePlugin(dir);
  if (problems.length) throw new SigilError('PLUGIN_INVALID', `Plugin is invalid:\n- ${problems.join('\n- ')}`);
  const m = readJSON(join(dir, MANIFEST));
  const sig = verifyTree(dir, trustedKeys(root));
  if (!sig.ok && !allowUnsigned) {
    throw new SigilError('PLUGIN_UNTRUSTED', `Refusing to install ${m.name}: ${sig.reason}. Add the author's public key to .sigil/trusted-keys/ or use --allow-unsigned if you have reviewed the code.`);
  }
  const dest = join(sigilDir(root), 'plugins', m.name);
  rmSync(dest, { recursive: true, force: true });
  ensureDir(dest);
  cpSync(dir, dest, { recursive: true, filter: (s) => basename(s) !== '.git' });
  audit(root, 'user', 'plugin.install', { name: m.name, version: m.version, signed: sig.ok, reason: sig.ok ? null : sig.reason });
  return { name: m.name, version: m.version, signed: sig.ok, warning: sig.ok ? null : sig.reason };
}

export function listPlugins(root) {
  const dir = join(sigilDir(root), 'plugins');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ ...readJSON(join(dir, d.name, MANIFEST), { name: d.name }), signed: verifyTree(join(dir, d.name), trustedKeys(root)).ok }));
}

export function removePlugin(root, name) {
  if (!isValidId(name)) throw new SigilError('INVALID_NAME', 'Invalid plugin name.');
  const dest = join(sigilDir(root), 'plugins', name);
  if (!existsSync(dest)) throw new SigilError('NOT_FOUND', `Plugin ${name} is not installed.`);
  rmSync(dest, { recursive: true, force: true });
  audit(root, 'user', 'plugin.remove', { name });
}

/** Extra verification commands contributed by installed plugins. */
export function pluginChecks(root) {
  return listPlugins(root).flatMap((p) => (p.checks || []).map((c) => ({ ...c, plugin: p.name })));
}
