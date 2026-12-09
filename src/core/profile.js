import { join, extname } from 'node:path';
import { readJSON, readText, walkFiles, writeJSON, exists, fileSize } from '../util/fs.js';
import { risksForPaths } from '../plan/risk.js';
import { sigilDir } from './config.js';

const LANG_BY_EXT = {
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript', '.mts': 'TypeScript', '.cts': 'TypeScript',
  '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.rb': 'Ruby',
  '.php': 'PHP', '.cs': 'C#', '.swift': 'Swift', '.c': 'C', '.h': 'C', '.cpp': 'C++', '.hpp': 'C++',
  '.vue': 'Vue', '.svelte': 'Svelte', '.dart': 'Dart', '.scala': 'Scala', '.ex': 'Elixir', '.exs': 'Elixir',
  '.sql': 'SQL', '.sh': 'Shell', '.html': 'HTML', '.css': 'CSS', '.scss': 'CSS',
};

const FRAMEWORKS = {
  react: 'React', next: 'Next.js', vue: 'Vue', nuxt: 'Nuxt', svelte: 'Svelte', '@sveltejs/kit': 'SvelteKit',
  express: 'Express', fastify: 'Fastify', koa: 'Koa', '@nestjs/core': 'NestJS', hono: 'Hono',
  'react-native': 'React Native', electron: 'Electron', prisma: 'Prisma', '@prisma/client': 'Prisma',
  'drizzle-orm': 'Drizzle', sequelize: 'Sequelize', typeorm: 'TypeORM', mongoose: 'Mongoose',
  vitest: 'Vitest', jest: 'Jest', mocha: 'Mocha', playwright: 'Playwright', '@playwright/test': 'Playwright',
  tailwindcss: 'Tailwind CSS', astro: 'Astro', remix: 'Remix', '@remix-run/node': 'Remix',
  django: 'Django', flask: 'Flask', fastapi: 'FastAPI', sqlalchemy: 'SQLAlchemy', pytest: 'pytest',
};

