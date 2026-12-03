/**
 * Safety engine — pure logic, no I/O.
 *
 * Design rule: the system must fail towards alerting. Nothing here depends on
 * a phone *detecting* something. Every open responsibility ("watch") carries a
 * server-side deadline; if no human confirms where each child is, the engine
 * escalates on its own: responsible adult -> whole family -> emergency contacts.
 */
import { dist, hmToMin, localParts } from './geo';
import type {
  AskReason, Child, FamilyState, Fx, Member, Notice, Outcome, Pos, Settings, Watch,
} from './types';

export class UserError extends Error {}

export const DEFAULT_SETTINGS: Settings = {
  confirmSec: 120,
  alarmSec: 120,
  familySec: 180,
  stopSec: 120,
  lostSec: 240,
  walkAwayM: 30,
  nearM: 50,
  leaveM: 150,
  repeatSec: 60,
  contacts: [],
  tz: 'Asia/Jerusalem',
};

const SEC = 1000;
const MIN = 60 * SEC;
const MOVING_MPS = 3; // ~11 km/h: faster than walking
const DRIVING_MPS = 6; // ~22 km/h: clearly a vehicle
const FRESH_MS = 60 * SEC;

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);
export const newFx = (): Fx => ({ notices: [], log: [] });

// ---------- small helpers ----------

