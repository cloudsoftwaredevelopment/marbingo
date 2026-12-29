import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_PASSWORD, makeTempPassword } from '../src/lib/tempPassword.js';

test('a temporary password is 8 letters then 4 digits, without look-alikes', () => {
  for (let i = 0; i < 500; i++) assert.match(makeTempPassword(), /^[bcdfghjkmnpqrstvwxyz]{8}[2-9]{4}$/);
});

test('it is long enough for the server and different every time', () => {
  const made = new Set(Array.from({ length: 500 }, () => makeTempPassword()));
  assert.equal(made.size, 500);
  for (const p of made) assert.ok(p.length >= MIN_PASSWORD);
});

test('every random value maps to a character', () => {
  assert.equal(makeTempPassword((n) => new Uint32Array(n)), 'bbbbbbbb2222');
  assert.equal(makeTempPassword((n) => new Uint32Array(n).fill(0xffffffff)).length, 12);
});
