import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Snapshot } from '../../src/types';
import { act, ApiError, getToken, Live, setToken, type LiveNotice } from './api';
import { Auth } from './Auth';
import { ChildDevice } from './ChildDevice';
import { chime, prefs, registerSw, startSiren, stopSiren, syncPush, Tracker, unlockAudio, type GeoStatus } from './device';
import { Family } from './Family';
import { AlarmOverlay, Ctx, DriveSheet, Home, LogView, type AppCtx } from './Home';
import { MapView } from './MapView';
import { Staff } from './Staff';
import './styles.css';
import { toState } from './text';
import { Icon } from './ui';

interface Toast { id: number; text: string; tone: 'ok' | 'warn' | 'info' }
type Tab = 'home' | 'map' | 'log' | 'family';

function Main({ token, onLogout }: { token: string; onLogout(): void }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(false);
  const [geo, setGeo] = useState<GeoStatus>('idle');
  const [tab, setTab] = useState<Tab>('home');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [now, setNow] = useState(Date.now());
  const [drivePrompt, setDrivePrompt] = useState(false);
  const [driveSheet, setDriveSheet] = useState(false);
  const [mutedUntil, setMutedUntil] = useState(0);
  const offset = useRef(0);
  const snapRef = useRef<Snapshot | null>(null);
  const tracker = useRef<Tracker | null>(null);
  const snoozeDrive = useRef(0);
  snapRef.current = snap;

  const toast = useCallback((text: string, tone: Toast['tone'] = 'warn') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  const run = useCallback(async (type: string, p?: unknown) => {
    try {
      const data = await act(token, type, p);
      return data === undefined ? null : data;
    } catch (e) {
      if (e instanceof ApiError && e.gone) { onLogout(); return undefined; }
      toast(e instanceof Error ? e.message : 'משהו השתבש');
      return undefined;
    }
  }, [token, toast, onLogout]);

  useEffect(() => {
    const live = new Live<Snapshot>(token, {
      snap(s) { offset.current = s.now - Date.now(); setSnap(s); },
      notice(n: LiveNotice) {
        if (n.tag === 'drill') { startSiren(); window.setTimeout(stopSiren, 3500); toast(`${n.title}. ${n.body}`, 'info'); return; }
        if (n.level === 'ask') chime();
        if (n.level === 'ok') toast(n.body, 'ok');
        else if (n.level === 'info') toast(`${n.title}. ${n.body}`, 'info');
      },
      status: setOnline,
      gone: onLogout,
    });
    const myOpen = () => {
      const s = snapRef.current;
      return s ? s.watches.filter((w) => w.phase !== 'done' && w.memberId === s.me && (w.kind === 'drive' || w.kind === 'outing')) : [];
    };
    const tr = new Tracker((m) => live.signal(m), {
      status: setGeo,
      driving() {
        const s = snapRef.current;
        if (!s || !s.children.length || !prefs.get('autoDrive') || Date.now() < snoozeDrive.current || myOpen().length) return;
        chime();
        setDrivePrompt(true);
      },
      unplugged() {
        if (!prefs.get('unplug')) return;
        const w = myOpen().find((x) => x.kind === 'drive' && x.phase === 'active');
        const speed = tr.current()?.speed ?? 0;
        if (w && speed < 3) void act(token, 'watch.park', { id: w.id }).catch(() => undefined);
      },
    });
    tracker.current = tr;
    tr.start();
    void registerSw().then(() => syncPush(token));
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock);
    const clock = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => { live.close(); tr.stop(); stopSiren(); window.removeEventListener('pointerdown', unlock); window.clearInterval(clock); tracker.current = null; };
  }, [token, onLogout, toast]);

  const me = snap?.members.find((m) => m.id === snap.me);
  const st = useMemo(() => (snap ? toState(snap) : null), [snap]);
  const alarming = snap && me ? snap.watches.find((w) => w.phase === 'ask' && w.level >= 1 && w.audience.includes(me.id)) : undefined;
  const busy = !!snap && snap.watches.some((w) => w.phase !== 'done' && (w.memberId === snap.me || w.audience.includes(snap.me)));

  useEffect(() => { tracker.current?.setBusy(busy); }, [busy]);
  useEffect(() => {
    if (alarming && now >= mutedUntil) startSiren(); else stopSiren();
  }, [alarming?.id, alarming?.level, now >= mutedUntil]);
  useEffect(() => { if (busy) setDrivePrompt(false); }, [busy]);

  if (!snap || !me || !st) return <div className="splash"><span className="splash-ring" /><p>מתחברים…</p></div>;

  const ctx: AppCtx = { snap, st, me, token, now, online, geo, tracker: tracker.current, run, toast, logout: onLogout };
  const asks = snap.watches.filter((w) => w.phase === 'ask' && w.audience.includes(me.id)).length;

  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        {!online && <p className="offline">אין חיבור לשרת. מנסים להתחבר מחדש…</p>}
        {tab === 'home' && <Home goFamily={() => setTab('family')} />}
        {tab === 'map' && <MapView />}
        {tab === 'log' && <LogView />}
        {tab === 'family' && <Family />}

        <nav className="tabs" aria-label="ניווט ראשי">
          {([['home', 'home', 'בית'], ['map', 'map', 'מפה'], ['log', 'list', 'יומן'], ['family', 'people', 'משפחה']] as const).map(([id, icon, label]) => (
            <button key={id} className={tab === id ? 'on' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
              <Icon name={icon} />
              <span>{label}</span>
              {id === 'home' && asks > 0 && tab !== 'home' && <i className="badge">{asks}</i>}
            </button>
          ))}
        </nav>

        {drivePrompt && !alarming && (
          <div className="prompt" role="alertdialog" aria-label="זיהוי נסיעה">
            <strong>נראה שאתם בנסיעה. יש ילדים ברכב?</strong>
            <div className="row-btns">
              <button className="btn solid grow" onClick={() => { setDrivePrompt(false); setDriveSheet(true); }}>כן, להתחיל משמרת</button>
              <button className="btn ghost" onClick={() => { setDrivePrompt(false); snoozeDrive.current = Date.now() + 30 * 60_000; }}>אין ילדים</button>
            </div>
          </div>
        )}
        {driveSheet && <DriveSheet onClose={() => setDriveSheet(false)} />}
        {alarming && <AlarmOverlay w={alarming} muted={now < mutedUntil} onMute={() => setMutedUntil(now + 60_000)} />}

        <div className="toasts" aria-live="polite">
          {toasts.map((t) => <p key={t.id} className={`toast ${t.tone}`}>{t.text}</p>)}
        </div>
      </div>
    </Ctx.Provider>
  );
}

function Root() {
  const [token, setTok] = useState(getToken());
  const logout = useCallback(() => { setToken(null); setTok(null); }, []);
  if (!token) return <Auth onToken={(t) => { setToken(t); setTok(t); history.replaceState(null, '', '/'); }} />;
  return <Main token={token} onLogout={logout} />;
}

const path = location.pathname.replace(/\/+$/, '');
createRoot(document.getElementById('root')!).render(
  <StrictMode>{path === '/child' ? <ChildDevice /> : path === '/staff' ? <Staff /> : <Root />}</StrictMode>,
);
