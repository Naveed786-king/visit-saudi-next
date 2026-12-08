// Visa workflow acceptance checks through the admin API and the client dashboard page.
// Usage: node scripts/ci/workflow-test.mjs http://localhost:3000
import http from 'http';
const BASE = process.argv[2] || 'http://localhost:3000';
const AUTH = process.env.WF_AUTHORITY || 'Immigration';
let failed = 0;
const jar = new Map();
async function call(method, path, body) {
  const headers = {};
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  for (const c of r.headers.getSetCookie?.() || []) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
  const text = await r.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text };
}
function expect(label, cond, extra = '') {
  if (cond) console.log('ok  ', label);
  else {
    failed++;
    console.log('FAIL', label, extra ? '— ' + String(extra).slice(0, 300) : '');
  }
}
const wf = (id, body) => call('POST', `/api/admin/applications/${id}/workflow`, { notify: false, ...body });
const file = (id, body) => call('POST', `/api/admin/applications/${id}/file`, { notify: false, ...body });
const state = async (id) => (await call('GET', `/api/admin/applications/${id}/workflow`)).data;
const app = async (id) => (await call('GET', `/api/admin/applications/${id}`)).data?.application;
let n = 0;
async function newFile(name) {
  const r = await call('POST', '/api/admin/applications', { name, phone: '+97150000' + String(1000 + ++n), email: `wf${Date.now()}${n}@example.com`, service: '30-Day Tourist Visa' });
  expect(`file created: ${name}`, r.status === 200 && r.data?.id, r.text);
  return r.data?.id;
}
// plain HTTP request that can carry another host name (fetch does not send its own Host header)
function get(url, host) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: host ? { host, 'x-forwarded-host': host } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location || '', text }));
    });
    req.on('error', reject);
    req.end();
  });
}
async function clientPage(id) {
  const a = await app(id);
  // the dashboard may live on its own address (app.<domain>): ask this server for it with that host name
  let url = `${BASE}/portal/t/${a.token}`;
  let host;
  for (let i = 0; i < 5; i++) {
    const r = await get(url, host);
    const loc = r.location;
    if (r.status >= 300 && r.status < 400 && loc) {
      const u = new URL(loc, url);
      if (u.origin !== new URL(BASE).origin) host = u.host;
      url = BASE + u.pathname + u.search;
      continue;
    }
    return r.status === 200 ? r.text : `HTTP ${r.status}`;
  }
  return 'too many redirects';
}

const login = await call('POST', '/api/auth/login', { email: 'admin@example.com', password: 'CiPassword123', admin: true });
expect('admin signed in', login.status === 200, login.text);

/* 1) all documents with the form, payment confirmed, lodged once, extra documents during review, completed */
const A = await newFile('Workflow Alpha');
let w = await state(A);
expect('workflow loads', !!w && Array.isArray(w.steps), JSON.stringify(w).slice(0, 200));
const ids = w.steps.map((s) => s.id);
const first = ids[0];
const review = ids.includes('doc-check') ? 'doc-check' : ids[1];
await file(A, { action: 'stage', stageId: review });
let a = await app(A);
const skipped = a.steps.find((s) => s.id === 'docs-required');
expect('documents step skipped is not applicable', !skipped || skipped.state === 'na', JSON.stringify(skipped));

let r = await wf(A, { action: 'request', type: 'documents', requester: 'team', items: [{ name: 'Passport copy', reason: 'unreadable' }], deadline: '2030-01-10' });
expect('document request created', r.status === 200 && r.data?.id, r.text);
const req1 = r.data?.id;
r = await wf(A, { action: 'request', type: 'documents', requester: 'team', items: [{ name: 'Passport copy', reason: 'unreadable' }], deadline: '2030-01-10' });
expect('same request twice is kept once', r.data?.id === req1, r.text);
w = await state(A);
expect('notice: Additional Documents Required', w.notice?.key === 'docs-additional', JSON.stringify(w.notice));
let html = await clientPage(A);
expect('client sees the request with its item and deadline', html.includes('Additional Documents Required') && html.includes('Passport copy') && html.includes('Upload documents'), html.slice(0, 200));
r = await wf(A, { action: 'resolveRequest', requestId: req1, state: 'resolved' });
w = await state(A);
expect('request resolved: notice cleared, back to document review', r.status === 200 && !w.notice && w.stage === review, JSON.stringify({ n: w.notice, s: w.stage }));

const pay = await file(A, { action: 'payment', label: 'Visa fee', amount: 470 });
expect('payment requested', pay.status === 200 && pay.data?.id, pay.text);
html = await clientPage(A);
expect('client sees Payment Pending', html.includes('Payment Pending'), '');
await file(A, { action: 'markPaid', pid: pay.data?.id, method: 'Bank transfer' });
w = await state(A);
if (ids.includes('payment-confirmed')) expect('paid: Payment Confirmed step', w.stage === 'payment-confirmed', w.stage);
html = await clientPage(A);
expect('client sees Payment Confirmed', html.includes('Payment Confirmed'), '');

