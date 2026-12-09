import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getDisplayName, getUserName } from '../src/user.js';

test('new name works', () => assert.equal(getDisplayName({ first: 'Ada', last: 'Lovelace' }), 'Ada Lovelace'));
test('old name is an alias', () => assert.equal(getUserName, getDisplayName));
test('callers use the new name', () => assert.ok(readFileSync(new URL('../src/greet.js', import.meta.url), 'utf8').includes('getDisplayName')));
