const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const M = require('../src/lib/storeMatch');

const vectors = require(path.join(__dirname, '..', '..', 'docs', 'store-match-vectors.json'));

for (const v of vectors.tokens) {
  test(`tokens: ${JSON.stringify(v.name)}`, () => assert.deepEqual(M.tokens(v.name), v.tokens));
}

for (const v of vectors.pairs) {
  test(`compare: ${v.why}`, () => {
    for (const [a, b] of [[v.a, v.b], [v.b, v.a]]) { // symmetric
      const r = M.compare(a, b);
      assert.equal(r.name, v.name);
      assert.equal(r.phone, v.phone);
      assert.equal(M.near(r), v.near);
    }
  });
}

const S = (id, name, extra = {}) => ({ id, name, ...extra });

test('findMatches: name, phone and nearby stores, best first, self excluded', () => {
  const stores = [
    S(1, 'Aling Nena Sari-Sari', { lat: 10.6765, lng: 122.9509 }),
    S(2, 'Bodega Uno', { lat: 10.676859, lng: 122.9509 }), // 40 m from the draft
    S(3, 'Lito Store', { phone: '09171234567' }),
    S(4, 'Far Away Mart', { lat: 10.7, lng: 123.0 }),
  ];
  const draft = { name: "Nena's Store", phone: '+63 917 123 4567', lat: 10.6765, lng: 122.9509 };
  const got = M.findMatches(draft, stores);
  assert.deepEqual(got.map((m) => m.store.id), [1, 3, 2]);
  assert.equal(got[0].name, 'same');
  assert.equal(got[0].distanceM, 0);
  assert.equal(got[1].phone, true);
  assert.equal(got[2].name, null);
  assert.ok(got[2].distanceM <= 75);
  assert.deepEqual(M.findMatches({ ...stores[0] }, stores).map((m) => m.store.id), [2]);
  assert.equal(M.findMatches(draft, stores, 1).length, 1);
});

test('duplicatePairs: name or phone, never closeness alone', () => {
  const stores = [
    S(1, 'Aling Nena', { lat: 10.6765, lng: 122.9509 }),
    S(2, 'Bodega Uno', { lat: 10.676859, lng: 122.9509 }),
    S(3, "Nena's Store"),
    S(4, 'Lito', { phone: '0917 555 0000' }),
    S(5, 'Rico Hardware', { phone: '+639175550000' }),
  ];
  const pairs = M.duplicatePairs(stores);
  assert.deepEqual(pairs.map((p) => [p.a.id, p.b.id]), [[1, 3], [4, 5]]);
  assert.equal(pairs[0].name, 'same');
  assert.equal(pairs[1].phone, true);
});

test('phoneKey keeps the last 10 digits and ignores short numbers', () => {
  assert.equal(M.phoneKey('+63 (917) 123-4567'), '9171234567');
  assert.equal(M.phoneKey('034 432 1234'), '0344321234');
  assert.equal(M.phoneKey('12-34'), null);
  assert.equal(M.phoneKey(null), null);
});
