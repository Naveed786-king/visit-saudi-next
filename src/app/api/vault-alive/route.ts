// Tells an open admin page whether its login is still valid (it ends when the password is changed).
import { requireStaff } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await requireStaff();
  return new Response(JSON.stringify({ ok: !!s }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
