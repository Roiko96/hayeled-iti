import type { ChildSnapshot, Notice, Snapshot, StaffSnapshot } from '../../src/types';

const KEY = 'mishmeret.token';
export const getToken = (key = KEY) => { try { return localStorage.getItem(key); } catch { return null; } };
export const setToken = (t: string | null, key = KEY) => {
  try { if (t) localStorage.setItem(key, t); else localStorage.removeItem(key); } catch { /* private mode */ }
};

export class ApiError extends Error {
  constructor(message: string, public gone = false) { super(message); }
}

export async function call<T = any>(path: string, body?: unknown, token?: string | null): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('אין חיבור לשרת. בדקו את האינטרנט ונסו שוב.');
  }
  const data = await res.json().catch(() => ({ ok: false, error: 'תשובה לא תקינה מהשרת' }));
  if (!res.ok || !data.ok) throw new ApiError(data.error ?? 'משהו השתבש', !!data.gone);
  return data as T;
}

export const act = async <T = any>(token: string, type: string, p?: unknown): Promise<T> =>
  (await call<{ data: T }>('/api/act', { type, p }, token)).data;

export type AnySnap = Snapshot | ChildSnapshot | StaffSnapshot;
export type LiveNotice = Omit<Notice, 'to'>;

/** Realtime link: WebSocket with reconnect, HTTP as a fallback for outgoing signals. */
export class Live<S extends AnySnap> {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | undefined;
  private poll: number | undefined;
  private dead = false;
  online = false;

  constructor(
    private token: string,
    private on: { snap(s: S): void; notice?(n: LiveNotice): void; status?(online: boolean): void; gone(): void },
  ) {
    this.connect();
    this.poll = window.setInterval(() => { if (!this.online) void this.refresh(); }, 15_000);
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('online', this.wake);
  }

  private wake = () => {
    if (document.visibilityState === 'visible' && !this.online) { window.clearTimeout(this.timer); this.connect(); }
  };

  private setOnline(v: boolean) {
    if (this.online !== v) { this.online = v; this.on.status?.(v); }
  }

  async refresh() {
    try { this.on.snap((await call<{ s: S }>('/api/state', undefined, this.token)).s); }
    catch (e) { if (e instanceof ApiError && e.gone) this.on.gone(); }
  }

  private connect() {
    if (this.dead) return;
    try { this.ws?.close(); } catch { /* ignore */ }
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/ws?token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    ws.onopen = () => { this.retry = 0; this.setOnline(true); };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.t === 'snap') this.on.snap(m.s);
        else if (m.t === 'notice') this.on.notice?.(m.n);
      } catch { /* ignore */ }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.setOnline(false);
      if (e.code === 4001) { this.on.gone(); return; }
      if (this.dead) return;
      this.retry = Math.min(this.retry + 1, 6);
      this.timer = window.setTimeout(() => this.connect(), 500 * 2 ** this.retry);
      if (this.retry === 2) void this.refresh(); // tells us if the token was revoked
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  /** Location / heartbeat. Falls back to HTTP so a flaky socket does not look like a lost phone. */
  signal(msg: { t: 'loc' | 'ping'; [k: string]: unknown }) {
    if (this.ws?.readyState === WebSocket.OPEN) { this.ws.send(JSON.stringify(msg)); return; }
    const { t, ...p } = msg;
    void act(this.token, t, p).catch(() => undefined);
  }

  close() {
    this.dead = true;
    window.clearTimeout(this.timer);
    window.clearInterval(this.poll);
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('online', this.wake);
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}
