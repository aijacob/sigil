import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BIN_PATH = join(PACKAGE_ROOT, 'bin', 'sigil.js');
/** Where sigil installs from: this GitHub repository, as `npm install -g` and `npx` accept it. */
export const INSTALL_SPEC = 'github:aijacob/sigil';
export const VERSION = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