const subId = ids.includes('submitted') ? 'submitted' : null;
if (subId) {
  r = await file(A, { action: 'stage', stageId: 'submitted' });
  expect('“submitted” needs a confirmed lodging', r.status === 400, r.text);
}
r = await wf(A, { action: 'submission', state: 'attempt' });
expect('lodging attempt logged', r.status === 200, r.text);
r = await wf(A, { action: 'submission', state: 'confirmed', immigrationRef: 'IMM-123', date: '2030-01-02' });
expect('lodging confirmed', r.status === 200, r.text);
r = await wf(A, { action: 'submission', state: 'confirmed', immigrationRef: 'IMM-123' });
expect('retried confirmation changes nothing', r.status === 200 && r.data?.already === true, r.text);
r = await wf(A, { action: 'submission', state: 'attempt' });
expect('a lodged file cannot be lodged again', r.status === 400, r.text);
w = await state(A);
expect('stage is submitted with reference', (!subId || w.stage === subId) && w.immigrationRef === 'IMM-123', JSON.stringify({ s: w.stage, r: w.immigrationRef }));
const evBefore = w.events.length;
await file(A, { action: 'stage', stageId: w.stage });
w = await state(A);
expect('saving the same step again adds no history', w.events.length === evBefore, `${evBefore} -> ${w.events.length}`);

r = await wf(A, { action: 'request', type: 'documents', requester: 'immigration', items: [{ name: 'Hotel booking' }] });
const req2 = r.data?.id;
await wf(A, { action: 'resolveRequest', requestId: req2, state: 'resolved' });
w = await state(A);
expect(`${AUTH} request answered: response being prepared`, w.notice?.key === 'response-prep', JSON.stringify(w.notice));
await wf(A, { action: 'responseSubmitted' });
w = await state(A);
const reviewId = ids.includes('processing') ? 'processing' : 'with-authority';
expect(`back to ${AUTH} review`, !w.notice && w.stage === reviewId, JSON.stringify({ n: w.notice, s: w.stage }));
expect('history logs Additional Information Submitted', w.events.some((e) => e.toStatus === 'Additional Information Submitted'), '');

/* 2) family order: different outcomes per applicant */
r = await wf(A, { action: 'applicant', name: 'Sara Alpha', relation: 'Spouse' });
const p1 = r.data?.id;
r = await wf(A, { action: 'applicant', name: 'Omar Alpha', relation: 'Child' });
const p2 = r.data?.id;
await wf(A, { action: 'applicant', applicantId: p1, status: ids.includes('approved') ? 'approved' : 'approved', decision: { result: 'approved', validTo: '2030-03-01' } });
r = await wf(A, { action: 'applicant', applicantId: p2, status: 'rejected', decision: { result: 'rejected', reason: 'Passport validity too short' } });
expect('applicants saved', r.status === 200 && p1 && p2, r.text);
html = await clientPage(A);
expect('client sees each applicant with own outcome', html.includes('Sara Alpha') && html.includes('Omar Alpha') && html.includes('Visa Application Rejected') && html.includes('Passport validity too short'), '');

/* 3) optional status change keeps the e-visa; completion waits for it */
await wf(A, { action: 'statusChange', status: 'preparing' });
const lastId = ids[ids.length - 1];
if (lastId === 'completed') {
  r = await file(A, { action: 'stage', stageId: 'completed' });
  expect('cannot complete while the status change is open', r.status === 400, r.text);
}
await wf(A, { action: 'statusChange', status: 'failed', reason: 'Overstay fine pending' });
html = await clientPage(A);
expect('client sees the unsuccessful status change and the e-visa note', html.includes('Status Change Unsuccessful') && html.includes('e-visa is not affected'), '');
r = await file(A, { action: 'stage', stageId: lastId });
expect('file can be completed after the status change outcome', r.status === 200, r.text);
html = await clientPage(A);
expect('client page shows grouped timeline and history', html.includes('wf-group') && html.includes('History') && html.includes('Payment &amp; Refunds'), '');

