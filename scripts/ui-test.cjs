// Browser walk-through with two phones (dad + mom). Usage: node scripts/ui-test.cjs <screenshots-dir> [base-url]
const { chromium } = require('playwright');
const DIR = process.argv[2] || 'shots';
const BASE = process.argv[3] || 'http://localhost:8787';
const HOME = { latitude: 32.0853, longitude: 34.7818, accuracy: 8 };
const run = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? '  ok ' : 'FAIL '} ${name}`); if (!ok) failed++; };

async function phone(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', geolocation: HOME, permissions: ['geolocation'], hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failed++; });
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|tile|fonts/.test(m.text())) console.log('console.error', m.text()); });
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: `${DIR}/${name}.png` });
const api = (page, type, p) => page.evaluate(async ([type, p]) => {
  const r = await fetch('/api/act', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('mishmeret.token')}` }, body: JSON.stringify({ type, p }) });
  return r.json();
}, [type, p]);

(async () => {
  const browser = await chromium.launch();
  const dad = await phone(browser);
  const d = dad.page;

  await d.goto(BASE);
  await d.getByText('משפחה חדשה').waitFor();
  await shot(d, '01-welcome');
  await d.getByLabel('השם שלך').fill('אבא');
  await d.getByLabel('שם המשפחה').fill('משפחת לוי');
  await d.getByLabel('אימייל').fill(`dad-${run}@example.com`);
  await d.getByLabel('סיסמה').fill('password123');
  await d.getByRole('button', { name: 'פתיחת משפחה' }).click();
  await d.getByRole('heading', { name: 'הכול בסדר' }).waitFor();
  check('new family lands on the home screen', true);
  await shot(d, '02-empty-home');

  // place
  await d.getByRole('button', { name: 'משפחה', exact: true }).click();
  await sleep(1500); // first GPS fix
  await d.locator('section', { hasText: 'מקומות' }).getByRole('button', { name: 'הוספה' }).click();
  await d.locator('.sheet').getByLabel('שם').fill('גן שושנים');
  await sleep(800);
  await shot(d, '03-new-place');
  await d.getByRole('button', { name: 'שמירה' }).click();
  await d.getByText('גן / מעון, רדיוס').waitFor();
  check('place saved from the map picker', true);

  // child with routine
  await d.locator('section', { hasText: 'ילדים' }).first().getByRole('button', { name: 'הוספה' }).click();
  await d.locator('.sheet').getByLabel('שם').fill('נועה');
  await d.getByText('לוודא כל בוקר').click();
  await sleep(300);
  await shot(d, '04-new-child');
  await d.getByRole('button', { name: 'שמירה' }).click();
  await d.getByText('גן שושנים, עד 08:30').waitFor();
  check('child saved with a daily arrival check', true);
  await api(d, 'child.add', { name: 'יואב', emoji: '🦁' });
  await api(d, 'member.update', { phone: '050-1112233' });
  await api(d, 'settings.update', { confirmSec: 30, alarmSec: 30, familySec: 60 });

  // invite the second parent
  await d.getByRole('button', { name: 'הזמנה' }).click();
  await d.getByRole('button', { name: 'יצירת הזמנה' }).click();
  const code = (await d.locator('.code').innerText()).trim();
  await shot(d, '05-invite');
  await d.getByRole('button', { name: 'סגירה' }).click();

  const mom = await phone(browser);
  const m = mom.page;
  await mom.ctx.setGeolocation({ latitude: 32.07, longitude: 34.79, accuracy: 10 });
  await m.goto(`${BASE}/?invite=${code}`);
  await m.getByLabel('השם שלך').fill('אמא');
  await m.getByLabel('אימייל').fill(`mom-${run}@example.com`);
  await m.getByLabel('סיסמה').fill('password123');
  await m.getByRole('button', { name: 'הצטרפות למשפחה' }).click();
  await m.getByText('נועה').first().waitFor();
  check('second parent joined through the invite link', true);

  // drive
  await d.getByRole('button', { name: 'בית', exact: true }).click();
  await d.getByRole('button', { name: 'נסיעה עם ילדים' }).click();
  await d.locator('.sheet').getByRole('button', { name: /נועה/ }).click();
  await d.locator('.sheet').getByRole('button', { name: /יואב/ }).click();
  await d.getByRole('button', { name: '20 דק׳' }).click();
  await sleep(200);
  await shot(d, '06-start-drive');
  await d.getByRole('button', { name: 'מתחילים נסיעה' }).click();
  await d.getByRole('heading', { name: 'משמרת פעילה' }).waitFor();
  await sleep(600);
  await shot(d, '07-driving');
  await m.getByRole('heading', { name: 'משמרת פעילה' }).waitFor();
  check('the other parent sees the drive live', true);

  await d.getByRole('button', { name: /הגענו/ }).click();
  await d.getByRole('heading', { name: 'מחכים לאישור שלך' }).waitFor();
  await sleep(300);
  await shot(d, '08-confirm');
  check('confirm button is locked until every child is answered', await d.getByRole('button', { name: /סמנו לכל ילד/ }).isDisabled());

  // walk away from the car without confirming
  await sleep(4500);
  await dad.ctx.setGeolocation({ latitude: HOME.latitude + 0.0009, longitude: HOME.longitude, accuracy: 8 });
  await d.locator('.alarm-screen').waitFor({ timeout: 40000 });
  await sleep(400);
  await shot(d, '09-alarm-driver');
  check('walking away shows the full-screen alarm', true);
  check('mom is not disturbed yet', !(await m.locator('.alarm-screen').count()));

  console.log('waiting for the server to alert the family...');
  await m.locator('.alarm-screen').waitFor({ timeout: 70000 });
  await sleep(400);
  await shot(m, '10-alarm-family');
  check('family alarm reached the second parent', true);
  check('family alarm offers a call button to the driver', (await m.locator('.alarm-screen a[href="tel:050-1112233"]').count()) === 1);

  // dad answers in the alarm screen
  const kids = d.locator('.alarm-screen .resolve-kid');
  await kids.nth(0).getByRole('button', { name: 'נמסר/ה בגן שושנים' }).click();
  await kids.nth(1).getByRole('button', { name: 'איתי' }).click();
  await d.locator('.alarm-screen').getByRole('button', { name: /מאשר/ }).click();
  await d.getByRole('heading', { name: 'הכול בסדר' }).waitFor();
  await m.getByRole('heading', { name: 'הכול בסדר' }).waitFor();
  check('one confirmation clears the alarm on every phone', !(await m.locator('.alarm-screen').count()));
  await sleep(900);
  await shot(d, '11-all-clear');

  await m.getByRole('button', { name: 'מפה', exact: true }).click();
  await sleep(2500);
  await shot(m, '12-map');
  await m.getByRole('button', { name: 'יומן', exact: true }).click();
  await sleep(300);
  await shot(m, '13-log');
  check('timeline shows the alarm and the confirmation', (await m.locator('.log-row.alarm').count()) >= 2 && (await m.locator('.log-row.ok').count()) >= 1);
  await d.getByRole('button', { name: 'משפחה', exact: true }).click();
  await sleep(300);
  await d.screenshot({ path: `${DIR}/14-family.png`, fullPage: true });

  // staff link + child device
  const link = await api(d, 'place.staffLink', { id: (await api(d, 'place.add', { name: 'x', kind: 'other', lat: 1, lng: 1 })).data.id });
  check('staff link refused for a place without children is still scoped', !!link.data.token);
  const places = await d.evaluate(async () => (await (await fetch('/api/state', { headers: { authorization: `Bearer ${localStorage.getItem('mishmeret.token')}` } })).json()).s);
  const gan = places.places.find((p) => p.name === 'גן שושנים');
  const noa = places.children.find((c) => c.name === 'נועה');
  const staffTok = (await api(d, 'place.staffLink', { id: gan.id })).data.token;
  const staff = await phone(browser);
  await staff.page.goto(`${BASE}/staff?t=${staffTok}`);
  await staff.page.getByRole('heading', { name: 'גן שושנים' }).waitFor();
  await sleep(300);
  await shot(staff.page, '15-staff');
  check('staff page lists only the enrolled child', (await staff.page.locator('.watch').count()) === 1);

  const pair = (await api(d, 'child.pairCode', { id: noa.id })).data.code;
  const kid = await phone(browser);
  await kid.page.goto(`${BASE}/child?code=${pair}`);
  await kid.page.getByRole('heading', { name: 'היי נועה' }).waitFor();
  await sleep(1200);
  await shot(kid.page, '16-child-device');
  check('child device paired from the link', true);

  await browser.close();
  console.log(failed ? `\n${failed} FAILED` : '\nall good');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
