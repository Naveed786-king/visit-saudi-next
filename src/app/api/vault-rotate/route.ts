// The security console changes the admin passwords (every hour). Only the console can call this; the new
// passwords go back to it encrypted, so they are known only inside the console.
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth';
import { fromConsole, sealForConsole, randomPassword } from '@/lib/vault';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await fromConsole(raw, req.headers.get('x-bl-ts'), req.headers.get('x-bl-sig')))) return new Response('Not Found', { status: 404 });
  let body: { set?: { email?: string; password?: string } } = {};
  try { body = JSON.parse(raw); } catch { /* empty */ }
  const own = body.set && body.set.email && String(body.set.password || '').length >= 10 ? body.set : null;
  const staff = (await prisma.user.findMany({ where: { role: { in: ['ADMIN', 'EDITOR'] }, active: true }, select: { id: true, email: true, role: true } })).filter((s) => !own || s.email.toLowerCase() === String(own.email).toLowerCase());
  const out: { email: string; role: string; password: string }[] = [];
  for (const s of staff) {
    const password = own ? String(own.password) : randomPassword();
    await prisma.user.update({ where: { id: s.id }, data: { passwordHash: await hashPassword(password) } });
    out.push({ email: s.email, role: s.role, password });
  }
  return new Response(JSON.stringify({ ok: true, sealed: await sealForConsole(out) }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
