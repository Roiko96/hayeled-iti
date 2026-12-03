// Account directory: e-mail -> family, plus short-lived invite / pairing codes.
import { DurableObject } from 'cloudflare:workers';
import { b64u, hashPassword, randomCode, safeEqual, unb64u } from './auth';
import type { Env } from './env';
import type { Role } from './types';

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export class DirectoryDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(
      email TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, salt TEXT NOT NULL,
      family TEXT NOT NULL, member TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0,
      lock_until INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS codes(
      code TEXT PRIMARY KEY, kind TEXT NOT NULL, family TEXT NOT NULL, ref TEXT NOT NULL, exp INTEGER NOT NULL)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS rate(k TEXT PRIMARY KEY, start INTEGER NOT NULL, n INTEGER NOT NULL)');
  }

  /** Fixed-window limiter. Returns false when the caller should be refused. */
  private allow(key: string, max: number, windowMs: number): boolean {
    if (key.endsWith(':local')) return true; // local development has no client address
    const now = Date.now();
    const row = this.sql.exec<{ start: number; n: number }>('SELECT start, n FROM rate WHERE k = ?', key).toArray()[0];
    if (!row || now - row.start > windowMs) {
      this.sql.exec('INSERT OR REPLACE INTO rate(k, start, n) VALUES(?, ?, 1)', key, now);
      return true;
    }
    if (row.n >= max) return false;
    this.sql.exec('UPDATE rate SET n = n + 1 WHERE k = ?', key);
    return true;
  }

  async register(p: { name: string; email: string; password: string; invite?: string; ip: string }): Promise<
    Result<{ familyId: string; memberId: string; role: Role; isNew: boolean }>
  > {
    if (!this.allow(`reg:${p.ip}`, 30, 3600_000)) return { ok: false, error: 'יותר מדי הרשמות מהרשת הזו. נסו שוב בעוד שעה.' };
    if (this.sql.exec('SELECT 1 FROM users WHERE email = ?', p.email).toArray().length) {
      return { ok: false, error: 'כבר קיים חשבון עם האימייל הזה. היכנסו במקום להירשם.' };
    }
    let familyId = crypto.randomUUID();
    let role: Role = 'parent';
    let isNew = true;
    if (p.invite) {
      const inv = this.lookup('invite', p.invite);
      if (!inv) return { ok: false, error: 'קוד ההזמנה לא תקין או שפג תוקפו. בקשו קוד חדש.' };
      familyId = inv.family;
      role = inv.ref as Role;
      isNew = false;
    }
    const memberId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPassword(p.password, salt);
    this.sql.exec(
      'INSERT INTO users(email, name, hash, salt, family, member, created) VALUES(?, ?, ?, ?, ?, ?, ?)',
      p.email, p.name, hash, b64u(salt), familyId, memberId, Date.now(),
    );
    return { ok: true, familyId, memberId, role, isNew };
  }

  async login(p: { email: string; password: string; ip: string }): Promise<Result<{ familyId: string; memberId: string }>> {
    const bad = { ok: false as const, error: 'האימייל או הסיסמה שגויים.' };
    if (!this.allow(`login:${p.ip}`, 40, 600_000)) return { ok: false, error: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.' };
    const u = this.sql
      .exec<{ hash: string; salt: string; family: string; member: string; fails: number; lock_until: number }>(
        'SELECT hash, salt, family, member, fails, lock_until FROM users WHERE email = ?', p.email,
      ).toArray()[0];
    if (!u) return bad;
    if (u.lock_until > Date.now()) return { ok: false, error: 'החשבון ננעל לכמה דקות אחרי ניסיונות שגויים.' };
    const hash = await hashPassword(p.password, unb64u(u.salt));
    if (!safeEqual(hash, u.hash)) {
      const fails = u.fails + 1;
      this.sql.exec('UPDATE users SET fails = ?, lock_until = ? WHERE email = ?', fails % 5, fails >= 5 ? Date.now() + 5 * 60_000 : 0, p.email);
      return bad;
    }
    this.sql.exec('UPDATE users SET fails = 0, lock_until = 0 WHERE email = ?', p.email);
    return { ok: true, familyId: u.family, memberId: u.member };
  }

  async createCode(kind: 'invite' | 'pair', family: string, ref: string, ttlMs: number): Promise<string> {
    this.sql.exec('DELETE FROM codes WHERE exp < ?', Date.now());
    for (;;) {
      const code = randomCode(kind === 'pair' ? 6 : 8);
      if (this.sql.exec('SELECT 1 FROM codes WHERE code = ?', code).toArray().length) continue;
      this.sql.exec('INSERT INTO codes(code, kind, family, ref, exp) VALUES(?, ?, ?, ?, ?)', code, kind, family, ref, Date.now() + ttlMs);
      return code;
    }
  }

  private lookup(kind: string, code: string) {
    const row = this.sql
      .exec<{ family: string; ref: string; exp: number }>('SELECT family, ref, exp FROM codes WHERE code = ? AND kind = ?', code.trim().toUpperCase(), kind)
      .toArray()[0];
    return row && row.exp > Date.now() ? row : null;
  }

  /** Pairing codes are single use. */
  async redeemPair(code: string, ip: string): Promise<{ family: string; ref: string } | null> {
    if (!this.allow(`pair:${ip}`, 20, 600_000)) return null;
    const row = this.lookup('pair', code);
    if (!row) return null;
    this.sql.exec('DELETE FROM codes WHERE code = ?', code.trim().toUpperCase());
    return { family: row.family, ref: row.ref };
  }
}
