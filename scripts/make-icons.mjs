// Renders the PNG icons from web/public/icon.svg (uses the Playwright that is already installed).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const svg = readFileSync('web/public/icon.svg', 'utf8');
const browser = await chromium.launch();
for (const [name, size, pad] of [['icon-192', 192, 0], ['icon-512', 512, 0], ['icon-180', 180, 0], ['icon-maskable', 512, 0.12]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const inner = Math.round(size * (1 - pad * 2));
  await page.setContent(`<body style="margin:0;background:#12805C;display:grid;place-items:center;height:100vh"><div style="width:${inner}px;height:${inner}px">${svg}</div></body>`);
  await page.screenshot({ path: `web/public/${name}.png`, omitBackground: pad === 0 && name !== 'icon-180' });
  await page.close();
}
await browser.close();
console.log('icons written');
