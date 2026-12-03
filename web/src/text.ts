import type { Child, FamilyState, PlaceKind, PublicChild, Role, Snapshot, Watch } from '../../src/types';

export const ROLE: Record<Role, string> = {
  parent: 'הורה',
  guardian: 'בן/בת משפחה',
  caregiver: 'מטפל/ת',
  emergency: 'איש קשר לחירום',
};
export const ROLE_HELP: Record<Role, string> = {
  parent: 'מנהל/ת את המשפחה ומקבל/ת כל התראה',
  guardian: 'סבא, סבתא, דוד: לוקחים משמרות ומקבלים התראות',
  caregiver: 'בייביסיטר או מטפלת: לוקחים משמרות, בלי לנהל',
  emergency: 'שכן או חבר: מקבל התראה רק כשאף אחד לא עונה',
};
export const KIND: Record<PlaceKind, { label: string; emoji: string }> = {
  home: { label: 'בית', emoji: '🏠' },
  gan: { label: 'גן / מעון', emoji: '🧸' },
  school: { label: 'בית ספר', emoji: '🎒' },
  playground: { label: 'גן שעשועים', emoji: '🛝' },
  other: { label: 'מקום אחר', emoji: '📍' },
};
export const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
export const EMOJIS = ['🐥', '🦁', '🐰', '🐻', '🦊', '🐼', '🐸', '🦄', '🐙', '🐝', '🦋', '🐬', '⭐', '🌈', '⚽', '🚀'];
export const COLORS = ['#1F5FD6', '#C2410C', '#7C3AED', '#0E7490', '#BE185D', '#4D7C0F', '#B45309', '#475569'];

const timeFmt = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long' });
export const clock = (ts: number) => timeFmt.format(ts);
export const dayName = (ts: number) => dayFmt.format(ts);

export function ago(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'עכשיו';
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`;
  if (s < 86400) return `לפני ${Math.round(s / 3600)} שע׳`;
  return `לפני ${Math.round(s / 86400)} ימים`;
}

export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function index<T extends { id: string }>(list: T[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const x of list) out[x.id] = x;
  return out;
}

/** The engine's wording functions work on the server shape; rebuild it from a snapshot. */
export function toState(s: Snapshot): FamilyState {
  return {
    family: s.family, settings: s.settings,
    members: index(s.members), children: index(s.children) as unknown as Record<string, Child>,
    places: index(s.places), watches: index(s.watches),
  };
}

export function childLine(c: PublicChild, st: FamilyState): string {
  const who = c.state.memberId ? st.members[c.state.memberId]?.name : undefined;
  const place = c.state.placeId ? st.places[c.state.placeId]?.name : undefined;
  switch (c.state.status) {
    case 'home': return 'בבית';
    case 'with': return who ? `עם ${who}` : 'עם מבוגר אחראי';
    case 'car': return who ? `ברכב עם ${who}` : 'ברכב';
    case 'place': return place ? `ב${place}` : 'במסגרת';
    case 'outing': return `בבילוי${who ? ` עם ${who}` : ''}${place ? `, ${place}` : ''}`;
    default: return c.state.note ?? 'עוד לא עודכן היכן';
  }
}

export function nextStep(w: Watch): string {
  if (w.level === 0) return w.kind === 'drive' || w.kind === 'outing' ? 'תופעל אזעקה בטלפון' : 'תופעל אזעקה אצל ההורים';
  if (w.level === 1) return 'כל המשפחה תקבל התראה';
  if (w.level === 2) return 'גם אנשי הקשר לחירום יקבלו התראה';
  return '';
}
