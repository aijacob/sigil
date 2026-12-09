import { join, basename } from 'node:path';
import { readdirSync, existsSync } from 'node:fs';
import { readJSON } from '../util/fs.js';
import { PACKAGE_ROOT } from '../version.js';
import { sigilDir } from '../core/config.js';
import { SigilError } from '../util/errors.js';
import { isValidId } from '../util/ids.js';

/**
 * Recipes are reusable, parameterised plans: "feature with tests",
 * "upgrade dependency", "perf sweep" and so on. Built-in recipes ship in
 * recipes/; projects add their own in .sigil/recipes/, and installed
 * plugins add theirs in .sigil/plugins/<name>/recipes/.
 */
function recipeDirs(root) {
  const dirs = [{ dir: join(PACKAGE_ROOT, 'recipes'), origin: 'built-in' }];
  if (root) {
    dirs.push({ dir: join(sigilDir(root), 'recipes'), origin: 'project' });
    const pluginsDir = join(sigilDir(root), 'plugins');
    if (existsSync(pluginsDir)) {
      for (const p of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (p.isDirectory()) dirs.push({ dir: join(pluginsDir, p.name, 'recipes'), origin: `plugin:${p.name}` });
      }
    }
  }
  return dirs;
}

export function listRecipes(root) {
  const out = new Map();
  for (const { dir, origin } of recipeDirs(root)) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const r = readJSON(join(dir, f), null);
      if (!r) continue;
      const name = r.name || basename(f, '.json');
      if (!isValidId(name)) continue;
      out.set(name, { ...r, name, origin, file: join(dir, f) });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function getRecipe(root, name) {
  const r = listRecipes(root).find((x) => x.name === name);
  if (!r) throw new SigilError('NOT_FOUND', `No recipe "${name}". See \`sigil recipe list\`.`);
  return r;
}

/** Validate a recipe object; returns a list of problems. */
export function validateRecipe(r) {
  const problems = [];
  if (!r || typeof r !== 'object') return ['recipe must be a JSON object'];
  if (!isValidId(r.name || '')) problems.push('name must be lowercase letters, digits and dashes');
  if (!r.description) problems.push('description is required');
  if (!Array.isArray(r.tasks) || !r.tasks.length) problems.push('tasks must be a non-empty array');
  for (const [i, t] of (r.tasks || []).entries()) {
    if (!t.title) problems.push(`tasks[${i}].title is required`);
    if (t.deps && !Array.isArray(t.deps)) problems.push(`tasks[${i}].deps must be an array`);
  }
  for (const [k, p] of Object.entries(r.params || {})) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)) problems.push(`param name "${k}" is invalid`);
    if (p && typeof p !== 'object') problems.push(`param "${k}" must be an object`);
  }
  return problems;
}

/**
 * Fill a recipe's {{param}} placeholders and return a brief and tasks.
 * @param {object} recipe
 * @param {Record<string, string>} params
 */
export function renderRecipe(recipe, params = {}) {
  const problems = validateRecipe(recipe);
  if (problems.length) throw new SigilError('RECIPE_INVALID', `Recipe ${recipe.name} is invalid: ${problems.join('; ')}`);
  const values = {};
  for (const [k, p] of Object.entries(recipe.params || {})) {
    const v = params[k] ?? p.default;
    if ((v === undefined || v === '') && p.required) throw new SigilError('RECIPE_PARAM', `Recipe ${recipe.name} needs --param ${k}=… (${p.description || k})`);
    values[k] = v ?? '';
  }
  const fill = (s) => String(s ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => values[k] ?? '');
  const tasks = recipe.tasks.map((t, i) => ({
    id: t.id || String(i + 1),
    title: fill(t.title),
    description: fill(t.description),
    type: t.type,
    complexity: t.complexity,
    files: (t.files || []).map(fill).filter(Boolean),
    acceptance: (t.acceptance || []).map(fill),
    deps: t.deps || [],
    specFirst: Boolean(t.specFirst),
    tier: t.tier || null,
  }));
  return { brief: fill(recipe.brief || recipe.description), tasks };
}
