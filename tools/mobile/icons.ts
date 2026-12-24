// pnpm mobile:icons — the phone app's launcher icons, drawn from the one app logo (01 §7, 02「手机端图标」):
//   reference/src/v5/logo.svg → apps/mobile/ios/…/AppIcon.appiconset   (square, no alpha: iOS rounds the corners itself)
//                             → apps/mobile/android/…/res/mipmap-*     (adaptive layers, plus the plain icon for Android 7)
// The PNGs are committed (Xcode and Gradle read them straight from the project); rerun after the logo changes.
// Draws with the installed Google Chrome, like the design images (docs/03).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(import.meta.dirname, '../..');
const LOGO = path.join(ROOT, 'reference/src/v5/logo.svg');
const IOS = path.join(ROOT, 'apps/mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset');
const RES = path.join(ROOT, 'apps/mobile/android/app/src/main/res');

/** The logo's body: a rounded square of 824 at (100, 100) on the 1024 canvas. */
const BODY = { at: 100, size: 824 };
/** An adaptive layer is 108dp and launchers show at most the middle 72dp; the body fills those 72dp. */
const LAYER = { dp: 108, shown: 72 };
/** Android's densities; the plain icon is 48dp. */
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

/** Replaces and insists it matched, so a redrawn logo fails here instead of giving a wrong icon. */
function swap(src: string, from: RegExp, to: string) {
  if (!from.test(src))
    throw new Error(`logo.svg 里找不到 ${from}，图标原稿的结构变了，要跟着改这个脚本`);
  return src.replace(from, to);
}

const logo = fs.readFileSync(LOGO, 'utf8');
const [, open, defs, body, marks] =
  /^([\s\S]*?<svg[^>]*>)([\s\S]*?<\/defs>)([\s\S]*?)(<!-- 代码括号[\s\S]*)<\/svg>\s*$/.exec(logo) ??
  [];
if (!open || !defs || !body || !marks) throw new Error('logo.svg 的结构变了，要跟着改这个脚本');

const svg = (from: number, size: number, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${from} ${from} ${size} ${size}">${content}</svg>`;

/** The body's colours without its rounded corners, shadow and edge, running on past the body on every side.
 *  The gradients are pinned to the body's own box first, so inside it they look exactly as in the logo. */
function backdrop() {
  const pin = (src: string, id: string, height: number) =>
    swap(
      src,
      new RegExp(`id="${id}"`),
      `id="${id}" gradientUnits="userSpaceOnUse" gradientTransform="translate(${BODY.at} ${BODY.at}) scale(${BODY.size} ${height})"`,
    );
  let d = defs!;
  for (const id of ['bg', 'hl', 'glow']) d = pin(d, id, BODY.size);
  d = pin(d, 'sheen', BODY.size / 2);
  const whole = 'x="-500" y="-500" width="2024"';
  const fills = ['bg', 'hl', 'glow'].map(
    (id) => `<rect ${whole} height="2024" fill="url(#${id})"/>`,
  );
  // The sheen covers the top half only, down to the middle of the canvas.
  return `${d}${fills.join('')}<rect ${whole} height="1012" fill="url(#sheen)"/>`;
}

const layerSize = (BODY.size * LAYER.dp) / LAYER.shown;
const layerFrom = BODY.at + BODY.size / 2 - layerSize / 2;
const art = {
  ios: svg(BODY.at, BODY.size, `${backdrop()}${marks}`),
  background: svg(layerFrom, layerSize, backdrop()),
  foreground: svg(layerFrom, layerSize, `${defs}${marks}`),
  // Themed icons (Android 13) take only the shape and colour it themselves: no shadow or glow.
  monochrome: svg(layerFrom, layerSize, `${defs}${swap(marks, /filter="url\(#\w+\)"/g, '')}`),
  plain: logo,
};

// Drawn by the CPU: the GPU rounds a pixel differently now and then, and every rerun would show up as a change.
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu'] });
// One size for every image: resizing between shots makes Chrome repeat a strip of the top at the bottom.
const page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });

async function draw(source: string, px: number, file: string, opaque: boolean) {
  await page.setContent(
    `<style>html,body{margin:0;overflow:hidden}img{display:block;width:${px}px;height:${px}px}</style>` +
      `<img src="data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}">`,
  );
  await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const png = await page.screenshot({
    omitBackground: !opaque,
    clip: { x: 0, y: 0, width: px, height: px },
  });
  // PNG colour type (byte 25): 2 is RGB, 6 is RGBA. The App Store turns down an icon with an alpha channel.
  if (opaque && png[25] !== 2) throw new Error(`${path.basename(file)} 带透明通道，iOS 图标不能带`);
  fs.writeFileSync(file, png);
}

try {
  const { images } = JSON.parse(fs.readFileSync(path.join(IOS, 'Contents.json'), 'utf8')) as {
    images: { size: string; scale: string; filename: string }[];
  };
  const ios = new Map(images.map((i) => [i.filename, parseFloat(i.size) * parseInt(i.scale)]));
  for (const [name, px] of ios) await draw(art.ios, px, path.join(IOS, name), true);

  for (const [density, scale] of Object.entries(DENSITIES)) {
    const dir = path.join(RES, `mipmap-${density}`);
    await draw(art.plain, 48 * scale, path.join(dir, 'ic_launcher.png'), false);
    const px = LAYER.dp * scale;
    await draw(art.background, px, path.join(dir, 'ic_launcher_background.png'), true);
    await draw(art.foreground, px, path.join(dir, 'ic_launcher_foreground.png'), false);
    await draw(art.monochrome, px, path.join(dir, 'ic_launcher_monochrome.png'), false);
  }
  console.log(
    `手机端图标：iOS ${ios.size} 张，安卓 ${Object.keys(DENSITIES).length} 种密度各 4 张`,
  );
} finally {
  await browser.close();
}
