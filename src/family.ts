// One Durable Object per family: state, realtime sockets, the alarm clock and push delivery.
import { DurableObject } from 'cloudflare:workers';
import { randomCode, signToken } from './auth';
import {
  cancelWatch, DEFAULT_SETTINGS, keepGoing, newFx, newId, onChildLocation, onMemberLocation, park,
  resolve, setChild, sos, staffMark, startDrive, startHandoff, startOuting, tick, UserError,
} from './engine';
import type { Env, Who } from './env';
import { hmToMin, localParts } from './geo';
import type {
  Child, ChildSnapshot, FamilyState, Fx, LogEvent, Member, Notice, Place, PlaceKind, Pos, Role,
  Routine, Settings, Snapshot, StaffSnapshot,
} from './types';
import { sendPush, type PushSub, type Vapid } from './webpush';

const COLORS = ['#1F5FD6', '#C2410C', '#7C3AED', '#0E7490', '#BE185D', '#4D7C0F', '#B45309', '#475569'];
const ROLES: Role[] = ['parent', 'guardian', 'caregiver', 'emergency'];
const KINDS: PlaceKind[] = ['home', 'gan', 'school', 'playground', 'other'];
const LOG_KEEP = 400;
const LOG_SEND = 80;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown, min: number, max: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt;

function readPos(p: any, now: number): Pos | null {
  if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
  if (Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) return null;
  return {
    lat: p.lat, lng: p.lng,
    acc: num(p.acc, 1, 5000, 50),
    speed: typeof p.speed === 'number' && Number.isFinite(p.speed) && p.speed >= 0 ? Math.min(p.speed, 90) : null,
    ts: now,
  };
}
const readBattery = (v: unknown): number | null | undefined =>
  typeof v === 'number' && v >= 0 && v <= 1 ? v : v === null ? null : undefined;

interface StoredSub { id: string; memberId: string; sub: PushSub }

