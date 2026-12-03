// Everything that touches the phone itself: GPS, battery, screen lock, sound, push.
import { act, call } from './api';

export interface Fix { lat: number; lng: number; acc: number; speed: number | null }

export const prefs = {
  get(key: 'autoDrive' | 'unplug', dflt = true): boolean {
    try { const v = localStorage.getItem(`mishmeret.${key}`); return v === null ? dflt : v === '1'; } catch { return dflt; }
  },
  set(key: 'autoDrive' | 'unplug', v: boolean) { try { localStorage.setItem(`mishmeret.${key}`, v ? '1' : '0'); } catch { /* ignore */ } },
};

export type GeoStatus = 'idle' | 'on' | 'denied' | 'unsupported' | 'error';

/**
 * Streams position + heartbeat. "busy" (a watch is open) means every few seconds;
 * otherwise a slow trickle that keeps the map honest without draining the battery.
 */
export class Tracker {
  private watchId: number | null = null;
  private beat: number | undefined;
  private lastSent = 0;
  private lastFix: Fix | null = null;
  private fast = 0;
  private battery: { level: number; charging: boolean } | null = null;
  private lock: { release(): Promise<void> } | null = null;
  private wantLock = false;
  busy = false;
  status: GeoStatus = 'idle';

  constructor(
    private send: (msg: { t: 'loc' | 'ping'; [k: string]: unknown }) => void,
    private on: { status?(s: GeoStatus): void; driving?(): void; unplugged?(): void; fix?(f: Fix): void } = {},
  ) {
    const nav = navigator as any;
    nav.getBattery?.().then((b: any) => {
      const read = () => { this.battery = { level: b.level, charging: b.charging }; };
      read();
      b.addEventListener('levelchange', read);
      b.addEventListener('chargingchange', () => { const was = this.battery?.charging; read(); if (was && !b.charging) this.on.unplugged?.(); });
    }).catch(() => undefined);
    this.beat = window.setInterval(() => this.heartbeat(), 20_000);
    document.addEventListener('visibilitychange', this.visible);
  }

  private visible = () => {
    if (document.visibilityState !== 'visible') return;
    this.heartbeat(true);
    if (this.wantLock) void this.acquireLock();
  };

  private setStatus(s: GeoStatus) { if (this.status !== s) { this.status = s; this.on.status?.(s); } }

  private heartbeat(force = false) {
    if (!force && !this.busy && Date.now() - this.lastSent < 45_000) return;
    if (this.lastFix && Date.now() - this.lastSent >= (this.busy ? 15_000 : 45_000)) this.push(this.lastFix);
    else this.send({ t: 'ping', battery: this.battery?.level ?? null });
  }

  private push(f: Fix) {
    this.lastSent = Date.now();
    this.send({ t: 'loc', ...f, battery: this.battery?.level ?? null });
  }

  start() {
    if (this.watchId !== null) return;
    if (!('geolocation' in navigator)) { this.setStatus('unsupported'); return; }
    this.watchId = navigator.geolocation.watchPosition(
      (p) => {
        this.setStatus('on');
        const f: Fix = {
          lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy,
          speed: typeof p.coords.speed === 'number' && !Number.isNaN(p.coords.speed) ? p.coords.speed : null,
        };
        this.lastFix = f;
        this.on.fix?.(f);
        this.fast = f.speed !== null && f.speed >= 6 ? this.fast + 1 : 0;
        if (this.fast === 3) this.on.driving?.();
        if (Date.now() - this.lastSent >= (this.busy ? 4_000 : 30_000)) this.push(f);
      },
      (err) => this.setStatus(err.code === err.PERMISSION_DENIED ? 'denied' : this.status === 'on' ? 'on' : 'error'),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
  }

  /** Keep the screen awake while a watch is open, so the phone keeps reporting. */
  setBusy(busy: boolean) {
    if (busy && !this.busy && this.lastFix) this.push(this.lastFix);
    this.busy = busy;
    this.wantLock = busy;
    if (busy) void this.acquireLock();
    else { void this.lock?.release().catch(() => undefined); this.lock = null; }
  }

  private async acquireLock() {
    try {
      if (this.lock || document.visibilityState !== 'visible') return;
      const lock = await (navigator as any).wakeLock?.request('screen');
      if (!lock) return;
      this.lock = lock;
      lock.addEventListener('release', () => { if (this.lock === lock) this.lock = null; });
    } catch { /* not allowed right now */ }
  }

  current() { return this.lastFix; }

  stop() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    window.clearInterval(this.beat);
    document.removeEventListener('visibilitychange', this.visible);
    void this.lock?.release().catch(() => undefined);
  }
}

