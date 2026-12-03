// End-to-end check against a running server:  node scripts/e2e.mjs [http://localhost:8787]
const BASE = process.argv[2] ?? 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '  ok ' : 'FAIL '} ${name}${cond ? '' : ' ' + extra}`); if (!cond) failed++; };

async function post(path, body, token) {
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}
const act = (token, type, p) => post('/api/act', { type, p }, token);
const state = async (token) => (await (await fetch(BASE + '/api/state', { headers: { authorization: `Bearer ${token}` } })).json()).s;

function socket(token) {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/ws?token=${token}`);
  const o = { ws, snap: null, notices: [], pong: 0 };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'snap') o.snap = m.s; if (m.t === 'notice') o.notices.push(m.n); if (m.t === 'pong') o.pong++; };
  o.ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  return o;
}

const run = Date.now().toString(36);
const HOME = { lat: 32.08, lng: 34.78 }, GAN = { lat: 32.1, lng: 34.8 };

console.log('accounts');
const dadR = await post('/api/auth/register', { name: 'אבא', email: `dad-${run}@example.com`, password: 'password123', familyName: 'משפחת בדיקה' });
check('register creates a family', dadR.ok && dadR.token, JSON.stringify(dadR));
const dad = dadR.token;
check('duplicate e-mail refused', !(await post('/api/auth/register', { name: 'x', email: `dad-${run}@example.com`, password: 'password123' })).ok);
check('short password refused', !(await post('/api/auth/register', { name: 'x', email: `x-${run}@example.com`, password: '123' })).ok);
check('wrong password refused', (await post('/api/auth/login', { email: `dad-${run}@example.com`, password: 'nope-nope' })).status === 401);
check('login works', (await post('/api/auth/login', { email: `dad-${run}@example.com`, password: 'password123' })).ok);
check('no token -> 401', (await post('/api/act', { type: 'ping' })).status === 401);
check('forged token -> 401', (await post('/api/act', { type: 'ping' }, dad.slice(0, -3) + 'abc')).status === 401);

console.log('setup');
const noa = (await act(dad, 'child.add', { name: 'נועה', emoji: '🐥' })).data.id;
const ben = (await act(dad, 'child.add', { name: 'בן', emoji: '🦁' })).data.id;
const gan = (await act(dad, 'place.add', { name: 'גן שושנים', kind: 'gan', ...GAN, radius: 80 })).data.id;
await act(dad, 'place.add', { name: 'הבית', kind: 'home', ...HOME, radius: 80 });
check('routine saved', (await act(dad, 'child.update', { id: noa, routine: { enabled: true, placeId: gan, days: [0, 1, 2, 3, 4, 5, 6], arriveBy: '00:01', pickupBy: '23:58' } })).ok);
check('bad routine refused', !(await act(dad, 'child.update', { id: noa, routine: { placeId: gan, days: [1], arriveBy: '10:00', pickupBy: '09:00' } })).ok);
await act(dad, 'settings.update', { confirmSec: 30, alarmSec: 30, familySec: 60, contacts: [{ name: 'סבתא', phone: '050-1234567' }] });

const inv = await act(dad, 'invite.create', { role: 'parent' });
const momR = await post('/api/auth/register', { name: 'אמא', email: `mom-${run}@example.com`, password: 'password123', invite: inv.data.code });
check('second parent joins by invite', momR.ok, JSON.stringify(momR));
const mom = momR.token;
const inv2 = await act(dad, 'invite.create', { role: 'caregiver' });
const sit = (await post('/api/auth/register', { name: 'מטפלת', email: `sit-${run}@example.com`, password: 'password123', invite: inv2.data.code })).token;
check('caregiver cannot manage the family', !(await act(sit, 'child.add', { name: 'x' })).ok);
check('bad invite refused', !(await post('/api/auth/register', { name: 'z', email: `z-${run}@example.com`, password: 'password123', invite: 'NOPE1234' })).ok);

let s = await state(mom);
check('both parents see the same family', s.members.length === 3 && s.children.length === 2 && s.family.name === 'משפחת בדיקה');
check('secrets are not leaked to clients', !JSON.stringify(s).includes('staffKey') && !JSON.stringify(s).includes('"key"'));

console.log('realtime drive');
const dadWs = socket(dad), momWs = socket(mom);
await Promise.all([dadWs.ready, momWs.ready]);
await sleep(300);
check('socket delivers a snapshot on connect', dadWs.snap?.me && momWs.snap?.children.length === 2);
dadWs.ws.send(JSON.stringify({ t: 'ping' }));
const drive = await act(dad, 'drive.start', { childIds: [noa, ben], placeId: gan, etaMin: 30 });
await sleep(300);
check('pong', dadWs.pong === 1);
check('other parent sees the drive live', momWs.snap.watches.some((w) => w.id === drive.data.id && w.phase === 'active'));
check('children marked in the car', momWs.snap.children.every((c) => c.state.status === 'car'));

