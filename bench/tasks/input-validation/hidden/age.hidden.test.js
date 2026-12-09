import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAge } from '../src/age.js';

test('valid ages', () => {
  assert.equal(parseAge(0), 0);
  assert.equal(parseAge('150'), 150);
});
test('invalid ages throw TypeError', () => {
  for (const bad of ['abc', '', null, undefined, -1, 151, 12.5, NaN, {}, '12abc']) {
    assert.throws(() => parseAge(bad), TypeError, String(bad));
  }
});
