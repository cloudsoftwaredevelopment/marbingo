// Units of measure (admin-managed list in the `units` table). Items store the unit's `code` as plain text.
// Pure helpers so validation is unit-testable.

const CODE_RE = /^[a-z][a-z0-9 ./-]{0,15}$/;
const MAX_NAME = 40;
const MAX_PLURAL = 20;

const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const normCode = (v) => clean(v).toLowerCase();

// English plural for a whole word ("roll" -> "rolls", "box" -> "boxes", "tray" -> "trays", "dozen" -> "dozens").
function pluralize(word) {
  if (/(s|x|z|ch|sh)$/i.test(word)) return word + 'es';
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

// Validates { name, code?, plural? } for create, or { name?, plural?, active? } for update (code is immutable).
// Create: a blank code is taken from the name ("Roll" -> "roll"); a blank plural is the English plural when the
// code is the whole word, otherwise the code itself (abbreviations like "doz" or "m" don't take an "s").
// Returns { fields, data }.
function parseUnit(b, partial) {
  const fields = {};
  const data = {};
  b = b || {};

  if (!partial || b.name !== undefined) {
    const name = clean(b.name);
    if (!name) fields.name = 'Enter the unit name.';
    else if (name.length > MAX_NAME) fields.name = `Use at most ${MAX_NAME} characters.`;
    else data.name = name;
  }

  if (!partial) {
    const code = normCode(clean(b.code) || data.name || '');
    if (!fields.name) {
      if (!CODE_RE.test(code)) {
        fields.code = 'Use 1-16 lowercase letters, digits, spaces, dots, dashes or slashes, starting with a letter.';
      } else data.code = code;
    }
  }

  if (!partial || b.plural !== undefined) {
    let plural = clean(b.plural);
    if (!plural && !partial && data.code) {
      plural = data.name && data.code === data.name.toLowerCase() ? pluralize(data.code) : data.code;
    }
    if (!plural) fields.plural = 'Enter the plural, for example rolls.';
    else if (plural.length > MAX_PLURAL) fields.plural = `Use at most ${MAX_PLURAL} characters.`;
    else data.plural = plural;
  }

  if (b.active !== undefined) data.active = b.active === true || b.active === 'true';
  return { fields, data };
}

module.exports = { parseUnit, pluralize, CODE_RE };
