// Private file store for visit photos: outside server/uploads (which is served publicly), read back only
// through the signature-checked route in routes/visits.js. Root: PRIVATE_UPLOADS_DIR or server/uploads-private.
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const root = () => path.resolve(process.env.PRIVATE_UPLOADS_DIR || path.join(__dirname, '..', '..', 'uploads-private'));

// Absolute path for a stored relative path; refuses anything that escapes the root.
function absPath(rel) {
  const r = root();
  const abs = path.resolve(r, rel);
  if (!abs.startsWith(r + path.sep)) throw new Error('bad path');
  return abs;
}

// Saves a full-size (max 1600 px) and a thumbnail (max 360 px) webp. `uuid` is validated by lib/visits.isUuid.
async function saveVisitPhoto(buffer, uuid, takenAt) {
  const month = takenAt.toISOString().slice(0, 7).replace('-', '/');
  const dir = `visits/${month}`;
  fs.mkdirSync(absPath(dir), { recursive: true });
  const rel = `${dir}/${uuid}.webp`;
  const thumbRel = `${dir}/${uuid}_t.webp`;
  const img = sharp(buffer, { failOn: 'error' }).rotate();
  const info = await img.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(absPath(rel));
  try {
    await img.clone().resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toFile(absPath(thumbRel));
  } catch (e) {
    removeFiles([rel]);
    throw e;
  }
  return { path: rel, thumbPath: thumbRel, width: info.width, height: info.height, bytes: info.size };
}

function removeFiles(rels) {
  for (const rel of rels) {
    if (!rel) continue;
    try { fs.unlinkSync(absPath(rel)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

module.exports = { root, absPath, saveVisitPhoto, removeFiles };
