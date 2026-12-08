// Visa application workflow beyond the main steps: exception notices, action requests, applicants of a family order,
// refunds, the in-country status change, cancellation / withdrawal, and the dated history of every change.
import type { Application } from '@prisma/client';
import { prisma } from '@/lib/db';

/* ---------------- exception notices (shown next to the current step) ---------------- */
export type NoticeKey =
  | 'docs-additional'
  | 'doc-replacement'
  | 'confirm'
  | 'on-hold'
  | 'unable'
  | 'submission-delayed'
  | 'response-prep'
  | 'review-longer'
  | 'evisa-verify'
  | 'rejected'
  | 'closed-no-response';

export type NoticeDef = { key: NoticeKey; label: string; text: string; tone: 'info' | 'action' | 'hold' | 'bad'; closes?: boolean };

export const NOTICES: NoticeDef[] = [
  { key: 'docs-additional', label: 'Additional Documents Required', tone: 'action', text: 'Further documents are needed to continue. Please upload each requested item below.' },
  { key: 'doc-replacement', label: 'Document Replacement Required', tone: 'action', text: 'One of your documents needs to be replaced. Your accepted documents are kept; only the item below is needed.' },
  { key: 'confirm', label: 'Applicant Confirmation Required', tone: 'action', text: 'Please confirm the detail below so we can continue your application.' },
  { key: 'on-hold', label: 'On Hold', tone: 'hold', text: 'Processing is paused for the reason below. It resumes from the same step.' },
  { key: 'unable', label: 'Unable to Proceed', tone: 'bad', closes: true, text: 'This application cannot proceed. The reason and any available alternative are shown below.' },
  { key: 'submission-delayed', label: 'Submission Delayed', tone: 'hold', text: 'Lodging with the authority is delayed by a portal or partner issue. We check for an existing submission before retrying, so nothing is lodged twice.' },
  { key: 'response-prep', label: 'Authority Response Being Prepared', tone: 'info', text: 'Thank you for the information. We are preparing the response to the authority.' },
  { key: 'review-longer', label: 'Authority Review Taking Longer', tone: 'hold', text: 'The authority is taking longer than expected. We follow up and update you.' },
  { key: 'evisa-verify', label: 'E-Visa Verification in Progress', tone: 'info', text: 'We are verifying your e-visa before it is published for download.' },
  { key: 'rejected', label: 'Visa Application Rejected', tone: 'bad', closes: true, text: 'The authority has rejected this application. The reason, if given, and any reapplication option are shown below. The refund status is shown separately.' },
  { key: 'closed-no-response', label: 'Closed – No Response', tone: 'bad', closes: true, text: 'This file was closed after our follow-ups were not answered. Contact us to reopen it if you wish to continue.' },
];
export const NOTICE = Object.fromEntries(NOTICES.map((n) => [n.key, n])) as Record<NoticeKey, NoticeDef>;

export type Notice = { key: NoticeKey; reason?: string; who?: string; nextUpdate?: string; followUp?: string; alternative?: string; pausedAt?: string; at: string };

/* ---------------- optional services of the order ---------------- */
export const STATUS_CHANGE: Record<string, string> = {
  preparing: 'Status Change Being Prepared',
  submitted: 'Status Change Submitted',
  confirmed: 'Status Change Confirmed',
  failed: 'Status Change Unsuccessful',
  unable: 'Status Change Cannot Proceed',
};
export type StopType = 'cancel' | 'withdraw' | 'visa-cancel';
export const STOP: Record<StopType, { requested: string; done: string; declined: string }> = {
  cancel: { requested: 'Cancellation Requested', done: 'Cancelled Before Submission', declined: 'Cancellation Not Possible' },
  withdraw: { requested: 'Withdrawal Requested', done: 'Application Withdrawn', declined: 'Withdrawal Not Possible' },
  'visa-cancel': { requested: 'Issued Visa Cancellation Requested', done: 'Issued Visa Cancelled', declined: 'Visa Cancellation Not Possible' },
};
export type Extras = {
  statusChange?: { status: keyof typeof STATUS_CHANGE; at: string; reason?: string };
  stop?: { type: StopType; status: 'requested' | 'done' | 'declined'; reason?: string; at: string; by?: 'client' | 'team' };
  closed?: { at: string; reason: string };
  /** the authority reference is kept for the team only */
  hideRef?: boolean;
};

/* ---------------- payments and refunds ---------------- */
export const REFUND: Record<string, string> = {
  review: 'Refund Under Review',
  approved: 'Refund Approved',
  processing: 'Refund Processing',
  issued: 'Refund Issued',
  partial: 'Partial Refund Issued',
  not_applicable: 'Refund Not Applicable',
  failed: 'Refund Failed',
};
export const REFUND_TEXT: Record<string, string> = {
  review: 'Refund eligibility is being assessed under the terms accepted for this order.',
  approved: 'The refund has been approved.',
  processing: 'The refund has been sent for processing.',
  issued: 'The refund has been issued.',
  partial: 'A partial refund has been issued.',
  not_applicable: 'No refund applies under the terms accepted for this order.',
  failed: 'The refund attempt failed. Our finance team is following up.',
};

