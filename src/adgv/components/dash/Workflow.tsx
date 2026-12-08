// Client dashboard: status summary, grouped timeline, requests, applicants, payment & refunds and history of one file.
import type { ReactNode } from 'react';
import { ActionForm, Submit } from './ActionForm';
import { clientReply, clientUpload, requestStop } from '@/app/(portal)/portal/actions';
import { STATUS_CHANGE, STOP, APPLICANT_OUTCOME, paymentStatus, type WorkflowView } from '@/lib/portal/workflow';

type Step = { id: string; name: string; group: string; state: string; date?: string; current: boolean };
const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const TONE: Record<string, string> = { info: 'new', action: 'due', hold: 'due', bad: 'bad' };

/** File number, applicant, current status, last update and the next action at the top of the file */
export function StatusSummary({ ref_, name, status, lastUpdate, next, notice, wf }: { ref_: string; name: string; status: string; lastUpdate: string; next: ReactNode; notice: WorkflowView['notice']; wf: WorkflowView }) {
  return (
    <section className="panel wf-sum" aria-label="Current status">
      <dl className="wf-sum-g">
        <div><dt>File number</dt><dd>{ref_}</dd></div>
        <div><dt>Applicant</dt><dd>{name}</dd></div>
        <div><dt>Current status</dt><dd><span className={`pill ${notice ? TONE[notice.tone] : 'ok'}`}>{notice ? notice.label : status}</span></dd></div>
        <div><dt>Last update</dt><dd>{fmt(lastUpdate)}</dd></div>
      </dl>
      <div className="wf-next"><b>Next action</b><span>{next}</span></div>
      {notice && (
        <div className={`wf-notice t-${notice.tone}`} role="status">
          <b>{notice.label}</b>
          <p>{notice.text}</p>
          {notice.reason && <p><span className="muted">Reason:</span> {notice.reason}</p>}
          {notice.who && <p><span className="muted">Who needs to act:</span> {notice.who}</p>}
          {notice.alternative && <p><span className="muted">Alternative:</span> {notice.alternative}</p>}
          {notice.nextUpdate && <p><span className="muted">Next update:</span> {fmt(notice.nextUpdate)}</p>}
          {notice.followUp && <p><span className="muted">Follow-up date:</span> {fmt(notice.followUp)}</p>}
        </div>
      )}
      {wf.extras.stop && (
        <div className={`wf-notice t-${wf.extras.stop.status === 'declined' ? 'info' : 'hold'}`}>
          <b>{STOP[wf.extras.stop.type][wf.extras.stop.status]}</b>
          <p>{wf.extras.stop.status === 'requested' ? 'Your request is with our team. The outcome is confirmed here.' : wf.extras.stop.status === 'declined' ? 'The request could not be completed. Your application keeps its current status.' : `Recorded on ${fmt(wf.extras.stop.at)}.`}</p>
          {wf.extras.stop.reason && <p><span className="muted">Reason:</span> {wf.extras.stop.reason}</p>}
        </div>
      )}
      {wf.linkedFrom && <p className="small muted" style={{ margin: '10px 0 0' }}>This application continues your earlier file {wf.linkedFrom}.</p>}
    </section>
  );
}

