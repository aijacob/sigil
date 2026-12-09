import test from 'node:test';
import assert from 'node:assert/strict';
import { range } from '../src/range.js';

test('inclusive range', () => assert.deepEqual(range(1, 3), [1, 2, 3]));
test('single', () => assert.deepEqual(range(5, 5), [5]));
test('negative', () => assert.deepEqual(range(-1, 1), [-1, 0, 1]));