export function kidsText(s: FamilyState, ids: string[]): string {
  const names = ids.map((id) => s.children[id]?.name).filter(Boolean) as string[];
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ו${names[names.length - 1]}`;
}

const open = (s: FamilyState) => Object.values(s.watches).filter((w) => w.phase !== 'done');
const allIds = (s: FamilyState) => Object.keys(s.members);
const familyIds = (s: FamilyState) =>
  Object.values(s.members).filter((m) => m.role !== 'emergency').map((m) => m.id);
function parentIds(s: FamilyState): string[] {
  const p = Object.values(s.members).filter((m) => m.role === 'parent').map((m) => m.id);
  return p.length ? p : familyIds(s);
}

function log(fx: Fx, now: number, level: 'info' | 'ok' | 'warn' | 'alarm', text: string, childIds?: string[]) {
  fx.log.push({ ts: now, level, text, childIds });
}

function member(s: FamilyState, id: string): Member {
  const m = s.members[id];
  if (!m) throw new UserError('המשתמש לא נמצא במשפחה');
  return m;
}

function validKids(s: FamilyState, ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && !!s.children[id]))];
}

function today(s: FamilyState, now: number) {
  return localParts(now, s.settings.tz);
}

function touchChk(c: Child, date: string) {
  if (c.chk?.date !== date) c.chk = { date };
  return c.chk;
}

// ---------- who gets asked, and how long until the next step ----------

function escSteps(s: FamilyState, w: Watch): number[] {
  const c = s.settings;
  switch (w.kind) {
    case 'drive':
    case 'outing': return [c.confirmSec, c.alarmSec, c.familySec];
    case 'arrival': return [300, 300, 600];
    case 'pickup': return [600, 600, 1200];
    case 'handoff': return [180, 300, 600];
    case 'sos': return [0, 0, 300];
  }
}

function audienceFor(s: FamilyState, w: Watch, level: number): string[] {
  if (level >= 3) return allIds(s);
  if (level >= 2) return familyIds(s);
  switch (w.kind) {
    case 'drive':
    case 'outing':
      return s.members[w.memberId] ? [w.memberId] : familyIds(s);
    case 'handoff': {
      const ids = [w.toMemberId, level >= 1 ? w.memberId : undefined].filter((id): id is string => !!id && !!s.members[id]);
      return ids.length ? ids : familyIds(s);
    }
    case 'arrival':
    case 'pickup': return parentIds(s);
    case 'sos': return familyIds(s);
  }
}

/** Human wording for a watch at its current level. */
export function describe(s: FamilyState, w: Watch): { title: string; body: string } {
  const kids = kidsText(s, w.childIds) || 'הילדים';
  const who = s.members[w.memberId]?.name ?? 'האחראי';
  const place = (w.placeId && s.places[w.placeId]?.name) || 'היעד';
  const L = w.level;
  switch (w.kind) {
    case 'drive': {
      if (L === 0) {
        const why: Partial<Record<AskReason, string>> = {
          stopped: 'הרכב עצר.',
          arrived: `הגעתם אל ${place}.`,
          eta: 'זמן הנסיעה שהגדרתם עבר.',
          lost: 'אבד הקשר עם הטלפון בזמן הנסיעה.',
          checkin: 'בדיקת מצב בזמן נסיעה.',
          manual: 'סיימתם נסיעה.',
        };
        return { title: `לאשר: ${kids} מחוץ לרכב?`, body: `${why[w.reason ?? 'manual'] ?? ''} סמנו היכן כל ילד נמצא.` };
      }
      if (L === 1) {
        return {
          title: `עצרו! האם ${kids} עדיין ברכב?`,
          body: `${w.walkedAway ? 'התרחקתם מהרכב בלי לאשר.' : 'עדיין לא התקבל אישור.'} בדקו את המושב האחורי עכשיו.`,
        };
      }
      if (L === 2) return { title: `חשש: ${kids} עדיין ברכב`, body: `אין אישור מ${who} שהילדים יצאו מהרכב. התקשרו עכשיו.` };
      return { title: `חירום: אין אישור לגבי ${kids}`, body: `אין מענה מ${who} אחרי נסיעה. התקשרו, ואם אין מענה חייגו 100.` };
    }
    case 'outing': {
      if (L === 0) {
        if (w.reason === 'left') return { title: `עזבתם את המקום. ${kids} איתכם?`, body: 'אשרו שאף ילד לא נשאר מאחור.' };
        return { title: `ספירת ילדים: ${kids} לידכם?`, body: 'הביטו סביב ואשרו שכולם איתכם.' };
      }
      if (L === 1) {
        if (w.reason === 'far') {
          return { title: `התרחקות: ${kidsText(s, w.farChildIds ?? []) || kids}`, body: `המרחק ביניכם גדול מ-${s.settings.nearM} מטר. בדקו עכשיו.` };
        }
        return { title: `עצרו! איפה ${kids}?`, body: 'עדיין לא התקבל אישור. ודאו שכל הילדים איתכם.' };
      }
      if (L === 2) return { title: `חשש: אין אישור לגבי ${kids}`, body: `${who} בבילוי עם הילדים ולא מאשר/ת שכולם איתו/ה. התקשרו עכשיו.` };
      return { title: `חירום: אין אישור לגבי ${kids}`, body: `אין מענה מ${who}. התקשרו, ואם אין מענה חייגו 100.` };
    }
    case 'arrival': {
      if (L === 0) {
        return w.reason === 'absent'
          ? { title: `הצוות מדווח: ${kids} לא ב${place}`, body: 'אשרו מיד היכן הילד נמצא.' }
          : { title: `${kids}: אין אישור הגעה אל ${place}`, body: 'אשרו היכן הילד נמצא: שם, בבית או איתכם.' };
      }
      if (L === 1) return { title: `עצרו! איפה ${kids}?`, body: `אין אישור הגעה אל ${place}. בדקו גם ברכב.` };
      if (L === 2) return { title: `חשש: ${kids} לא ב${place} ואין אישור`, body: 'אף הורה לא אישר היכן הילד. בדקו ברכבים והתקשרו עכשיו.' };
      return { title: `חירום: ${kids} לא אותר/ה`, body: `אין אישור הגעה אל ${place} ואין מענה מההורים. חייגו 100.` };
    }
    case 'pickup': {
      if (L === 0) return { title: `${kids} עדיין ב${place}`, body: 'מי אוסף? אשרו איסוף או עדכנו שאתם בדרך.' };
      if (L === 1) return { title: `${kids} מחכה ב${place}`, body: 'שעת האיסוף עברה ואף אחד לא אישר.' };
      return { title: `אף אחד לא אסף את ${kids}`, body: `שעת האיסוף מ${place} עברה מזמן. התקשרו עכשיו.` };
    }
    case 'handoff': {
      const to = (w.toMemberId && s.members[w.toMemberId]?.name) || '';
      if (L === 0) return { title: `קבלת משמרת: ${kids}`, body: `${who} מעביר/ה אליך את האחריות. אשרו שהילדים איתכם.` };
      if (L === 1) return { title: `ההעברה של ${kids} לא אושרה`, body: `${to} עדיין לא אישר/ה קבלה מ${who}.` };
      return { title: `חשש: לא ברור מי עם ${kids}`, body: `${who} העביר/ה אחריות אל ${to} ואין אישור קבלה.` };
    }
    case 'sos': {
      const from = w.fromChildId ? s.children[w.fromChildId]?.name : who;
      return { title: `קריאת חירום מ${from ?? ''}`, body: 'נלחץ כפתור חירום. המיקום האחרון מופיע במפה.' };
    }
  }
}

function notifyWatch(s: FamilyState, fx: Fx, now: number, w: Watch) {
  const d = describe(s, w);
  const n: Notice = {
    to: w.audience, title: d.title, body: d.body,
    level: w.level >= 1 ? 'alarm' : 'ask', tag: `w-${w.id}`, watchId: w.id,
  };
  fx.notices.push(n);
  w.lastNotifyAt = now;
}

function ask(s: FamilyState, fx: Fx, now: number, w: Watch, reason: AskReason, level: 0 | 1 | 2 = 0) {
  w.phase = 'ask';
  w.reason = reason;
  w.level = level;
  w.askedAt = now;
  w.walkedAway = false;
  w.fastCount = 0;
  w.audience = audienceFor(s, w, level);
  w.nextEscAt = now + (escSteps(s, w)[level] ?? 300) * SEC;
  notifyWatch(s, fx, now, w);
  log(fx, now, level >= 1 ? 'alarm' : 'warn', describe(s, w).title, w.childIds);
}

function escalate(s: FamilyState, fx: Fx, now: number, w: Watch) {
  if (w.level >= 3) return;
  w.level = (w.level + 1) as 1 | 2 | 3;
  w.audience = audienceFor(s, w, w.level);
  w.nextEscAt = w.level < 3 ? now + (escSteps(s, w)[w.level] ?? 300) * SEC : undefined;
  notifyWatch(s, fx, now, w);
  log(fx, now, 'alarm', describe(s, w).title, w.childIds);
}

/** Tell everybody who was alarmed that it is over. */
function allClear(s: FamilyState, fx: Fx, w: Watch, text: string) {
  if (w.phase === 'ask' && w.audience.length) {
    fx.notices.push({ to: w.audience, title: 'הכול בסדר', body: text, level: 'ok', tag: `w-${w.id}`, watchId: w.id });
  }
}

function endWatch(s: FamilyState, fx: Fx, now: number, w: Watch, by: string, text: string, level: 'ok' | 'info' = 'ok') {
  allClear(s, fx, w, text);
  log(fx, now, level, text, w.childIds);
  w.phase = 'done';
  w.endedAt = now;
  w.endedBy = by;
  w.endText = text;
  w.audience = [];
  w.nextEscAt = undefined;
}

function backToActive(s: FamilyState, fx: Fx, now: number, w: Watch, text: string) {
  allClear(s, fx, w, text);
  log(fx, now, 'info', text, w.childIds);
  w.phase = 'active';
  w.level = 0;
  w.reason = undefined;
  w.audience = [];
  w.nextEscAt = undefined;
  w.walkedAway = false;
  w.fastCount = 0;
}

/** Pull children out of any other open watch: a child has one responsible adult at a time. */
function claim(s: FamilyState, fx: Fx, now: number, kids: string[], by: string, except?: string) {
  for (const w of open(s)) {
    if (w.id === except || w.kind === 'sos') continue;
    const had = w.childIds.some((id) => kids.includes(id));
    if (!had) continue;
    if (w.kind === 'arrival') {
      for (const id of w.childIds) if (kids.includes(id) && s.children[id]?.chk) s.children[id].chk!.arrival = undefined;
    }
    w.childIds = w.childIds.filter((id) => !kids.includes(id));
    if (!w.childIds.length) endWatch(s, fx, now, w, by, `${by} לקח/ה אחריות על הילדים`, 'info');
  }
}

function applyOutcome(s: FamilyState, now: number, actor: Member, c: Child, o: Outcome, w?: Watch) {
  const base = { since: now, by: actor.name };
  const t = today(s, now);
  switch (o?.to) {
    case 'me':
      c.state = { status: 'with', memberId: actor.id, ...base };
      break;
    case 'member':
      if (!s.members[o.memberId]) throw new UserError('בן המשפחה לא נמצא');
      c.state = { status: 'with', memberId: o.memberId, ...base };
      break;
    case 'place': {
      const p = s.places[o.placeId];
      if (!p) throw new UserError('המקום לא נמצא');
      c.state = p.kind === 'home' ? { status: 'home', placeId: p.id, ...base } : { status: 'place', placeId: p.id, ...base };
      if (c.routine?.placeId === p.id) touchChk(c, t.date).arrival = 'ok';
      break;
    }
    case 'home':
      c.state = { status: 'home', ...base };
      if (w?.kind === 'arrival') {
        c.skipDate = t.date;
        const chk = touchChk(c, t.date);
        chk.arrival = 'ok';
        chk.pickup = 'ok';
      }
      break;
    default:
      throw new UserError('סמנו היכן נמצא כל ילד');
  }
}

function outcomeText(s: FamilyState, actor: Member, o: Outcome): string {
  switch (o.to) {
    case 'me': return `עם ${actor.name}`;
    case 'member': return `עם ${s.members[o.memberId]?.name ?? ''}`;
    case 'place': return `ב${s.places[o.placeId]?.name ?? ''}`;
    case 'home': return 'בבית';
  }
}

// ---------- actions ----------

export function startDrive(
  s: FamilyState, fx: Fx, now: number, memberId: string,
  p: { childIds: string[]; placeId?: string; etaMin?: number },
): Watch {
  const m = member(s, memberId);
  const kids = validKids(s, p.childIds);
  if (!kids.length) throw new UserError('בחרו לפחות ילד אחד');
  const place = p.placeId ? s.places[p.placeId] : undefined;
  claim(s, fx, now, kids, m.name);

  let etaMin = typeof p.etaMin === 'number' && p.etaMin > 0 ? Math.min(p.etaMin, 600) : undefined;
  if (!etaMin && place) {
    // rough city estimate: 30 km/h door to door plus parking time
    etaMin = m.pos ? Math.ceil((dist(m.pos, place) / 1000 / 30) * 60) + 6 : 25;
  }
  const w: Watch = {
    id: newId(), kind: 'drive', phase: 'active', level: 0, memberId, childIds: kids,
    placeId: place?.id, startedAt: now, audience: [],
    etaAt: etaMin ? now + etaMin * MIN : undefined,
    checkAt: etaMin ? undefined : now + 15 * MIN,
    anchor: m.pos ? { lat: m.pos.lat, lng: m.pos.lng } : undefined,
  };
  s.watches[w.id] = w;
  for (const id of kids) s.children[id].state = { status: 'car', memberId, since: now, by: m.name };
  log(fx, now, 'info', `${m.name} בנסיעה עם ${kidsText(s, kids)}${place ? ` אל ${place.name}` : ''}`, kids);
  return w;
}

export function startOuting(
  s: FamilyState, fx: Fx, now: number, memberId: string,
  p: { childIds: string[]; placeId?: string; checkEveryMin?: number },
): Watch {
  const m = member(s, memberId);
  const kids = validKids(s, p.childIds);
  if (!kids.length) throw new UserError('בחרו לפחות ילד אחד');
  const place = p.placeId ? s.places[p.placeId] : undefined;
  claim(s, fx, now, kids, m.name);
  const every = typeof p.checkEveryMin === 'number' && p.checkEveryMin > 0 ? Math.max(5, Math.min(p.checkEveryMin, 120)) : 0;
  const w: Watch = {
    id: newId(), kind: 'outing', phase: 'active', level: 0, memberId, childIds: kids,
    placeId: place?.id, startedAt: now, audience: [],
    checkEveryMin: every || undefined,
    checkAt: every ? now + every * MIN : undefined,
    anchor: place ? { lat: place.lat, lng: place.lng } : m.pos ? { lat: m.pos.lat, lng: m.pos.lng } : undefined,
  };
  s.watches[w.id] = w;
  for (const id of kids) s.children[id].state = { status: 'outing', memberId, placeId: place?.id, since: now, by: m.name };
  log(fx, now, 'info', `${m.name} בבילוי עם ${kidsText(s, kids)}${place ? ` ב${place.name}` : ''}`, kids);
  return w;
}

export function startHandoff(
  s: FamilyState, fx: Fx, now: number, memberId: string,
  p: { childIds: string[]; toMemberId: string },
): Watch {
  const m = member(s, memberId);
  const to = s.members[p.toMemberId];
  if (!to || to.id === memberId) throw new UserError('בחרו למי להעביר את המשמרת');
  const kids = validKids(s, p.childIds);
  if (!kids.length) throw new UserError('בחרו לפחות ילד אחד');
  for (const w of open(s)) {
    if (w.kind === 'handoff' && w.childIds.some((id) => kids.includes(id))) {
      throw new UserError('כבר יש העברת משמרת פתוחה לילד הזה');
    }
  }
  const w: Watch = {
    id: newId(), kind: 'handoff', phase: 'active', level: 0, memberId, toMemberId: to.id,
    childIds: kids, startedAt: now, audience: [],
  };
  s.watches[w.id] = w;
  ask(s, fx, now, w, 'handoff', 0);
  return w;
}

export function sos(s: FamilyState, fx: Fx, now: number, who: { kind: 'member' | 'child'; id: string }): Watch {
  const existing = open(s).find((w) => w.kind === 'sos' && (who.kind === 'child' ? w.fromChildId === who.id : w.memberId === who.id && !w.fromChildId));
  if (existing) return existing;
  const pos = who.kind === 'child' ? s.children[who.id]?.pos : s.members[who.id]?.pos;
  const w: Watch = {
    id: newId(), kind: 'sos', phase: 'active', level: 0,
    memberId: who.kind === 'member' ? who.id : '',
    fromChildId: who.kind === 'child' ? who.id : undefined,
    childIds: who.kind === 'child' ? [who.id] : [],
    startedAt: now, audience: [],
    anchor: pos ? { lat: pos.lat, lng: pos.lng } : undefined,
  };
  s.watches[w.id] = w;
  ask(s, fx, now, w, 'sos', 2);
  return w;
}

/** "We arrived" pressed by the driver, or the charger was unplugged. */
export function park(s: FamilyState, fx: Fx, now: number, memberId: string, watchId: string) {
  const w = s.watches[watchId];
  if (!w || w.phase !== 'active' || w.kind !== 'drive') return;
  const m = member(s, memberId);
  if (m.pos && now - m.pos.ts < FRESH_MS) w.anchor = { lat: m.pos.lat, lng: m.pos.lng };
  ask(s, fx, now, w, 'manual', 0);
}

/** A person states where every child of the watch is. This is the "V". */
export function resolve(
  s: FamilyState, fx: Fx, now: number, actorId: string, watchId: string,
  outcomes: Record<string, Outcome> = {},
) {
  const w = s.watches[watchId];
  if (!w || w.phase === 'done') throw new UserError('המשמרת כבר נסגרה');
  const actor = member(s, actorId);
  if (actor.role === 'emergency' && w.level < 3) throw new UserError('אין הרשאה לאשר את המשמרת הזו');
  if (w.kind === 'handoff' && actorId !== w.toMemberId && w.level < 2) {
    throw new UserError('רק מי שמקבל את המשמרת יכול לאשר אותה');
  }
  if (w.kind === 'sos') {
    endWatch(s, fx, now, w, actor.name, `${actor.name} סגר/ה את קריאת החירום`);
    return;
  }
  const parts: string[] = [];
  for (const id of w.childIds) {
    const c = s.children[id];
    if (!c) continue;
    const o = w.kind === 'handoff' && actorId === w.toMemberId ? ({ to: 'me' } as Outcome) : outcomes[id];
    if (!o) throw new UserError('סמנו היכן נמצא כל ילד');
    applyOutcome(s, now, actor, c, o, w);
    parts.push(`${c.name} ${outcomeText(s, actor, o)}`);
    if (w.kind === 'pickup') touchChk(c, today(s, now).date).pickup = 'ok';
  }
  claim(s, fx, now, w.childIds, actor.name, w.id);
  endWatch(s, fx, now, w, actor.name, `${actor.name} אישר/ה: ${parts.join(', ')}`);
}

/** "Still driving" / "everyone is here" / "on my way": keep the watch open, restart the clock. */
export function keepGoing(s: FamilyState, fx: Fx, now: number, actorId: string, watchId: string, minutes?: number) {
  const w = s.watches[watchId];
  if (!w || w.phase !== 'ask') return;
  const actor = member(s, actorId);
  if (actor.role === 'emergency') throw new UserError('אין הרשאה');
  const mins = Math.max(1, Math.min(typeof minutes === 'number' ? minutes : 0, 120));
  const kids = kidsText(s, w.childIds);
  switch (w.kind) {
    case 'drive':
      w.stopAt = undefined;
      w.everMoved = false;
      w.etaAt = minutes ? now + mins * MIN : undefined;
      w.checkAt = minutes ? undefined : now + 10 * MIN;
      backToActive(s, fx, now, w, `${actor.name}: ממשיכים בנסיעה, ${kids} ברכב`);
      break;
    case 'outing':
      w.farSince = undefined;
      w.farChildIds = [];
      if (w.reason === 'left' && actor.pos) w.anchor = { lat: actor.pos.lat, lng: actor.pos.lng };
      w.checkAt = w.checkEveryMin ? now + w.checkEveryMin * MIN : undefined;
      backToActive(s, fx, now, w, `${actor.name} אישר/ה: ${kids} איתו/ה`);
      break;
    case 'arrival':
    case 'pickup':
      w.checkAt = now + (minutes ? mins : w.kind === 'arrival' ? 10 : 15) * MIN;
      backToActive(s, fx, now, w, `${actor.name}: בדרך${w.kind === 'pickup' ? ' לאסוף את' : ' עם'} ${kids}`);
      break;
    default:
      throw new UserError('אי אפשר לדחות את המשמרת הזו');
  }
}

export function cancelWatch(s: FamilyState, fx: Fx, now: number, actorId: string, watchId: string) {
  const w = s.watches[watchId];
  if (!w || w.phase === 'done') return;
  const actor = member(s, actorId);
  if (w.kind !== 'handoff') throw new UserError('כדי לסגור משמרת צריך לאשר היכן כל ילד');
  if (actorId !== w.memberId && actorId !== w.toMemberId) throw new UserError('אין הרשאה');
  endWatch(s, fx, now, w, actor.name, `העברת המשמרת של ${kidsText(s, w.childIds)} בוטלה על ידי ${actor.name}`, 'info');
  if (actorId === w.toMemberId && s.members[w.memberId]) {
    fx.notices.push({
      to: [w.memberId], level: 'ask', tag: `w-${w.id}`,
      title: `${actor.name} לא קיבל/ה את המשמרת`, body: `${kidsText(s, w.childIds)} עדיין באחריותך.`,
    });
  }
}

/** Manual status update from the home screen. */
export function setChild(s: FamilyState, fx: Fx, now: number, actorId: string, childId: string, o: Outcome) {
  const actor = member(s, actorId);
  const c = s.children[childId];
  if (!c) throw new UserError('הילד לא נמצא');
  if (actor.role === 'emergency') throw new UserError('אין הרשאה');
  claim(s, fx, now, [childId], actor.name);
  applyOutcome(s, now, actor, c, o);
  log(fx, now, 'ok', `${actor.name} עדכן/ה: ${c.name} ${outcomeText(s, actor, o)}`, [childId]);
}

/** Marks from the kindergarten / school staff link. */
export function staffMark(s: FamilyState, fx: Fx, now: number, placeId: string, childId: string, action: 'in' | 'out' | 'absent'): string {
  const place = s.places[placeId];
  const c = s.children[childId];
  if (!place || !c || c.routine?.placeId !== placeId) throw new UserError('הילד לא רשום במקום הזה');
  const t = today(s, now);
  const staff = `הצוות ב${place.name}`;
  if (action === 'in') {
    claim(s, fx, now, [childId], staff);
    c.state = { status: 'place', placeId, since: now, by: staff };
    touchChk(c, t.date).arrival = 'ok';
    if (c.skipDate === t.date) c.skipDate = undefined;
    log(fx, now, 'ok', `${staff} אישר: ${c.name} הגיע/ה`, [childId]);
    fx.notices.push({ to: parentIds(s), level: 'ok', tag: `in-${childId}`, title: `${c.name} ב${place.name}`, body: `${staff} אישר הגעה.` });
    return 'נרשמה הגעה';
  }
  if (action === 'out') {
    c.state = { status: 'unknown', since: now, by: staff, note: `נאסף/ה מ${place.name}` };
    touchChk(c, t.date).pickup = 'ok';
    log(fx, now, 'info', `${staff}: ${c.name} נאסף/ה`, [childId]);
    fx.notices.push({ to: parentIds(s), level: 'info', tag: `out-${childId}`, title: `${c.name} נאסף/ה מ${place.name}`, body: 'עדכנו באפליקציה עם מי הילד עכשיו.' });
    return 'נרשם איסוף';
  }
  // absent
  if (c.skipDate === t.date) return 'ההורים עדכנו שהילד נשאר בבית היום';
  if (c.state.status === 'place' && c.state.placeId === placeId) c.state = { status: 'unknown', since: now, by: staff, note: `לא נמצא/ת ב${place.name}` };
  const existing = open(s).find((w) => w.kind === 'arrival' && w.childIds.includes(childId));
  if (existing) {
    if (existing.phase === 'ask' && existing.level < 1) escalate(s, fx, now, existing);
    else if (existing.phase === 'active') ask(s, fx, now, existing, 'absent', 1);
    return 'ההורים כבר קיבלו התראה';
  }
  if (open(s).some((w) => w.kind === 'drive' && w.childIds.includes(childId))) {
    return 'הילד רשום כרגע בנסיעה עם אחד ההורים';
  }
  const w: Watch = {
    id: newId(), kind: 'arrival', phase: 'active', level: 0, memberId: '', childIds: [childId],
    placeId, startedAt: now, audience: [],
  };
  s.watches[w.id] = w;
  touchChk(c, t.date).arrival = 'asked';
  ask(s, fx, now, w, 'absent', 1);
  return 'נשלחה התראה להורים';
}

// ---------- location stream ----------

function speedOf(prev: Pos | undefined, pos: Pos): number {
  if (typeof pos.speed === 'number' && pos.speed >= 0) return pos.speed;
  if (!prev) return 0;
  const dt = (pos.ts - prev.ts) / 1000;
  if (dt < 2 || dt > 60) return 0;
  const d = dist(prev, pos);
  return d > Math.max(prev.acc, pos.acc, 15) ? d / dt : 0;
}

function fresh(p: Pos | undefined, now: number): p is Pos {
  return !!p && now - p.ts < FRESH_MS;
}

function computeFar(s: FamilyState, w: Watch, now: number) {
  const m = s.members[w.memberId];
  if (!m || !fresh(m.pos, now)) return;
  const far: string[] = [];
  let measured = false;
  for (const id of w.childIds) {
    const c = s.children[id];
    if (!c?.device || !fresh(c.pos, now)) continue;
    measured = true;
    if (dist(m.pos, c.pos) - m.pos.acc - c.pos.acc > s.settings.nearM) far.push(id);
  }
  if (!measured) return;
  w.farChildIds = far;
  if (far.length) w.farSince ??= now;
  else w.farSince = undefined;
}

export function onMemberLocation(s: FamilyState, fx: Fx, now: number, memberId: string, pos: Pos, battery?: number | null) {
  const m = s.members[memberId];
  if (!m) return;
  const prev = m.pos;
  const sp = speedOf(prev, pos);
  m.pos = pos;
  m.seenAt = now;
  if (battery !== undefined) m.battery = battery;
  const here = { lat: pos.lat, lng: pos.lng };

  for (const w of open(s)) {
    if (w.memberId !== memberId) continue;
    if (w.kind === 'drive') {
      if (w.phase === 'active') {
        if (sp >= MOVING_MPS) {
          w.everMoved = true;
          w.stopAt = undefined;
          w.checkAt = undefined;
          w.anchor = here;
        } else if (w.everMoved) {
          if (!w.stopAt) { w.stopAt = now; w.anchor = here; }
          const place = w.placeId ? s.places[w.placeId] : undefined;
          if (place && dist(pos, place) <= place.radius + Math.min(pos.acc, 40) && now - w.stopAt >= 20 * SEC) {
            ask(s, fx, now, w, 'arrived', 0);
          }
        } else {
          w.anchor = here;
        }
      } else if (w.phase === 'ask' && w.level <= 1) {
        if (sp >= DRIVING_MPS) {
          w.fastCount = (w.fastCount ?? 0) + 1;
          if (w.fastCount >= 2 && (w.reason === 'stopped' || w.reason === 'lost' || w.reason === 'checkin')) {
            w.everMoved = true;
            w.stopAt = undefined;
            w.checkAt = undefined;
            backToActive(s, fx, now, w, `הנסיעה של ${m.name} נמשכת`);
            continue;
          }
        } else {
          w.fastCount = 0;
        }
        // Walking away from the parked car without confirming: alarm right now.
        if (!w.walkedAway && w.anchor && sp < MOVING_MPS && dist(pos, w.anchor) - pos.acc > s.settings.walkAwayM) {
          w.walkedAway = true;
          if (w.level === 0) escalate(s, fx, now, w);
        }
      }
    } else if (w.kind === 'outing') {
      computeFar(s, w, now);
      if (w.phase === 'active' && !w.anchor) w.anchor = here; // first fix after the outing started
      if (w.phase === 'active' && w.anchor) {
        const place = w.placeId ? s.places[w.placeId] : undefined;
        const limit = Math.max(s.settings.leaveM, place ? place.radius + 60 : 0);
        if (dist(pos, w.anchor) - pos.acc > limit) ask(s, fx, now, w, 'left', 0);
      }
    }
  }
}

export function onChildLocation(s: FamilyState, fx: Fx, now: number, childId: string, pos: Pos, battery?: number | null) {
  const c = s.children[childId];
  if (!c) return;
  c.pos = pos;
  c.seenAt = now;
  if (battery !== undefined) {
    c.battery = battery;
    if (typeof battery === 'number') {
      if (battery <= 0.15 && !c.lowBat) {
        c.lowBat = true;
        fx.notices.push({ to: parentIds(s), level: 'info', tag: `bat-${c.id}`, title: `סוללה חלשה אצל ${c.name}`, body: `נותרו ${Math.round(battery * 100)}%. בקרוב לא יתקבל מיקום.` });
        log(fx, now, 'warn', `סוללה חלשה במכשיר של ${c.name}`, [c.id]);
      } else if (battery > 0.25) c.lowBat = false;
    }
  }

  // geofences, with hysteresis so GPS jitter does not flap
  const inWatch = open(s).some((w) => (w.kind === 'drive' || w.kind === 'outing') && w.childIds.includes(childId));
  const current = c.inPlace ? s.places[c.inPlace] : undefined;
  let next = c.inPlace;
  if (current && dist(pos, current) > current.radius + 30 + Math.min(pos.acc, 50)) next = undefined;
  if (!next) {
    const hit = Object.values(s.places).find((p) => dist(pos, p) + Math.min(pos.acc, 25) <= p.radius);
    if (hit) next = hit.id;
  }
  if (next !== c.inPlace) {
    const t = today(s, now);
    if (current && c.inPlace !== next) {
      log(fx, now, 'info', `${c.name} יצא/ה מ${current.name}`, [c.id]);
      if (!inWatch && c.state.placeId === current.id && (c.state.status === 'place' || c.state.status === 'home')) {
        c.state = { status: 'unknown', since: now, note: `יצא/ה מ${current.name}` };
        fx.notices.push({ to: parentIds(s), level: 'info', tag: `geo-${c.id}`, title: `${c.name} יצא/ה מ${current.name}`, body: 'לפי המיקום של המכשיר של הילד.' });
      }
    }
    const entered = next ? s.places[next] : undefined;
    if (entered) {
      log(fx, now, 'ok', `${c.name} הגיע/ה אל ${entered.name}`, [c.id]);
      if (!inWatch) {
        c.state = { status: entered.kind === 'home' ? 'home' : 'place', placeId: entered.id, since: now, by: 'מיקום המכשיר' };
        if (c.routine?.placeId === entered.id) touchChk(c, t.date).arrival = 'ok';
        fx.notices.push({ to: parentIds(s), level: 'ok', tag: `geo-${c.id}`, title: `${c.name} ב${entered.name}`, body: 'לפי המיקום של המכשיר של הילד.' });
      }
    }
    c.inPlace = next;
  }

  for (const w of open(s)) {
    if (w.kind === 'outing' && w.childIds.includes(childId)) computeFar(s, w, now);
  }
}

// ---------- clock ----------

function routines(s: FamilyState, fx: Fx, now: number): number | undefined {
  const t = today(s, now);
  let next: number | undefined;
  const wake = (ts: number) => { if (ts > now && (next === undefined || ts < next)) next = ts; };
  const at = (min: number) => now + (min - t.minutes) * MIN - (now % MIN);

  for (const c of Object.values(s.children)) {
    const r = c.routine;
    if (!r?.enabled || !s.places[r.placeId] || !r.days.includes(t.dow)) continue;
    const chk = touchChk(c, t.date);
    const arrive = hmToMin(r.arriveBy);
    const pickup = hmToMin(r.pickupBy);
    wake(at(arrive));
    wake(at(pickup));
    if (c.skipDate === t.date) continue;
    const inDrive = open(s).some((w) => w.kind === 'drive' && w.childIds.includes(c.id));
    const atPlace = c.state.status === 'place' && c.state.placeId === r.placeId;

    if (!chk.arrival && t.minutes >= arrive && t.minutes < pickup) {
      if (inDrive) {
        wake(now + MIN);
      } else if (atPlace) {
        chk.arrival = 'ok';
        log(fx, now, 'ok', `אימות בוקר: ${c.name} ב${s.places[r.placeId].name}`, [c.id]);
      } else if (c.state.status === 'with' && now - c.state.since < 10 * MIN) {
        // just taken out of the car — give a few minutes to walk in and confirm
        wake(c.state.since + 10 * MIN);
      } else {
        const w: Watch = {
          id: newId(), kind: 'arrival', phase: 'active', level: 0, memberId: '', childIds: [c.id],
          placeId: r.placeId, startedAt: now, audience: [],
        };
        s.watches[w.id] = w;
        chk.arrival = 'asked';
        ask(s, fx, now, w, 'routine', 0);
      }
    }
    if (!chk.pickup && t.minutes >= pickup) {
      if (atPlace) {
        const w: Watch = {
          id: newId(), kind: 'pickup', phase: 'active', level: 0, memberId: '', childIds: [c.id],
          placeId: r.placeId, startedAt: now, audience: [],
        };
        s.watches[w.id] = w;
        chk.pickup = 'asked';
        ask(s, fx, now, w, 'routine', 0);
      } else {
        chk.pickup = 'ok';
      }
    }
  }
  return next;
}

/** Close routine questions that reality has already answered. */
function reconcile(s: FamilyState, fx: Fx, now: number) {
  for (const w of open(s)) {
    if (w.kind === 'arrival') {
      const done = w.childIds.every((id) => {
        const c = s.children[id];
        return !c || (c.state.status === 'place' && c.state.placeId === w.placeId);
      });
      if (done) endWatch(s, fx, now, w, 'המערכת', `אומת: ${kidsText(s, w.childIds)} ב${s.places[w.placeId ?? '']?.name ?? 'יעד'}`);
    } else if (w.kind === 'pickup') {
      const gone = w.childIds.every((id) => {
        const c = s.children[id];
        return !c || !(c.state.status === 'place' && c.state.placeId === w.placeId);
      });
      if (gone) {
        for (const id of w.childIds) if (s.children[id]) touchChk(s.children[id], today(s, now).date).pickup = 'ok';
        endWatch(s, fx, now, w, 'המערכת', `${kidsText(s, w.childIds)} כבר לא ב${s.places[w.placeId ?? '']?.name ?? 'מקום'}`);
      }
    } else if (w.kind !== 'sos' && !w.childIds.length) {
      endWatch(s, fx, now, w, 'המערכת', 'המשמרת נסגרה', 'info');
    }
  }
}

/**
 * Advance every deadline. Call after each action and from the alarm clock.
 * Returns the next time the engine needs to run.
 */
export function tick(s: FamilyState, fx: Fx, now: number): number | undefined {
  const c = s.settings;
  reconcile(s, fx, now);

  for (const w of open(s)) {
    if (w.phase === 'active') {
      if (w.kind === 'drive') {
        const m = s.members[w.memberId];
        const silentFor = now - Math.max(m?.seenAt ?? 0, w.startedAt);
        if (w.stopAt && now - w.stopAt >= c.stopSec * SEC) ask(s, fx, now, w, 'stopped');
        else if (w.etaAt && now >= w.etaAt) ask(s, fx, now, w, 'eta');
        else if (w.checkAt && now >= w.checkAt) ask(s, fx, now, w, 'checkin');
        else if (!w.etaAt && silentFor >= c.lostSec * SEC) ask(s, fx, now, w, 'lost');
        else if (now - w.startedAt >= 4 * 60 * MIN) ask(s, fx, now, w, 'checkin');
      } else if (w.kind === 'outing') {
        if (w.farSince && now - w.farSince >= 20 * SEC) ask(s, fx, now, w, 'far', 1);
        else if (w.checkAt && now >= w.checkAt) ask(s, fx, now, w, 'headcount');
      } else if ((w.kind === 'arrival' || w.kind === 'pickup') && w.checkAt && now >= w.checkAt) {
        ask(s, fx, now, w, 'routine');
      }
    } else if (w.phase === 'ask') {
      if (w.kind === 'outing' && w.reason === 'far' && w.level <= 1 && w.farChildIds && !w.farChildIds.length) {
        w.checkAt = w.checkEveryMin ? now + w.checkEveryMin * MIN : undefined;
        backToActive(s, fx, now, w, `${kidsText(s, w.childIds)} שוב קרוב/ה`);
        continue;
      }
      let stepped = false;
      while (w.level < 3 && w.nextEscAt && now >= w.nextEscAt) { escalate(s, fx, now, w); stepped = true; }
      if (!stepped && w.level >= 1 && now - (w.lastNotifyAt ?? 0) >= c.repeatSec * SEC) notifyWatch(s, fx, now, w);
    }
  }

  let next = routines(s, fx, now);
  const wake = (ts?: number) => { if (ts && (next === undefined || ts < next)) next = Math.max(ts, now + SEC); };

  for (const w of Object.values(s.watches)) {
    if (w.phase === 'done') {
      if (now - (w.endedAt ?? 0) > 36 * 60 * MIN) delete s.watches[w.id];
      continue;
    }
    if (w.phase === 'active') {
      wake(w.etaAt);
      wake(w.checkAt);
      if (w.stopAt) wake(w.stopAt + c.stopSec * SEC);
      if (w.farSince) wake(w.farSince + 20 * SEC);
      if (w.kind === 'drive') {
        if (!w.etaAt) wake(Math.max(s.members[w.memberId]?.seenAt ?? 0, w.startedAt) + c.lostSec * SEC);
        wake(w.startedAt + 4 * 60 * MIN);
      }
    } else {
      wake(w.nextEscAt);
      if (w.level >= 1) wake((w.lastNotifyAt ?? now) + c.repeatSec * SEC);
    }
  }
  return next;
}

/** The single answer the home screen needs. */
export function overall(watches: Watch[]): 'ok' | 'active' | 'ask' | 'alarm' {
  let r: 'ok' | 'active' | 'ask' | 'alarm' = 'ok';
  for (const w of watches) {
    if (w.phase === 'done') continue;
    if (w.phase === 'ask' && w.level >= 1) return 'alarm';
    if (w.phase === 'ask') r = 'ask';
    else if (r === 'ok') r = 'active';
  }
  return r;
}
