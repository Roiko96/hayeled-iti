import { createContext, useContext, useState } from 'react';
import { describe, kidsText, overall } from '../../src/engine';
import type { FamilyState, Member, Outcome, PublicChild, Snapshot, Watch } from '../../src/types';
import type { GeoStatus, Tracker } from './device';
import { ago, childLine, clock, countdown, KIND, nextStep } from './text';
import { Avatar, Chip, Icon, Seal, Sheet } from './ui';

export interface AppCtx {
  snap: Snapshot;
  st: FamilyState;
  me: Member;
  token: string;
  now: number;
  online: boolean;
  geo: GeoStatus;
  tracker: Tracker | null;
  /** Runs a server action; shows the error and returns undefined when it fails. */
  run<T = any>(type: string, p?: unknown): Promise<T | undefined>;
  toast(text: string, tone?: 'ok' | 'warn'): void;
  logout(): void;
}
export const Ctx = createContext<AppCtx>(null!);
export const useApp = () => useContext(Ctx);

const open = (snap: Snapshot) => snap.watches.filter((w) => w.phase !== 'done');
const canAnswer = (w: Watch, me: Member) =>
  w.audience.includes(me.id) || w.memberId === me.id || (me.role !== 'emergency' && (w.level >= 2 || w.kind === 'arrival' || w.kind === 'pickup'));

// ---------- hero ----------

export function Hero({ onSos }: { onSos(): void }) {
  const { snap, st, me } = useApp();
  const watches = open(snap);
  const status = overall(watches);
  const mine = watches.find((w) => w.phase === 'ask' && w.audience.includes(me.id));
  const worst = [...watches].sort((a, b) => (b.phase === 'ask' ? b.level + 1 : 0) - (a.phase === 'ask' ? a.level + 1 : 0))[0];
  const unknown = snap.children.filter((c) => c.state.status === 'unknown');

  let title = 'הכול בסדר';
  let sub = snap.children.length
    ? unknown.length
      ? `עוד לא עודכן היכן ${kidsText(st, unknown.map((c) => c.id))}`
      : 'כל ילד במקום ידוע, אין מעקב פתוח'
    : 'הוסיפו את הילדים כדי להתחיל';
  if (status === 'active' && worst) {
    title = 'מעקב פעיל';
    sub = activeTitle(worst, st);
  } else if (status === 'ask' && worst) {
    title = mine ? 'מחכים לאישור שלך' : 'מחכים לאישור';
    sub = describe(st, mine ?? worst).title;
  } else if (status === 'alarm' && worst) {
    title = 'התראה פתוחה';
    sub = describe(st, mine ?? worst).title;
  }

  return (
    <header className={`hero ${status}`}>
      <div className="hero-top">
        <span className="hero-family">{snap.family.name}</span>
        <button className="sos-btn" onClick={onSos}>חירום</button>
      </div>
      <div className="hero-main" role="status" aria-live="polite">
        <Seal status={status} />
        <div>
          <h1>{title}</h1>
          <p>{sub}</p>
        </div>
      </div>
    </header>
  );
}

function activeTitle(w: Watch, st: FamilyState): string {
  const who = st.members[w.memberId]?.name ?? '';
  const kids = kidsText(st, w.childIds);
  const place = w.placeId ? st.places[w.placeId]?.name : undefined;
  if (w.kind === 'drive') return `${who} בנסיעה עם ${kids}${place ? ` אל ${place}` : ''}`;
  if (w.kind === 'outing') return `${who} בבילוי עם ${kids}${place ? `, ${place}` : ''}`;
  if (w.kind === 'arrival') return `${kids} בדרך אל ${place ?? 'המסגרת'}`;
  if (w.kind === 'pickup') return `מישהו בדרך לאסוף את ${kids}`;
  return describe(st, w).title;
}

// ---------- answering a watch (the "V") ----------

interface Opt { key: string; label: string; outcome: Outcome }

