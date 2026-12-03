// Worker entry: static app + JSON API + WebSocket upgrade.
import { signToken, verifyToken, type TokenPayload } from './auth';
import type { Env, Who } from './env';
import type { Role } from './types';

export { DirectoryDO } from './directory';
export { FamilyDO } from './family';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
const fail = (error: string, status = 400, extra: object = {}) => json({ ok: false, error, ...extra }, status);

async function body(req: Request): Promise<any> {
  const text = await req.text();
  if (text.length > 20_000) throw new Error('too large');
  return text ? JSON.parse(text) : {};
}

const whoOf = (p: TokenPayload): Who => ({ kind: p.t === 'm' ? 'member' : p.t === 'c' ? 'child' : 'staff', id: p.id, key: p.k });
const family = (env: Env, id: string) => env.FAMILY.get(env.FAMILY.idFromName(id));
const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('global'));

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(4);
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  const origin = url.origin;

  if (path === '/config' && req.method === 'GET') return json({ ok: true, vapidPublic: env.VAPID_PUBLIC ?? null });

  if (path === '/auth/register' && req.method === 'POST') {
    const b = await body(req);
    const name = String(b.name ?? '').trim().slice(0, 30);
    const email = String(b.email ?? '').trim().toLowerCase().slice(0, 120);
    const password = String(b.password ?? '');
    const invite = b.invite ? String(b.invite).trim().toUpperCase().slice(0, 12) : undefined;
    if (!name) return fail('כתבו את שמכם');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('כתובת האימייל לא תקינה');
    if (password.length < 8 || password.length > 200) return fail('הסיסמה צריכה להיות באורך 8 תווים לפחות');
    const r = await directory(env).register({ name, email, password, invite, ip });
    if (!r.ok) return fail(r.error);
    const fam = family(env, r.familyId);
    if (r.isNew) {
      const familyName = String(b.familyName ?? '').trim().slice(0, 40) || `משפחת ${name}`;
      await fam.init({ familyId: r.familyId, familyName, memberId: r.memberId, name, origin });
    } else if (!(await fam.join({ memberId: r.memberId, name, role: r.role as Role }))) {
      return fail('המשפחה לא נמצאה');
    }
    return json({ ok: true, token: await signToken(env.AUTH_SECRET, { t: 'm', f: r.familyId, id: r.memberId, iat: Date.now() }) });
  }

  if (path === '/auth/login' && req.method === 'POST') {
    const b = await body(req);
    const r = await directory(env).login({ email: String(b.email ?? '').trim().toLowerCase(), password: String(b.password ?? ''), ip });
    if (!r.ok) return fail(r.error, 401);
    return json({ ok: true, token: await signToken(env.AUTH_SECRET, { t: 'm', f: r.familyId, id: r.memberId, iat: Date.now() }) });
  }

  if (path === '/pair' && req.method === 'POST') {
    const b = await body(req);
    const row = await directory(env).redeemPair(String(b.code ?? '').slice(0, 12), ip);
    if (!row) return fail('הקוד לא תקין או שפג תוקפו. הפיקו קוד חדש באפליקציה של ההורה.');
    const paired = await family(env, row.family).pairChild(row.ref);
    if (!paired) return fail('הילד לא נמצא');
    return json({ ok: true, token: await signToken(env.AUTH_SECRET, { t: 'c', f: row.family, id: row.ref, k: paired.key, iat: Date.now() }) });
  }

  // everything below needs a token
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? url.searchParams.get('token');
  const payload = await verifyToken(env.AUTH_SECRET, bearer);
  if (!payload) return fail('נדרשת כניסה מחדש', 401, { gone: true });
  const who = whoOf(payload);
  const fam = family(env, payload.f);

  if (path === '/ws') {
    const headers = new Headers(req.headers);
    headers.set('x-who', JSON.stringify(who));
    return fam.fetch(new Request(req, { headers }));
  }
  if (path === '/state' && req.method === 'GET') {
    const s = await fam.state(who);
    return s ? json({ ok: true, s }) : fail('החיבור כבר לא בתוקף', 401, { gone: true });
  }
  if (path === '/act' && req.method === 'POST') {
    const b = await body(req);
    const r = await fam.act(who, String(b.type ?? ''), b.p, origin);
    return json(r, r.ok ? 200 : 'gone' in r && r.gone ? 401 : 400);
  }
  return fail('לא נמצא', 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (!env.AUTH_SECRET) return fail('השרת לא הוגדר: חסר AUTH_SECRET', 500);
    try {
      return await api(req, env, url);
    } catch (e) {
      console.error('api error', e);
      return fail('שגיאת שרת', 500);
    }
  },
} satisfies ExportedHandler<Env>;
