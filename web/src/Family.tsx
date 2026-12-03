import { useEffect, useState } from 'react';
import type { Member, PlaceKind, PublicChild, PublicPlace, Role, Routine } from '../../src/types';
import { enablePush, isStandalone, needsIosInstall, prefs, pushState, share, type PushState } from './device';
import { useApp } from './Home';
import { PlacePicker } from './MapView';
import { ago, COLORS, DAYS, EMOJIS, KIND, ROLE, ROLE_HELP } from './text';
import { Avatar, Chip, Field, Icon, Initial, QR, Sheet } from './ui';

type SheetState =
  | null
  | { t: 'child'; child?: PublicChild }
  | { t: 'pair'; child: PublicChild }
  | { t: 'place'; place?: PublicPlace }
  | { t: 'staff'; place: PublicPlace }
  | { t: 'invite' }
  | { t: 'member'; member: Member };

export function Family() {
  const { snap, me, now, logout } = useApp();
  const [sheet, setSheet] = useState<SheetState>(null);
  const isParent = me.role === 'parent';
  const close = () => setSheet(null);

  return (
    <main className="page">
      <h2 className="page-title">{snap.family.name}</h2>

      <section>
        <div className="section-head"><h2 className="section-title">ילדים</h2>{isParent && <button className="link-btn" onClick={() => setSheet({ t: 'child' })}><Icon name="plus" size={18} /> הוספה</button>}</div>
        <ul className="rows">
          {snap.children.map((c) => {
            const place = c.routine ? snap.places.find((p) => p.id === c.routine!.placeId) : undefined;
            return (
              <li key={c.id}>
                <button className="row" disabled={!isParent} onClick={() => setSheet({ t: 'child', child: c })}>
                  <Avatar emoji={c.emoji} color={c.color} size={40} />
                  <span className="row-text">
                    <strong>{c.name}</strong>
                    <span>{c.routine?.enabled && place ? `${place.name}, עד ${c.routine.arriveBy}, איסוף ${c.routine.pickupBy}` : 'בלי בדיקת הגעה יומית'}{c.device ? ' · מכשיר מחובר' : ''}</span>
                  </span>
                  {isParent && <Icon name="chevron" size={18} />}
                </button>
              </li>
            );
          })}
          {!snap.children.length && <li className="muted pad">הוסיפו את הילד הראשון כדי להתחיל.</li>}
        </ul>
      </section>

      <section>
        <div className="section-head"><h2 className="section-title">מי שומר איתכם</h2>{isParent && <button className="link-btn" onClick={() => setSheet({ t: 'invite' })}><Icon name="plus" size={18} /> הזמנה</button>}</div>
        <ul className="rows">
          {snap.members.map((m) => (
            <li key={m.id}>
              <button className="row" disabled={!isParent && m.id !== me.id} onClick={() => setSheet({ t: 'member', member: m })}>
                <Initial name={m.name} color={m.color} />
                <span className="row-text">
                  <strong>{m.name}{m.id === me.id ? ' (אני)' : ''}</strong>
                  <span>{ROLE[m.role]}{m.seenAt ? ` · נראה ${ago(m.seenAt, now)}` : ' · עוד לא התחבר/ה'}{m.phone ? '' : ' · חסר טלפון'}</span>
                </span>
                <span className={`dot ${m.seenAt && now - m.seenAt < 90_000 ? 'on' : ''}`} />
              </button>
            </li>
          ))}
        </ul>
        {snap.members.filter((m) => m.role === 'parent').length < 2 && isParent && (
          <p className="banner warn">הורה אחד בלבד מחובר. ההתראות הכי חשובות הן אלה שמגיעות להורה השני, הזמינו אותו עכשיו.</p>
        )}
      </section>

      <section>
        <div className="section-head"><h2 className="section-title">מקומות</h2>{isParent && <button className="link-btn" onClick={() => setSheet({ t: 'place' })}><Icon name="plus" size={18} /> הוספה</button>}</div>
        <ul className="rows">
          {snap.places.map((p) => (
            <li key={p.id}>
              <button className="row" disabled={!isParent} onClick={() => setSheet({ t: 'place', place: p })}>
                <span className="avatar place-ico">{KIND[p.kind].emoji}</span>
                <span className="row-text"><strong>{p.name}</strong><span>{KIND[p.kind].label}, רדיוס {p.radius} מ׳{p.hasStaffLink ? ' · קישור צוות פעיל' : ''}</span></span>
                {isParent && <Icon name="chevron" size={18} />}
              </button>
            </li>
          ))}
          {!snap.places.length && <li className="muted pad">שמרו את הבית, הגן ובית הספר כדי לקבל זיהוי הגעה ובדיקת בוקר.</li>}
        </ul>
      </section>

      <DeviceSection />
      {isParent && <TimingSection />}

      <section>
        <h2 className="section-title">חשבון</h2>
        <div className="stack">
          <button className="btn ghost block" onClick={() => setSheet({ t: 'member', member: me })}>השם והטלפון שלי</button>
          <button className="btn ghost block" onClick={logout}>יציאה מהחשבון במכשיר הזה</button>
        </div>
        <p className="fineprint">"הילד איתי" היא שכבת הגנה נוספת ולא תחליף להשגחה. בדפדפן, זיהוי עצירה והתרחקות פועל כשהאפליקציה פתוחה; ההתראות לפי זמן ובדיקות הבוקר פועלות מהשרת גם כשהטלפון כבוי.</p>
      </section>

      {sheet?.t === 'child' && <ChildEdit child={sheet.child} onClose={close} onPair={(c) => setSheet({ t: 'pair', child: c })} />}
      {sheet?.t === 'pair' && <PairSheet child={sheet.child} onClose={close} />}
      {sheet?.t === 'place' && <PlaceEdit place={sheet.place} onClose={close} onStaff={(p) => setSheet({ t: 'staff', place: p })} />}
      {sheet?.t === 'staff' && <StaffLinkSheet place={sheet.place} onClose={close} />}
      {sheet?.t === 'invite' && <InviteSheet onClose={close} />}
      {sheet?.t === 'member' && <MemberEdit member={sheet.member} onClose={close} />}
    </main>
  );
}

