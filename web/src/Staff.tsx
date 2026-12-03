import { useEffect, useState } from 'react';
import type { StaffSnapshot } from '../../src/types';
import { act, Live } from './api';
import { clock } from './text';
import { Avatar, Icon } from './ui';

/** The page a kindergarten teacher opens from a shared link. No account needed. */
export function Staff() {
  const token = new URLSearchParams(location.search).get('t') ?? '';
  const [snap, setSnap] = useState<StaffSnapshot | null>(null);
  const [gone, setGone] = useState(!token);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!token) return;
    const live = new Live<StaffSnapshot>(token, { snap: setSnap, gone: () => setGone(true) });
    void live.refresh();
    return () => live.close();
  }, [token]);

  const mark = async (childId: string, action: 'in' | 'out' | 'absent') => {
    try {
      const r = await act<{ message: string }>(token, 'staff.mark', { childId, action });
      setMsg(r.message);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'הפעולה נכשלה');
    }
    window.setTimeout(() => setMsg(''), 5000);
  };

  if (gone) return <div className="splash"><p>הקישור כבר לא בתוקף. בקשו מההורים קישור חדש.</p></div>;
  if (!snap) return <div className="splash"><span className="splash-ring" /><p>טוענים…</p></div>;

  return (
    <div className="staff">
      <header className="hero ok">
        <div className="hero-top"><span className="hero-family">קישור צוות</span></div>
        <div className="hero-main"><div><h1>{snap.place.name}</h1><p>{snap.familyName}. סימון כאן מעדכן את ההורים מיד.</p></div></div>
      </header>
      <main className="page">
        {msg && <p className="banner ok" role="status">{msg}</p>}
        {!snap.children.length && <p className="muted">אין ילדים שרשומים כאן כרגע.</p>}
        {snap.children.map((c) => (
          <article key={c.id} className={`watch ${c.mark === 'in' ? 'done' : c.expected ? 'ask' : 'idle'}`}>
            <div className="watch-head">
              <Avatar emoji={c.emoji} color={c.color} />
              <div>
                <h3>{c.name}</h3>
                <p className="watch-meta">
                  {c.mark === 'in' ? `נמצא/ת כאן מאז ${clock(c.since)}` : c.mark === 'home' ? 'ההורים עדכנו: לא מגיע/ה היום' : c.expected ? 'אמור/ה להגיע היום, עוד לא נרשמה הגעה' : 'לא רשום/ה כנוכח/ת'}
                </p>
              </div>
            </div>
            <div className="row-btns">
              {c.mark !== 'in' && <button className="btn ok grow" onClick={() => mark(c.id, 'in')}><Icon name="check" /> הגיע/ה</button>}
              {c.mark === 'in' && <button className="btn solid grow" onClick={() => mark(c.id, 'out')}>נאסף/ה</button>}
              {c.mark !== 'home' && <button className="btn ghost" onClick={() => mark(c.id, 'absent')}>לא נמצא/ת כאן</button>}
            </div>
          </article>
        ))}
        <p className="fineprint">"לא נמצא/ת כאן" מפעיל אזעקה אצל ההורים, אלא אם עדכנו מראש שהילד נשאר בבית.</p>
      </main>
    </div>
  );
}