function optionsFor(w: Watch, ctx: AppCtx): Opt[] {
  const { st, me } = ctx;
  const place = w.placeId ? st.places[w.placeId] : undefined;
  const others = Object.values(st.members).filter((m) => m.id !== me.id && m.role !== 'emergency');
  const opts: Opt[] = [];
  const add = (key: string, label: string, outcome: Outcome) => { if (!opts.some((o) => o.key === key)) opts.push({ key, label, outcome }); };

  if (w.kind === 'arrival') {
    if (place) add(`p:${place.id}`, `ב${place.name}`, { to: 'place', placeId: place.id });
    add('home', 'בבית היום', { to: 'home' });
    add('me', 'איתי', { to: 'me' });
    return opts;
  }
  if (w.kind === 'pickup') {
    add('me', 'אספתי, איתי', { to: 'me' });
    for (const m of others) add(`m:${m.id}`, `עם ${m.name}`, { to: 'member', memberId: m.id });
    return opts;
  }
  add('me', 'איתי', { to: 'me' });
  if (place) add(`p:${place.id}`, `נמסר/ה ב${place.name}`, { to: 'place', placeId: place.id });
  for (const p of Object.values(st.places)) {
    if (p.kind === 'home') add('home', 'בבית', { to: 'home' });
    else if (p.kind === 'gan' || p.kind === 'school') add(`p:${p.id}`, `נמסר/ה ב${p.name}`, { to: 'place', placeId: p.id });
  }
  add('home', 'בבית', { to: 'home' });
  for (const m of others) add(`m:${m.id}`, `עם ${m.name}`, { to: 'member', memberId: m.id });
  return opts;
}

/**
 * No default answers on purpose: confirming must be a deliberate act per child,
 * not a reflex tap that an exhausted parent does on autopilot.
 */
export function ResolveForm({ w, onDone }: { w: Watch; onDone?(): void }) {
  const ctx = useApp();
  const { st, me, run } = ctx;
  const [picked, setPicked] = useState<Record<string, Opt>>({});
  const [busy, setBusy] = useState(false);
  const kids = w.childIds.map((id) => st.children[id]).filter(Boolean);
  const opts = optionsFor(w, ctx);
  const ready = kids.every((c) => picked[c.id]);

  const submit = async () => {
    setBusy(true);
    const outcomes: Record<string, Outcome> = {};
    for (const c of kids) outcomes[c.id] = picked[c.id].outcome;
    const ok = (await run('watch.resolve', { id: w.id, outcomes })) !== undefined;
    setBusy(false);
    if (ok) onDone?.();
  };

  if (w.kind === 'sos') {
    return <button className="btn ok block" disabled={busy} onClick={async () => { setBusy(true); await run('watch.resolve', { id: w.id }); setBusy(false); onDone?.(); }}>טופל, לסגור את הקריאה</button>;
  }
  if (w.kind === 'handoff') {
    if (w.toMemberId === me.id) {
      return (
        <div className="row-btns">
          <button className="btn ok grow" disabled={busy} onClick={async () => { setBusy(true); await run('watch.resolve', { id: w.id }); setBusy(false); onDone?.(); }}>
            <Icon name="check" /> קיבלתי, {kidsText(st, w.childIds)} איתי
          </button>
          <button className="btn ghost" onClick={() => run('watch.cancel', { id: w.id })}>לא אצלי</button>
        </div>
      );
    }
    if (w.memberId === me.id) return <button className="btn ghost block" onClick={() => run('watch.cancel', { id: w.id })}>ביטול ההעברה, הילדים נשארים איתי</button>;
    return null;
  }

  return (
    <div className="resolve">
      {w.kind === 'drive' && <p className="banner warn">לפני שמאשרים: הסתכלו במושב האחורי.</p>}
      {kids.map((c) => (
        <fieldset key={c.id} className="resolve-kid">
          <legend><Avatar emoji={c.emoji} color={c.color} size={30} /> איפה {c.name} עכשיו?</legend>
          <div className="chips">
            {opts.map((o) => (
              <Chip key={o.key} tone="ok" on={picked[c.id]?.key === o.key} onClick={() => setPicked({ ...picked, [c.id]: o })}>{o.label}</Chip>
            ))}
          </div>
        </fieldset>
      ))}
      <button className="btn ok block big" disabled={!ready || busy} onClick={submit}>
        <Icon name="check" /> {ready ? 'מאשר/ת' : kids.length > 1 ? 'סמנו לכל ילד' : 'בחרו תשובה'}
      </button>
      <KeepButtons w={w} />
    </div>
  );
}

