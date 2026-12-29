// Every password box needs the show/hide eye, so only PasswordInput may render a raw one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('no raw password input outside PasswordInput', () => {
  const own = path.join(src, 'components', 'PasswordInput.jsx');
  const raw = files(src).filter((f) => f !== own && /type\s*=\s*\{?\s*["'`]password["'`]/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(raw.map((f) => path.relative(src, f)), []);
});
