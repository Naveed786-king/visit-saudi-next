// Security console link: the admin is hidden (404) unless this browser was let in from the private console.
// Off until the server has .vault-gate.json (read at build time by next.config.mjs). Works in middleware (edge) and in routes.
const enc = new TextEncoder();
export const VAULT_COOKIE = '__bl_g';
const SITE = () => process.env.VAULT_SITE_ID || '';
const SECRET = () => process.env.VAULT_SECRET || '';
const CONSOLE = () => (process.env.VAULT_URL || '').replace(/\/+$/, '');
export const vaultOn = () => !!(SITE() && SECRET());

const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function sign(msg: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(msg));
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const used = new Map<string, number>();
/** the one-time link from the console: site.exp.nonce.signature, valid 60 seconds, once */
export async function gateTokenOk(t: string | null) {
  if (!vaultOn() || !t) return false;
  const [site, exp, nonce, sig] = t.split('.');
  const now = Date.now() / 1000;
  if (site !== SITE() || !nonce || !sig || !(Number(exp) > now) || Number(exp) > now + 120) return false;
  if (!same(sig, b64u(await sign(`${site}.${exp}.${nonce}`)))) return false;
  for (const [k, v] of used) if (v < now) used.delete(k);
  if (used.has(nonce)) return false;
  used.set(nonce, Number(exp));
  return true;
}
/** the browser keeps this for 12 hours; then the admin is hidden again until opened from the console */
export async function gateCookieValue() {
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  return `${exp}.${b64u(await sign('gate.' + exp))}`;
}
export async function gateOk(v?: string | null) {
  if (!vaultOn()) return true;
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!(Number(exp) > Date.now() / 1000) || !sig) return false;
  return same(sig, b64u(await sign('gate.' + exp)));
}
export function cookieOf(req: Request, name = VAULT_COOKIE) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

/** tells the console: admin logins, new applications and messages, attacks (never blocks the page) */
export async function report(ev: { type: string; title: string; detail?: string; ip?: string; email?: string; phone?: string }) {
  if (!vaultOn() || !CONSOLE()) return;
  try {
    const raw = JSON.stringify(ev);
    const ts = String(Math.floor(Date.now() / 1000));
    await fetch(`${CONSOLE()}/api/hook/${SITE()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bl-ts': ts, 'x-bl-sig': hex(await sign(`${ts}.${raw}`)) },
      body: raw,
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    /* the console being away never breaks the website */
  }
}

let list: { at: number; ips: string[]; emails: string[]; phones: string[] } | null = null;
/** the console's block list (emails, phones, IPs), refreshed every 2 minutes */
export async function blocked(what: { ip?: string; email?: string; phone?: string }) {
  if (!vaultOn() || !CONSOLE()) return false;
  if (!list || Date.now() - list.at > 120_000) {
    try {
      const ts = String(Math.floor(Date.now() / 1000));
      const r = await fetch(`${CONSOLE()}/api/feed/${SITE()}`, { headers: { 'x-bl-ts': ts, 'x-bl-sig': hex(await sign(`${ts}.feed`)) }, signal: AbortSignal.timeout(4000) });
      if (r.ok) list = { at: Date.now(), ...(await r.json()) };
      else if (!list) list = { at: Date.now(), ips: [], emails: [], phones: [] };
    } catch {
      if (!list) list = { at: Date.now(), ips: [], emails: [], phones: [] };
    }
  }
  const e = (what.email || '').toLowerCase().trim();
  const p = (what.phone || '').replace(/\D/g, '').slice(-9);
  return (!!what.ip && list!.ips.includes(what.ip)) || (!!e && list!.emails.some((x) => x === e || (x.startsWith('@') && e.endsWith(x)))) || (p.length >= 7 && list!.phones.includes(p));
}

/** staff opened from the console: the link carries who it is (s) and a signature over the one-time token (ss) */
export async function staffSig(kind: string, t: string, s: string) {
  return b64u(await sign(`${kind}.${t}.${s}`));
}
export async function staffSigOk(kind: string, t: string | null, s: string | null, ss: string | null) {
  if (!vaultOn() || !t || !s || !ss || s.length > 400) return false;
  return same(ss, await staffSig(kind, t, s));
}
/** the staff member in a signed link: { i: id, n: name } */
export function staffFrom(s: string): { id: string; name: string } | null {
  try {
    const j = JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
    const id = String(j.i || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    return id ? { id, name: String(j.n || 'Staff').slice(0, 60) } : null;
  } catch {
    return null;
  }
}

/** after the console link: a second one-time token that signs the owner straight in (no login page, no password) */
export async function enterToken() {
  const exp = Math.floor(Date.now() / 1000) + 60;
  const nonce = crypto.getRandomValues(new Uint8Array(12)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
  return `${exp}.${nonce}.${b64u(await sign(`enter.${exp}.${nonce}`))}`;
}
export async function enterTokenOk(t: string | null) {
  if (!vaultOn() || !t) return false;
  const [exp, nonce, sig] = t.split('.');
  const now = Date.now() / 1000;
  if (!nonce || !sig || !(Number(exp) > now) || Number(exp) > now + 120) return false;
  if (!same(sig, b64u(await sign(`enter.${exp}.${nonce}`)))) return false;
  if (used.has('e:' + nonce)) return false;
  used.set('e:' + nonce, Number(exp));
  return true;
}

/** a request sent by the console (signed with this website's secret, at most 5 minutes old) */
export async function fromConsole(raw: string, ts: string | null, sig: string | null) {
  if (!vaultOn() || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  if (!same(sig, hex(await sign(`${ts}.${raw}`)))) return false;
  if (used.has('r:' + sig)) return false;
  used.set('r:' + sig, Number(ts) + 600);
  return true;
}

/** new passwords travel to the console encrypted with this website's secret (unreadable on the way, also for Cloudflare) */
export async function sealForConsole(data: unknown) {
  const keyBytes = await crypto.subtle.digest('SHA-256', enc.encode('seal.' + SECRET()));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  return `${b64u(iv.buffer)}.${b64u(ct)}`;
}
/** a long random password nobody can guess (letters, digits, signs) */
export function randomPassword(n = 22) {
  const cs = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%*-_+=';
  const r = crypto.getRandomValues(new Uint32Array(n));
  return [...r].map((x) => cs[x % cs.length]).join('');
}
