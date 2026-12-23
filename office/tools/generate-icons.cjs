// Makes every icon for the web manifest and the Office app from the official logo.
//   node office/tools/generate-icons.cjs      (needs server/node_modules: cd server && npm ci)
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..', '..');
const sharp = require(path.join(root, 'server', 'node_modules', 'sharp'));
const LOGO = path.join(root, 'client', 'public', 'logo.png');
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

async function icon(file, size, share, background) {
  const px = Math.round(size * share);
  const logo = await sharp(LOGO).resize(px, px, { fit: 'contain', background: CLEAR }).png().toBuffer();
  let img = sharp({ create: { width: size, height: size, channels: 4, background } }).composite([{ input: logo, gravity: 'centre' }]);
  if (background.alpha === 1) img = sharp(await img.png().toBuffer()).flatten({ background });
  const out = path.join(root, file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await img.png({ compressionLevel: 9 }).toFile(out);
}

(async () => {
  await icon('client/public/icon-192.png', 192, 0.86, WHITE);
  await icon('client/public/icon-512.png', 512, 0.86, WHITE);
  await icon('client/public/icon-maskable-512.png', 512, 0.6, WHITE); // safe zone: the middle 80%
  const res = 'office/app/src/main/res';
  // Adaptive icon foreground is 108dp; only the middle 66dp is always visible.
  for (const [d, px] of [['mdpi', 108], ['hdpi', 162], ['xhdpi', 216], ['xxhdpi', 324], ['xxxhdpi', 432]]) {
    await icon(`${res}/mipmap-${d}/ic_launcher_foreground.png`, px, 0.52, CLEAR);
  }
  await icon(`${res}/drawable-nodpi/splash.png`, 512, 0.7, CLEAR);
  await icon('office/store/play-icon-512.png', 512, 0.8, WHITE); // Play Console store icon
})();
