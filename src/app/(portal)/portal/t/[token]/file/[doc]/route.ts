import path from 'path';
import { prisma } from '@/lib/db';
import { readStored, MIME } from '@/lib/upload';
import { getSession, isStaff } from '@/lib/auth';
export const dynamic = 'force-dynamic';
/** A document of the file (the secret link of the file opens it, like the rest of the file page). */
export async function GET(_: Request, { params }: { params: Promise<{ token: string; doc: string }> }) {
  const { token, doc: id } = await params;
  if (!/^[a-f0-9]{32}$/.test(token)) return new Response('Not found', { status: 404 });
  const doc = await prisma.document.findFirst({ where: { id, application: { token } } });
  if (!doc || (doc.uploadedBy !== 'customer' && doc.shared === false)) return new Response('Not found', { status: 404 });
  // an e-visa is personal: only the signed-in client of this file (or the team) opens it, not the shared link alone
  if (await prisma.applicant.findFirst({ where: { eVisaDocId: doc.id }, select: { id: true } })) {
    const s = await getSession();
    const app = await prisma.application.findUnique({ where: { id: doc.applicationId }, select: { userId: true, email: true } });
    const own = !!s && !!app && (isStaff(s.role) || s.sub === app.userId || (!!app.email && s.email?.toLowerCase() === app.email.toLowerCase()));
    if (!own) return Response.redirect(new URL(`/portal/login/?next=${encodeURIComponent(`/portal/t/${token}/`)}`, _.url), 303);
  }
  const data = await readStored(doc.path).catch(() => null);
  if (!data) return new Response('File missing', { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': doc.mime || MIME[path.extname(doc.path).toLowerCase()] || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${encodeURIComponent(doc.name)}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
