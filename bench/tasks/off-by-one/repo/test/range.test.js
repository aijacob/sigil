import test from 'node:test';
import assert from 'node:assert/strict';
import { range } from '../src/range.js';

test('range of one element', () => assert.deepEqual(range(2, 2), [2]));
