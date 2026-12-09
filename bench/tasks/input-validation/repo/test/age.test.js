import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAge } from '../src/age.js';

test('parses numbers and numeric strings', () => {
  assert.equal(parseAge(30), 30);
  assert.equal(parseAge('42'), 42);
});
