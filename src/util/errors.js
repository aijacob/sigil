/**
 * A typed error with a stable code, so callers and tests can branch on
 * the code instead of matching message text.
 */
export class SigilError extends Error {
  /**
   * @param {string} code  Stable machine-readable code, e.g. "PATH_ESCAPE".
   * @param {string} message Human-readable explanation.
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SigilError';
    this.code = code;
    this.details = details;
  }
}

/** @param {unknown} err */
export function isSigilError(err, code) {
  return err instanceof SigilError && (code === undefined || err.code === code);
}