function nodePM(root) {
  if (exists(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (exists(join(root, 'yarn.lock'))) return 'yarn';
  if (exists(join(root, 'bun.lockb')) || exists(join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

function scriptCmd(pm, script) {
  if (script === 'test') return pm === 'npm' ? 'npm test' : `${pm} test`;
  return pm === 'npm' ? `npm run ${script}` : `${pm} run ${script}`;
}

function detectNode(root, files, profile) {
  const pkg = readJSON(join(root, 'package.json'), null);
  if (!pkg) return;
  const pm = nodePM(root);
  profile.packageManagers.push(pm);
  const scripts = pkg.scripts || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  for (const name of Object.keys(deps)) if (FRAMEWORKS[name]) profile.frameworks.push(FRAMEWORKS[name]);
  const placeholderTest = /no test specified/.test(scripts.test || '');
  if (scripts.test && !placeholderTest) profile.commands.test.push(scriptCmd(pm, 'test'));
  for (const s of ['lint', 'eslint']) if (scripts[s]) { profile.commands.lint.push(scriptCmd(pm, s)); break; }
  for (const s of ['typecheck', 'type-check', 'types', 'tsc', 'check-types']) if (scripts[s]) { profile.commands.typecheck.push(scriptCmd(pm, s)); break; }
  if (!profile.commands.typecheck.length && exists(join(root, 'tsconfig.json'))) profile.commands.typecheck.push('npx tsc --noEmit');
  if (scripts.build) profile.commands.build.push(scriptCmd(pm, 'build'));
  if (scripts.format || scripts.prettier) profile.conventions.push('Formatter script present');
  if (files.some((f) => /(^|\/)(\.eslintrc|eslint\.config)/.test(f))) profile.conventions.push('ESLint configured');
  if (files.some((f) => /(^|\/)\.prettierrc|prettier\.config/.test(f))) profile.conventions.push('Prettier configured');
  const ts = readText(join(root, 'tsconfig.json'), '');
  if (/"strict"\s*:\s*true/.test(ts)) profile.conventions.push('TypeScript strict mode');
  if (pkg.type === 'module') profile.conventions.push('ES modules');
}

function detectPython(root, files, profile) {
  const pyproject = readText(join(root, 'pyproject.toml'), '');
  const reqs = files.filter((f) => /^requirements[^/]*\.txt$/.test(f)).map((f) => readText(join(root, f), '')).join('\n');
  if (!pyproject && !reqs && !exists(join(root, 'setup.py'))) return;
  const all = (pyproject + '\n' + reqs).toLowerCase();
  profile.packageManagers.push(exists(join(root, 'uv.lock')) ? 'uv' : exists(join(root, 'poetry.lock')) ? 'poetry' : 'pip');
  for (const name of ['django', 'flask', 'fastapi', 'sqlalchemy', 'pytest']) if (all.includes(name)) profile.frameworks.push(FRAMEWORKS[name]);
  const hasTests = files.some((f) => /(^|\/)(tests?\/|test_[^/]*\.py$|[^/]*_test\.py$)/.test(f));
  if (all.includes('pytest') || hasTests) profile.commands.test.push('python -m pytest -q');
  if (all.includes('ruff') || exists(join(root, 'ruff.toml'))) profile.commands.lint.push('ruff check .');
  else if (all.includes('flake8')) profile.commands.lint.push('python -m flake8');
  if (all.includes('mypy')) profile.commands.typecheck.push('python -m mypy .');
  else if (all.includes('pyright')) profile.commands.typecheck.push('pyright');
}

function detectOthers(root, files, profile) {
  if (exists(join(root, 'go.mod'))) {
    profile.packageManagers.push('go');
    profile.commands.test.push('go test ./...');
    profile.commands.lint.push('go vet ./...');
    profile.commands.build.push('go build ./...');
  }
  if (exists(join(root, 'Cargo.toml'))) {
    profile.packageManagers.push('cargo');
    profile.commands.test.push('cargo test');
    profile.commands.lint.push('cargo clippy');
    profile.commands.build.push('cargo build');
  }
  if (exists(join(root, 'Gemfile'))) {
    profile.packageManagers.push('bundler');
    if (files.some((f) => f.startsWith('spec/'))) profile.commands.test.push('bundle exec rspec');
    else if (files.some((f) => f.startsWith('test/'))) profile.commands.test.push('bundle exec rake test');
  }
  if (exists(join(root, 'pom.xml'))) {
    profile.packageManagers.push('maven');
    profile.commands.test.push('mvn -q test');
  } else if (files.some((f) => /^build\.gradle(\.kts)?$/.test(f))) {
    profile.packageManagers.push('gradle');
    profile.commands.test.push(exists(join(root, 'gradlew')) ? './gradlew test' : 'gradle test');
  }
  if (exists(join(root, 'composer.json'))) {
    profile.packageManagers.push('composer');
    if (exists(join(root, 'phpunit.xml')) || exists(join(root, 'phpunit.xml.dist'))) profile.commands.test.push('vendor/bin/phpunit');
  }
  if (files.some((f) => f.endsWith('.csproj') || f.endsWith('.sln'))) {
    profile.packageManagers.push('dotnet');
    profile.commands.test.push('dotnet test');
    profile.commands.build.push('dotnet build');
  }
}

/**
 * Scan a repository and build its profile: languages, stack, commands,
 * conventions, risky areas and any existing Claude Code setup.
 * @param {string} root
 */
export function scanRepo(root) {
  const files = walkFiles(root);
  const languages = {};
  for (const f of files) {
    const lang = LANG_BY_EXT[extname(f).toLowerCase()];
    if (lang) languages[lang] = (languages[lang] || 0) + 1;
  }
  const profile = {
    schema: 1,
    scannedAt: new Date().toISOString(),
    fileCount: files.length,
    languages: Object.fromEntries(Object.entries(languages).sort((a, b) => b[1] - a[1])),
    primaryLanguage: Object.entries(languages).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Unknown',
    packageManagers: [],
    frameworks: [],
    commands: { test: [], lint: [], typecheck: [], build: [] },
    conventions: [],
    sourceDirs: [],
    testDirs: [],
    riskyAreas: {},
    largeFiles: [],
    hasCodeowners: files.some((f) => /(^|\/)CODEOWNERS$/.test(f)),
    claude: {
      claudeMd: exists(join(root, 'CLAUDE.md')),
      agents: files.filter((f) => /^\.claude\/agents\/[^/]+\.md$/.test(f)),
      skills: files.filter((f) => /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(f)),
      commands: files.filter((f) => /^\.claude\/commands\/.+\.md$/.test(f)),
      mcpJson: exists(join(root, '.mcp.json')),
    },
  };
  detectNode(root, files, profile);
  detectPython(root, files, profile);
  detectOthers(root, files, profile);
  profile.frameworks = [...new Set(profile.frameworks)];
  profile.conventions = [...new Set(profile.conventions)];
  if (exists(join(root, '.editorconfig'))) profile.conventions.push('EditorConfig');

  const topDirs = new Map();
  for (const f of files) {
    const top = f.includes('/') ? f.slice(0, f.indexOf('/')) : null;
    if (top && !top.startsWith('.')) topDirs.set(top, (topDirs.get(top) || 0) + 1);
  }
  for (const [dir] of [...topDirs.entries()].sort((a, b) => b[1] - a[1])) {
    if (/^(tests?|spec|__tests__|e2e)$/i.test(dir)) profile.testDirs.push(dir);
    else if (/^(src|lib|app|packages|server|client|api|cmd|internal|pkg|components|pages)$/i.test(dir)) profile.sourceDirs.push(dir);
  }
  for (const f of files) {
    for (const cat of risksForPaths([f])) {
      (profile.riskyAreas[cat] ||= []);
      if (profile.riskyAreas[cat].length < 15) profile.riskyAreas[cat].push(f);
    }
  }
  profile.largeFiles = files
    .map((f) => ({ file: f, bytes: fileSize(join(root, f)) }))
    .filter((x) => x.bytes > 200_000)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 10);
  return profile;
}

export function profilePath(root) {
  return join(sigilDir(root), 'profile.json');
}

export function saveProfile(root, profile) {
  writeJSON(profilePath(root), profile);
}

export function loadProfile(root) {
  return readJSON(profilePath(root), null);
}

/** All verification commands from the profile, flattened. */
export function profileCommands(profile) {
  if (!profile) return [];
  const c = profile.commands || {};
  return [...new Set([...(c.test || []), ...(c.lint || []), ...(c.typecheck || []), ...(c.build || [])])];
}
