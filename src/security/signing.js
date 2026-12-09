import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { join, relative } from 'node:path';
import { readFileSync, writeFileSync, lstatSync, readdirSync, chmodSync, openSync, fstatSync, closeSync, constants } from 'node:fs';
import { sha256, canonicalJSON } from '../util/hash.js';
import { toPosix, ensureDir } from '../util/fs.js';
import { SigilError } from '../util/errors.js';

export const SIGNATURE_FILE = 'SIGNATURE.json';

/** Generate an Ed25519 key pair for signing plugins and releases. */
export function generateKeys(outDir, name = 'sigil') {
  ensureDir(outDir);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const priv = join(outDir, `${name}.key.pem`);
  const pub = join(outDir, `${name}.pub.pem`);
  writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  try {
    chmodSync(priv, 0o600);
  } catch {
    /* best effort on platforms without POSIX modes */
  }
  writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }));
  return { privateKeyPath: priv, publicKeyPath: pub };
}

/**
 * Hash every file in a folder. Symlinks are refused: a signed package
 * must not be able to point outside itself.
 */
/** Read a regular file through one handle that refuses symlinks, so the file cannot be swapped between check and read. */
function readRegularFile(full, rel) {
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!fstatSync(fd).isFile()) throw new SigilError('NOT_FILE', `Not a regular file in signed package: ${rel}`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function hashTree(dir) {
  const files = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(d, e.name);
      const rel = toPosix(relative(dir, full));
      if (lstatSync(full).isSymbolicLink()) throw new SigilError('SYMLINK', `Symlinks are not allowed in signed packages: ${rel}`);
      if (e.isDirectory()) {
        if (e.name === '.git') continue;
        walk(full);
      } else if (e.isFile() && rel !== SIGNATURE_FILE) {
        files[rel] = sha256(readRegularFile(full, rel));
      }
    }
  };
  walk(dir);
  return files;
}

/** Sign a folder: writes SIGNATURE.json with file hashes, public key and signature. */
export function signTree(dir, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  const pub = createPublicKey(key).export({ type: 'spki', format: 'pem' });
  const files = hashTree(dir);
  const payload = canonicalJSON({ files, publicKey: pub });
  const signature = sign(null, Buffer.from(payload), key).toString('base64');
  const doc = { algorithm: 'ed25519', signedAt: new Date().toISOString(), files, publicKey: pub, signature };
  writeFileSync(join(dir, SIGNATURE_FILE), JSON.stringify(doc, null, 2) + '\n');
  return doc;
}

/**
 * Verify a signed folder. Checks the signature itself, that every file
 * matches its hash, that no file was added or removed, and (when given)
 * that the signer is one of the trusted public keys.
 * @returns {{ ok: boolean, reason?: string, publicKey?: string }}
 */
export function verifyTree(dir, trustedKeys = null) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(join(dir, SIGNATURE_FILE), 'utf8'));
  } catch {
    return { ok: false, reason: 'no SIGNATURE.json (the package is unsigned)' };
  }
  if (doc.algorithm !== 'ed25519' || !doc.publicKey || !doc.signature || !doc.files) return { ok: false, reason: 'SIGNATURE.json is malformed' };
  let pubKey;
  try {
    pubKey = createPublicKey(doc.publicKey);
  } catch {
    return { ok: false, reason: 'the public key in SIGNATURE.json is invalid' };
  }
  const payload = canonicalJSON({ files: doc.files, publicKey: doc.publicKey });
  let valid = false;
  try {
    valid = verify(null, Buffer.from(payload), pubKey, Buffer.from(doc.signature, 'base64'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'the signature does not match' };
  let actual;
  try {
    actual = hashTree(dir);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  for (const [f, h] of Object.entries(doc.files)) {
    if (actual[f] !== h) return { ok: false, reason: actual[f] ? `${f} was modified after signing` : `${f} is missing` };
  }
  for (const f of Object.keys(actual)) if (!(f in doc.files)) return { ok: false, reason: `${f} was added after signing` };
  if (trustedKeys) {
    const norm = (k) => createPublicKey(k).export({ type: 'spki', format: 'der' }).toString('base64');
    const signer = norm(doc.publicKey);
    if (!trustedKeys.some((k) => norm(k) === signer)) return { ok: false, reason: 'signed by a key that is not in your trusted keys', publicKey: doc.publicKey };
  }
  return { ok: true, publicKey: doc.publicKey };
}
