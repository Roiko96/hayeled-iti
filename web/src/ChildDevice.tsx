import { useEffect, useRef, useState } from 'react';
import type { ChildSnapshot } from '../../src/types';
import { act, call, getToken, Live, setToken } from './api';
import { Tracker, unlockAudio, type GeoStatus } from './device';
import { Avatar, Field } from './ui';

const KEY = 'mishmeret.child';

/** What runs on the child's own phone or watch: share location, one big help button. */
export function ChildDevice() {
  const [token, setTok] = useState(getToken(KEY));
  const [code, setCode] = useState(new URLSearchParams(location.search).get('code')?.toUpperCase() ?? '');
  const [error, setError] = useState('');
  const [snap, setSnap] = useState<ChildSnapshot | null>(null);
  const [geo, setGeo] = useState<GeoStatus>('idle');
  const [hold, setHold] = useState(0);
  const timer = useRef<number | undefined>(undefined);

  const pair = async (c: string) => {
    setError('');
    try {
      const r = await call<{ token: string }>('/api/pair', { code: c });
      setToken(r.token, KEY);
      setTok(r.token);
      history.replaceState(null, '', '/child');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'החיבור נכשל');
    }
  };

  useEffect(() => { if (!token && code.length === 6) void pair(code); }, []);

  useEffect(() => {
    if (!token) return;
    const drop = () => { setToken(null, KEY); setTok(null); setSnap(null); };
    const live = new Live<ChildSnapshot>(token, { snap: setSnap, gone: drop });
    const tr = new Tracker((m) => live.signal(m), { status: setGeo });
    tr.setBusy(true);
    tr.start();
    return () => { live.close(); tr.stop(); };
  }, [token]);

  const startHold = () => {
    unlockAudio();
    const began = Date.now();
    timer.current = window.setInterval(() => {
      const p = Math.min(1, (Date.now() - began) / 1500);
      setHold(p);
      if (p >= 1) { window.clearInterval(timer.current); setHold(0); navigator.vibrate?.(400); if (token) void act(token, 'sos').catch(() => undefined); }
    }, 50);
  };
  const endHold = () => { window.clearInterval(timer.current); setHold(0); };

  if (!token) {
    return (
      <div className="auth">
        <header className="auth-hero"><h1>חיבור מכשיר של ילד</h1><p>הקלידו את הקוד שמופיע באפליקציה של ההורה, תחת "משפחה", בעריכת הילד.</p></header>
        <form className="auth-card" onSubmit={(e) => { e.preventDefault(); void pair(code); }}>
          <Field label="קוד בן 6 תווים"><input className="code-input" dir="ltr" value={code} maxLength={6} autoCapitalize="characters" onChange={(e) => setCode(e.target.value.toUpperCase())} required /></Field>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="btn solid block big">חיבור</button>
        </form>
      </div>
    );
  }
  if (!snap) return <div className="splash"><span className="splash-ring" /><p>מתחברים…</p></div>;

  const c = snap.child;
  return (
    <div className={`kid-device${snap.sos ? ' sos' : ''}`}>
      <Avatar emoji={c.emoji} color={c.color} size={96} />
      <h1>היי {c.name}</h1>
      <p className="kid-device-state">
        {geo === 'on' ? `${snap.familyName} רואים איפה אתם` : geo === 'denied' ? 'צריך לאפשר מיקום בהגדרות כדי שההורים יראו איפה אתם' : 'מחפשים מיקום…'}
      </p>
      {snap.sos ? (
        <p className="kid-device-sent">הקריאה נשלחה. ההורים בדרך אליך.</p>
      ) : (
        <button
          className="help-btn" style={{ ['--p' as string]: hold }}
          onPointerDown={startHold} onPointerUp={endHold} onPointerLeave={endHold} onContextMenu={(e) => e.preventDefault()}
        >
          קריאה לעזרה
          <small>לוחצים ומחזיקים</small>
        </button>
      )}
      {snap.holder?.phone && <a className="btn light big" href={`tel:${snap.holder.phone}`}>להתקשר אל {snap.holder.name}</a>}
      <p className="fineprint">השאירו את הדף הזה פתוח. המיקום נשלח רק לבני המשפחה.</p>
    </div>
  );
}
