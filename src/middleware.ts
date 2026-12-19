import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySession } from './lib/jwt';
import { splitLocale, DEFAULT_LOCALE, isLocale } from './lib/i18n/config';
import { VAULT_COOKIE, vaultOn, gateOk, gateTokenOk, gateCookieValue, blocked, report, enterToken, staffSig, staffSigOk } from './lib/vault';
import { isConsoleStaff, staffPageOk, staffApiOk } from './lib/staff-scope';

const bare = (h: string) => h.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
function sameSite(origin: string, req: NextRequest): boolean {
  let o = '';
  try {
    o = bare(new URL(origin).host);
  } catch {
    return false; // "null" or garbage
  }
  const own = [req.headers.get('x-forwarded-host'), req.headers.get('host'), req.nextUrl.host, process.env.NEXT_PUBLIC_SITE_URL ? new URL(process.env.NEXT_PUBLIC_SITE_URL).host : '']
    .flatMap((h) => String(h || '').split(','))
    .map((h) => bare(h.trim()))
    .filter(Boolean);
  // behind a proxy that hides the real site name (only localhost visible) we cannot compare: allow,
  // rather than lock the admin out; the session cookie (SameSite) still protects
  if (!own.some((h) => !/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(h))) return true;
  return own.includes(o);
}
// endpoints other systems call (they never send a browser Origin anyway)
const foreignOriginAllowed = (p: string) => p.startsWith('/api/cron/') || p.startsWith('/api/pay/webhook/') || p === '/api/whatsapp/webhook';
// pages of the client dashboard (served from /portal on the dashboard address)
const PORTAL_PAGES = new Set(['', 'files', 'orders', 'quotes', 'invoices', 'statement', 'calendar', 'requests', 'services', 'apply', 'login', 'register', 'forgot', 't']);

