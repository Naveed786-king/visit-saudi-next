import { prisma } from '@/lib/db';
import { ok, fail, rateLimit, clientIp } from '@/lib/api';
import { createHash, timingSafeEqual } from 'crypto';
import { checkPassword, hashPassword, startSession, isStaff } from '@/lib/auth';
import { vaultOn, gateOk, cookieOf, report } from '@/lib/vault';

/** same text, compared in constant time */
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/**
 * Admin login from the hosting's environment settings (xCloud → Environment): ADMIN_EMAIL and ADMIN_PASSWORD.
 * Signing in with exactly these makes that account an active admin with this password, so changing the two
 * values there changes the admin login (no database work needed).
 */
async function envAdmin(email: string, password: string) {
  const envEmail = String(process.env.ADMIN_EMAIL || '').toLowerCase().trim();
  const envPass = String(process.env.ADMIN_PASSWORD || '');
  if (!envEmail || envPass.length < 8 || email !== envEmail || !same(password, envPass)) return null;
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && existing.role === 'ADMIN' && existing.active && (await checkPassword(password, existing.passwordHash))) return existing;
  const passwordHash = await hashPassword(password);
  return prisma.user.upsert({
    where: { email },
    update: { role: 'ADMIN', active: true, passwordHash },
    create: { name: 'Administrator', email, role: 'ADMIN', passwordHash },
  });
}

export async function POST(req: Request) {
  if (!rateLimit('login:' + clientIp(req), 10, 5 * 60_000)) return fail('Too many attempts. Please wait a few minutes.', 429);
  const { email, password, admin } = await req.json().catch(() => ({}));
  if (!email || !password) return fail('Email and password are required');
  const mail = String(email).toLowerCase().trim();
  const user = (await envAdmin(mail, String(password))) || (await prisma.user.findUnique({ where: { email: mail } }));
  if (!user || !(await checkPassword(String(password), user.passwordHash))) {
    if (admin || (user && isStaff(user.role))) void report({ type: 'admin_login_fail', title: 'Wrong admin password', ip: clientIp(req), email: String(email).slice(0, 120) });
    return fail('Invalid email or password', 401);
  }
  if (!user.active) return fail('This account is disabled. Please contact support.', 403);
  if (admin && !isStaff(user.role)) return fail('This account does not have admin access', 403);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  // the hidden admin: staff can only sign in from a browser the security console let in
  if (vaultOn() && isStaff(user.role) && !(await gateOk(cookieOf(req)))) {
    void report({ type: 'attack', title: 'Correct admin password used outside the console', detail: 'Blocked. If this was not you, change this staff password now.', ip: clientIp(req), email: user.email });
    return fail('Invalid email or password', 401);
  }
  await startSession(user);
  if (isStaff(user.role)) void report({ type: 'admin_login_ok', title: 'Admin signed in', detail: `${user.email} (${user.role})`, ip: clientIp(req), email: user.email });
  return ok({ ok: true, role: user.role, redirect: isStaff(user.role) ? '/admin' : '/account' });
}
