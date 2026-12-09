const STOP = new Set('the a an and or of to in on for with from by is are be this that it as at into was were has have had not but if then so do does did can will just'.split(' '));

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/**
 * BM25 ranking over a small in-memory corpus. Lexical search is fast,
 * deterministic and explainable, which matters more here than fuzzy recall.
 * @template T
 * @param {T[]} docs
 * @param {(d: T) => string} textOf
 * @param {string} query
 * @returns {{ doc: T, score: number }[]}
 */
export function bm25(docs, textOf, query, { k1 = 1.4, b = 0.75 } = {}) {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !docs.length) return [];
  const toks = docs.map((d) => tokenize(textOf(d)));
  const avg = toks.reduce((s, t) => s + t.length, 0) / toks.length || 1;
  const df = new Map();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) || 0) + 1);
  const N = docs.length;
  const out = [];
  toks.forEach((t, i) => {
    const tf = new Map();
    for (const w of t) tf.set(w, (tf.get(w) || 0) + 1);
    let score = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg)));
    }
    if (score > 0) out.push({ doc: docs[i], score });
  });
  return out.sort((a, b2) => b2.score - a.score);
}

function trigrams(s) {
  const t = ` ${String(s).toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const set = new Set();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}

/** Trigram Jaccard similarity from 0 to 1, used to catch near-duplicates. */
export function similarity(a, b) {
  const A = trigrams(a);
  const B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();
}