// ---------- children ----------

function ChildEdit({ child, onClose, onPair }: { child?: PublicChild; onClose(): void; onPair(c: PublicChild): void }) {
  const { snap, run } = useApp();
  const [name, setName] = useState(child?.name ?? '');
  const [emoji, setEmoji] = useState(child?.emoji ?? EMOJIS[snap.children.length % EMOJIS.length]);
  const [color, setColor] = useState(child?.color ?? COLORS[(snap.children.length + 2) % COLORS.length]);
  const frames = snap.places.filter((p) => p.kind === 'gan' || p.kind === 'school');
  const [routineOn, setRoutineOn] = useState(!!child?.routine?.enabled);
  const [r, setR] = useState<Routine>(child?.routine ?? { enabled: true, placeId: frames[0]?.id ?? '', days: [0, 1, 2, 3, 4], arriveBy: '08:30', pickupBy: '16:00' });
  const [confirmDel, setConfirmDel] = useState(false);

  const save = async () => {
    const routine = routineOn ? { ...r, enabled: true } : child?.routine ? null : undefined;
    const ok = child
      ? await run('child.update', { id: child.id, name, emoji, color, routine })
      : await (async () => {
          const res = await run<{ id: string }>('child.add', { name, emoji, color });
          if (res && routineOn) return run('child.update', { id: res.id, routine });
          return res;
        })();
    if (ok !== undefined) onClose();
  };

  return (
    <Sheet title={child ? `עריכת ${child.name}` : 'ילד חדש'} onClose={onClose} wide>
      <Field label="שם"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} autoFocus={!child} placeholder="למשל נועה" /></Field>
      <h3 className="q">סמל</h3>
      <div className="emoji-grid">
        {EMOJIS.map((e) => <button key={e} type="button" className={`emoji${e === emoji ? ' on' : ''}`} style={e === emoji ? { background: `${color}33`, borderColor: color } : undefined} onClick={() => setEmoji(e)}>{e}</button>)}
      </div>
      <div className="swatches">
        {COLORS.map((c) => <button key={c} type="button" aria-label="צבע" className={`swatch${c === color ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />)}
      </div>

      <h3 className="q">בדיקת הגעה יומית</h3>
      {frames.length ? (
        <>
          <label className="switch"><input type="checkbox" checked={routineOn} onChange={(e) => setRoutineOn(e.target.checked)} /><span>לוודא כל בוקר שהגיע/ה למסגרת, ושנאסף/ה בזמן</span></label>
          {routineOn && (
            <div className="routine">
              <div className="chips">{frames.map((p) => <Chip key={p.id} on={r.placeId === p.id} onClick={() => setR({ ...r, placeId: p.id })}>{KIND[p.kind].emoji} {p.name}</Chip>)}</div>
              <div className="days">
                {DAYS.map((d, i) => <button key={d} type="button" className={`day${r.days.includes(i) ? ' on' : ''}`} aria-pressed={r.days.includes(i)} onClick={() => setR({ ...r, days: r.days.includes(i) ? r.days.filter((x) => x !== i) : [...r.days, i] })}>{d}</button>)}
              </div>
              <div className="two">
                <Field label="צריך להגיע עד"><input type="time" value={r.arriveBy} onChange={(e) => setR({ ...r, arriveBy: e.target.value })} /></Field>
                <Field label="איסוף עד"><input type="time" value={r.pickupBy} onChange={(e) => setR({ ...r, pickupBy: e.target.value })} /></Field>
              </div>
              <p className="explain">אם עד {r.arriveBy} אף אחד לא אישר שהילד במסגרת, שני ההורים יקבלו שאלה, ואחרי 5 דקות בלי תשובה תופעל אזעקה. זו הבדיקה שתופסת נסיעה "על אוטומט" ישר לעבודה.</p>
            </div>
          )}
        </>
      ) : <p className="muted">קודם שמרו גן או בית ספר תחת "מקומות", ואז אפשר להפעיל בדיקת הגעה.</p>}

      <button className="btn solid block big" disabled={!name.trim()} onClick={save}>שמירה</button>

      {child && (
        <div className="stack">
          <button className="btn ghost block" onClick={() => onPair(child)}><Icon name="watch" /> {child.device ? 'חיבור מכשיר אחר של הילד' : 'חיבור טלפון או שעון של הילד'}</button>
          {child.device && <button className="btn ghost block" onClick={async () => { await run('child.unpair', { id: child.id }); onClose(); }}>ניתוק המכשיר של {child.name}</button>}
          {confirmDel
            ? <button className="btn danger block" onClick={async () => { await run('child.remove', { id: child.id }); onClose(); }}>כן, להסיר את {child.name} וכל הנתונים</button>
            : <button className="btn ghost block danger-text" onClick={() => setConfirmDel(true)}>הסרת {child.name}</button>}
        </div>
      )}
    </Sheet>
  );
}

function PairSheet({ child, onClose }: { child: PublicChild; onClose(): void }) {
  const { run, toast } = useApp();
  const [code, setCode] = useState<string>();
  useEffect(() => { void run<{ code: string }>('child.pairCode', { id: child.id }).then((r) => setCode(r?.code)); }, [child.id]);
  const url = code ? `${location.origin}/child?code=${code}` : '';
  return (
    <Sheet title={`המכשיר של ${child.name}`} onClose={onClose}>
      <p className="explain">פתחו את הקישור בטלפון או בשעון של {child.name}. המכשיר ישתף מיקום עם המשפחה בלבד, ויהיה בו כפתור "קריאה לעזרה".</p>
      {code ? (
        <>
          <QR text={url} />
          <p className="code">{code}</p>
          <p className="muted center">או היכנסו במכשיר הילד אל {location.host}/child והקלידו את הקוד. תקף ל-30 דקות, לשימוש אחד.</p>
          <button className="btn solid block" onClick={async () => { const r = await share('הילד איתי', `חיבור המכשיר של ${child.name}`, url); if (r === 'copied') toast('הקישור הועתק', 'ok'); }}><Icon name="share" /> שליחת הקישור</button>
        </>
      ) : <p className="muted center">מכינים קוד…</p>}
    </Sheet>
  );
}

// ---------- places ----------

function PlaceEdit({ place, onClose, onStaff }: { place?: PublicPlace; onClose(): void; onStaff(p: PublicPlace): void }) {
  const { run, tracker, me } = useApp();
  const [name, setName] = useState(place?.name ?? '');
  const [kind, setKind] = useState<PlaceKind>(place?.kind ?? 'gan');
  const [radius, setRadius] = useState(place?.radius ?? 100);
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(place ? { lat: place.lat, lng: place.lng } : null);
  const [confirmDel, setConfirmDel] = useState(false);
  const mine = tracker?.current() ?? me.pos ?? null;
  const save = async () => {
    const ok = await run(place ? 'place.update' : 'place.add', { id: place?.id, name: name || KIND[kind].label, kind, radius, ...pos });
    if (ok !== undefined) onClose();
  };
  return (
    <Sheet title={place ? place.name : 'מקום חדש'} onClose={onClose} wide>
      <div className="chips">
        {(Object.keys(KIND) as PlaceKind[]).map((k) => <Chip key={k} on={kind === k} onClick={() => setKind(k)}>{KIND[k].emoji} {KIND[k].label}</Chip>)}
      </div>
      <Field label="שם"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={kind === 'gan' ? 'למשל גן שושנים' : KIND[kind].label} /></Field>
      <h3 className="q">הזיזו את המפה עד שהסיכה על המקום</h3>
      <PlacePicker value={pos} radius={radius} mine={mine} onChange={setPos} />
      <Field label={`גודל האזור: ${radius} מטר`}><input type="range" min={30} max={400} step={10} value={radius} onChange={(e) => setRadius(Number(e.target.value))} /></Field>
      <button className="btn solid block big" disabled={!pos} onClick={save}>שמירה</button>
      {place && (
        <div className="stack">
          {(place.kind === 'gan' || place.kind === 'school') && <button className="btn ghost block" onClick={() => onStaff(place)}><Icon name="share" /> קישור לגננת / לצוות</button>}
          {confirmDel
            ? <button className="btn danger block" onClick={async () => { await run('place.remove', { id: place.id }); onClose(); }}>כן, למחוק את {place.name}</button>
            : <button className="btn ghost block danger-text" onClick={() => setConfirmDel(true)}>מחיקת המקום</button>}
        </div>
      )}
    </Sheet>
  );
}

function StaffLinkSheet({ place, onClose }: { place: PublicPlace; onClose(): void }) {
  const { run, toast } = useApp();
  const [token, setToken] = useState<string>();
  useEffect(() => { void run<{ token: string }>('place.staffLink', { id: place.id }).then((r) => setToken(r?.token)); }, [place.id]);
  const url = token ? `${location.origin}/staff?t=${token}` : '';
  return (
    <Sheet title={`קישור צוות: ${place.name}`} onClose={onClose}>
      <p className="explain">שלחו את הקישור לגננת. בלי להירשם היא רואה רק את הילדים שלכם שרשומים אצלה, ויכולה לסמן "הגיע", "נאסף" או "לא הגיע". סימון "לא הגיע" מפעיל אצלכם אזעקה מיד.</p>
      {token ? (
        <>
          <QR text={url} />
          <button className="btn solid block" onClick={async () => { const r = await share('הילד איתי', `קישור צוות עבור ${place.name}`, url); if (r === 'copied') toast('הקישור הועתק', 'ok'); }}><Icon name="share" /> שליחת הקישור</button>
          <button className="btn ghost block danger-text" onClick={async () => { await run('place.staffLink', { id: place.id, revoke: true }); onClose(); }}>ביטול הקישור הקיים</button>
        </>
      ) : <p className="muted center">מכינים קישור…</p>}
    </Sheet>
  );
}

// ---------- people ----------

function InviteSheet({ onClose }: { onClose(): void }) {
  const { run, toast, snap } = useApp();
  const [role, setRole] = useState<Role>('parent');
  const [code, setCode] = useState<string>();
  const url = code ? `${location.origin}/?invite=${code}` : '';
  return (
    <Sheet title="הזמנה למשפחה" onClose={onClose}>
      {!code ? (
        <>
          <div className="role-list">
            {(Object.keys(ROLE) as Role[]).map((k) => (
              <button key={k} type="button" className={`role${role === k ? ' on' : ''}`} aria-pressed={role === k} onClick={() => setRole(k)}>
                <strong>{ROLE[k]}</strong><span>{ROLE_HELP[k]}</span>
              </button>
            ))}
          </div>
          <button className="btn solid block big" onClick={async () => setCode((await run<{ code: string }>('invite.create', { role }))?.code)}>יצירת הזמנה</button>
        </>
      ) : (
        <>
          <p className="explain">מי שיפתח את הקישור יירשם ויצטרף אל {snap.family.name} בתור {ROLE[role]}. הקישור תקף לשבוע.</p>
          <QR text={url} />
          <p className="code">{code}</p>
          <button className="btn solid block" onClick={async () => { const r = await share('הילד איתי', `הצטרפו אל ${snap.family.name} ב"הילד איתי"`, url); if (r === 'copied') toast('הקישור הועתק', 'ok'); }}><Icon name="share" /> שליחת ההזמנה</button>
        </>
      )}
    </Sheet>
  );
}

function MemberEdit({ member, onClose }: { member: Member; onClose(): void }) {
  const { me, run } = useApp();
  const [name, setName] = useState(member.name);
  const [phone, setPhone] = useState(member.phone ?? '');
  const [role, setRole] = useState<Role>(member.role);
  const [confirmDel, setConfirmDel] = useState(false);
  const self = member.id === me.id;
  const isParent = me.role === 'parent';
  return (
    <Sheet title={self ? 'הפרטים שלי' : member.name} onClose={onClose}>
      <Field label="שם"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} /></Field>
      <Field label="טלפון" hint="מופיע ככפתור חיוג לשאר המשפחה בזמן התראה"><input type="tel" inputMode="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="050-0000000" /></Field>
      {isParent && !self && (
        <div className="chips">{(Object.keys(ROLE) as Role[]).map((k) => <Chip key={k} on={role === k} onClick={() => setRole(k)}>{ROLE[k]}</Chip>)}</div>
      )}
      <button className="btn solid block big" onClick={async () => { if ((await run('member.update', { id: member.id, name, phone, role: isParent && !self ? role : undefined })) !== undefined) onClose(); }}>שמירה</button>
      {isParent && !self && (confirmDel
        ? <button className="btn danger block" onClick={async () => { await run('member.remove', { id: member.id }); onClose(); }}>כן, להסיר את {member.name} מהמשפחה</button>
        : <button className="btn ghost block danger-text" onClick={() => setConfirmDel(true)}>הסרה מהמשפחה</button>)}
    </Sheet>
  );
}

// ---------- this phone ----------

function DeviceSection() {
  const { token, geo, run, toast, tracker } = useApp();
  const [push, setPush] = useState<PushState>('off');
  const [auto, setAuto] = useState(prefs.get('autoDrive'));
  const [unplug, setUnplug] = useState(prefs.get('unplug'));
  useEffect(() => { void pushState().then(setPush); }, []);

  const pushText: Record<PushState, string> = {
    on: 'התראות פועלות גם כשהאפליקציה סגורה',
    off: 'התראות כבויות במכשיר הזה',
    blocked: 'ההתראות חסומות. אפשרו אותן לאתר בהגדרות הדפדפן.',
    'needs-install': 'באייפון: לחצו על "שיתוף" ואז "הוסף למסך הבית", ופתחו את "הילד איתי" משם.',
    unsupported: 'הדפדפן הזה לא תומך בהתראות. נסו Chrome או Safari מעודכן.',
  };
  const geoText = geo === 'on' ? 'מיקום מדויק פעיל' : geo === 'denied' ? 'המיקום חסום בהגדרות הדפדפן' : geo === 'unsupported' ? 'המכשיר לא תומך במיקום' : 'ממתין למיקום…';

  return (
    <section>
      <h2 className="section-title">הטלפון הזה</h2>
      <ul className="rows">
        <li className="row static">
          <span className={`state-ico ${push === 'on' ? 'ok' : 'warn'}`}><Icon name="bell" /></span>
          <span className="row-text"><strong>התראות</strong><span>{pushText[push]}</span></span>
          {push === 'off' && <button className="btn solid small" onClick={async () => { const s = await enablePush(token).catch(() => 'off' as PushState); setPush(s); if (s === 'on') toast('ההתראות הופעלו', 'ok'); }}>הפעלה</button>}
        </li>
        <li className="row static">
          <span className={`state-ico ${geo === 'on' ? 'ok' : 'warn'}`}><Icon name="locate" /></span>
          <span className="row-text"><strong>מיקום</strong><span>{geoText}</span></span>
          {geo !== 'on' && geo !== 'denied' && <button className="btn solid small" onClick={() => tracker?.start()}>הפעלה</button>}
        </li>
        {!isStandalone() && !needsIosInstall() && (
          <li className="row static"><span className="state-ico warn"><Icon name="home" /></span><span className="row-text"><strong>התקנה למסך הבית</strong><span>בתפריט הדפדפן בחרו "התקנת האפליקציה". כך היא נפתחת במסך מלא ומקבלת התראות אמינות יותר.</span></span></li>
        )}
      </ul>
      <label className="switch"><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); prefs.set('autoDrive', e.target.checked); }} /><span>לזהות נסיעה לפי מהירות ולשאול אם יש ילדים ברכב</span></label>
      <label className="switch"><input type="checkbox" checked={unplug} onChange={(e) => { setUnplug(e.target.checked); prefs.set('unplug', e.target.checked); }} /><span>ניתוק הטלפון מהמטען ברכב נחשב "הגענו"</span></label>
      <button className="btn ghost block" onClick={async () => { await run('drill'); }}><Icon name="bell" /> תרגיל: לשלוח התראת בדיקה לכל המשפחה</button>
    </section>
  );
}

function TimingSection() {
  const { snap, run, toast } = useApp();
  const s = snap.settings;
  const [v, setV] = useState({ confirmSec: s.confirmSec, alarmSec: s.alarmSec, familySec: s.familySec, walkAwayM: s.walkAwayM, nearM: s.nearM });
  const [contacts, setContacts] = useState(s.contacts.length ? s.contacts : [{ name: '', phone: '' }]);
  const dirty = JSON.stringify(v) !== JSON.stringify({ confirmSec: s.confirmSec, alarmSec: s.alarmSec, familySec: s.familySec, walkAwayM: s.walkAwayM, nearM: s.nearM })
    || JSON.stringify(contacts.filter((c) => c.name && c.phone)) !== JSON.stringify(s.contacts);
  const total = v.confirmSec + v.alarmSec;
  const mins = (sec: number) => (sec % 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : `${sec / 60}`);
  const slider = (key: keyof typeof v, label: string, min: number, max: number, step: number) => (
    <Field label={label}><input type="range" min={min} max={max} step={step} value={v[key]} onChange={(e) => setV({ ...v, [key]: Number(e.target.value) })} /></Field>
  );
  return (
    <section>
      <h2 className="section-title">מתי ומי מקבל התראה</h2>
      <ol className="ladder">
        <li><b>שאלה שקטה</b> לאחראי, ברגע שהנסיעה מסתיימת</li>
        <li><b>אזעקה בטלפון שלו</b> אחרי {mins(v.confirmSec)} דק׳ בלי תשובה, או מיד כשמתרחקים {v.walkAwayM} מ׳ מהרכב</li>
        <li><b>כל המשפחה</b> אחרי {mins(total)} דק׳, עם מיקום הרכב</li>
        <li><b>אנשי קשר לחירום</b> אחרי {mins(total + v.familySec)} דק׳</li>
      </ol>
      {slider('confirmSec', `זמן לענות לפני אזעקה: ${mins(v.confirmSec)} דק׳`, 30, 300, 30)}
      {slider('alarmSec', `מאזעקה ועד התראה למשפחה: ${mins(v.alarmSec)} דק׳`, 30, 300, 30)}
      {slider('familySec', `מהמשפחה ועד אנשי קשר לחירום: ${mins(v.familySec)} דק׳`, 60, 600, 60)}
      {slider('walkAwayM', `התרחקות מהרכב שמפעילה אזעקה: ${v.walkAwayM} מ׳`, 15, 100, 5)}
      {slider('nearM', `מרחק מותר מילד עם מכשיר בבילוי: ${v.nearM} מ׳`, 20, 200, 10)}

      <h3 className="q">טלפונים לחיוג מהיר בחירום</h3>
      {contacts.map((c, i) => (
        <div className="two" key={i}>
          <input aria-label="שם" placeholder="שם" value={c.name} maxLength={30} onChange={(e) => setContacts(contacts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <input aria-label="טלפון" placeholder="טלפון" type="tel" dir="ltr" value={c.phone} onChange={(e) => setContacts(contacts.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} />
        </div>
      ))}
      {contacts.length < 5 && <button className="link-btn" onClick={() => setContacts([...contacts, { name: '', phone: '' }])}><Icon name="plus" size={18} /> עוד איש קשר</button>}
      <p className="fineprint">כדי שאיש קשר יקבל התראה לטלפון שלו, הזמינו אותו למשפחה בתפקיד "איש קשר לחירום".</p>
      {dirty && <button className="btn solid block" onClick={async () => { if ((await run('settings.update', { ...v, contacts })) !== undefined) toast('ההגדרות נשמרו', 'ok'); }}>שמירת ההגדרות</button>}
    </section>
  );
}