type PayLike = { status: string; amount: number; slipPath?: string | null; slip?: boolean; paidAt?: Date | string | null };
/** Order payment status for the client: Pending, Under Verification, Failed, Partially Paid or Confirmed */
export function paymentStatus(pays: PayLike[]): { key: string; label: string; paid: number; due: number } | null {
  if (!pays.length) return null;
  const paid = pays.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount, 0);
  const open = pays.filter((p) => p.status === 'due' || p.status === 'failed');
  const due = open.reduce((s, p) => s + p.amount, 0);
  const slip = open.some((p) => p.slipPath || p.slip);
  const key = !due ? 'confirmed' : slip ? 'verifying' : open.some((p) => p.status === 'failed') ? 'failed' : paid > 0 ? 'partial' : 'pending';
  const label = { confirmed: 'Payment Confirmed', verifying: 'Payment Under Verification', failed: 'Payment Failed', partial: 'Partially Paid', pending: 'Payment Pending' }[key]!;
  return { key, label, paid, due };
}

/* ---------------- applicants ---------------- */
export const APPLICANT_OUTCOME: Record<string, string> = {
  approved: 'Visa Approved',
  issued: 'E-Visa Ready for Download',
  completed: 'Application Completed',
  rejected: 'Visa Application Rejected',
  withdrawn: 'Application Withdrawn',
  cancelled: 'Cancelled',
  'evisa-verify': 'E-Visa Verification in Progress',
};

/* ---------------- reading and writing ---------------- */
const parse = <T,>(v: string | null | undefined, d: T): T => {
  if (!v) return d;
  try {
    return { ...d, ...JSON.parse(v) };
  } catch {
    return d;
  }
};
export const noticeOf = (a: Pick<Application, 'notice'>): Notice | null => {
  const n = parse<Partial<Notice>>(a.notice, {});
  return n.key && NOTICE[n.key as NoticeKey] ? (n as Notice) : null;
};
export const extrasOf = (a: Pick<Application, 'extras'>): Extras => parse<Extras>(a.extras, {});
export const itemsOf = (v: string | null | undefined): { name: string; reason?: string }[] => {
  try {
    const x = JSON.parse(v || '[]');
    return Array.isArray(x) ? x.filter((i) => i && i.name) : [];
  } catch {
    return [];
  }
};

/** One dated history / audit row. `customerText` is what the client reads; without it the row is internal. */
export async function logEvent(
  applicationId: string,
  e: { kind: string; fromStatus?: string | null; toStatus?: string | null; reason?: string | null; customerText?: string | null; actor?: string | null; applicantId?: string | null; internal?: boolean }
) {
  try {
    await prisma.fileEvent.create({
      data: {
        applicationId,
        kind: e.kind,
        fromStatus: e.fromStatus?.slice(0, 120) || null,
        toStatus: e.toStatus?.slice(0, 120) || null,
        reason: e.reason?.slice(0, 2000) || null,
        customerText: e.internal ? null : e.customerText?.slice(0, 2000) || null,
        internal: !!e.internal || !e.customerText,
        actor: e.actor?.slice(0, 120) || null,
        applicantId: e.applicantId || null,
      },
    });
  } catch (err) {
    console.error('[workflow] history row failed:', (err as Error).message);
  }
}

/** Everything the client dashboard shows for the workflow of one file (only customer-visible data) */
export async function workflowView(a: Pick<Application, 'id' | 'notice' | 'extras' | 'immigrationRef' | 'submittedAt' | 'linkedFromId'>) {
  const [actions, applicants, refunds, events, linked] = await Promise.all([
    prisma.actionRequest.findMany({ where: { applicationId: a.id, state: { not: 'cancelled' } }, orderBy: { createdAt: 'desc' } }),
    prisma.applicant.findMany({ where: { applicationId: a.id }, orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }] }),
    prisma.refund.findMany({ where: { applicationId: a.id }, orderBy: { createdAt: 'asc' } }),
    prisma.fileEvent.findMany({ where: { applicationId: a.id, internal: false }, orderBy: { createdAt: 'desc' }, take: 60 }),
    a.linkedFromId ? prisma.application.findUnique({ where: { id: a.linkedFromId }, select: { refNo: true } }) : null,
  ]);
  const n = noticeOf(a);
  return {
    notice: n ? { ...n, ...NOTICE[n.key] } : null,
    extras: extrasOf(a),
    immigrationRef: extrasOf(a).hideRef ? null : a.immigrationRef,
    submittedAt: a.submittedAt?.toISOString() || null,
    linkedFrom: linked?.refNo || null,
    actions: actions.map((x) => ({ id: x.id, type: x.type, title: x.title, items: itemsOf(x.items), requester: x.requester, deadline: x.deadline, question: x.question, reply: x.reply, state: x.state, applicantId: x.applicantId, at: x.createdAt.toISOString(), resolvedAt: x.resolvedAt?.toISOString() || null })),
    applicants: applicants.map((p) => ({ id: p.id, name: p.name, relation: p.relation, status: p.status, decision: parse<{ result?: string; reason?: string; refNo?: string; validTo?: string }>(p.decision, {}), eVisaDocId: p.eVisaDocId })),
    refunds: refunds.map((r) => ({ id: r.id, status: r.status, label: REFUND[r.status] || r.status, text: REFUND_TEXT[r.status] || '', original: r.original, amount: r.amount, deductions: r.deductions, method: r.method, reference: r.reference, eta: r.eta, reason: r.reason, issuedAt: r.issuedAt?.toISOString() || null, at: r.updatedAt.toISOString() })),
    history: events.map((h) => ({ id: h.id, kind: h.kind, to: h.toStatus, text: h.customerText, at: h.createdAt.toISOString(), applicantId: h.applicantId })),
  };
}
export type WorkflowView = Awaited<ReturnType<typeof workflowView>>;