export async function middleware(req: NextRequest) {
  // 1) Language prefix: /ar/about-us -> render /about-us in Arabic
  // Next 15.5 runs middleware a second time on the rewritten URL (/ar/x -> /x); keep the
  // language picked on the first pass instead of falling back to English.
  const split = splitLocale(req.nextUrl.pathname);
  const prev = req.headers.get('x-locale');
  const locale = split.locale === DEFAULT_LOCALE && req.headers.get('x-locale-rewrite') === '1' && isLocale(prev) ? prev : split.locale;
  const path = split.path;
  const pathname = path;

  // Private admin: opened only from the security console (one-time link → 12-hour browser pass). For everyone else
  // the admin does not exist (plain 404, same as any unknown page).
  if (req.nextUrl.pathname === '/api/vault-gate') {
    const q = req.nextUrl.searchParams;
    const gt = q.get('t'), st = q.get('s');
    if (!(await gateTokenOk(gt))) return new NextResponse('Not Found', { status: 404 });
    // a staff member from the console: signed in as limited staff, never as the owner
    if (st && !(await staffSigOk('staff', gt, st, q.get('ss')))) return new NextResponse('Not Found', { status: 404 });
    const et = await enterToken();
    const res = NextResponse.redirect(new URL('/api/vault-enter?t=' + encodeURIComponent(et) + (st ? '&s=' + st + '&ss=' + (await staffSig('enter-staff', et, st)) : ''), req.url), 303);
    res.cookies.set(VAULT_COOKIE, await gateCookieValue(), { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 12 * 3600 });
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }
  if (vaultOn() && (/^\/admin(\/|$)/.test(path) || /^\/api\/admin(\/|$)/.test(req.nextUrl.pathname)) && !(await gateOk(req.cookies.get(VAULT_COOKIE)?.value))) {
    if (req.nextUrl.pathname.startsWith('/api/')) return new NextResponse('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    return NextResponse.rewrite(new URL('/page-not-found-x', req.url));
  }
  // console staff: only their screens (dashboard, applications, enquiries, customers, referral partners, blog, prices, own account)
  if (/^\/admin(\/|$)/.test(path) || /^\/api\/admin(\/|$)/.test(req.nextUrl.pathname)) {
    const who = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
    if (who && isConsoleStaff(who.email)) {
      if (req.nextUrl.pathname.startsWith('/api/')) {
        if (!staffApiOk(req.nextUrl.pathname, req.method)) return NextResponse.json({ ok: false, error: 'Not allowed for staff' }, { status: 403 });
      } else if (!staffPageOk(path)) return NextResponse.redirect(new URL('/admin', req.url), 303);
    }
  }
  // Forms from an email / phone blocked in the security console are quietly refused (the sender sees "ok").
  if (req.method === 'POST' && vaultOn() && /^\/api\/(contact|apply|lead|leads|register|auth\/register|message|chat|subscribe|feedback|reviews|partners|referral|upload-docs|portal)(\/|$)/.test(req.nextUrl.pathname)) {
    const len = Number(req.headers.get('content-length') || 0);
    if (len > 0 && len < 3_000_000) {
      const t = await req.clone().text().catch(() => '');
      const emails = (t.match(/[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map((e) => e.replace('%40', '@')).slice(0, 5);
      const phones = (t.match(/\+?\d[\d\s()-]{7,16}\d/g) || []).slice(0, 5);
      const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
      const hit = (await blocked({ ip })) ? 'IP ' + ip : (await Promise.all(emails.map(async (e) => ((await blocked({ email: e })) ? e : '')))).find(Boolean) || (await Promise.all(phones.map(async (p) => ((await blocked({ phone: p })) ? p : '')))).find(Boolean);
      if (hit) {
        void report({ type: 'blocked_form', title: 'Blocked sender tried a form', detail: `${req.nextUrl.pathname} — ${hit}`, ip });
        return NextResponse.json({ ok: true, blockedForm: undefined }, { status: 200 });
      }
    }
  }

  // Client dashboard subdomain (app.visit-saudi.ae): serves the account pages; everything else lives on the main site
  const reqHost = bare(String(req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0].trim());
  const portalHost = bare(process.env.PORTAL_HOST || 'app.visit-saudi.ae');
  const onPortal = !!reqHost && reqHost === portalHost;
  const main = (process.env.NEXT_PUBLIC_SITE_URL || 'https://visit-saudi.ae').replace(/\/+$/, '');
  const raw = req.nextUrl.pathname;
  // Client dashboard (app.visit-saudi.ae): the dashboard pages live under /portal (own design and page frame).
  if (onPortal && !raw.startsWith('/api/') && !raw.startsWith('/portal')) {
    const first = raw.split('/')[1] || '';
    // older links in emails and WhatsApp
    if (first === 'account') return NextResponse.rewrite(new URL((raw.replace(/\/+$/, '') === '/account' ? '/portal/account' : '/portal') + req.nextUrl.search, req.url));
    if (first === 'forgot-password') return NextResponse.rewrite(new URL('/portal/forgot' + req.nextUrl.search, req.url));
    if (PORTAL_PAGES.has(first)) return NextResponse.rewrite(new URL('/portal' + (raw === '/' ? '' : raw) + req.nextUrl.search, req.url));
    // website pages, admin, reset-password and the payment pages are on the main site
    return NextResponse.redirect(main + raw + req.nextUrl.search);
  }
  // Customers use the dashboard address (app.visit-saudi.ae): the client pages of the main address send them there.
  // Requests that arrive through the dashboard address are marked onPortal above, so this never loops.
  const appUrl = (process.env.CLIENT_APP_URL || `https://${portalHost}`).replace(/\/+$/, '');
  if (!onPortal && process.env.PORTAL_ON_MAIN !== '1') {
    if (raw === '/portal' || raw.startsWith('/portal/')) return NextResponse.redirect(appUrl + (raw.slice(7) || '/') + req.nextUrl.search, 307);
    if (/^\/t\/[a-f0-9]{32}(\/|$)/.test(raw)) return NextResponse.redirect(appUrl + raw + req.nextUrl.search, 307);
    // (the website keeps its own /apply and /track pages)
    const to: Record<string, string> = { '/account': '/', '/login': '/login', '/register': '/register', '/forgot-password': '/forgot' };
    const hit = Object.keys(to).find((p) => raw === p || raw.startsWith(p + '/'));
    if (hit) return NextResponse.redirect(appUrl + to[hit] + req.nextUrl.search, 307);
  }
  // visit-saudi.ae website pages (all 19 languages): served as they are by app/[...path]/route.ts, no rewriting
  if (!onPortal && !/^\/(admin|api|portal|pay\/[^/]+\/[^/]+|_next|t\/[a-f0-9]{32})(\/|$)/.test(raw) && ['GET', 'HEAD'].includes(req.method)) return NextResponse.next();
  if (raw.startsWith('/portal')) return NextResponse.next();
  // PORTAL_ON_MAIN=1 (fallback): the client pages stay on the main address under /portal
  if (/^\/t\/[a-f0-9]{32}(\/|$)/.test(raw)) return NextResponse.rewrite(new URL('/portal' + raw + req.nextUrl.search, req.url));
  if (!onPortal) {
    const to: Record<string, string> = { '/account': '/portal', '/login': '/portal/login', '/register': '/portal/register', '/forgot-password': '/portal/forgot' };
    const hit = Object.keys(to).find((p) => raw === p || raw.startsWith(p + '/'));
    if (hit) return NextResponse.redirect(new URL(to[hit] + req.nextUrl.search, req.url), 307);
  }
  // Requests that change something must come from this website itself (stops other sites from
  // sending forms or scripts to our API with a visitor's login). Requests without an Origin (server
  // tools, cron) are left to the API's own checks.
  if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !foreignOriginAllowed(pathname)) {
    const origin = req.headers.get('origin');
    if (origin && !sameSite(origin, req)) return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 });
  }

  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  const staff = session && (session.role === 'ADMIN' || session.role === 'EDITOR');

  // Admin area (never translated)
  if (pathname.startsWith('/admin')) {
    if (locale !== DEFAULT_LOCALE) return NextResponse.redirect(new URL(pathname, req.url));
    if (pathname === '/admin/login') {
      // ?relogin=1: the saved login points to an account that no longer exists (e.g. after a
      // backup restore or a deleted user) — forget it and show the sign-in form (no redirect loop)
      if (req.nextUrl.searchParams.has('relogin')) {
        const res = NextResponse.next();
        res.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0 });
        return res;
      }
      if (staff) return NextResponse.redirect(new URL('/admin', req.url));
      return NextResponse.next();
    }
    if (!staff) {
      const url = new URL('/admin/login', req.url);
      url.searchParams.set('next', pathname);
      return NextResponse.redirect(url);
    }
  }

  // Admin API
  if (pathname.startsWith('/api/admin') && !staff) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Customer portal
  if (pathname.startsWith('/account') && !session) {
    const url = new URL(locale === DEFAULT_LOCALE ? '/login' : `/${locale}/login`, req.url);
    url.searchParams.set('next', req.nextUrl.pathname);
    return NextResponse.redirect(url);
  }

  if (pathname.startsWith('/api/account') && !session) {
    return NextResponse.json({ error: 'Please log in' }, { status: 401 });
  }

  const headers = new Headers(req.headers);
  headers.set('x-locale', locale);
  headers.set('x-pathname', pathname);
  if (onPortal) headers.set('x-portal', '1');

  if (locale !== DEFAULT_LOCALE) {
    const url = req.nextUrl.clone();
    url.pathname = pathname;
    headers.set('x-locale-rewrite', '1');
    if (req.headers.get('x-locale-rewrite') === '1' && splitLocale(req.nextUrl.pathname).locale === DEFAULT_LOCALE) return NextResponse.next({ request: { headers } });
    return NextResponse.rewrite(url, { request: { headers } });
  }
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Run on everything except static files
  matcher: ['/((?!api/admin/backup|_next/static|_next/image|uploads/|icon.svg|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|woff2?)$).*)'],
};
