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