// drive towards the gan, then stand still inside its geofence
for (let i = 0; i < 3; i++) { dadWs.ws.send(JSON.stringify({ t: 'loc', lat: GAN.lat - 0.004 + i * 0.001, lng: GAN.lng, acc: 8, speed: 11, battery: 0.8 })); await sleep(150); }
dadWs.ws.send(JSON.stringify({ t: 'loc', ...GAN, acc: 8, speed: 0 }));
await sleep(300);
check('server tracks the driver position', Math.abs(momWs.snap.members.find((m) => m.name === 'אבא').pos.lat - GAN.lat) < 1e-6);
await act(dad, 'watch.park', { id: drive.data.id });
await sleep(300);
let w = momWs.snap.watches.find((x) => x.id === drive.data.id);
check('"we arrived" asks the driver only', w.phase === 'ask' && w.level === 0 && w.audience.length === 1);
check('driver got the question, mom did not', dadWs.notices.some((n) => n.level === 'ask') && !momWs.notices.length);

// walk away from the car without confirming
dadWs.ws.send(JSON.stringify({ t: 'loc', lat: GAN.lat + 0.0008, lng: GAN.lng, acc: 8, speed: 1.2 }));
await sleep(400);
w = momWs.snap.watches.find((x) => x.id === drive.data.id);
check('walking away raises the alarm on the driver phone', w.level === 1 && w.walkedAway && dadWs.notices.some((n) => n.level === 'alarm'));
check('partial answer refused', !(await act(dad, 'watch.resolve', { id: drive.data.id, outcomes: { [noa]: { to: 'place', placeId: gan } } })).ok);

console.log('waiting ~35s for the server clock to alert the family...');
await sleep(35_000);
w = momWs.snap.watches.find((x) => x.id === drive.data.id);
check('server escalated to the whole family by itself', w.level === 2 && momWs.notices.some((n) => n.level === 'alarm'), `level=${w.level}`);
check('caregiver cannot be skipped: mom may resolve', (await act(mom, 'watch.resolve', { id: drive.data.id, outcomes: { [noa]: { to: 'place', placeId: gan }, [ben]: { to: 'me' } } })).ok);
await sleep(300);
s = momWs.snap;
check('watch closed with an all-clear', s.watches.find((x) => x.id === drive.data.id).phase === 'done' && dadWs.notices.some((n) => n.level === 'ok'));
check('child states updated', s.children.find((c) => c.id === noa).state.status === 'place' && s.children.find((c) => c.id === ben).state.memberId === s.me);
check('timeline recorded', s.log.length >= 6);

console.log('staff link, child device, handoff, SOS');
const link = await act(dad, 'place.staffLink', { id: gan });
let st = await state(link.data.token);
check('staff sees only its children', st.kind === 'staff' && st.children.length === 1 && st.children[0].mark === 'in');
check('staff cannot run family actions', !(await act(link.data.token, 'child.add', { name: 'x' })).ok);
const mark = await act(link.data.token, 'staff.mark', { childId: noa, action: 'absent' });
await sleep(300);
check('"not here" from staff alarms the parents at once', mark.ok && momWs.snap.watches.some((x) => x.kind === 'arrival' && x.level === 1));
await act(link.data.token, 'staff.mark', { childId: noa, action: 'in' });
await sleep(300);
check('staff check-in closes the alarm', !momWs.snap.watches.some((x) => x.kind === 'arrival' && x.phase !== 'done'));
await act(dad, 'place.staffLink', { id: gan, revoke: true });
check('revoked staff link stops working', (await act(link.data.token, 'staff.mark', { childId: noa, action: 'in' })).status === 401);

const code = (await act(dad, 'child.pairCode', { id: ben })).data.code;
const kid = await post('/api/pair', { code });
check('child device pairs with a code', kid.ok);
check('pairing code is single use', !(await post('/api/pair', { code })).ok);
const kidState = await state(kid.token);
check('child device sees only itself', kidState.kind === 'child' && kidState.child.name === 'בן' && !JSON.stringify(kidState).includes('נועה'));
await act(kid.token, 'loc', { ...HOME, acc: 10, speed: 0, battery: 0.1 });
await sleep(300);
check('child geofence + low battery', momWs.snap.children.find((c) => c.id === ben).state.status === 'home' && momWs.notices.some((n) => n.title.includes('סוללה')));
check('child device cannot run family actions', !(await act(kid.token, 'child.remove', { id: noa })).ok);

const hand = await act(mom, 'handoff.start', { childIds: [ben], toMemberId: dadWs.snap.me });
check('giver cannot accept own handoff', !(await act(mom, 'watch.resolve', { id: hand.data.id })).ok);
check('receiver accepts', (await act(dad, 'watch.resolve', { id: hand.data.id })).ok);
await act(kid.token, 'sos', {});
await sleep(300);
const sosW = momWs.snap.watches.find((x) => x.kind === 'sos' && x.phase === 'ask');
check('child SOS reaches the family', sosW?.level === 2 && (await state(kid.token)).sos === true);
await act(mom, 'watch.resolve', { id: sosW.id });
await act(dad, 'child.unpair', { id: ben });
check('unpaired device is cut off', (await act(kid.token, 'ping', {})).status === 401);

await act(dad, 'member.remove', { id: s.members.find((m) => m.name === 'מטפלת').id });
check('removed member is cut off', (await act(sit, 'ping', {})).status === 401);
check('last-parent guard', !(await act(dad, 'member.remove', { id: dadWs.snap.me })).ok);

dadWs.ws.close(); momWs.ws.close();
console.log(failed ? `\n${failed} FAILED` : '\nall good');
process.exit(failed ? 1 : 0);
