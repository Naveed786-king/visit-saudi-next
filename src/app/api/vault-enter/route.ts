// From the private security console straight into the admin: no login page, no password.
import { prisma } from '@/lib/db';
import { startSession } from '@/lib/auth';
import { enterTokenOk, report } from '@/lib/vault';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const t = new URL(req.url).searchParams.get('t');
  if (!(await enterTokenOk(t))) return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  const owner = await prisma.user.findFirst({ where: { role: 'ADMIN', active: true }, orderBy: { createdAt: 'asc' } });
  if (!owner) return new Response(null, { status: 303, headers: { Location: '/admin/login', 'Cache-Control': 'no-store' } });
  await prisma.user.update({ where: { id: owner.id }, data: { lastLoginAt: new Date() } });
  await startSession(owner);
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  void report({ type: 'admin_login_ok', title: 'Admin opened from the security console', detail: owner.email, ip, email: owner.email });
  return new Response(null, { status: 303, headers: { Location: '/admin', 'Cache-Control': 'no-store' } });
}