export class FamilyDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private s: FamilyState | null = null;
  private subs: Record<string, StoredSub> = {};
  private origin = '';
  private saved = new Map<string, string>();
  private logCache: LogEvent[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS doc(coll TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(coll, id))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, json TEXT NOT NULL)');
    this.load();
  }

  // ---------- storage ----------

  private load() {
    this.saved.clear();
    const colls: Record<string, Record<string, any>> = { meta: {}, members: {}, children: {}, places: {}, watches: {}, push: {} };
    for (const row of this.sql.exec<{ coll: string; id: string; json: string }>('SELECT coll, id, json FROM doc')) {
      this.saved.set(`${row.coll}/${row.id}`, row.json);
      (colls[row.coll] ??= {})[row.id] = JSON.parse(row.json);
    }
    this.subs = colls.push;
    this.origin = colls.meta.origin?.value ?? '';
    this.s = colls.meta.family
      ? {
          family: colls.meta.family,
          settings: { ...DEFAULT_SETTINGS, ...colls.meta.settings },
          members: colls.members, children: colls.children, places: colls.places, watches: colls.watches,
        }
      : null;
    this.logCache = this.sql
      .exec<{ id: number; json: string }>('SELECT id, json FROM log ORDER BY id DESC LIMIT ?', LOG_SEND)
      .toArray()
      .map((r) => ({ ...JSON.parse(r.json), id: r.id }));
  }

  /** Write only what changed since the last call. */
  private persist(): boolean {
    const s = this.s;
    if (!s) return false;
    const docs = new Map<string, string>();
    const put = (coll: string, id: string, v: unknown) => docs.set(`${coll}/${id}`, JSON.stringify(v));
    put('meta', 'family', s.family);
    put('meta', 'settings', s.settings);
    put('meta', 'origin', { value: this.origin });
    for (const [coll, map] of [['members', s.members], ['children', s.children], ['places', s.places], ['watches', s.watches], ['push', this.subs]] as const) {
      for (const [id, v] of Object.entries(map)) put(coll, id, v);
    }
    let changed = false;
    for (const [key, json] of docs) {
      if (this.saved.get(key) === json) continue;
      const i = key.indexOf('/');
      this.sql.exec('INSERT OR REPLACE INTO doc(coll, id, json) VALUES(?, ?, ?)', key.slice(0, i), key.slice(i + 1), json);
      changed = true;
    }
    for (const key of this.saved.keys()) {
      if (docs.has(key)) continue;
      const i = key.indexOf('/');
      this.sql.exec('DELETE FROM doc WHERE coll = ? AND id = ?', key.slice(0, i), key.slice(i + 1));
      changed = true;
    }
    this.saved = docs;
    return changed;
  }

  private writeLog(events: LogEvent[]) {
    for (const e of events) {
      const row = this.sql.exec<{ id: number }>('INSERT INTO log(ts, json) VALUES(?, ?) RETURNING id', e.ts, JSON.stringify(e)).one();
      this.logCache.unshift({ ...e, id: row.id });
    }
    if (this.logCache.length > LOG_SEND) this.logCache.length = LOG_SEND;
    if (events.length) this.sql.exec('DELETE FROM log WHERE id <= (SELECT MAX(id) FROM log) - ?', LOG_KEEP);
  }

  /** Run a mutation, then let the engine advance, save, re-arm the clock and tell everyone. */
  private async run<T>(fn: (fx: Fx, now: number) => T | Promise<T>): Promise<T> {
    const now = Date.now();
    const fx = newFx();
    let out: T;
    try {
      out = await fn(fx, now);
    } catch (e) {
      this.load(); // drop half-applied changes
      throw e;
    }
    if (!this.s) return out;
    const next = tick(this.s, fx, now);
    const changed = this.persist();
    this.writeLog(fx.log);
    if (next) await this.ctx.storage.setAlarm(next);
    else await this.ctx.storage.deleteAlarm();
    if (changed || fx.log.length) this.broadcast();
    if (fx.notices.length) this.ctx.waitUntil(this.deliver(fx.notices));
    return out;
  }

  async alarm() {
    await this.run(() => undefined);
  }

  // ---------- identity ----------

  private valid(who: Who): boolean {
    const s = this.s;
    if (!s) return false;
    if (who.kind === 'member') return !!s.members[who.id];
    if (who.kind === 'child') return !!who.key && s.children[who.id]?.device?.key === who.key;
    return !!who.key && s.places[who.id]?.staffKey === who.key;
  }

  // ---------- called by the Worker ----------

  async init(p: { familyId: string; familyName: string; memberId: string; name: string; origin: string }) {
    if (this.s) return;
    const now = Date.now();
    this.origin = p.origin;
    this.s = {
      family: { id: p.familyId, name: p.familyName, createdAt: now },
      members: { [p.memberId]: { id: p.memberId, name: p.name, role: 'parent', color: COLORS[0], createdAt: now } },
      children: {}, places: {}, watches: {}, settings: { ...DEFAULT_SETTINGS },
    };
    await this.run((fx) => { fx.log.push({ ts: now, level: 'info', text: `${p.name} פתח/ה את המשפחה` }); });
  }

  async join(p: { memberId: string; name: string; role: Role }): Promise<boolean> {
    if (!this.s) return false;
    const s = this.s;
    await this.run((fx, now) => {
      s.members[p.memberId] = {
        id: p.memberId, name: p.name, role: ROLES.includes(p.role) ? p.role : 'guardian',
        color: COLORS[Object.keys(s.members).length % COLORS.length], createdAt: now,
      };
      fx.log.push({ ts: now, level: 'info', text: `${p.name} הצטרף/ה למשפחה` });
    });
    return true;
  }

  async pairChild(childId: string): Promise<{ key: string } | null> {
    const c = this.s?.children[childId];
    if (!c) return null;
    const key = randomCode(24);
    await this.run((fx, now) => {
      c.device = { key, pairedAt: now };
      fx.log.push({ ts: now, level: 'info', text: `חובר מכשיר של ${c.name}`, childIds: [c.id] });
    });
    return { key };
  }

  async state(who: Who): Promise<Snapshot | ChildSnapshot | StaffSnapshot | null> {
    return this.valid(who) ? this.snapshot(who) : null;
  }

  async act(who: Who, type: string, p: any, origin: string): Promise<{ ok: true; data?: unknown } | { ok: false; error: string; gone?: boolean }> {
    if (!this.valid(who)) return { ok: false, error: 'החיבור כבר לא בתוקף. היכנסו מחדש.', gone: true };
    if (origin && origin !== this.origin) this.origin = origin;
    try {
      const data = await this.run((fx, now) => this.dispatch(who, type, p ?? {}, fx, now));
      return { ok: true, data };
    } catch (e) {
      if (e instanceof UserError) return { ok: false, error: e.message };
      console.error('act failed', type, e);
      return { ok: false, error: 'משהו השתבש. נסו שוב.' };
    }
  }

  async fetch(req: Request): Promise<Response> {
    const who = JSON.parse(req.headers.get('x-who') ?? 'null') as Who | null;
    if (!who || !this.valid(who)) return new Response('unauthorized', { status: 401 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(who);
    pair[1].send(JSON.stringify({ t: 'snap', s: this.snapshot(who) }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    const who = ws.deserializeAttachment() as Who | null;
    if (!who || !this.valid(who)) { ws.close(4001, 'gone'); return; }
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.t === 'loc' || msg?.t === 'ping') {
      try { await this.run((fx, now) => this.dispatch(who, msg.t, msg, fx, now)); } catch { /* ignore bad frames */ }
      if (msg.t === 'ping') ws.send('{"t":"pong"}');
    }
  }

  async webSocketClose(ws: WebSocket) {
    try { ws.close(); } catch { /* already closed */ }
  }

  // ---------- actions ----------

  private async dispatch(who: Who, type: string, p: any, fx: Fx, now: number): Promise<unknown> {
    const s = this.s!;

    if (who.kind === 'child') {
      const c = s.children[who.id];
      if (type === 'loc') { const pos = readPos(p, now); if (pos) onChildLocation(s, fx, now, c.id, pos, readBattery(p.battery)); return; }
      if (type === 'ping') { c.seenAt = now; const b = readBattery(p.battery); if (b !== undefined) c.battery = b; return; }
      if (type === 'sos') { sos(s, fx, now, { kind: 'child', id: c.id }); return; }
      throw new UserError('הפעולה לא זמינה במכשיר ילד');
    }
    if (who.kind === 'staff') {
      if (type === 'staff.mark') return { message: staffMark(s, fx, now, who.id, str(p.childId, 20), p.action) };
      throw new UserError('הפעולה לא זמינה בקישור צוות');
    }

    const me = s.members[who.id];
    const parentOnly = () => { if (me.role !== 'parent') throw new UserError('רק הורה יכול לבצע את הפעולה הזו'); };
    const familyOnly = () => { if (me.role === 'emergency') throw new UserError('איש קשר לחירום יכול רק לצפות ולאשר בזמן חירום'); };
    const childOf = (id: unknown): Child => {
      const c = s.children[str(id, 20)];
      if (!c) throw new UserError('הילד לא נמצא');
      return c;
    };

    switch (type) {
      // --- live signals ---
      case 'loc': {
        const pos = readPos(p, now);
        if (pos) onMemberLocation(s, fx, now, me.id, pos, readBattery(p.battery));
        return;
      }
      case 'ping': {
        me.seenAt = now;
        const b = readBattery(p.battery);
        if (b !== undefined) me.battery = b;
        return;
      }

      // --- watches ---
      case 'drive.start': familyOnly(); return { id: startDrive(s, fx, now, me.id, p).id };
      case 'outing.start': familyOnly(); return { id: startOuting(s, fx, now, me.id, p).id };
      case 'handoff.start': familyOnly(); return { id: startHandoff(s, fx, now, me.id, p).id };
      case 'watch.park': park(s, fx, now, me.id, str(p.id, 20)); return;
      case 'watch.resolve': resolve(s, fx, now, me.id, str(p.id, 20), p.outcomes ?? {}); return;
      case 'watch.keep': keepGoing(s, fx, now, me.id, str(p.id, 20), typeof p.minutes === 'number' ? p.minutes : undefined); return;
      case 'watch.cancel': cancelWatch(s, fx, now, me.id, str(p.id, 20)); return;
      case 'sos': sos(s, fx, now, { kind: 'member', id: me.id }); return;
      case 'drill': {
        fx.notices.push({ to: Object.keys(s.members), level: 'alarm', tag: 'drill', title: 'תרגיל: כך נשמעת התראה', body: `${me.name} בודק/ת שההתראות מגיעות. אין צורך לעשות דבר.` });
        fx.log.push({ ts: now, level: 'info', text: `${me.name} הפעיל/ה תרגיל התראה` });
        return;
      }

      // --- children ---
      case 'child.add': {
        parentOnly();
        const name = str(p.name, 30);
        if (!name) throw new UserError('כתבו את שם הילד');
        if (Object.keys(s.children).length >= 12) throw new UserError('אפשר להוסיף עד 12 ילדים');
        const c: Child = {
          id: newId(), name, emoji: str(p.emoji, 8) || '🙂',
          color: str(p.color, 9) || COLORS[(Object.keys(s.children).length + 2) % COLORS.length],
          birth: str(p.birth, 10) || undefined,
          state: { status: 'unknown', since: now },
        };
        s.children[c.id] = c;
        fx.log.push({ ts: now, level: 'info', text: `${me.name} הוסיף/ה את ${name}`, childIds: [c.id] });
        return { id: c.id };
      }
      case 'child.update': {
        parentOnly();
        const c = childOf(p.id);
        if (p.name !== undefined) c.name = str(p.name, 30) || c.name;
        if (p.emoji !== undefined) c.emoji = str(p.emoji, 8) || c.emoji;
        if (p.color !== undefined) c.color = str(p.color, 9) || c.color;
        if (p.birth !== undefined) c.birth = str(p.birth, 10) || undefined;
        if (p.routine !== undefined) {
          if (p.routine === null) { c.routine = undefined; c.chk = undefined; }
          else c.routine = this.readRoutine(p.routine, c, now);
        }
        return;
      }
      case 'child.remove': {
        parentOnly();
        const c = childOf(p.id);
        for (const w of Object.values(s.watches)) w.childIds = w.childIds.filter((id) => id !== c.id);
        delete s.children[c.id];
        fx.log.push({ ts: now, level: 'info', text: `${me.name} הסיר/ה את ${c.name}` });
        return;
      }
      case 'child.set': familyOnly(); setChild(s, fx, now, me.id, str(p.id, 20), p.outcome); return;
      case 'child.skip': {
        familyOnly();
        const c = childOf(p.id);
        const date = localParts(now, s.settings.tz).date;
        c.skipDate = p.on ? date : undefined;
        fx.log.push({ ts: now, level: 'info', text: p.on ? `${me.name}: ${c.name} לא במסגרת היום` : `${me.name}: ${c.name} חוזר/ת למסגרת היום`, childIds: [c.id] });
        return;
      }
      case 'child.pairCode': {
        parentOnly();
        const c = childOf(p.id);
        const code = await this.directory().createCode('pair', s.family.id, c.id, 30 * 60_000);
        return { code };
      }
      case 'child.unpair': {
        parentOnly();
        const c = childOf(p.id);
        c.device = undefined; c.pos = undefined; c.inPlace = undefined;
        for (const ws of this.ctx.getWebSockets()) {
          const w = ws.deserializeAttachment() as Who | null;
          if (w?.kind === 'child' && w.id === c.id) ws.close(4001, 'unpaired');
        }
        return;
      }

      // --- places ---
      case 'place.add':
      case 'place.update': {
        parentOnly();
        const existing = type === 'place.update' ? s.places[str(p.id, 20)] : undefined;
        if (type === 'place.update' && !existing) throw new UserError('המקום לא נמצא');
        const name = str(p.name, 40) || existing?.name;
        if (!name) throw new UserError('תנו שם למקום');
        const lat = typeof p.lat === 'number' ? p.lat : existing?.lat;
        const lng = typeof p.lng === 'number' ? p.lng : existing?.lng;
        if (typeof lat !== 'number' || typeof lng !== 'number' || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          throw new UserError('סמנו את המקום במפה');
        }
        const place: Place = {
          id: existing?.id ?? newId(), name,
          kind: KINDS.includes(p.kind) ? p.kind : existing?.kind ?? 'other',
          lat, lng, radius: num(p.radius, 30, 1000, existing?.radius ?? 100), staffKey: existing?.staffKey,
        };
        if (!existing && Object.keys(s.places).length >= 30) throw new UserError('אפשר לשמור עד 30 מקומות');
        s.places[place.id] = place;
        return { id: place.id };
      }
      case 'place.remove': {
        parentOnly();
        const id = str(p.id, 20);
        if (!s.places[id]) return;
        delete s.places[id];
        for (const c of Object.values(s.children)) {
          if (c.routine?.placeId === id) c.routine = undefined;
          if (c.state.placeId === id) c.state = { status: 'unknown', since: now };
          if (c.inPlace === id) c.inPlace = undefined;
        }
        for (const w of Object.values(s.watches)) if (w.placeId === id) w.placeId = undefined;
        return;
      }
      case 'place.staffLink': {
        parentOnly();
        const place = s.places[str(p.id, 20)];
        if (!place) throw new UserError('המקום לא נמצא');
        if (p.revoke) { place.staffKey = undefined; return; }
        place.staffKey ??= randomCode(20);
        const token = await signToken(this.env.AUTH_SECRET, { t: 's', f: s.family.id, id: place.id, k: place.staffKey, iat: now });
        return { token };
      }

      // --- people ---
      case 'member.update': {
        const target = p.id && p.id !== me.id ? s.members[str(p.id, 20)] : me;
        if (!target) throw new UserError('בן המשפחה לא נמצא');
        if (target !== me) parentOnly();
        if (p.name !== undefined) target.name = str(p.name, 30) || target.name;
        if (p.phone !== undefined) target.phone = str(p.phone, 20).replace(/[^\d+*#-]/g, '') || undefined;
        if (p.color !== undefined) target.color = str(p.color, 9) || target.color;
        if (p.role !== undefined && ROLES.includes(p.role) && p.role !== target.role) {
          parentOnly();
          const parents = Object.values(s.members).filter((m) => m.role === 'parent');
          if (target.role === 'parent' && parents.length === 1) throw new UserError('חייב להישאר לפחות הורה אחד');
          target.role = p.role;
        }
        return;
      }
      case 'member.remove': {
        parentOnly();
        const target = s.members[str(p.id, 20)];
        if (!target) return;
        if (target.id === me.id) throw new UserError('אי אפשר להסיר את עצמך');
        delete s.members[target.id];
        for (const sub of Object.values(this.subs)) if (sub.memberId === target.id) delete this.subs[sub.id];
        for (const ws of this.ctx.getWebSockets()) {
          const w = ws.deserializeAttachment() as Who | null;
          if (w?.kind === 'member' && w.id === target.id) ws.close(4001, 'removed');
        }
        fx.log.push({ ts: now, level: 'info', text: `${me.name} הסיר/ה את ${target.name}` });
        return;
      }
      case 'invite.create': {
        parentOnly();
        const role: Role = ROLES.includes(p.role) ? p.role : 'parent';
        const code = await this.directory().createCode('invite', s.family.id, role, 7 * 24 * 3600_000);
        return { code };
      }
      case 'family.rename': parentOnly(); s.family.name = str(p.name, 40) || s.family.name; return;
      case 'settings.update': {
        parentOnly();
        const c = s.settings;
        const next: Settings = {
          ...c,
          confirmSec: num(p.confirmSec, 30, 600, c.confirmSec),
          alarmSec: num(p.alarmSec, 30, 600, c.alarmSec),
          familySec: num(p.familySec, 60, 1800, c.familySec),
          stopSec: num(p.stopSec, 45, 600, c.stopSec),
          lostSec: num(p.lostSec, 120, 1800, c.lostSec),
          walkAwayM: num(p.walkAwayM, 15, 200, c.walkAwayM),
          nearM: num(p.nearM, 20, 500, c.nearM),
          leaveM: num(p.leaveM, 50, 1000, c.leaveM),
        };
        if (Array.isArray(p.contacts)) {
          next.contacts = p.contacts.slice(0, 5)
            .map((x: any) => ({ name: str(x?.name, 30), phone: str(x?.phone, 20).replace(/[^\d+*#-]/g, '') }))
            .filter((x: { name: string; phone: string }) => x.name && x.phone);
        }
        s.settings = next;
        return;
      }

      // --- push ---
      case 'push.sub': {
        const sub = p.sub as PushSub | undefined;
        if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://') || !sub.keys?.p256dh || !sub.keys?.auth) {
          throw new UserError('לא הצלחנו להפעיל התראות במכשיר הזה');
        }
        const id = await this.subId(sub.endpoint);
        this.subs[id] = { id, memberId: me.id, sub: { endpoint: sub.endpoint.slice(0, 1000), keys: { p256dh: str(sub.keys.p256dh, 200), auth: str(sub.keys.auth, 100) } } };
        const mine = Object.values(this.subs).filter((x) => x.memberId === me.id);
        for (const old of mine.slice(0, Math.max(0, mine.length - 5))) delete this.subs[old.id];
        return;
      }
      case 'push.unsub': delete this.subs[await this.subId(str(p.endpoint, 1000))]; return;
    }
    throw new UserError('פעולה לא מוכרת');
  }

  private readRoutine(r: any, c: Child, now: number): Routine {
    const s = this.s!;
    const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!s.places[r?.placeId]) throw new UserError('בחרו גן או בית ספר לשגרה');
    if (!hm.test(r.arriveBy) || !hm.test(r.pickupBy) || hmToMin(r.pickupBy) <= hmToMin(r.arriveBy)) {
      throw new UserError('שעת האיסוף צריכה להיות אחרי שעת ההגעה');
    }
    const days = [...new Set((Array.isArray(r.days) ? r.days : []).filter((d: unknown) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))] as number[];
    if (!days.length) throw new UserError('בחרו לפחות יום אחד');
    // do not fire for a time that already passed today
    const t = localParts(now, s.settings.tz);
    c.chk = {
      date: t.date,
      arrival: t.minutes >= hmToMin(r.arriveBy) ? 'ok' : undefined,
      pickup: t.minutes >= hmToMin(r.pickupBy) ? 'ok' : undefined,
    };
    return { enabled: r.enabled !== false, placeId: r.placeId, days: days.sort(), arriveBy: r.arriveBy, pickupBy: r.pickupBy };
  }

  private directory() {
    return this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('global'));
  }

  private async subId(endpoint: string): Promise<string> {
    const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
    return [...new Uint8Array(h).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- views ----------

  private snapshot(who: Who): Snapshot | ChildSnapshot | StaffSnapshot {
    const s = this.s!;
    const now = Date.now();
    if (who.kind === 'child') {
      const c = s.children[who.id];
      const holder: Member | undefined = c.state.memberId ? s.members[c.state.memberId] : undefined;
      return {
        kind: 'child', now, familyName: s.family.name,
        child: { id: c.id, name: c.name, emoji: c.emoji, color: c.color, state: c.state },
        holder: holder ? { name: holder.name, phone: holder.phone } : undefined,
        sos: Object.values(s.watches).some((w) => w.kind === 'sos' && w.phase !== 'done' && w.fromChildId === c.id),
      };
    }
    if (who.kind === 'staff') {
      const place = s.places[who.id];
      const t = localParts(now, s.settings.tz);
      return {
        kind: 'staff', now, familyName: s.family.name, place: { id: place.id, name: place.name },
        children: Object.values(s.children).filter((c) => c.routine?.placeId === place.id).map((c) => ({
          id: c.id, name: c.name, emoji: c.emoji, color: c.color, since: c.state.since,
          mark: c.state.status === 'place' && c.state.placeId === place.id ? 'in' as const : c.skipDate === t.date ? 'home' as const : 'out' as const,
          expected: !!c.routine?.enabled && c.routine.days.includes(t.dow) && c.skipDate !== t.date,
        })),
      };
    }
    return {
      kind: 'member', now, me: who.id, family: s.family,
      members: Object.values(s.members).sort((a, b) => a.createdAt - b.createdAt),
      children: Object.values(s.children).map(({ device, ...c }) => ({ ...c, device: device ? { pairedAt: device.pairedAt } : undefined })),
      places: Object.values(s.places).map(({ staffKey, ...p }) => ({ ...p, hasStaffLink: !!staffKey })),
      watches: Object.values(s.watches).sort((a, b) => b.startedAt - a.startedAt),
      settings: s.settings,
      log: this.logCache,
    };
  }

  private broadcast() {
    const cache = new Map<string, string>();
    for (const ws of this.ctx.getWebSockets()) {
      const who = ws.deserializeAttachment() as Who | null;
      if (!who) continue;
      if (!this.valid(who)) { try { ws.close(4001, 'gone'); } catch { /* closed */ } continue; }
      const key = `${who.kind}:${who.id}`;
      let msg = cache.get(key);
      if (!msg) { msg = JSON.stringify({ t: 'snap', s: this.snapshot(who) }); cache.set(key, msg); }
      try { ws.send(msg); } catch { /* socket is closing */ }
    }
  }

  /** In-app banners over the socket, and Web Push for phones whose app is closed. */
  private async deliver(notices: Notice[]) {
    for (const ws of this.ctx.getWebSockets()) {
      const who = ws.deserializeAttachment() as Who | null;
      if (who?.kind !== 'member') continue;
      for (const n of notices) {
        if (!n.to.includes(who.id)) continue;
        try { ws.send(JSON.stringify({ t: 'notice', n: { ...n, to: undefined } })); } catch { /* closing */ }
      }
    }
    if (!this.env.VAPID_JWK || !this.env.VAPID_PUBLIC) return;
    let vapid: Vapid;
    try {
      vapid = { publicKey: this.env.VAPID_PUBLIC, privateJwk: JSON.parse(this.env.VAPID_JWK), subject: this.origin || 'https://hayeled.roikodev.com' };
    } catch { return; }
    const jobs: Promise<void>[] = [];
    const dead: string[] = [];
    for (const n of notices) {
      for (const sub of Object.values(this.subs)) {
        if (!n.to.includes(sub.memberId)) continue;
        const payload = { title: n.title, body: n.body, level: n.level, tag: n.tag, watchId: n.watchId, ts: Date.now() };
        jobs.push(
          sendPush(vapid, sub.sub, payload, n.level === 'alarm' || n.level === 'ask')
            .then((status) => { if (status === 404 || status === 410) dead.push(sub.id); })
            .catch((e) => console.error('push failed', e)),
        );
      }
    }
    await Promise.all(jobs);
    if (dead.length) {
      for (const id of dead) delete this.subs[id];
      this.persist();
    }
  }
}
