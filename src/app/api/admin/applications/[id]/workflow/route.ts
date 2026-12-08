import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ok, fail } from '@/lib/api';
import { requireStaff } from '@/lib/auth';
import { currentStageId, decisionOf, ensureToken, setStage, stepsFor } from '@/lib/portal/files';
import { notifyClient } from '@/lib/portal/notify';
import { newRef } from '@/lib/vs/apps';
import {
  APPLICANT_OUTCOME,
  extrasOf,
  itemsOf,
  logEvent,
  NOTICE,
  noticeOf,
  REFUND,
  STATUS_CHANGE,
  STOP,
  type Extras,
  type Notice,
  type NoticeKey,
  type StopType,
} from '@/lib/portal/workflow';

export const dynamic = 'force-dynamic';

const str = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : 0;
};
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');

/** Workflow of one file for the team: notice, requests, applicants, refunds, services and the full history */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireStaff())) return fail('Unauthorized', 401);
  const { id } = await params;
  const a = await prisma.application.findUnique({ where: { id }, select: { id: true, notice: true, extras: true, immigrationRef: true, submittedAt: true, linkedFromId: true, refNo: true, service: true, stageId: true, status: true } });
  if (!a) return fail('Not found', 404);
  const [actions, applicants, refunds, events, linkedFrom, linkedTo, docs, pays] = await Promise.all([
    prisma.actionRequest.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' } }),
    prisma.applicant.findMany({ where: { applicationId: id }, orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }] }),
    prisma.refund.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'asc' } }),
    prisma.fileEvent.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' }, take: 200 }),
    a.linkedFromId ? prisma.application.findUnique({ where: { id: a.linkedFromId }, select: { id: true, refNo: true } }) : null,
    prisma.application.findMany({ where: { linkedFromId: id }, select: { id: true, refNo: true } }),
    prisma.document.findMany({ where: { applicationId: id }, select: { id: true, name: true, uploadedBy: true, shared: true }, orderBy: { createdAt: 'desc' } }),
    prisma.payment.findMany({ where: { applicationId: id }, select: { id: true, label: true, amount: true, status: true } }),
  ]);
  const steps = await stepsFor(a.service);
  return ok({
    notice: noticeOf(a),
    extras: extrasOf(a),
    immigrationRef: a.immigrationRef,
    submittedAt: a.submittedAt,
    stage: currentStageId(a, steps),
    steps: steps.map((x) => ({ id: x.id, name: x.name })),
    actions: actions.map((x) => ({ ...x, items: itemsOf(x.items) })),
    applicants: applicants.map((p) => ({ ...p, decision: p.decision ? JSON.parse(p.decision) : {} })),
    refunds,
    events,
    linkedFrom,
    linkedTo,
    docs,
    pays,
    catalog: { notices: Object.values(NOTICE), refund: REFUND, statusChange: STATUS_CHANGE, stop: STOP, outcome: APPLICANT_OUTCOME },
  });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireStaff();
  if (!s) return fail('Unauthorized', 401);
  const { id } = await params;
  const a = await prisma.application.findUnique({ where: { id } });
  if (!a) return fail('Not found', 404);
  const b = await req.json().catch(() => ({}));
  const actor = s.email;
  const steps = await stepsFor(a.service);
  const cur = steps.find((x) => x.id === currentStageId(a, steps));
  const ex = extrasOf(a);
  const saveExtras = (e: Extras) => prisma.application.update({ where: { id }, data: { extras: JSON.stringify(e) } });
  const notify = b.notify !== false;

  switch (b.action) {
    /* ----- exception notice shown beside the current step ----- */
    case 'notice': {
      const old = noticeOf(a);
      const key = str(b.key, 40) as NoticeKey | '';
      if (!key) {
        if (!old) return ok();
        await prisma.application.update({ where: { id }, data: { notice: null } });
        await logEvent(id, { kind: 'notice', fromStatus: NOTICE[old.key].label, toStatus: cur?.name || 'Resumed', reason: str(b.reason, 1000) || null, customerText: str(b.customerText, 1000) || `Processing resumed${cur ? ` at “${cur.name}”` : ''}.`, actor });
        return ok();
      }
      const def = NOTICE[key];
      if (!def) return fail('Unknown notice');
      const n: Notice = { key, reason: str(b.reason, 2000) || undefined, who: str(b.who, 200) || undefined, nextUpdate: day(b.nextUpdate) || undefined, followUp: day(b.followUp) || undefined, alternative: str(b.alternative, 1000) || undefined, pausedAt: cur?.id, at: new Date().toISOString() };
      const same = old && old.key === n.key && old.reason === n.reason && old.nextUpdate === n.nextUpdate && old.followUp === n.followUp;
      if (same) return ok();
      if (key === 'rejected' && !n.reason) return fail('Add the reason from the authority (or “No reason given”)');
      const data: Prisma.ApplicationUpdateInput = { notice: JSON.stringify(n) };
      if (def.closes) data.extras = JSON.stringify({ ...ex, closed: { at: n.at, reason: def.label + (n.reason ? `: ${n.reason}` : '') } });
      if (key === 'rejected') {
        const d = decisionOf(a);
        const history = [...(d.history || []), ...(d.result ? [{ result: d.result, at: d.at || '', reason: d.reason }] : [])].slice(-20);
        data.decision = JSON.stringify({ result: 'rejected', reason: n.reason, at: n.at, nextAction: n.alternative, by: s.name || s.email, history });
        data.status = 'rejected';
      }
      await prisma.application.update({ where: { id }, data });
      await logEvent(id, { kind: 'notice', fromStatus: old ? NOTICE[old.key].label : cur?.name, toStatus: def.label, reason: n.reason, customerText: [def.text, n.reason ? `Reason: ${n.reason}` : '', n.alternative ? `Alternative: ${n.alternative}` : ''].filter(Boolean).join(' '), actor });
      if (notify) void notifyClient(a, key === 'rejected' ? 'decision' : 'status', { status: def.label, next: [n.reason, n.nextUpdate ? `Next update: ${n.nextUpdate}` : ''].filter(Boolean).join('\n'), reason: n.reason ? `Reason: ${n.reason}` : '' });
      return ok();
    }

    /* ----- request to the client: documents, a replacement or a confirmation ----- */
    case 'request': {
      const type = ['documents', 'replacement', 'confirmation'].includes(b.type) ? (b.type as string) : '';
      if (!type) return fail('Choose the type of request');
      const items = (Array.isArray(b.items) ? b.items : []).map((i: any) => ({ name: str(i?.name, 200), reason: str(i?.reason, 400) || undefined })).filter((i: any) => i.name).slice(0, 20);
      const question = str(b.question, 2000);
      if (type !== 'confirmation' && !items.length) return fail('Add at least one item');
      if (type === 'confirmation' && !question) return fail('Write the question for the client');
      const requester = b.requester === 'immigration' ? 'immigration' : 'team';
      const title = str(b.title, 160) || (type === 'documents' ? 'Additional Documents Required' : type === 'replacement' ? 'Document Replacement Required' : 'Applicant Confirmation Required');
      // the same open request saved twice (double click, retry) is kept once
      const dup = await prisma.actionRequest.findFirst({ where: { applicationId: id, state: 'open', type, title, createdAt: { gt: new Date(Date.now() - 10 * 60_000) } } });
      if (dup) return ok({ id: dup.id });
      const r = await prisma.actionRequest.create({
        data: { applicationId: id, applicantId: str(b.applicantId, 40) || null, type, title, items: JSON.stringify(items), requester, deadline: day(b.deadline) || null, question: question || null, resumeStage: cur?.id || null },
      });
      const nk: NoticeKey = type === 'documents' ? 'docs-additional' : type === 'replacement' ? 'doc-replacement' : 'confirm';
      const old = noticeOf(a);
      await prisma.application.update({ where: { id }, data: { notice: JSON.stringify({ key: nk, reason: requester === 'immigration' ? 'Requested by the authority' : undefined, who: 'You (the applicant)', pausedAt: cur?.id, at: new Date().toISOString() } satisfies Notice) } });
      await logEvent(id, { kind: 'action', fromStatus: old ? NOTICE[old.key].label : cur?.name, toStatus: title, reason: [items.map((i: any) => i.name + (i.reason ? ` (${i.reason})` : '')).join('; '), question].filter(Boolean).join(' '), customerText: `${title}${requester === 'immigration' ? ' (requested by the authority)' : ''}.`, actor, applicantId: r.applicantId });
      if (notify)
        void notifyClient(a, 'action', {
          title,
          items: type === 'confirmation' ? `Question: ${question}` : items.map((i: any) => `• ${i.name}${i.reason ? ` – ${i.reason}` : ''}`).join('\n'),
          deadline: r.deadline ? `Deadline: ${r.deadline}` : '',
        });
      return ok({ id: r.id });
    }
    case 'resolveRequest': {
      const r = await prisma.actionRequest.findFirst({ where: { id: str(b.requestId, 40), applicationId: id } });
      if (!r) return fail('Request not found');
      const state = b.state === 'cancelled' ? 'cancelled' : b.state === 'open' ? 'open' : 'resolved';
      if (r.state === state) return ok();
      await prisma.actionRequest.update({ where: { id: r.id }, data: { state, resolvedAt: state === 'open' ? null : new Date() } });
      const stillOpen = await prisma.actionRequest.count({ where: { applicationId: id, state: { in: ['open', 'received'] } } });
      let customerText = state === 'resolved' ? `${r.title}: received and accepted.` : state === 'cancelled' ? `${r.title}: no longer needed.` : `${r.title}: reopened.`;
      if (state !== 'open' && !stillOpen) {
        if (r.requester === 'immigration' && state === 'resolved') {
          // the answer goes back to the authority: "Authority Response Being Prepared" until the team submits it
          await prisma.application.update({ where: { id }, data: { notice: JSON.stringify({ key: 'response-prep', at: new Date().toISOString(), pausedAt: r.resumeStage || cur?.id } satisfies Notice) } });
          customerText += ' We are preparing the response to the authority.';
        } else {
          await prisma.application.update({ where: { id }, data: { notice: null } });
          // documents asked before submission go back to the document review; a confirmation resumes the paused step
          const back = r.type === 'confirmation' ? r.resumeStage : steps.some((x) => x.id === 'doc-check') && steps.findIndex((x) => x.id === r.resumeStage) <= steps.findIndex((x) => x.id === 'doc-check') ? 'doc-check' : r.resumeStage;
          if (back && back !== cur?.id && steps.some((x) => x.id === back)) await setStage(id, back);
        }
      }
      await logEvent(id, { kind: 'action', fromStatus: r.state, toStatus: state, reason: str(b.reason, 1000) || null, customerText, actor, applicantId: r.applicantId });
      return ok();
    }
    case 'responseSubmitted': {
      const n = noticeOf(a);
      await prisma.application.update({ where: { id }, data: { notice: null } });
      const review = steps.some((x) => x.id === 'with-authority') ? 'with-authority' : 'processing';
      if (steps.some((x) => x.id === review) && cur?.id !== review) await setStage(id, review);
      await logEvent(id, { kind: 'submission', fromStatus: n ? NOTICE[n.key].label : cur?.name, toStatus: 'Additional Information Submitted', reason: str(b.reason, 1000) || null, customerText: 'Additional information was submitted to the authority. Your application is back under the authority review.', actor });
      return ok();
    }

    /* ----- lodging with the authority: never twice ----- */
    case 'submission': {
      const st = str(b.state, 20);
      if (ex.stop?.status === 'requested' && ex.stop.type === 'cancel') return fail('The client asked to cancel: submission is paused until the request is closed.');
      if (st === 'attempt' || st === 'delayed') {
        if (a.submittedAt) return fail(`Already lodged on ${a.submittedAt.toISOString().slice(0, 10)}${a.immigrationRef ? ` (ref ${a.immigrationRef})` : ''}. Check the existing submission instead of lodging again.`);
        if (st === 'delayed') {
          await prisma.application.update({ where: { id }, data: { notice: JSON.stringify({ key: 'submission-delayed', reason: str(b.reason, 1000) || undefined, at: new Date().toISOString(), pausedAt: cur?.id } satisfies Notice) } });
          await logEvent(id, { kind: 'submission', fromStatus: cur?.name, toStatus: 'Submission Delayed', reason: str(b.reason, 1000) || null, customerText: NOTICE['submission-delayed'].text, actor });
        } else await logEvent(id, { kind: 'submission', toStatus: 'Lodging attempt', reason: str(b.reason, 1000) || null, actor, internal: true });
        return ok();
      }
      if (st !== 'confirmed') return fail('Unknown submission state');
      const ref = str(b.immigrationRef, 80);
      if (a.submittedAt) {
        // confirmed before: only a reference that arrived later is added (no new step, no new message)
        if (ref && ref !== a.immigrationRef) {
          await prisma.application.update({ where: { id }, data: { immigrationRef: ref } });
          await logEvent(id, { kind: 'submission', toStatus: 'Authority reference added', reason: ref, actor, internal: true });
        }
        return ok({ already: true });
      }
      const when = day(b.date) ? new Date(day(b.date) + 'T12:00:00Z') : new Date();
      const r = await prisma.application.updateMany({ where: { id, submittedAt: null }, data: { submittedAt: when, immigrationRef: ref || null, notice: null } });
      if (!r.count) return ok({ already: true });
      if (steps.some((x) => x.id === 'submitted')) await setStage(id, 'submitted');
      await logEvent(id, { kind: 'submission', fromStatus: cur?.name, toStatus: 'Submitted to the Authority', reason: ref ? `Authority reference ${ref}` : null, customerText: `Your application was submitted to the authority on ${when.toISOString().slice(0, 10)}.`, actor });
      if (notify) void notifyClient(a, 'submitted', { date: when.toISOString().slice(0, 10), immigrationRef: b.shareRef === false ? '' : ref });
      if (b.shareRef === false && ref) await saveExtras({ ...ex, hideRef: true });
      return ok();
    }

    /* ----- applicants of the order ----- */
    case 'applicant': {
      const pid = str(b.applicantId, 40);
      const old = pid ? await prisma.applicant.findFirst({ where: { id: pid, applicationId: id } }) : null;
      if (pid && !old) return fail('Applicant not found');
      if (b.remove) {
        if (!old) return fail('Applicant not found');
        await prisma.applicant.delete({ where: { id: old.id } });
        await logEvent(id, { kind: 'visa', toStatus: `Applicant removed: ${old.name}`, actor, internal: true });
        return ok();
      }
      const name = str(b.name, 120) || old?.name || '';
      if (!name) return fail('Enter the applicant’s name');
      const status = b.status !== undefined ? str(b.status, 40) || null : old?.status ?? null;
      if (status && !steps.some((x) => x.id === status) && !APPLICANT_OUTCOME[status]) return fail('Unknown status');
      const dec = b.decision && typeof b.decision === 'object' ? { result: str(b.decision.result, 20) || undefined, reason: str(b.decision.reason, 1000) || undefined, refNo: str(b.decision.refNo, 80) || undefined, validTo: day(b.decision.validTo) || undefined } : null;
      let ev = b.eVisaDocId !== undefined ? str(b.eVisaDocId, 40) || null : old?.eVisaDocId ?? null;
      if (ev) {
        const doc = await prisma.document.findFirst({ where: { id: ev, applicationId: id } });
        if (!doc) return fail('Choose a document of this file as the e-visa');
        if (!/pdf/i.test(doc.mime || '') && !/\.pdf$/i.test(doc.name)) return fail('The e-visa must be the verified PDF');
        if (!doc.shared) await prisma.document.update({ where: { id: ev }, data: { shared: true } });
      }
      const data = { name, relation: str(b.relation, 60) || old?.relation || null, passportNo: (str(b.passportNo, 30) || old?.passportNo || '').toUpperCase() || null, status: ev && (!status || !['completed'].includes(status)) && !old?.eVisaDocId ? 'issued' : status, decision: dec ? JSON.stringify(dec) : old?.decision ?? null, eVisaDocId: ev };
      const p = old ? await prisma.applicant.update({ where: { id: old.id }, data }) : await prisma.applicant.create({ data: { ...data, applicationId: id, sort: await prisma.applicant.count({ where: { applicationId: id } }) } });
      const label = (k?: string | null) => (k ? APPLICANT_OUTCOME[k] || steps.find((x) => x.id === k)?.name || k : null);
      if (!old) await logEvent(id, { kind: 'visa', applicantId: p.id, toStatus: `Applicant added: ${p.name}`, actor, internal: true });
      if (old && old.status !== p.status) await logEvent(id, { kind: 'visa', applicantId: p.id, fromStatus: label(old.status), toStatus: label(p.status), reason: dec?.reason || null, customerText: `${p.name}: ${label(p.status)}.`, actor });
      if (ev && ev !== old?.eVisaDocId) {
        await logEvent(id, { kind: 'visa', applicantId: p.id, toStatus: 'E-Visa Ready for Download', customerText: `${p.name}: e-visa verified and ready to download.`, actor });
        if (notify) void notifyClient(a, 'evisa', { applicant: p.name });
      }
      return ok({ id: p.id });
    }

    /* ----- refunds (kept apart from payments) ----- */
    case 'refund': {
      const rid = str(b.refundId, 40);
      const old = rid ? await prisma.refund.findFirst({ where: { id: rid, applicationId: id } }) : null;
      if (rid && !old) return fail('Refund not found');
      const status = str(b.status, 20) || old?.status || 'review';
      if (!REFUND[status]) return fail('Unknown refund status');
      const paid = (await prisma.payment.findMany({ where: { applicationId: id, status: 'paid' }, select: { amount: true } })).reduce((x, p) => x + p.amount, 0);
      if (!paid && status !== 'not_applicable') return fail('This order has no payment received, so there is nothing to refund.');
      const amount = b.amount !== undefined ? num(b.amount) : old?.amount || 0;
      const original = b.original !== undefined ? num(b.original) : old?.original || paid;
      if (amount > original + 0.001) return fail('The refund cannot be more than the amount paid');
      if (status === 'issued' && amount + 0.001 < original) return fail('Use “Partial Refund Issued” for less than the full amount');
      if (['issued', 'partial'].includes(status) && !amount) return fail('Enter the refunded amount');
      if (status === 'not_applicable' && !str(b.reason, 1000) && !old?.reason) return fail('Give the reason under the accepted terms');
      const data = {
        status,
        amount,
        original,
        paymentId: str(b.paymentId, 40) || old?.paymentId || null,
        deductions: b.deductions !== undefined ? str(b.deductions, 1000) || null : old?.deductions ?? null,
        method: b.method !== undefined ? str(b.method, 80) || null : old?.method ?? null,
        reference: b.reference !== undefined ? str(b.reference, 120) || null : old?.reference ?? null,
        eta: b.eta !== undefined ? day(b.eta) || null : old?.eta ?? null,
        reason: b.reason !== undefined ? str(b.reason, 1000) || null : old?.reason ?? null,
        issuedAt: ['issued', 'partial'].includes(status) ? old?.issuedAt || new Date() : null,
      };
      const r = old ? await prisma.refund.update({ where: { id: old.id }, data }) : await prisma.refund.create({ data: { ...data, applicationId: id } });
      if (old?.status !== status) {
        await logEvent(id, { kind: 'refund', fromStatus: old ? REFUND[old.status] : null, toStatus: REFUND[status], reason: data.reason, customerText: `${REFUND[status]}${['approved', 'issued', 'partial'].includes(status) ? `: AED ${amount.toFixed(2)}` : ''}.`, actor });
        if (notify) void notifyClient(a, 'refund', { status: REFUND[status], amount: ['approved', 'issued', 'partial'].includes(status) ? `Amount: AED ${amount.toFixed(2)}` : '' });
      }
      return ok({ id: r.id });
    }

    /* ----- in-country status change (optional service after issuance) ----- */
    case 'statusChange': {
      const st = str(b.status, 20);
      if (!st) {
        if (!ex.statusChange) return ok();
        await saveExtras({ ...ex, statusChange: undefined });
        await logEvent(id, { kind: 'service', fromStatus: STATUS_CHANGE[ex.statusChange.status], toStatus: 'Status change removed from the order', actor, internal: true });
        return ok();
      }
      if (!STATUS_CHANGE[st]) return fail('Unknown status');
      if (ex.statusChange?.status === st) return ok();
      await saveExtras({ ...ex, statusChange: { status: st, at: new Date().toISOString(), reason: str(b.reason, 1000) || undefined } });
      await logEvent(id, { kind: 'service', fromStatus: ex.statusChange ? STATUS_CHANGE[ex.statusChange.status] : null, toStatus: STATUS_CHANGE[st], reason: str(b.reason, 1000) || null, customerText: `${STATUS_CHANGE[st]}.${['failed', 'unable'].includes(st) ? ' Your issued e-visa is not affected.' : ''}`, actor });
      if (notify) void notifyClient(a, 'status', { status: STATUS_CHANGE[st], next: str(b.reason, 1000) });
      return ok();
    }

    /* ----- cancellation before submission, withdrawal after it, cancellation of an issued visa ----- */
    case 'stop': {
      const type = str(b.type, 20) as StopType;
      const st0 = str(b.status, 20);
      if (!STOP[type]) return fail('Choose the type of request');
      if (!['requested', 'done', 'declined'].includes(st0)) return fail('Choose the status');
      const st = st0 as 'requested' | 'done' | 'declined';
      if (type === 'cancel' && a.submittedAt && st !== 'declined') return fail('This file was already lodged with the authority: use a withdrawal instead.');
      if (type === 'withdraw' && !a.submittedAt && st !== 'declined') return fail('Nothing was lodged yet: use a cancellation before submission.');
      if (ex.stop && ex.stop.type === type && ex.stop.status === st) return ok();
      const reason = str(b.reason, 1000);
      const next: Extras = { ...ex, stop: { type, status: st, reason: reason || ex.stop?.reason, at: new Date().toISOString(), by: ex.stop?.by || 'team' } };
      const label = STOP[type][st];
      const data: Prisma.ApplicationUpdateInput = {};
      if (st === 'done' && type !== 'visa-cancel') {
        next.closed = { at: new Date().toISOString(), reason: label };
        data.status = 'cancelled';
      }
      data.extras = JSON.stringify(next);
      await prisma.application.update({ where: { id }, data });
      await logEvent(id, { kind: 'cancel', fromStatus: ex.stop ? STOP[ex.stop.type][ex.stop.status] : cur?.name, toStatus: label, reason: reason || null, customerText: `${label}.${st === 'declined' ? ' Your application keeps its current the authority status.' : ''}`, actor });
      // a cancellation or withdrawal opens a refund review when money was received (finance confirms the amount)
      if (st === 'done' && !(await prisma.refund.count({ where: { applicationId: id } }))) {
        const paid = (await prisma.payment.findMany({ where: { applicationId: id, status: 'paid' }, select: { amount: true } })).reduce((x, p) => x + p.amount, 0);
        if (paid > 0) {
          await prisma.refund.create({ data: { applicationId: id, status: 'review', original: paid } });
          await logEvent(id, { kind: 'refund', toStatus: REFUND.review, customerText: `${REFUND.review}.`, actor: 'system' });
        }
      }
      if (notify) void notifyClient(a, 'cancel', { status: label, reason: reason ? `Reason: ${reason}` : '' });
      return ok();
    }

    /* ----- notes: internal (team only) or an update the client reads ----- */
    case 'note': {
      const text = str(b.text, 2000);
      if (!text) return fail('Write the note');
      await logEvent(id, { kind: 'note', toStatus: b.customer ? 'Update' : 'Internal note', reason: b.customer ? null : text, customerText: b.customer ? text : null, internal: !b.customer, actor });
      return ok();
    }

    /* ----- reopen a closed file, or continue with a new linked file ----- */
    case 'reopen': {
      if (!ex.closed && !noticeOf(a)) return ok();
      const n = noticeOf(a);
      await prisma.application.update({ where: { id }, data: { notice: null, extras: JSON.stringify({ ...ex, closed: undefined }), status: a.status === 'cancelled' || a.status === 'rejected' ? 'processing' : a.status } });
      await logEvent(id, { kind: 'notice', fromStatus: ex.closed?.reason || (n ? NOTICE[n.key].label : null), toStatus: `Reopened${cur ? ` at “${cur.name}”` : ''}`, reason: str(b.reason, 1000) || null, customerText: 'Your file was reopened and continues from where it stopped.', actor });
      return ok();
    }
    case 'freshFile': {
      const exists = await prisma.application.findFirst({ where: { linkedFromId: id, createdAt: { gt: new Date(Date.now() - 10 * 60_000) } } });
      if (exists) return ok({ id: exists.id, refNo: exists.refNo });
      const n = await prisma.application.create({
        data: {
          refNo: await newRef(),
          userId: a.userId,
          service: a.service,
          fullName: a.fullName,
          email: a.email,
          phone: a.phone,
          nationality: a.nationality,
          passportNo: a.passportNo,
          dateOfBirth: a.dateOfBirth,
          familyMembers: a.familyMembers,
          language: a.language,
          meta: a.meta,
          linkedFromId: id,
          status: 'submitted',
          progress: 10,
        },
      });
      await ensureToken(n);
      if (steps[0]) await setStage(n.id, steps[0].id);
      const applicants = await prisma.applicant.findMany({ where: { applicationId: id } });
      for (const p of applicants) await prisma.applicant.create({ data: { applicationId: n.id, name: p.name, relation: p.relation, passportNo: p.passportNo, sort: p.sort, status: steps[0]?.id || null } });
      await logEvent(n.id, { kind: 'visa', toStatus: 'Application Received', reason: `Fresh submission after ${a.refNo}`, customerText: `New application linked to your earlier file ${a.refNo}.`, actor });
      await logEvent(id, { kind: 'visa', toStatus: `Fresh submission ${n.refNo}`, customerText: `A new application ${n.refNo} continues this file.`, actor });
      return ok({ id: n.id, refNo: n.refNo });
    }
  }
  return fail('Unknown action');
}