/* 4) cancellation before submission with a partial refund */
const B = await newFile('Workflow Bravo');
const payB = await file(B, { action: 'payment', label: 'Visa fee', amount: 500 });
await file(B, { action: 'markPaid', pid: payB.data?.id, method: 'Card' });
r = await wf(B, { action: 'stop', type: 'withdraw', status: 'requested' });
expect('withdrawal refused before lodging', r.status === 400, r.text);
await wf(B, { action: 'stop', type: 'cancel', status: 'requested', reason: 'Trip cancelled' });
r = await wf(B, { action: 'submission', state: 'confirmed' });
expect('submission paused while cancellation is requested', r.status === 400, r.text);
await wf(B, { action: 'stop', type: 'cancel', status: 'done', reason: 'Trip cancelled' });
w = await state(B);
expect('cancelled: refund review opened', w.refunds.length === 1 && w.refunds[0].status === 'review' && w.extras.closed, JSON.stringify(w.refunds));
r = await wf(B, { action: 'refund', refundId: w.refunds[0].id, status: 'issued', amount: 200 });
expect('“issued” refused for a part amount', r.status === 400, r.text);
r = await wf(B, { action: 'refund', refundId: w.refunds[0].id, status: 'partial', amount: 200, deductions: 'Government fee already paid', method: 'Card', reference: 'RF-1' });
expect('partial refund issued', r.status === 200, r.text);
r = await wf(B, { action: 'refund', refundId: w.refunds[0].id, status: 'partial', amount: 900 });
expect('refund above the paid amount refused', r.status === 400, r.text);
html = await clientPage(B);
expect('client sees Cancelled Before Submission and Partial Refund Issued', html.includes('Cancelled Before Submission') && html.includes('Partial Refund Issued') && html.includes('Government fee already paid'), '');

/* 5) rejection with Refund Not Applicable; outcome kept apart from payment; fresh linked file */
const C = await newFile('Workflow Charlie');
r = await wf(C, { action: 'notice', key: 'rejected' });
expect('rejection needs a reason', r.status === 400, r.text);
await wf(C, { action: 'notice', key: 'rejected', reason: 'Incomplete travel history', alternative: 'You may reapply with a full travel history.' });
r = await wf(C, { action: 'refund', status: 'issued', amount: 10 });
expect('no refund amount on an unpaid order', r.status === 400, r.text);
r = await wf(C, { action: 'refund', status: 'not_applicable', reason: 'Government fee is non-refundable under the accepted terms' });
expect('Refund Not Applicable recorded', r.status === 200, r.text);
html = await clientPage(C);
expect('client sees rejection with reason and refund not applicable', html.includes('Visa Application Rejected') && html.includes('Incomplete travel history') && html.includes('Refund Not Applicable'), '');
r = await wf(C, { action: 'freshFile' });
const r2 = await wf(C, { action: 'freshFile' });
expect('fresh linked application made once', r.status === 200 && r.data?.id && r2.data?.id === r.data.id, r.text);
const linked = await state(r.data?.id);
expect('new file links to the earlier one', linked?.linkedFrom?.id === C, JSON.stringify(linked?.linkedFrom));

/* 6) withdrawal after lodging while a decision is pending */
const D = await newFile('Workflow Delta');
await wf(D, { action: 'submission', state: 'confirmed', immigrationRef: 'IMM-9' });
r = await wf(D, { action: 'stop', type: 'cancel', status: 'requested' });
expect('cancellation refused after lodging', r.status === 400, r.text);
await wf(D, { action: 'stop', type: 'withdraw', status: 'requested', reason: 'Changed plans' });
html = await clientPage(D);
expect('client sees Withdrawal Requested', html.includes('Withdrawal Requested'), '');
await wf(D, { action: 'stop', type: 'withdraw', status: 'done' });
w = await state(D);
expect('withdrawn after confirmation, history kept', w.extras.stop?.status === 'done' && w.events.some((e) => e.toStatus === 'Withdrawal Requested') && w.events.some((e) => e.toStatus === 'Application Withdrawn'), '');

/* 7) internal notes stay private */
await wf(D, { action: 'note', text: 'Internal only note xyz', customer: false });
await wf(D, { action: 'note', text: 'Your passport was returned by courier', customer: true });
html = await clientPage(D);
expect('customer update shown, internal note hidden', html.includes('Your passport was returned by courier') && !html.includes('Internal only note xyz'), '');

/* 8) client dashboard applications: every new application is saved; only a resent form is recognised */
async function applyForm(sub) {
  const fd = new FormData();
  fd.set('service', 'Tourist visa'); fd.set('fullName', 'Apply Twice'); fd.set('phone', '+971500001234'); fd.set('email', 'apply.twice@example.com'); fd.set('consent', 'true');
  if (sub) fd.set('submissionId', sub);
  const headers = {}; if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(BASE + '/api/apply', { method: 'POST', body: fd, headers });
  return r.json().catch(() => ({}));
}
const a1 = await applyForm('ci-one'), a1b = await applyForm('ci-one'), a2 = await applyForm('ci-two');
expect('a resent form is saved once', a1.refNo && a1b.refNo === a1.refNo, JSON.stringify([a1, a1b]));
expect('a second application for the same service is saved as a new file', a2.refNo && a2.refNo !== a1.refNo, JSON.stringify([a1, a2]));

console.log(failed ? `${failed} check(s) failed` : 'all workflow checks passed');
if (failed) {
  console.log('::error::' + failed + ' workflow check(s) failed');
  process.exit(1);
}