// ---------- sound ----------

let audio: AudioContext | null = null;
let siren: { stop(): void } | null = null;

/** Browsers only allow sound after a touch — call this on the first tap. */
export function unlockAudio() {
  try {
    audio ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    if (audio.state === 'suspended') void audio.resume();
  } catch { /* no audio */ }
}

export function chime() {
  if (!audio) return;
  const t = audio.currentTime;
  for (const [i, f] of [660, 880].entries()) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + i * 0.18);
    g.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.35);
    o.connect(g).connect(audio.destination);
    o.start(t + i * 0.18);
    o.stop(t + i * 0.18 + 0.4);
  }
}

export function startSiren() {
  if (siren) return;
  unlockAudio();
  let vib: number | undefined;
  const buzz = () => navigator.vibrate?.([600, 200, 600, 200, 600]);
  buzz();
  vib = window.setInterval(buzz, 2600);
  let osc: OscillatorNode | null = null;
  let gain: GainNode | null = null;
  let sweep: number | undefined;
  if (audio) {
    osc = audio.createOscillator();
    gain = audio.createGain();
    osc.type = 'square';
    gain.gain.value = 0.22;
    osc.connect(gain).connect(audio.destination);
    const cycle = () => {
      if (!audio || !osc) return;
      const t = audio.currentTime;
      osc.frequency.setValueAtTime(620, t);
      osc.frequency.linearRampToValueAtTime(1180, t + 0.45);
      osc.frequency.linearRampToValueAtTime(620, t + 0.9);
    };
    cycle();
    sweep = window.setInterval(cycle, 900);
    osc.start();
  }
  siren = {
    stop() {
      window.clearInterval(vib);
      window.clearInterval(sweep);
      navigator.vibrate?.(0);
      try { osc?.stop(); gain?.disconnect(); } catch { /* ignore */ }
    },
  };
}

export function stopSiren() { siren?.stop(); siren = null; }

// ---------- push ----------

export type PushState = 'unsupported' | 'needs-install' | 'off' | 'on' | 'blocked';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
export const needsIosInstall = () => isIos() && !isStandalone();

export async function registerSw(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try { return await navigator.serviceWorker.register('/sw.js'); } catch { return null; }
}

export async function pushState(): Promise<PushState> {
  if (needsIosInstall()) return 'needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

function keyBytes(b64: string) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export async function enablePush(token: string): Promise<PushState> {
  const state = await pushState();
  if (state === 'unsupported' || state === 'needs-install' || state === 'blocked') return state;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'blocked' : 'off';
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await registerSw());
  if (!reg) return 'unsupported';
  await navigator.serviceWorker.ready;
  const { vapidPublic } = await call<{ vapidPublic: string | null }>('/api/config');
  if (!vapidPublic) return 'unsupported';
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidPublic) }));
  await act(token, 'push.sub', { sub: sub.toJSON() });
  return 'on';
}

/** Re-send an existing subscription on every start: push services rotate them. */
export async function syncPush(token: string) {
  try {
    if ((await pushState()) !== 'on') return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await act(token, 'push.sub', { sub: sub.toJSON() });
  } catch { /* try again next start */ }
}

export async function share(title: string, text: string, url: string): Promise<'shared' | 'copied' | 'failed'> {
  try {
    if (navigator.share) { await navigator.share({ title, text, url }); return 'shared'; }
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return 'shared';
    return 'failed';
  }
}
