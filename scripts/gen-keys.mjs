// Generates the server secrets. Usage:
//   node scripts/gen-keys.mjs            -> writes .dev.vars for local development
//   node scripts/gen-keys.mjs --json     -> writes .secrets.json for `wrangler secret bulk` (production, once)
//   node scripts/gen-keys.mjs --print    -> prints them
import { webcrypto as crypto } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const vars = {
  AUTH_SECRET: b64u(crypto.getRandomValues(new Uint8Array(48))),
  VAPID_PUBLIC: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
  VAPID_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
};
if (process.argv.includes('--json')) {
  if (existsSync('.secrets.json')) { console.log('.secrets.json already exists — reusing it (replacing keys logs everyone out)'); }
  else { writeFileSync('.secrets.json', JSON.stringify(vars, null, 2)); console.log('wrote .secrets.json'); }
} else if (process.argv.includes('--print')) {
  for (const [k, v] of Object.entries(vars)) console.log(`${k}=${v}\n`);
} else if (existsSync('.dev.vars') && !process.argv.includes('--force')) {
  console.log('.dev.vars already exists (use --force to replace it)');
} else {
  writeFileSync('.dev.vars', Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join('\n') + '\n');
  console.log('wrote .dev.vars');
}
