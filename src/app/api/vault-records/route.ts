// The security console reads the newest records of this website (applications, enquiries, clients, payments)
// to show them in one place. Only the console can call this; the answer is encrypted for the console.
// Passport numbers, birth dates, documents, messages and card details are never sent.
import { prisma } from '@/lib/db';
import { fromConsole, sealForConsole } from '@/lib/vault';

export const dynamic = 'force-dynamic';

const iso = (d?: Date | null) => (d ? d.toISOString() : undefined);

export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await fromConsole(raw, req.headers.get('x-bl-ts'), req.headers.get('x-bl-sig')))) return new Response('Not Found', { status: 404 });
  let b: { kind?: string } = {};
  try { b = JSON.parse(raw); } catch { /* empty */ }
  const take = 200;
  let rows: Record<string, unknown>[] = [];
  let total = 0;
  if (b.kind === 'applications') {
    total = await prisma.application.count();
    rows = (await prisma.application.findMany({ orderBy: { createdAt: 'desc' }, take, select: { id: true, refNo: true, service: true, fullName: true, email: true, phone: true, nationality: true, status: true, progress: true, stageStatus: true, assignee: true, advisorName: true, seen: true, createdAt: true, updatedAt: true } }))
      .map((a) => ({ id: a.id, ref: a.refNo, name: a.fullName, email: a.email, phone: a.phone, nationality: a.nationality, service: a.service, status: a.status, progress: a.progress, step: a.stageStatus, assignee: a.assignee || a.advisorName, seen: a.seen, at: iso(a.createdAt), updated: iso(a.updatedAt) }));
  } else if (b.kind === 'enquiries') {
    total = await prisma.lead.count();
    rows = (await prisma.lead.findMany({ orderBy: { createdAt: 'desc' }, take, select: { id: true, name: true, email: true, phone: true, nationality: true, service: true, source: true, status: true, message: true, seen: true, createdAt: true } }))
      .map((l) => ({ id: l.id, name: l.name, email: l.email, phone: l.phone, nationality: l.nationality, service: l.service, source: l.source, status: l.status, message: (l.message || '').slice(0, 300), seen: l.seen, at: iso(l.createdAt) }));
  } else if (b.kind === 'clients') {
    total = await prisma.user.count({ where: { role: 'CUSTOMER' } });
    rows = (await prisma.user.findMany({ where: { role: 'CUSTOMER' }, orderBy: { createdAt: 'desc' }, take, select: { id: true, name: true, email: true, phone: true, nationality: true, active: true, lastLoginAt: true, createdAt: true, _count: { select: { applications: true } } } }))
      .map((u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, nationality: u.nationality, status: u.active ? 'active' : 'inactive', files: u._count.applications, last: iso(u.lastLoginAt), at: iso(u.createdAt) }));
  } else if (b.kind === 'payments') {
    total = await prisma.payment.count();
    rows = (await prisma.payment.findMany({ orderBy: { createdAt: 'desc' }, take, select: { id: true, label: true, amount: true, status: true, method: true, receiptNo: true, paidAt: true, createdAt: true, application: { select: { refNo: true, fullName: true } } } }))
      .map((p) => ({ id: p.id, ref: p.application?.refNo, name: p.application?.fullName, service: p.label, amount: p.amount, status: p.status, method: p.method, receipt: p.receiptNo, paid: iso(p.paidAt), at: iso(p.createdAt) }));
  } else {
    return new Response(JSON.stringify({ ok: false }), { status: 400 });
  }
  return new Response(JSON.stringify({ ok: true, sealed: await sealForConsole({ kind: b.kind, total, rows }) }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