function KeepButtons({ w }: { w: Watch }) {
  const { run } = useApp();
  if (w.phase !== 'ask') return null;
  if (w.kind === 'drive') {
    return (
      <div className="row-btns">
        <button className="btn ghost grow" onClick={() => run('watch.keep', { id: w.id, minutes: 10 })}>עדיין נוסעים, עוד 10 דק׳</button>
        <button className="btn ghost" onClick={() => run('watch.keep', { id: w.id, minutes: 30 })}>30 דק׳</button>
      </div>
    );
  }
  if (w.kind === 'outing') return <button className="btn ghost block" onClick={() => run('watch.keep', { id: w.id })}>כולם לידי, ממשיכים בבילוי</button>;
  if (w.kind === 'arrival') return <button className="btn ghost block" onClick={() => run('watch.keep', { id: w.id, minutes: 10 })}>בדרך לשם, עוד 10 דק׳</button>;
  if (w.kind === 'pickup') {
    return (
      <div className="row-btns">
        <button className="btn ghost grow" onClick={() => run('watch.keep', { id: w.id, minutes: 15 })}>בדרך לאסוף, 15 דק׳</button>
        <button className="btn ghost" onClick={() => run('watch.keep', { id: w.id, minutes: 60 })}>נשאר/ת עוד שעה</button>
      </div>
    );
  }
  return null;
}

// ---------- watch cards ----------

export function WatchCard({ w }: { w: Watch }) {
  const { st, me, now, run } = useApp();
  const [openForm, setOpenForm] = useState(false);
  const who = st.members[w.memberId];
  const asked = w.phase === 'ask';
  const mine = canAnswer(w, me);
  const d = asked ? describe(st, w) : { title: activeTitle(w, st), body: '' };
  const tone = asked ? (w.level >= 1 ? 'alarm' : 'ask') : 'active';

  let meta = `התחיל ב-${clock(w.startedAt)}`;
  if (!asked && w.kind === 'drive' && w.etaAt) meta = `בדיקה בעוד ${countdown(w.etaAt - now)}, או כשהרכב יעצור`;
  if (!asked && w.kind === 'outing' && w.checkAt) meta = `ספירת ילדים בעוד ${countdown(w.checkAt - now)}`;
  if (!asked && (w.kind === 'arrival' || w.kind === 'pickup') && w.checkAt) meta = `נשאל שוב בעוד ${countdown(w.checkAt - now)}`;
  if (asked && w.nextEscAt && w.level < 3) meta = `בעוד ${countdown(w.nextEscAt - now)}: ${nextStep(w)}`;
  if (asked && w.level >= 3) meta = 'כולם קיבלו התראה. התקשרו עכשיו.';

  return (
    <article className={`watch ${tone}`}>
      <div className="watch-head">
        <span className="watch-icon"><Icon name={w.kind === 'drive' ? 'car' : w.kind === 'outing' ? 'tree' : w.kind === 'handoff' ? 'swap' : 'bell'} /></span>
        <div>
          <h3>{d.title}</h3>
          {d.body && <p>{d.body}</p>}
          <p className="watch-meta">{meta}</p>
        </div>
      </div>

      {asked && mine && <ResolveForm w={w} />}
      {asked && !mine && (
        <div className="row-btns">
          <span className="waiting grow">מחכים לתשובה מ{who?.name ?? 'האחראי'}</span>
          {who?.phone && <a className="btn ghost" href={`tel:${who.phone}`}><Icon name="phone" /> חיוג</a>}
        </div>
      )}
      {!asked && w.memberId === me.id && (w.kind === 'drive' || w.kind === 'outing') && (
        openForm ? <ResolveForm w={w} onDone={() => setOpenForm(false)} /> : (
          <button className="btn solid block" onClick={() => (w.kind === 'drive' ? run('watch.park', { id: w.id }) : setOpenForm(true))}>
            {w.kind === 'drive' ? 'הגענו, לאשר שהילדים יצאו' : 'סיימנו, לאשר שכולם איתי'}
          </button>
        )
      )}
      {!asked && (w.kind === 'arrival' || w.kind === 'pickup') && mine && (
        openForm ? <ResolveForm w={w} onDone={() => setOpenForm(false)} /> : <button className="btn solid block" onClick={() => setOpenForm(true)}>לעדכן עכשיו</button>
      )}
    </article>
  );
}

// ---------- alarm overlay ----------

