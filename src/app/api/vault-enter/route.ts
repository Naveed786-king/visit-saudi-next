// From the private security console straight into the admin: no login page, no password.
// The owner opens the full admin; a staff member is signed in as limited staff (see lib/staff-scope).
import { prisma } from '@/lib/db';
import { startSession, hashPassword } from '@/lib/auth';
import { enterTokenOk, report, staffSigOk, staffFrom } from '@/lib/vault';
import { STAFF_MAIL_DOMAIN } from '@/lib/staff-scope';
import { randomBytes } from 'crypto';

export const dynamic = 'force-dynamic';

const notFound = () => new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const t = q.get('t');
  const st = q.get('s');
  if (!(await enterTokenOk(t))) return notFound();
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();

  if (st) {
    if (!(await staffSigOk('enter-staff', t, st, q.get('ss')))) return notFound();
    const p = staffFrom(st);
    if (!p) return notFound();
    const email = `staff-${p.id.toLowerCase()}@${STAFF_MAIL_DOMAIN}`;
    let u = await prisma.user.findUnique({ where: { email } });
    // the address belongs to someone else (never a console staff account): refuse rather than give it admin rights
    if (u && u.role !== 'EDITOR') return notFound();
    if (!u) u = await prisma.user.create({ data: { email, name: p.name, role: 'EDITOR', active: true, passwordHash: await hashPassword(randomBytes(24).toString('base64url')) } });
    else u = await prisma.user.update({ where: { id: u.id }, data: { name: p.name, active: true, lastLoginAt: new Date() } });
    await startSession(u);
    void report({ type: 'admin_login_ok', title: 'Staff opened the admin from the security console', detail: p.name, ip });
    return new Response(null, { status: 303, headers: { Location: '/admin', 'Cache-Control': 'no-store' } });
  }

  const owner = await prisma.user.findFirst({ where: { role: 'ADMIN', active: true }, orderBy: { createdAt: 'asc' } });
  if (!owner) return new Response(null, { status: 303, headers: { Location: '/admin/login', 'Cache-Control': 'no-store' } });
  await prisma.user.update({ where: { id: owner.id }, data: { lastLoginAt: new Date() } });
  await startSession(owner);
  void report({ type: 'admin_login_ok', title: 'Admin opened from the security console', detail: owner.email, ip, email: owner.email });
  return new Response(null, { status: 303, headers: { Location: '/admin', 'Cache-Control': 'no-store' } });
}
