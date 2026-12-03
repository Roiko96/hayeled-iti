import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { b64u, hashPassword, signToken, verifyToken } from '../src/auth';
import { encryptPayload } from '../src/webpush';

const ece = createRequire(import.meta.url)('http_ece');

it('push payload decrypts with an independent RFC 8291 implementation', async () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  const sub = { endpoint: 'https://push.example/x', keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
  const msg = JSON.stringify({ title: 'עצרו! האם נועה עדיין ברכב?', level: 'alarm' });
  const body = await encryptPayload(sub, new TextEncoder().encode(msg));
  const plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ua, authSecret: auth });
  expect(plain.toString('utf8')).toBe(msg);
});

it('tokens verify only with the right secret and untouched body', async () => {
  const t = await signToken('s3cret', { t: 'm', f: 'fam', id: 'me', iat: 1 });
  expect(await verifyToken('s3cret', t)).toMatchObject({ f: 'fam', id: 'me' });
  expect(await verifyToken('other', t)).toBeNull();
  const forged = `${b64u(new TextEncoder().encode(JSON.stringify({ t: 'm', f: 'victim', id: 'me', iat: 1 })))}.${t.split('.')[1]}`;
  expect(await verifyToken('s3cret', forged)).toBeNull();
  expect(await verifyToken('s3cret', 'garbage')).toBeNull();
});

it('password hashes are salted', async () => {
  const a = await hashPassword('pw', new Uint8Array(16).fill(1));
  const b = await hashPassword('pw', new Uint8Array(16).fill(2));
  expect(a).not.toBe(b);
  expect(a).toBe(await hashPassword('pw', new Uint8Array(16).fill(1)));
});
