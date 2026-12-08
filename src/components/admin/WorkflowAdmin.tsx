'use client';
// Team tools for the visa workflow of one file: exception notice, requests to the client, the authority submission,
// applicants, refunds, status change, cancellation / withdrawal, notes, reopen / linked file, and the audit history.
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Btn, Card, api, toast } from './ui';
import { formatDateTime } from '@/lib/utils';

type W = any;
const inp = 'admin-input';
const Row = ({ children }: { children: React.ReactNode }) => <div className="grid gap-3 sm:grid-cols-2">{children}</div>;
const F = ({ label, children, full }: { label: string; children: React.ReactNode; full?: boolean }) => (
  <div className={full ? 'sm:col-span-2' : ''}>
    <label className="admin-label">{label}</label>
    {children}
  </div>
);
const Sub = ({ children }: { children: React.ReactNode }) => <h4 className="mb-2 mt-1 text-xs font-bold uppercase tracking-wide text-gray-500">{children}</h4>;
const Pill = ({ children, tone = 'plain' }: { children: React.ReactNode; tone?: 'plain' | 'ok' | 'due' | 'bad' }) => (
  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${tone === 'ok' ? 'bg-emerald-50 text-emerald-700' : tone === 'due' ? 'bg-amber-50 text-amber-700' : tone === 'bad' ? 'bg-red-50 text-red-700' : 'bg-[#f6f0e2] text-[#6b5a35]'}`}>{children}</span>
);

export default function WorkflowAdmin({ id, reload }: { id: string; reload: () => void }) {
  const [w, setW] = useState<W>(null);
  const [busy, setBusy] = useState('');
  const [notify, setNotify] = useState(true);
  const load = useCallback(async () => setW(await api(`/api/admin/applications/${id}/workflow`)), [id]);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  const act = async (body: any, done: string) => {
    setBusy(body.action);
    try {
      const r = await api<any>(`/api/admin/applications/${id}/workflow`, 'POST', { notify, ...body });
      toast(r?.already ? 'Already recorded – nothing changed' : done);
      await load();
      reload();
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    } finally {
      setBusy('');
    }
  };
  if (!w) return <Card title="Visa workflow"><p className="p-5 text-sm text-gray-400">Loading…</p></Card>;
  const C = w.catalog;
  const stepName = (k?: string | null) => (k ? C.outcome[k] || w.steps.find((s: any) => s.id === k)?.name || k : '—');

  return (
    <Card
      title="Visa workflow"
      actions={
        <label className="flex items-center gap-2 text-xs text-gray-600">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-4 w-4 accent-[#b8862f]" /> Message the client on changes
        </label>
      }
    >
      <div className="space-y-6 p-5">
        {(w.linkedFrom || w.linkedTo?.length > 0 || w.extras?.closed) && (
          <div className="rounded-xl bg-[#faf6ec] p-3 text-sm">
            {w.extras?.closed && <p><b>Closed</b> {formatDateTime(w.extras.closed.at)} – {w.extras.closed.reason}</p>}
            {w.linkedFrom && <p>Continues earlier file <Link className="font-bold underline" href={`/admin/applications/${w.linkedFrom.id}`}>{w.linkedFrom.refNo}</Link></p>}
            {w.linkedTo?.map((x: any) => <p key={x.id}>Continued in <Link className="font-bold underline" href={`/admin/applications/${x.id}`}>{x.refNo}</Link></p>)}
          </div>
        )}

        <NoticeBox w={w} busy={busy} act={act} />
        <Requests w={w} busy={busy} act={act} />
        <Submission w={w} busy={busy} act={act} />
        <ApplicantsBox w={w} busy={busy} act={act} stepName={stepName} />
        <Refunds w={w} busy={busy} act={act} />
        <Services w={w} busy={busy} act={act} />
        <Notes busy={busy} act={act} />

        <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-4">
          {(w.extras?.closed || w.notice) && <Btn size="sm" variant="outline" loading={busy === 'reopen'} onClick={() => act({ action: 'reopen' }, 'File reopened')}>Reopen this file</Btn>}
          <Btn size="sm" variant="outline" loading={busy === 'freshFile'} onClick={() => confirm('Create a new application linked to this one (fresh submission)? Both histories are kept.') && act({ action: 'freshFile' }, 'Linked file created')}>New linked application (fresh submission)</Btn>
        </div>

        <HistoryTable w={w} />
      </div>
    </Card>
  );
}

type P = { w: W; busy: string; act: (b: any, done: string) => Promise<boolean> };

function NoticeBox({ w, busy, act }: P) {
  const [f, setF] = useState<any>({ key: w.notice?.key || '', reason: w.notice?.reason || '', who: w.notice?.who || '', nextUpdate: w.notice?.nextUpdate || '', followUp: w.notice?.followUp || '', alternative: w.notice?.alternative || '' });
  const cur = w.catalog.notices.find((n: any) => n.key === w.notice?.key);
  return (
    <section>
      <Sub>Exception notice</Sub>
      <p className="mb-2 text-sm">Now: {cur ? <Pill tone={cur.tone === 'bad' ? 'bad' : 'due'}>{cur.label}</Pill> : <Pill tone="ok">None – normal processing</Pill>}{w.notice?.pausedAt && <span className="ml-2 text-xs text-gray-500">paused at {w.steps.find((s: any) => s.id === w.notice.pausedAt)?.name}</span>}</p>
      <Row>
        <F label="Notice">
          <select className={inp} value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })}>
            <option value="">— none (resume) —</option>
            {w.catalog.notices.map((n: any) => <option key={n.key} value={n.key}>{n.label}</option>)}
          </select>
        </F>
        <F label="Who needs to act"><input className={inp} value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })} placeholder="e.g. Authority, Your sponsor" /></F>
        <F label="Reason (shown to the client)" full><textarea className={inp} rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></F>
        <F label="Next update (date)"><input type="date" className={inp} value={f.nextUpdate} onChange={(e) => setF({ ...f, nextUpdate: e.target.value })} /></F>
        <F label="Follow-up date"><input type="date" className={inp} value={f.followUp} onChange={(e) => setF({ ...f, followUp: e.target.value })} /></F>
        <F label="Alternative / reapplication option" full><input className={inp} value={f.alternative} onChange={(e) => setF({ ...f, alternative: e.target.value })} /></F>
      </Row>
      <div className="mt-3 flex gap-2">
        <Btn size="sm" loading={busy === 'notice'} onClick={() => act({ action: 'notice', ...f }, f.key ? 'Notice saved' : 'Processing resumed')}>{f.key ? 'Save notice' : 'Clear notice and resume'}</Btn>
        {w.notice?.key === 'response-prep' && <Btn size="sm" variant="dark" loading={busy === 'responseSubmitted'} onClick={() => act({ action: 'responseSubmitted' }, 'Logged: additional information submitted')}>Response submitted to the authority</Btn>}
      </div>
    </section>
  );
}

function Requests({ w, busy, act }: P) {
  const blank = { type: 'documents', requester: 'team', title: '', items: '', question: '', deadline: '', applicantId: '' };
  const [f, setF] = useState<any>(blank);
  const send = async () => {
    const items = String(f.items).split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [name, ...r] = l.split(/\s+[—–-]\s+/); return { name, reason: r.join(' – ') }; });
    if (await act({ action: 'request', ...f, items }, 'Request sent to the client')) setF(blank);
  };
  return (
    <section>
      <Sub>Requests to the client</Sub>
      {w.actions.length > 0 && (
        <div className="mb-3 divide-y divide-gray-100 rounded-xl ring-1 ring-gray-100">
          {w.actions.map((r: any) => (
            <div key={r.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <b>{r.title}</b> <Pill tone={r.state === 'resolved' ? 'ok' : r.state === 'cancelled' ? 'plain' : 'due'}>{r.state}</Pill>
                <p className="text-xs text-gray-500">{r.requester === 'immigration' ? 'Authority' : 'Team'} · {formatDateTime(r.createdAt)}{r.deadline ? ` · deadline ${r.deadline}` : ''}</p>
                {r.items.map((i: any) => <p key={i.name} className="text-xs">• {i.name}{i.reason ? ` – ${i.reason}` : ''}</p>)}
                {r.question && <p className="text-xs">Q: {r.question}</p>}
                {r.reply && <p className="text-xs text-emerald-700">A: {r.reply}</p>}
              </div>
              <div className="flex gap-1">
                {r.state !== 'resolved' && r.state !== 'cancelled' && <Btn size="sm" loading={busy === 'resolveRequest'} onClick={() => act({ action: 'resolveRequest', requestId: r.id, state: 'resolved' }, 'Request resolved')}>Accept / resolve</Btn>}
                {r.state === 'received' && <Btn size="sm" variant="outline" onClick={() => act({ action: 'resolveRequest', requestId: r.id, state: 'open' }, 'Sent back to the client')}>Ask again</Btn>}
                {r.state === 'open' && <Btn size="sm" variant="ghost" onClick={() => act({ action: 'resolveRequest', requestId: r.id, state: 'cancelled' }, 'Request cancelled')}>Cancel</Btn>}
              </div>
            </div>
          ))}
        </div>
      )}
      <Row>
        <F label="Type">
          <select className={inp} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            <option value="documents">Additional documents</option>
            <option value="replacement">Document replacement</option>
            <option value="confirmation">Confirmation question</option>
          </select>
        </F>
        <F label="Requested by">
          <select className={inp} value={f.requester} onChange={(e) => setF({ ...f, requester: e.target.value })}>
            <option value="team">Our team</option>
            <option value="immigration">The authority</option>
          </select>
        </F>
        {f.type !== 'confirmation' ? (
          <F label="Items – one per line, “Item – reason”" full><textarea className={inp} rows={3} value={f.items} onChange={(e) => setF({ ...f, items: e.target.value })} placeholder={'Passport copy – page is unreadable\nBank statement – last 3 months'} /></F>
        ) : (
          <F label="Question" full><textarea className={inp} rows={2} value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} placeholder="Please confirm your travel date" /></F>
        )}
        <F label="Confirmed deadline (optional)"><input type="date" className={inp} value={f.deadline} onChange={(e) => setF({ ...f, deadline: e.target.value })} /></F>
        <F label="For applicant (optional)">
          <select className={inp} value={f.applicantId} onChange={(e) => setF({ ...f, applicantId: e.target.value })}>
            <option value="">Whole order</option>
            {w.applicants.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </F>
      </Row>
      <Btn className="mt-3" size="sm" loading={busy === 'request'} onClick={send}>Send request</Btn>
    </section>
  );
}

function Submission({ w, busy, act }: P) {
  const [f, setF] = useState<any>({ immigrationRef: w.immigrationRef || '', date: '', reason: '', shareRef: true });
  return (
    <section>
      <Sub>Authority submission</Sub>
      {w.submittedAt ? (
        <p className="mb-2 text-sm"><Pill tone="ok">Lodged {String(w.submittedAt).slice(0, 10)}</Pill> {w.immigrationRef && <span className="ml-1">Ref. <b>{w.immigrationRef}</b>{w.extras?.hideRef && ' (team only)'}</span>}</p>
      ) : (
        <p className="mb-2 text-xs text-gray-500">Not lodged yet. Mark it confirmed only after the authority confirms the lodging; a confirmed file cannot be lodged twice.</p>
      )}
      <Row>
        <F label="Authority reference"><input className={inp} value={f.immigrationRef} onChange={(e) => setF({ ...f, immigrationRef: e.target.value })} /></F>
        <F label="Lodging date"><input type="date" className={inp} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></F>
        <F label="Note (delay reason, portal issue…)" full><input className={inp} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></F>
      </Row>
      <label className="mt-2 flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked={f.shareRef} onChange={(e) => setF({ ...f, shareRef: e.target.checked })} /> The client may see the authority reference</label>
      <div className="mt-3 flex flex-wrap gap-2">
        <Btn size="sm" loading={busy === 'submission'} onClick={() => act({ action: 'submission', state: 'confirmed', ...f }, 'Submission recorded')}>{w.submittedAt ? 'Save reference' : 'Lodging confirmed'}</Btn>
        {!w.submittedAt && <Btn size="sm" variant="outline" onClick={() => act({ action: 'submission', state: 'attempt', reason: f.reason }, 'Attempt logged')}>Log lodging attempt</Btn>}
        {!w.submittedAt && <Btn size="sm" variant="outline" onClick={() => act({ action: 'submission', state: 'delayed', reason: f.reason }, 'Submission delayed notice set')}>Submission delayed</Btn>}
      </div>
    </section>
  );
}

function ApplicantsBox({ w, busy, act, stepName }: P & { stepName: (k?: string | null) => string }) {
  const [add, setAdd] = useState({ name: '', relation: '', passportNo: '' });
  const pdfs = w.docs.filter((d: any) => /\.pdf$/i.test(d.name) || d.uploadedBy !== 'customer');
  const statuses = [...w.steps.map((s: any) => [s.id, s.name]), ...Object.entries(w.catalog.outcome).filter(([k]) => !w.steps.some((s: any) => s.id === k))];
  return (
    <section>
      <Sub>Applicants (each tracked separately)</Sub>
      {w.applicants.map((p: any) => <ApplicantRow key={p.id} p={p} statuses={statuses} pdfs={pdfs} busy={busy} act={act} stepName={stepName} />)}
      <div className="grid gap-2 sm:grid-cols-[1fr_140px_160px_auto]">
        <input className={inp} placeholder="Applicant name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
        <input className={inp} placeholder="Relation" value={add.relation} onChange={(e) => setAdd({ ...add, relation: e.target.value })} />
        <input className={inp} placeholder="Passport no." value={add.passportNo} onChange={(e) => setAdd({ ...add, passportNo: e.target.value })} />
        <Btn size="sm" loading={busy === 'applicant'} onClick={async () => (await act({ action: 'applicant', ...add, status: w.stage }, 'Applicant added')) && setAdd({ name: '', relation: '', passportNo: '' })}>Add</Btn>
      </div>
    </section>
  );
}

function ApplicantRow({ p, statuses, pdfs, busy, act, stepName }: any) {
  const [f, setF] = useState<any>({ status: p.status || '', result: p.decision?.result || '', reason: p.decision?.reason || '', validTo: p.decision?.validTo || '', eVisaDocId: p.eVisaDocId || '' });
  return (
    <div className="mb-3 rounded-xl p-3 ring-1 ring-gray-100">
      <p className="mb-2 text-sm"><b>{p.name}</b>{p.relation ? ` · ${p.relation}` : ''}{p.passportNo ? ` · ${p.passportNo}` : ''} <Pill>{stepName(p.status)}</Pill></p>
      <div className="grid gap-2 sm:grid-cols-2">
        <select className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">— status —</option>
          {statuses.map(([k, v]: any) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={inp} value={f.eVisaDocId} onChange={(e) => setF({ ...f, eVisaDocId: e.target.value })}>
          <option value="">— e-visa PDF (verified) —</option>
          {pdfs.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select className={inp} value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}>
          <option value="">— decision —</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
        <input type="date" className={inp} value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} title="Visa valid until" />
        <input className={`${inp} sm:col-span-2`} placeholder="Decision reason (shown to the client)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </div>
      <div className="mt-2 flex gap-2">
        <Btn size="sm" loading={busy === 'applicant'} onClick={() => act({ action: 'applicant', applicantId: p.id, status: f.status, eVisaDocId: f.eVisaDocId, decision: { result: f.result, reason: f.reason, validTo: f.validTo } }, 'Applicant saved')}>Save</Btn>
        <Btn size="sm" variant="ghost" onClick={() => confirm(`Remove ${p.name} from this order?`) && act({ action: 'applicant', applicantId: p.id, remove: true }, 'Applicant removed')}>Remove</Btn>
      </div>
    </div>
  );
}

function Refunds({ w, busy, act }: P) {
  const blank = { refundId: '', status: 'review', original: '', amount: '', deductions: '', method: '', reference: '', eta: '', reason: '' };
  const [f, setF] = useState<any>(blank);
  const paid = w.pays.filter((x: any) => x.status === 'paid').reduce((s: number, x: any) => s + x.amount, 0);
  return (
    <section>
      <Sub>Refunds (separate from payments)</Sub>
      <p className="mb-2 text-xs text-gray-500">Paid on this order: AED {paid.toFixed(2)}. Finance confirms eligibility and amount under the terms accepted for this order; set “issued” only after the transaction is confirmed.</p>
      {w.refunds.map((r: any) => (
        <div key={r.id} className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-sm ring-1 ring-gray-100">
          <span><Pill tone={['issued', 'partial'].includes(r.status) ? 'ok' : ['failed', 'not_applicable'].includes(r.status) ? 'bad' : 'due'}>{w.catalog.refund[r.status]}</Pill> AED {Number(r.amount).toFixed(2)} of {Number(r.original).toFixed(2)}{r.reference ? ` · ${r.reference}` : ''}</span>
          <Btn size="sm" variant="outline" onClick={() => setF({ ...blank, ...r, refundId: r.id, original: r.original, amount: r.amount, eta: r.eta || '', deductions: r.deductions || '', method: r.method || '', reference: r.reference || '', reason: r.reason || '' })}>Edit</Btn>
        </div>
      ))}
      <Row>
        <F label="Refund status">
          <select className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {Object.entries(w.catalog.refund).map(([k, v]: any) => <option key={k} value={k}>{v}</option>)}
          </select>
        </F>
        <F label="Original amount (AED)"><input className={inp} inputMode="decimal" value={f.original} onChange={(e) => setF({ ...f, original: e.target.value })} placeholder={paid.toFixed(2)} /></F>
        <F label="Refund amount (AED)"><input className={inp} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></F>
        <F label="Deductions"><input className={inp} value={f.deductions} onChange={(e) => setF({ ...f, deductions: e.target.value })} placeholder="e.g. Government fee already paid" /></F>
        <F label="Method"><input className={inp} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} placeholder="Card / bank transfer" /></F>
        <F label="Reference"><input className={inp} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></F>
        <F label="Expected settlement"><input type="date" className={inp} value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} /></F>
        <F label="Reason / terms"><input className={inp} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></F>
      </Row>
      <div className="mt-3 flex gap-2">
        <Btn size="sm" loading={busy === 'refund'} onClick={async () => (await act({ action: 'refund', ...f, original: f.original === '' ? undefined : f.original, amount: f.amount === '' ? undefined : f.amount }, f.refundId ? 'Refund updated' : 'Refund added')) && setF(blank)}>{f.refundId ? 'Update refund' : 'Add refund'}</Btn>
        {f.refundId && <Btn size="sm" variant="ghost" onClick={() => setF(blank)}>New</Btn>}
      </div>
    </section>
  );
}

function Services({ w, busy, act }: P) {
  const [sc, setSc] = useState({ status: w.extras?.statusChange?.status || '', reason: '' });
  const [st, setSt] = useState({ type: w.extras?.stop?.type || (w.submittedAt ? 'withdraw' : 'cancel'), status: w.extras?.stop?.status || 'requested', reason: '' });
  return (
    <section className="grid gap-5 lg:grid-cols-2">
      <div>
        <Sub>In-country status change</Sub>
        <p className="mb-2 text-xs text-gray-500">Only when it is part of the order. An unsuccessful status change keeps the issued e-visa.</p>
        <select className={inp} value={sc.status} onChange={(e) => setSc({ ...sc, status: e.target.value })}>
          <option value="">Not in this order</option>
          {Object.entries(w.catalog.statusChange).map(([k, v]: any) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input className={`${inp} mt-2`} placeholder="Note / reason" value={sc.reason} onChange={(e) => setSc({ ...sc, reason: e.target.value })} />
        <Btn className="mt-2" size="sm" loading={busy === 'statusChange'} onClick={() => act({ action: 'statusChange', ...sc }, 'Status change saved')}>Save</Btn>
      </div>
      <div>
        <Sub>Cancellation / withdrawal</Sub>
        {w.extras?.stop && <p className="mb-2 text-sm"><Pill tone="due">{w.catalog.stop[w.extras.stop.type][w.extras.stop.status]}</Pill> <span className="text-xs text-gray-500">by {w.extras.stop.by || 'team'} · {formatDateTime(w.extras.stop.at)}</span></p>}
        <div className="grid gap-2 sm:grid-cols-2">
          <select className={inp} value={st.type} onChange={(e) => setSt({ ...st, type: e.target.value })}>
            <option value="cancel">Before submission</option>
            <option value="withdraw">After submission (withdrawal)</option>
            <option value="visa-cancel">Issued visa cancellation</option>
          </select>
          <select className={inp} value={st.status} onChange={(e) => setSt({ ...st, status: e.target.value })}>
            <option value="requested">{w.catalog.stop[st.type].requested}</option>
            <option value="done">{w.catalog.stop[st.type].done} (confirmed)</option>
            <option value="declined">{w.catalog.stop[st.type].declined}</option>
          </select>
        </div>
        <input className={`${inp} mt-2`} placeholder="Reason" value={st.reason} onChange={(e) => setSt({ ...st, reason: e.target.value })} />
        <Btn className="mt-2" size="sm" loading={busy === 'stop'} onClick={() => act({ action: 'stop', ...st }, 'Saved')}>Save</Btn>
      </div>
    </section>
  );
}

function Notes({ busy, act }: { busy: string; act: P['act'] }) {
  const [text, setText] = useState('');
  return (
    <section>
      <Sub>Notes</Sub>
      <textarea className={inp} rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Internal notes stay private; a customer update appears in the client’s history" />
      <div className="mt-2 flex gap-2">
        <Btn size="sm" variant="outline" loading={busy === 'note'} onClick={async () => (await act({ action: 'note', text, customer: false }, 'Internal note saved')) && setText('')}>Save internal note</Btn>
        <Btn size="sm" loading={busy === 'note'} onClick={async () => (await act({ action: 'note', text, customer: true }, 'Customer update posted')) && setText('')}>Post customer update</Btn>
      </div>
    </section>
  );
}

function HistoryTable({ w }: { w: W }) {
  if (!w.events.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-sm font-bold text-gray-800">Status history and audit ({w.events.length})</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-gray-500"><tr><th className="py-1 pr-3">Date</th><th className="pr-3">By</th><th className="pr-3">Change</th><th className="pr-3">Reason</th><th>Client sees</th></tr></thead>
          <tbody>
            {w.events.map((e: any) => (
              <tr key={e.id} className="border-t border-gray-100 align-top">
                <td className="whitespace-nowrap py-1.5 pr-3">{formatDateTime(e.createdAt)}</td>
                <td className="pr-3">{e.actor || '—'}</td>
                <td className="pr-3">{e.fromStatus ? `${e.fromStatus} → ` : ''}<b>{e.toStatus}</b></td>
                <td className="pr-3">{e.reason || ''}</td>
                <td>{e.internal ? <span className="text-gray-400">internal</span> : e.customerText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
