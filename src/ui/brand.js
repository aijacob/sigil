/**
 * The sigil mark: a seal holding a sprout. The curl is new work unfolding,
 * the check is proof, and the three dots are the checks every task passes
 * (tests, independent review, claim check). Static markup with no user
 * data, so it is safe to inline anywhere. Colours default to CSS so the
 * mark follows light and dark themes.
 */
const STEM = 'M50 80 L50 34 C50 21 67 19 67 31 C67 40 56.5 41 56.5 33 C56.5 28 61 27 62 30.5';
const CHECK = 'M29 46 L50 69 L77 36';
const BASE = 'M38 80 L62 80';

function glyph(ink, accent, width) {
  const s = `fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<path d="${STEM}" stroke="${ink}" ${s}/><path d="${BASE}" stroke="${ink}" ${s}/>`
    + `<circle cx="27" cy="43.6" r="3.3" stroke="${ink}" ${s}/><path d="${CHECK}" stroke="${accent}" ${s}/>`
    + `<circle cx="68" cy="58" r="2.5" fill="${accent}"/><circle cx="68" cy="65.5" r="2.5" fill="${accent}"/><circle cx="68" cy="73" r="2.5" fill="${accent}"/>`;
}

/** The mark on its violet tile, which stays legible at icon sizes in both themes. */
export function markSVG({ size = 20, title = '' } = {}) {
  const label = title ? `role="img" aria-label="${title}"` : 'aria-hidden="true"';
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 100 100" ${label} focusable="false">${tile()}</svg>`;
}

function tile() {
  return '<rect width="100" height="100" rx="23" fill="#5b4bd6"/>'
    + `<g transform="translate(50 50) scale(.86) translate(-50 -56)">${glyph('#fbfaf7', '#fbfaf7', 6.5)}</g>`;
}

/** A favicon link: the mark on a violet tile, as a data URI. */
export function faviconLink() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${tile()}</svg>`;
  return `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}">`;
}