export function AlarmOverlay({ w, muted, onMute }: { w: Watch; muted: boolean; onMute(): void }) {
  const { st, me, now, snap } = useApp();
  const d = describe(st, w);
  const who = st.members[w.memberId];
  const callable = Object.values(st.members).filter((m) => m.id !== me.id && m.phone);
  const pos = w.anchor ?? who?.pos;
  return (
    <div className="alarm-screen" role="alertdialog" aria-modal="true" aria-label={d.title}>
      <div className="alarm-inner">
        <Seal status="alarm" />
        <h1>{d.title}</h1>
        <p className="alarm-body">{d.body}</p>
        {w.nextEscAt && w.level < 3 && <p className="alarm-timer">בעוד {countdown(w.nextEscAt - now)}: {nextStep(w)}</p>}

        <div className="alarm-card"><ResolveForm w={w} /></div>

        <div className="alarm-calls">
          {w.memberId !== me.id && who?.phone && <a className="btn light" href={`tel:${who.phone}`}><Icon name="phone" /> {who.name}</a>}
          {callable.filter((m) => m.id !== w.memberId).slice(0, 2).map((m) => <a key={m.id} className="btn light" href={`tel:${m.phone}`}><Icon name="phone" /> {m.name}</a>)}
          {w.level >= 3 && snap.settings.contacts.map((c) => <a key={c.phone} className="btn light" href={`tel:${c.phone}`}><Icon name="phone" /> {c.name}</a>)}
          <a className="btn light" href="tel:100">משטרה 100</a>
          <a className="btn light" href="tel:101">מד״א 101</a>
          {pos && <a className="btn light" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${pos.lat},${pos.lng}`}><Icon name="pin" /> מיקום אחרון</a>}
        </div>
        <button className="alarm-mute" onClick={onMute}>{muted ? 'הצליל מושתק לדקה' : 'להשתיק את הצליל לדקה'}</button>
      </div>
    </div>
  );
}

// ---------- start sheets ----------

function KidPicker({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const { snap } = useApp();
  return (
    <div className="chips">
      {snap.children.map((c) => (
        <Chip key={c.id} on={value.includes(c.id)} onClick={() => onChange(value.includes(c.id) ? value.filter((x) => x !== c.id) : [...value, c.id])}>
          <span className="chip-emoji">{c.emoji}</span> {c.name}
        </Chip>
      ))}
    </div>
  );
}

export function DriveSheet({ onClose, preset }: { onClose(): void; preset?: string[] }) {
  const { snap, run } = useApp();
  const [kids, setKids] = useState<string[]>(preset ?? []);
  const [placeId, setPlaceId] = useState<string>();
  const [mins, setMins] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const ok = await run('drive.start', { childIds: kids, placeId, etaMin: mins ?? undefined });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Sheet title="נסיעה עם ילדים" onClose={onClose}>
      <h3 className="q">מי ברכב?</h3>
      <KidPicker value={kids} onChange={setKids} />
      <h3 className="q">לאן נוסעים?</h3>
      <div className="chips">
        {snap.places.map((p) => <Chip key={p.id} on={placeId === p.id} onClick={() => setPlaceId(placeId === p.id ? undefined : p.id)}>{KIND[p.kind].emoji} {p.name}</Chip>)}
        {!snap.places.length && <span className="muted">אפשר לשמור גן, בית ומקומות קבועים במסך "משפחה"</span>}
      </div>
      <h3 className="q">כמה זמן הנסיעה?</h3>
      <div className="chips">
        {[10, 20, 30, 45, 60].map((m) => <Chip key={m} on={mins === m} onClick={() => setMins(mins === m ? null : m)}>{m} דק׳</Chip>)}
      </div>
      <p className="explain">
        {mins ? `בעוד ${mins} דקות` : placeId ? 'בזמן ההגעה המשוער' : 'כשהרכב יעצור, או אם הקשר עם הטלפון ייפסק,'} תתבקשו לאשר היכן כל ילד.
        בלי אישור תופעל אזעקה, ואחריה כל המשפחה תקבל התראה עם מיקום הרכב.
      </p>
      <button className="btn solid block big" disabled={!kids.length || busy} onClick={go}><Icon name="car" /> מתחילים נסיעה</button>
    </Sheet>
  );
}

export function OutingSheet({ onClose }: { onClose(): void }) {
  const { snap, run } = useApp();
  const [kids, setKids] = useState<string[]>([]);
  const [placeId, setPlaceId] = useState<string>();
  const [every, setEvery] = useState(20);
  const [busy, setBusy] = useState(false);
  const withDevice = snap.children.filter((c) => kids.includes(c.id) && c.device);
  const go = async () => {
    setBusy(true);
    const ok = await run('outing.start', { childIds: kids, placeId, checkEveryMin: every });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Sheet title="בילוי בחוץ" onClose={onClose}>
      <h3 className="q">מי איתכם?</h3>
      <KidPicker value={kids} onChange={setKids} />
      <h3 className="q">איפה?</h3>
      <div className="chips">
        <Chip on={!placeId} onClick={() => setPlaceId(undefined)}>📍 כאן, במיקום שלי</Chip>
        {snap.places.filter((p) => p.kind !== 'home').map((p) => <Chip key={p.id} on={placeId === p.id} onClick={() => setPlaceId(p.id)}>{KIND[p.kind].emoji} {p.name}</Chip>)}
      </div>
      <h3 className="q">ספירת ילדים</h3>
      <div className="chips">
        {[10, 20, 30].map((m) => <Chip key={m} on={every === m} onClick={() => setEvery(m)}>כל {m} דק׳</Chip>)}
        <Chip on={every === 0} onClick={() => setEvery(0)}>בלי</Chip>
      </div>
      <p className="explain">
        אם תתרחקו מהמקום בלי לסיים את הבילוי, תתבקשו לאשר שכל הילדים איתכם.
        {withDevice.length ? ` המרחק מהמכשיר של ${withDevice.map((c) => c.name).join(' ו')} נבדק כל הזמן.` : ' לילד עם טלפון או שעון מחובר נבדק גם המרחק ביניכם.'}
      </p>
      <button className="btn solid block big" disabled={!kids.length || busy} onClick={go}><Icon name="tree" /> מתחילים בילוי</button>
    </Sheet>
  );
}

export function HandoffSheet({ onClose, preset }: { onClose(): void; preset?: string[] }) {
  const { snap, me, run } = useApp();
  const [kids, setKids] = useState<string[]>(preset ?? []);
  const [to, setTo] = useState<string>();
  const others = snap.members.filter((m) => m.id !== me.id && m.role !== 'emergency');
  return (
    <Sheet title="מסירת ילדים" onClose={onClose}>
      <h3 className="q">את מי מעבירים?</h3>
      <KidPicker value={kids} onChange={setKids} />
      <h3 className="q">למי?</h3>
      <div className="chips">
        {others.map((m) => <Chip key={m.id} on={to === m.id} onClick={() => setTo(m.id)}>{m.name}</Chip>)}
        {!others.length && <span className="muted">הזמינו בן משפחה נוסף במסך "משפחה"</span>}
      </div>
      <p className="explain">הילדים נשארים באחריותכם עד שהצד השני מאשר "קיבלתי". אם לא יאשר תוך כמה דקות, שניכם תקבלו התראה.</p>
      <button className="btn solid block big" disabled={!kids.length || !to} onClick={async () => { if (await run('handoff.start', { childIds: kids, toMemberId: to })) onClose(); }}>
        <Icon name="swap" /> שולחים בקשה
      </button>
    </Sheet>
  );
}

export function ChildStatusSheet({ child, onClose, onHandoff, onDrive }: { child: PublicChild; onClose(): void; onHandoff(): void; onDrive(): void }) {
  const { st, me, now, run, snap } = useApp();
  const others = snap.members.filter((m) => m.id !== me.id && m.role !== 'emergency');
  const set = async (outcome: Outcome) => { if ((await run('child.set', { id: child.id, outcome })) !== undefined) onClose(); };
  const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: snap.settings.tz }).format(now);
  const skipping = child.skipDate === todayDate;
  return (
    <Sheet title={child.name} onClose={onClose}>
      <div className="kid-now">
        <Avatar emoji={child.emoji} color={child.color} size={56} />
        <div>
          <strong>{childLine(child, st)}</strong>
          <span className="muted">מאז {clock(child.state.since)}{child.state.by ? `, אישר/ה ${child.state.by}` : ''}</span>
          {child.device && <span className="muted">מכשיר מחובר{child.seenAt ? `, נראה ${ago(child.seenAt, now)}` : ''}{typeof child.battery === 'number' ? `, סוללה ${Math.round(child.battery * 100)}%` : ''}</span>}
        </div>
      </div>
      <h3 className="q">לעדכן היכן {child.name}</h3>
      <div className="chips">
        <Chip tone="ok" onClick={() => set({ to: 'me' })}>איתי</Chip>
        <Chip tone="ok" onClick={() => set({ to: 'home' })}>בבית</Chip>
        {snap.places.filter((p) => p.kind !== 'home').map((p) => <Chip tone="ok" key={p.id} onClick={() => set({ to: 'place', placeId: p.id })}>ב{p.name}</Chip>)}
        {others.map((m) => <Chip tone="ok" key={m.id} onClick={() => set({ to: 'member', memberId: m.id })}>עם {m.name}</Chip>)}
      </div>
      <div className="stack">
        <button className="btn ghost block" onClick={onDrive}><Icon name="car" /> נסיעה עם {child.name}</button>
        <button className="btn ghost block" onClick={onHandoff}><Icon name="swap" /> מסירה למבוגר אחר, עם אישור קבלה</button>
        {child.routine?.enabled && (
          <button className="btn ghost block" onClick={async () => { await run('child.skip', { id: child.id, on: !skipping }); onClose(); }}>
            {skipping ? 'בכל זאת הולך/ת למסגרת היום' : `היום ${child.name} לא במסגרת (חופש / מחלה)`}
          </button>
        )}
      </div>
    </Sheet>
  );
}

// ---------- home screen ----------

const HOW_KEY = 'hayeled.howSeen';
function HowItWorks() {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HOW_KEY) === '1'; } catch { return false; } });
  if (hidden) return null;
  const close = () => { try { localStorage.setItem(HOW_KEY, '1'); } catch { /* ignore */ } setHidden(true); };
  return (
    <section className="how" aria-label="איך זה עובד">
      <div className="section-head">
        <h2 className="section-title">איך זה עובד</h2>
        <button className="icon-btn" onClick={close} aria-label="הבנתי, להסתיר"><Icon name="x" /></button>
      </div>
      <ol className="how-steps">
        <li><b>לכל ילד יש מבוגר אחראי.</b> רואים כאן בכל רגע איפה כל ילד ועם מי.</li>
        <li><b>בסוף כל נסיעה מסמנים V</b> לכל ילד: איפה הוא עכשיו.</li>
        <li><b>אין V? השרת מתריע לבד:</b> קודם לך, אחר כך לכל המשפחה, ואז לאנשי הקשר לחירום.</li>
      </ol>
      <button className="btn ghost small" onClick={close}>הבנתי</button>
    </section>
  );
}

type SheetState = null | { t: 'drive'; preset?: string[] } | { t: 'outing' } | { t: 'handoff'; preset?: string[] } | { t: 'child'; id: string } | { t: 'sos' };

export function Home({ goFamily }: { goFamily(): void }) {
  const ctx = useApp();
  const { snap, st, me, now, run, geo } = ctx;
  const [sheet, setSheet] = useState<SheetState>(null);
  const watches = open(snap);
  const sorted = [...watches].sort((a, b) => (b.phase === 'ask' ? 10 + b.level : 0) - (a.phase === 'ask' ? 10 + a.level : 0));
  const recent = snap.watches.filter((w) => w.phase === 'done' && now - (w.endedAt ?? 0) < 5 * 60_000).slice(0, 1);
  const child = sheet?.t === 'child' ? snap.children.find((c) => c.id === sheet.id) : undefined;
  const canAct = me.role !== 'emergency';

  return (
    <>
      <Hero onSos={() => setSheet({ t: 'sos' })} />
      <main className="page">
        <HowItWorks />
        {geo === 'denied' && (
          <p className="banner warn">הגישה למיקום חסומה, ולכן לא נוכל לזהות עצירה או התרחקות מהרכב. אפשרו מיקום לאתר בהגדרות הדפדפן. ההתראות לפי זמן ממשיכות לעבוד.</p>
        )}
        {sorted.map((w) => <WatchCard key={w.id} w={w} />)}
        {!watches.length && recent.map((w) => (
          <p key={w.id} className="banner ok"><Icon name="check" size={18} /> {w.endText}</p>
        ))}

        {canAct && snap.children.length > 0 && (
          <div className="actions">
            <button className="action" onClick={() => setSheet({ t: 'drive' })}><Icon name="car" size={26} /><span>נסיעה עם ילדים</span><small>בסוף מאשרים שכולם יצאו</small></button>
            <button className="action" onClick={() => setSheet({ t: 'outing' })}><Icon name="tree" size={26} /><span>בילוי בחוץ</span><small>ספירת ילדים כל כמה דקות</small></button>
            <button className="action" onClick={() => setSheet({ t: 'handoff' })}><Icon name="swap" size={26} /><span>מסירת ילדים</span><small>עובר רק כשהשני מאשר</small></button>
          </div>
        )}

        <section>
          <h2 className="section-title">הילדים</h2>
          {snap.children.length ? (
            <ul className="kids">
              {snap.children.map((c) => {
                const w = watches.find((x) => x.childIds.includes(c.id));
                const tone = w ? (w.phase === 'ask' ? (w.level >= 1 ? 'alarm' : 'ask') : 'active') : c.state.status === 'unknown' ? 'unknown' : 'ok';
                return (
                  <li key={c.id}>
                    <button className="kid" onClick={() => setSheet({ t: 'child', id: c.id })}>
                      <Avatar emoji={c.emoji} color={c.color} />
                      <span className="kid-text">
                        <strong>{c.name}</strong>
                        <span>{childLine(c, st)}</span>
                      </span>
                      <span className={`kid-mark ${tone}`}>
                        {tone === 'ok' ? <Icon name="check" size={18} /> : tone === 'active' ? <Icon name="watch" size={18} /> : tone === 'unknown' ? '?' : '!'}
                      </span>
                      <span className="kid-since">{clock(c.state.since)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="empty">
              <p>עוד אין ילדים במשפחה. מוסיפים שם, ובוחרים גן ושעות כדי לקבל בדיקת הגעה כל בוקר.</p>
              <button className="btn solid" onClick={goFamily}><Icon name="plus" /> הוספת ילד</button>
            </div>
          )}
        </section>
      </main>

      {sheet?.t === 'drive' && <DriveSheet preset={sheet.preset} onClose={() => setSheet(null)} />}
      {sheet?.t === 'outing' && <OutingSheet onClose={() => setSheet(null)} />}
      {sheet?.t === 'handoff' && <HandoffSheet preset={sheet.preset} onClose={() => setSheet(null)} />}
      {child && (
        <ChildStatusSheet
          child={child} onClose={() => setSheet(null)}
          onHandoff={() => setSheet({ t: 'handoff', preset: [child.id] })}
          onDrive={() => setSheet({ t: 'drive', preset: [child.id] })}
        />
      )}
      {sheet?.t === 'sos' && (
        <Sheet title="קריאת חירום" onClose={() => setSheet(null)}>
          <p className="explain">כל בני המשפחה יקבלו מיד התראה רועשת עם המיקום שלך. אם אף אחד לא יגיב תוך 5 דקות, גם אנשי הקשר לחירום יקבלו אותה.</p>
          <button className="btn danger block big" onClick={async () => { await run('sos'); setSheet(null); }}>לשלוח קריאת חירום למשפחה</button>
          <div className="row-btns">
            <a className="btn ghost grow" href="tel:100">משטרה 100</a>
            <a className="btn ghost grow" href="tel:101">מד״א 101</a>
            <a className="btn ghost grow" href="tel:102">כיבוי 102</a>
          </div>
        </Sheet>
      )}
    </>
  );
}

export function LogView() {
  const { snap } = useApp();
  let lastDay = '';
  return (
    <main className="page">
      <h2 className="page-title">יומן</h2>
      {!snap.log.length && <p className="muted">כאן יופיע כל מה שקרה: נסיעות, אישורים והתראות.</p>}
      <ol className="log">
        {snap.log.map((e) => {
          const day = new Date(e.ts).toDateString();
          const head = day !== lastDay ? <li key={`d${e.id}`} className="log-day">{new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long' }).format(e.ts)}</li> : null;
          lastDay = day;
          return [head, <li key={e.id} className={`log-row ${e.level}`}><time>{clock(e.ts)}</time><span className="log-dot" /><span>{e.text}</span></li>];
        })}
      </ol>
    </main>
  );
}
