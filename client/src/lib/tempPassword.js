// Temporary passwords a manager reads out or sends to a staff member (Admin → Users → Reset password).
// 8 letters then 4 digits, so a phone keyboard switches only once. No vowels (no accidental words) and
// no look-alikes (l, 0, 1).
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
const DIGITS = '23456789';

export const MIN_PASSWORD = 8; // the server's rule (server/src/routes/users.js)

export function makeTempPassword(random = (n) => crypto.getRandomValues(new Uint32Array(n))) {
  return [...random(12)].map((r, i) => (i < 8 ? LETTERS[r % LETTERS.length] : DIGITS[r % DIGITS.length])).join('');
}