/** Timeline in three parts (Application, Authority, Result): only the milestones that apply, with their dates */
export function GroupedTimeline({ steps, wf, labels }: { steps: Step[]; wf: WorkflowView; labels: { done: string; now: string } }) {
  const shown = steps.filter((s) => s.state !== 'na');
  const groups: { name: string; items: Step[] }[] = [];
  for (const s of shown) {
    const g = groups.find((x) => x.name === s.group);
    if (g) g.items.push(s);
    else groups.push({ name: s.group, items: [s] });
  }
  const sc = wf.extras.statusChange;
  const order = ['preparing', 'submitted', 'confirmed'];
  const scSteps = sc ? order.slice(0, order.indexOf(sc.status) + 1) : [];
  return (
    <div className="wf-groups">
      {groups.map((g) => (
        <div className="wf-group" key={g.name}>
          <h3>{g.name}</h3>
          <ol className="timeline">
            {g.items.map((x) => (
              <li key={x.id} className={`st-${x.state} ${x.state === 'done' ? 'done' : x.state === 'progress' || x.current ? 'now' : ''}`}>
                <span className="dot">{x.state === 'done' ? '✓' : x.state === 'hold' || x.state === 'action' ? '!' : '•'}</span>
                <div>
                  <b>{x.name}</b>
                  {x.current && x.state !== 'done' && <span className="pill st-pill new">{labels.now}</span>}
                  {x.id === 'submitted' && wf.submittedAt && <small>Submitted {fmt(wf.submittedAt)}{wf.immigrationRef ? ` · Ref. ${wf.immigrationRef}` : ''}</small>}
                  {x.id !== 'submitted' && x.date && x.state !== 'pending' && <small>{fmt(x.date)}</small>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ))}
      {sc && (
        <div className="wf-group">
          <h3>Status change</h3>
          <ol className="timeline">
            {scSteps.map((k) => (
              <li key={k} className={k === sc.status && k !== 'confirmed' ? 'now' : 'done'}><span className="dot">{k === sc.status && k !== 'confirmed' ? '•' : '✓'}</span><div><b>{STATUS_CHANGE[k]}</b>{k === sc.status && <small>{fmt(sc.at)}</small>}</div></li>
            ))}
            {['failed', 'unable'].includes(sc.status) && (
              <li className="st-hold"><span className="dot">!</span><div><b>{STATUS_CHANGE[sc.status]}</b><small>{fmt(sc.at)} · Your issued e-visa is not affected.</small>{sc.reason && <small>{sc.reason}</small>}</div></li>
            )}
          </ol>
        </div>
      )}
    </div>
  );
}

/** Requests from the team: each item with its reason, requester and deadline, and an upload or reply control */
export function ActionRequests({ wf, token }: { wf: WorkflowView; token: string }) {
  const list = wf.actions.filter((x) => x.state === 'open' || x.state === 'received');
  const done = wf.actions.filter((x) => x.state === 'resolved').slice(0, 5);
  if (!list.length && !done.length) return null;
  const TK = <input type="hidden" name="token" value={token} />;
  const who = (id?: string | null) => (id ? wf.applicants.find((p) => p.id === id)?.name : '');
  return (
    <section className="panel reveal wf-actions" id="actions">
      <h2>Action required</h2>
      {list.map((r) => (
        <div className={`wf-act ${r.state}`} key={r.id}>
          <div className="wf-act-h">
            <b>{r.title}</b>
            <span className={`pill ${r.state === 'open' ? 'due' : 'new'}`}>{r.state === 'open' ? 'Waiting for you' : 'Received – being checked'}</span>
          </div>
          <p className="small muted">
            Requested by {r.requester === 'immigration' ? 'the authority' : 'our team'} on {fmt(r.at)}
            {who(r.applicantId) ? ` · for ${who(r.applicantId)}` : ''}
            {r.deadline ? ` · Deadline ${fmt(r.deadline)}` : ''}
          </p>
          {r.items.length > 0 && (
            <ul className="wf-items">
              {r.items.map((i) => <li key={i.name}><b>{i.name}</b>{i.reason && <span> – {i.reason}</span>}</li>)}
            </ul>
          )}
          {r.question && <p className="wf-q">{r.question}</p>}
          {r.reply && <p className="small"><span className="muted">Your answer:</span> {r.reply}</p>}
          {r.state === 'open' && r.type !== 'confirmation' && (
            <ActionForm action={clientUpload} className="form" reset>
              {TK}<input type="hidden" name="request" value={r.id} />
              <div className="field">
                <label htmlFor={`l-${r.id}`}>Document</label>
                <select id={`l-${r.id}`} name="label">{r.items.map((i) => <option key={i.name}>{i.name}</option>)}</select>
              </div>
              <div className="field"><label htmlFor={`f-${r.id}`}>File (PDF or photo)</label><input id={`f-${r.id}`} name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" required /></div>
              <div className="full"><Submit>Upload documents</Submit></div>
            </ActionForm>
          )}
          {r.state === 'open' && r.type === 'confirmation' && (
            <ActionForm action={clientReply} className="form" reset>
              {TK}<input type="hidden" name="request" value={r.id} />
              <div className="field full"><label htmlFor={`r-${r.id}`}>Your answer</label><textarea id={`r-${r.id}`} name="reply" required rows={3} /></div>
              <div className="full"><Submit>Send reply</Submit></div>
            </ActionForm>
          )}
        </div>
      ))}
      {done.length > 0 && (
        <details className="wf-done"><summary className="small">Completed requests ({done.length})</summary>
          <ul>{done.map((r) => <li key={r.id} className="small">✓ {r.title} · {fmt(r.resolvedAt)}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

/** Each applicant of the order with their own status, decision and e-visa download */
export function Applicants({ wf, steps, fileBase }: { wf: WorkflowView; steps: { id: string; name: string }[]; fileBase: string }) {
  if (!wf.applicants.length) return null;
  const label = (k?: string | null) => (k ? APPLICANT_OUTCOME[k] || steps.find((s) => s.id === k)?.name || k : 'In progress');
  return (
    <section className="panel reveal" id="applicants">
      <h2>Applicants</h2>
      <div className="files" style={{ marginTop: 12 }}>
        {wf.applicants.map((p) => (
          <div className="file wf-app" key={p.id}>
            <span className="fi">{p.name.slice(0, 1).toUpperCase()}</span>
            <span className="fn">
              <b>{p.name}{p.relation ? <span className="muted"> · {p.relation}</span> : null}</b>
              <small>{label(p.status)}{p.decision?.validTo ? ` · valid until ${fmt(p.decision.validTo)}` : ''}</small>
              {p.decision?.result === 'rejected' && p.decision.reason && <small>Reason: {p.decision.reason}</small>}
            </span>
            {p.eVisaDocId ? <a className="btn btn-gold btn-sm" href={`${fileBase}file/${p.eVisaDocId}`}>Download e-visa</a> : <span className={`pill ${['rejected', 'withdrawn', 'cancelled'].includes(p.status || '') ? 'bad' : 'new'}`}>{label(p.status)}</span>}
          </div>
        ))}
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>E-visas open only when you are signed in to your account.</p>
    </section>
  );
}

/** Payment status of the order and its refunds: stays visible after the application closes */
export function PaymentRefunds({ wf, pays }: { wf: WorkflowView; pays: { status: string; amount: number; slip?: boolean }[] }) {
  const ps = paymentStatus(pays);
  if (!ps && !wf.refunds.length) return null;
  const aed = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <div className="wf-pr">
      {ps && (
        <div className="lines">
          <div><span>Payment status</span><b><span className={`pill ${ps.key === 'confirmed' ? 'ok' : ps.key === 'failed' ? 'bad' : 'due'}`}>{ps.label}</span></b></div>
          {ps.paid > 0 && <div><span>Received</span><b>{aed(ps.paid)}</b></div>}
          {ps.due > 0 && <div><span>{ps.key === 'partial' ? 'Outstanding balance' : 'Amount due'}</span><b>{aed(ps.due)}</b></div>}
          {ps.key === 'verifying' && <p className="small muted" style={{ margin: '6px 0 0' }}>Your transfer receipt was received. Confirmation is pending.</p>}
          {ps.key === 'failed' && <p className="small muted" style={{ margin: '6px 0 0' }}>The payment did not go through. Please try again or choose another method.</p>}
        </div>
      )}
      {wf.refunds.map((r) => (
        <div className="wf-refund" key={r.id}>
          <div className="wf-act-h"><b>Refund</b><span className={`pill ${['issued', 'partial'].includes(r.status) ? 'ok' : r.status === 'failed' || r.status === 'not_applicable' ? 'bad' : 'due'}`}>{r.label}</span></div>
          <p className="small muted" style={{ margin: '4px 0 6px' }}>{r.text}</p>
          <div className="lines">
            {r.original > 0 && ['approved', 'partial', 'issued'].includes(r.status) && <div><span>Original amount</span><b>{aed(r.original)}</b></div>}
            {r.amount > 0 && ['approved', 'processing', 'issued', 'partial'].includes(r.status) && <div><span>Refund amount</span><b>{aed(r.amount)}</b></div>}
            {r.deductions && <div><span>Deductions</span><b>{r.deductions}</b></div>}
            {r.method && <div><span>Method</span><b>{r.method}</b></div>}
            {r.reference && <div><span>Reference</span><b>{r.reference}</b></div>}
            {r.eta && r.status === 'processing' && <div><span>Expected settlement</span><b>{fmt(r.eta)}</b></div>}
            {r.issuedAt && <div><span>Issued on</span><b>{fmt(r.issuedAt)}</b></div>}
            {r.reason && <div><span>Reason</span><b>{r.reason}</b></div>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Dated history of the file (only what the client may read) */
export function History({ wf }: { wf: WorkflowView }) {
  if (!wf.history.length) return null;
  return (
    <section className="panel reveal" id="history">
      <h2>History</h2>
      <ol className="wf-hist">
        {wf.history.slice(0, 25).map((h) => (
          <li key={h.id}><time>{fmt(h.at)}</time><span><b>{h.to}</b>{h.text && h.text !== h.to + '.' && <small>{h.text}</small>}</span></li>
        ))}
      </ol>
    </section>
  );
}

/** Ask to cancel (before lodging), withdraw (after lodging) or cancel the issued visa */
export function StopRequest({ wf, token, issued }: { wf: WorkflowView; token: string; issued: boolean }) {
  if (wf.extras.closed || wf.extras.stop?.status === 'requested' || wf.extras.stop?.status === 'done') return null;
  const type = issued ? 'visa-cancel' : wf.submittedAt ? 'withdraw' : 'cancel';
  const label = type === 'cancel' ? 'Cancel this application' : type === 'withdraw' ? 'Withdraw this application' : 'Cancel the issued visa';
  return (
    <details className="panel reveal wf-stop">
      <summary><b>{label}</b></summary>
      <p className="small muted">{type === 'cancel' ? 'Nothing has been lodged with the authority yet. We pause the submission and confirm the cancellation.' : type === 'withdraw' ? 'Your application is with the authority. A withdrawal is recorded only after the authority confirms it.' : 'We open a cancellation request and keep the issuance record.'} Any refund follows the terms you accepted for this order.</p>
      <ActionForm action={requestStop} className="form">
        <input type="hidden" name="token" value={token} />
        <div className="field full"><label htmlFor="stop-r">Reason (optional)</label><textarea id="stop-r" name="reason" rows={2} /></div>
        <div className="full"><Submit className="btn btn-line">Send request</Submit></div>
      </ActionForm>
    </details>
  );
}
