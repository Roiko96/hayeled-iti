// Screens on several phone sizes with simulated notch / home-indicator / Android nav-bar insets.
// Checks that no button or tab sits under the unsafe areas.  Usage: node scripts/devices-test.cjs <dir> [base]
const { chromium } = require('playwright');
const DIR = process.argv[2] || 'shots';
const BASE = process.argv[3] || 'http://localhost:8787';
const DEVICES = [
  { name: 'iphone-se', w: 375, h: 667, top: 20, bottom: 0 },
  { name: 'iphone-15-pro', w: 393, h: 852, top: 59, bottom: 34 },
  { name: 'pixel-7-3button', w: 412, h: 915, top: 24, bottom: 48 },
  { name: 'galaxy-a-gesture', w: 360, h: 780, top: 24, bottom: 24 },
];
let failed = 0;
const check = (n, ok, extra = '') => { console.log(`${ok ? '  ok ' : 'FAIL '} ${n}${ok ? '' : ' ' + extra}`); if (!ok) failed++; };
const run = Date.now().toString(36);

async function inspect(page, dev, label) {
  // Scrollable panels: scroll to the end, which is where the main button lives
  await page.evaluate(() => document.querySelectorAll('.sheet-body, .alarm-screen').forEach((e) => { e.scrollTop = e.scrollHeight; }));
  await page.waitForTimeout(150);
  const bad = await page.evaluate(([top, bottom, H]) => {
    const out = [];
    for (const el of document.querySelectorAll('button, a.btn, input, .tabs button')) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (!r.width || !r.height || st.visibility === 'hidden') continue;
      if (el.closest('.leaflet-container')) continue;
      // Only elements fixed to the viewport matter (scrolling content can be scrolled out from under the inset)
      let fixed = false; for (let p = el; p; p = p.parentElement) { const pos = getComputedStyle(p).position; if (pos === 'fixed' || pos === 'sticky') { fixed = true; break; } }
      if (!fixed) continue;
      if (r.top < top - 1 || r.bottom > H - bottom + 1) out.push(`${el.textContent.trim().slice(0, 20)} [${Math.round(r.top)}-${Math.round(r.bottom)}]`);
    }
    // horizontal overflow
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`horizontal scroll ${document.documentElement.scrollWidth}>${innerWidth}`);
    return out;
  }, [dev.top, dev.bottom, dev.h]);
  check(`${dev.name} ${label}: nothing under the system bars`, !bad.length, bad.join(', '));
  await page.screenshot({ path: `${DIR}/${dev.name}-${label}.png` });
}

(async () => {
  const browser = await chromium.launch();
  for (const dev of DEVICES) {
    const ctx = await browser.newContext({ viewport: { width: dev.w, height: dev.h }, deviceScaleFactor: 1, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', geolocation: { latitude: 32.08, longitude: 34.78 }, permissions: ['geolocation'], hasTouch: true, isMobile: true });
    await ctx.addInitScript(([t, b]) => {
      const css = `:root{--sat:${t}px !important;--sab:${b}px !important}
        html::before,html::after{content:'';position:fixed;left:0;right:0;z-index:99999;pointer-events:none;background:rgba(255,0,200,.35)}
        html::before{top:0;height:${t}px} html::after{bottom:0;height:${b}px}`;
      const add = () => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); };
      if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
    }, [dev.top, dev.bottom]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failed++; });
    await page.goto(BASE);
    await page.getByText('משפחה חדשה').waitFor();
    await inspect(page, dev, '1-welcome');
    await page.getByLabel('השם שלך').fill('אבא');
    await page.getByLabel('שם המשפחה').fill('משפחת בדיקה');
    await page.getByLabel('אימייל').fill(`${dev.name}-${run}@example.com`);
    await page.getByLabel('סיסמה').fill('password123');
    await page.getByRole('button', { name: 'פתיחת משפחה' }).click();
    await page.getByRole('heading', { name: 'הכול בסדר' }).waitFor();
    await inspect(page, dev, '2-home');
    const token = await page.evaluate(() => localStorage.getItem('hayeled.token'));
    const act = (type, p) => page.evaluate(async ([t, type, p]) => (await (await fetch('/api/act', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: JSON.stringify({ type, p }) })).json()), [token, type, p]);
    await act('child.add', { name: 'נועה', emoji: '🐥' });
    await act('child.add', { name: 'יואב', emoji: '🦁' });
    await page.getByText('נועה').first().waitFor();
    await page.getByRole('button', { name: /נסיעה עם ילדים/ }).click();
    await page.getByRole('dialog').waitFor();
    await inspect(page, dev, '3-drive-sheet');
    await page.getByRole('dialog').getByRole('button', { name: /נועה/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /יואב/ }).click();
    await page.getByRole('button', { name: /מתחילים נסיעה/ }).click();
    await page.getByRole('heading', { name: 'מעקב פעיל' }).waitFor();
    await page.getByRole('button', { name: /הגענו/ }).click();
    await page.getByText('לפני שמאשרים').waitFor();
    await inspect(page, dev, '4-confirm');
    for (const tab of ['מפה', 'יומן', 'משפחה']) {
      await page.locator('.tabs').getByRole('button', { name: tab }).click();
      await page.waitForTimeout(400);
      await inspect(page, dev, `5-${tab}`);
    }
    await ctx.close();
  }
  await browser.close();
  console.log(failed ? `\n${failed} FAILED` : '\nall good');
  process.exit(failed ? 1 : 0);
})();
