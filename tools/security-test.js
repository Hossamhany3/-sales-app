// Security regression test for the sync server.
// Boots sync-server/server.js on a throwaway SQLite DB and asserts every fix:
// role separation, single-use pair codes, dashboard XSS/CSP, https + origin
// enforcement, timestamp clamping, quotas, snapshot permissions, error hygiene.
//
// Usage: node tools/security-test.js
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const DB_PATH = path.join(os.tmpdir(), 'sm-sec-' + Date.now() + '.db');
const ROOT = path.resolve(__dirname, '..');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail == null || detail === '' ? '' : '  [' + detail + ']'));
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitForServer() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return await res.json();
    } catch (e) { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('server did not start');
}

async function api(pathname, opts) {
  opts = opts || {};
  const headers = { 'content-type': 'application/json' };
  if (opts.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts.origin) headers.origin = opts.origin;
  const res = await fetch(BASE + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  let data = {};
  try { data = await res.json(); } catch (e) { data = {}; }
  return { status: res.status, data, headers: res.headers };
}

// Sends an absolute-form request line so the worker sees a non-loopback host.
function absoluteFormRequest() {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      method: 'GET',
      path: 'http://example.com/api/health',
      headers: { host: 'example.com' }
    }, (res) => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  const child = spawn(process.execPath, ['--experimental-sqlite', 'sync-server/server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DB_PATH,
      APP_ORIGIN: 'https://app.example.com',
      DEBUG: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d.toString(); });
  child.stderr.on('data', d => { serverLog += d.toString(); });

  try {
    const health = await waitForServer();
    check('server boots and D1 schema is created', health && health.ok === true && health.db === true, JSON.stringify(health));

    // ---- pairing ----
    const evilName = '<img src=x onerror=alert(1)>';
    const create = await api('/api/pair', {
      method: 'POST',
      body: { deviceName: evilName, platform: 'test' }
    });
    check('workspace created and creator is admin',
      create.status === 200 && create.data.role === 'admin' && !!create.data.token && !!create.data.pairCode,
      'status=' + create.status + ' role=' + create.data.role);
    const admin = create.data.token;
    const code = create.data.pairCode;

    const devicesAfterCreate = await api('/api/devices', { token: admin });
    const storedName = (devicesAfterCreate.data.devices || [])[0] || {};
    check('device name is sanitized on the server (no markup stored)',
      storedName.name && storedName.name.indexOf('<') < 0 && storedName.name.indexOf('>') < 0,
      'name=' + JSON.stringify(storedName.name));

    const join1 = await api('/api/pair', {
      method: 'POST',
      body: { deviceName: 'member-1', platform: 'test', code }
    });
    check('joining with the pair code creates a member (not admin)',
      join1.status === 200 && join1.data.role === 'member' && !!join1.data.token,
      'status=' + join1.status + ' role=' + join1.data.role);
    const member = join1.data.token;

    const join2 = await api('/api/pair', {
      method: 'POST',
      body: { deviceName: 'member-2', platform: 'test', code }
    });
    check('pair code is single-use',
      join2.status === 410 && join2.data.error === 'code_used',
      'status=' + join2.status + ' error=' + join2.data.error);

    const memberCode = await api('/api/pair/code', { method: 'POST', body: {}, token: member });
    check('members cannot mint new pair codes',
      memberCode.status === 403, 'status=' + memberCode.status);

    const adminCode = await api('/api/pair/code', { method: 'POST', body: {}, token: admin });
    check('admin can mint a fresh code with a TTL',
      adminCode.status === 200 && /^\d{6}$/.test(adminCode.data.pairCode || '') && adminCode.data.ttlMinutes === 30,
      'status=' + adminCode.status + ' ttl=' + adminCode.data.ttlMinutes);

    // ---- role separation on writes ----
    const memberDelete = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-del-1', store: 'products', entityId: '9', kind: 'delete', ts: new Date().toISOString(), payload: null }] }
    });
    check('member delete is rejected',
      memberDelete.status === 200 && memberDelete.data.accepted === 0 && memberDelete.data.rejectedCount === 1,
      JSON.stringify(memberDelete.data));

    const memberAccounts = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-acc-1', store: 'accounts', entityId: '1', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 1, name: 'x' } }] }
    });
    check('member cannot write admin-only stores (accounts)',
      memberAccounts.status === 200 && memberAccounts.data.accepted === 0 && memberAccounts.data.rejectedCount === 1,
      JSON.stringify(memberAccounts.data));

    const memberFinanceDelete = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-fin-1', store: 'transactions', entityId: '5', kind: 'delete', ts: new Date().toISOString(), payload: null }] }
    });
    check('member cannot delete financial records',
      memberFinanceDelete.status === 200 && memberFinanceDelete.data.accepted === 0
      && memberFinanceDelete.data.rejected[0] && memberFinanceDelete.data.rejected[0].reason === 'admin_only_delete',
      JSON.stringify(memberFinanceDelete.data));

    const futureTs = '2100-01-01T00:00:00.000Z';
    const memberOk = await api('/api/ops', {
      method: 'POST', token: member,
      body: {
        ops: [
          { opId: 'm-prod-1', store: 'products', entityId: '77', kind: 'upsert', ts: futureTs, payload: { id: 77, name: 'منتج', __role: 'admin' } }
        ]
      }
    });
    check('member can still write operational stores (products)',
      memberOk.status === 200 && memberOk.data.accepted === 1, JSON.stringify(memberOk.data));

    // ---- per-store field whitelist ----
    const memberFields = await api('/api/ops', {
      method: 'POST', token: member,
      body: {
        ops: [{
          opId: 'm-field-1', store: 'products', entityId: '79', kind: 'upsert', ts: new Date().toISOString(),
          payload: { id: 79, name: 'صنف', sellPrice: 100, evilField: 'x', isAdmin: true }
        }]
      }
    });
    check('member fields outside the store whitelist are stripped',
      memberFields.status === 200 && memberFields.data.accepted === 1
      && Array.isArray(memberFields.data.strippedFields) && memberFields.data.strippedFields.length === 1,
      JSON.stringify({ accepted: memberFields.data.accepted, stripped: memberFields.data.strippedFields }));

    const pullFields = await api('/api/ops?since=0&limit=300', { token: member });
    const fieldOp = (pullFields.data.ops || []).find(o => o.opId === 'm-field-1');
    check('stripped fields are never stored',
      fieldOp && fieldOp.payload && fieldOp.payload.sellPrice === 100
      && fieldOp.payload.evilField === undefined && fieldOp.payload.isAdmin === undefined,
      JSON.stringify(fieldOp && fieldOp.payload));

    const idMismatch = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-id-1', store: 'products', entityId: '80', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 999, name: 'x' } }] }
    });
    check('member record id must match the declared entity id',
      idMismatch.status === 200 && idMismatch.data.accepted === 0
      && idMismatch.data.rejected[0] && idMismatch.data.rejected[0].reason === 'id_mismatch',
      JSON.stringify(idMismatch.data));

    // ---- admin-created records are read-only for members ----
    const adminProduct = await api('/api/ops', {
      method: 'POST', token: admin,
      body: { ops: [{ opId: 'a-prod-1', store: 'products', entityId: '55', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 55, name: 'صنف المدير', sellPrice: 500 } }] }
    });
    check('admin can create a product',
      adminProduct.status === 200 && adminProduct.data.accepted === 1, JSON.stringify(adminProduct.data));

    const memberEditAdmin = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-edit-admin-1', store: 'products', entityId: '55', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 55, name: 'محرف', sellPrice: 1 } }] }
    });
    check('member cannot modify an admin-created record',
      memberEditAdmin.status === 200 && memberEditAdmin.data.accepted === 0
      && memberEditAdmin.data.rejected[0] && memberEditAdmin.data.rejected[0].reason === 'admin_record',
      JSON.stringify(memberEditAdmin.data));

    const memberEditOwn = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-edit-own-1', store: 'products', entityId: '77', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 77, name: 'منتج معدل', sellPrice: 10 } }] }
    });
    check('member can still update a record it created',
      memberEditOwn.status === 200 && memberEditOwn.data.accepted === 1, JSON.stringify(memberEditOwn.data));

    // سجلات بالشكل الحقيقي الذي ينتجه التطبيق يجب ألا تفقد أي حقل
    const realisticInst = {
      id: 501, contractNo: 'C-501', merchantId: 3, productId: 77, deviceName: 'جهاز',
      purchasePrice: 5000, paidUpfront: 500, unitCost: 4000, interestRate: 10,
      totalAfterInterest: 4950, remainingBalance: 4950, numInstallments: 6,
      monthlyAmount: 825, firstDueDate: '2027-01-01', isPaid: false,
      schedule: [{ index: 1, dueDate: '2027-01-01', amountDue: 825, paidAmount: 0, isPaid: false }],
      discount: 0, date: new Date().toISOString(), employeeId: null
    };
    const realisticTxn = {
      id: 502, type: 'payment_in', amount: 825, accountId: 1, merchantId: 3,
      employeeId: null, category: '', discount: 0, sourceType: 'installment_payment',
      sourceId: '501', operationType: 'create', date: new Date().toISOString(), instId: 501
    };
    const realShapes = await api('/api/ops', {
      method: 'POST', token: member,
      body: {
        ops: [
          { opId: 'm-inst-1', store: 'installments', entityId: '501', kind: 'upsert', ts: new Date().toISOString(), payload: realisticInst },
          { opId: 'm-txn-1', store: 'transactions', entityId: '502', kind: 'upsert', ts: new Date().toISOString(), payload: realisticTxn }
        ]
      }
    });
    check('real app record shapes pass the whitelist without loss',
      realShapes.status === 200 && realShapes.data.accepted === 2
      && realShapes.data.strippedFields.length === 0,
      JSON.stringify({ accepted: realShapes.data.accepted, stripped: realShapes.data.strippedFields }));

    const pull = await api('/api/ops?since=0&limit=200', { token: member });
    const pulled = pull.data.ops || [];
    const productOp = pulled.find(o => o.opId === 'm-prod-1');
    const tsClamped = productOp && Date.parse(productOp.ts) <= Date.now() + 6 * 60 * 1000;
    check('future timestamps are clamped (no permanent record pinning)', tsClamped, 'ts=' + (productOp && productOp.ts));
    check('member cannot set the protected __role flag',
      productOp && productOp.payload && productOp.payload.__role === undefined,
      JSON.stringify(productOp && productOp.payload));

    const bigPayload = { id: 78, name: 'x'.repeat(600000) };
    const tooBig = await api('/api/ops', {
      method: 'POST', token: member,
      body: { ops: [{ opId: 'm-big-1', store: 'products', entityId: '78', kind: 'upsert', ts: new Date().toISOString(), payload: bigPayload }] }
    });
    check('oversized op payload is rejected without breaking the batch',
      tooBig.status === 200 && tooBig.data.accepted === 0 && tooBig.data.rejectedCount === 1,
      JSON.stringify({ status: tooBig.status, accepted: tooBig.data.accepted, rejected: tooBig.data.rejectedCount }));

    const adminDelete = await api('/api/ops', {
      method: 'POST', token: admin,
      body: { ops: [{ opId: 'a-del-1', store: 'products', entityId: '77', kind: 'delete', ts: new Date().toISOString(), payload: null }] }
    });
    check('admin delete is accepted',
      adminDelete.status === 200 && adminDelete.data.accepted === 1, JSON.stringify(adminDelete.data));

    // ---- snapshots ----
    const memberSnap = await api('/api/snapshot', {
      method: 'POST', token: member, body: { payload: { products: [] } }
    });
    check('members cannot upload full snapshots',
      memberSnap.status === 403, 'status=' + memberSnap.status);

    const adminSnap = await api('/api/snapshot', {
      method: 'POST', token: admin, body: { payload: { products: [], __meta: { at: 'now' } }, ts: futureTs }
    });
    check('admin snapshot upload works', adminSnap.status === 200, 'status=' + adminSnap.status);
    const snapTs = adminSnap.data.ts;
    check('snapshot timestamp is clamped too',
      !!snapTs && Date.parse(snapTs) <= Date.now() + 6 * 60 * 1000, 'ts=' + snapTs);

    // ---- auth / origin / transport ----
    const noToken = await api('/api/state');
    check('unauthenticated state request is rejected', noToken.status === 401, 'status=' + noToken.status);

    const evilOrigin = await api('/api/pair', {
      method: 'POST', origin: 'https://evil.example', body: { deviceName: 'x' }
    });
    check('foreign Origin is rejected on every route',
      evilOrigin.status === 403 && evilOrigin.data.error === 'origin',
      'status=' + evilOrigin.status + ' error=' + evilOrigin.data.error);

    const plain = await absoluteFormRequest();
    check('plain HTTP to a non-loopback host is refused',
      plain.status === 403 && /https_required/.test(plain.body),
      'status=' + plain.status + ' body=' + plain.body.slice(0, 80));

    const dash = await fetch(BASE + '/');
    const dashHtml = await dash.text();
    const csp = dash.headers.get('content-security-policy') || '';
    check('dashboard sends a nonce-based CSP',
      dash.status === 200 && /script-src 'nonce-[0-9a-f]+'/.test(csp) && !/unsafe-inline/.test(csp.split(';').find(p => p.indexOf('script-src') >= 0) || ''),
      csp.slice(0, 90));
    check('dashboard HTML does not leak the nonce placeholder',
      dashHtml.indexOf('__CSP_NONCE__') < 0 && /nonce="[0-9a-f]+"/.test(dashHtml), '');
    check('dashboard escapes every rendered field',
      dashHtml.indexOf('function esc(') >= 0
      && dashHtml.indexOf('${esc(d.name') >= 0
      && dashHtml.indexOf('${esc(summarize(r))}') >= 0
      && dashHtml.indexOf('${esc(k)}') >= 0
      && dashHtml.indexOf('${d.name') < 0
      && dashHtml.indexOf('${summarize(r)}') < 0, '');
    check('dashboard sets nosniff / no-referrer',
      dash.headers.get('x-content-type-options') === 'nosniff' && dash.headers.get('referrer-policy') === 'no-referrer', '');

    const errLeak = await api('/api/ops?since=abc', { token: admin });
    check('API responses do not expose internal error text',
      errLeak.status === 200 || (errLeak.data && errLeak.data.error === 'server_error' && errLeak.data.message === undefined),
      'status=' + errLeak.status + ' body=' + JSON.stringify(errLeak.data).slice(0, 120));
  } catch (e) {
    check('test harness', false, (e && e.stack) || e);
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { /* ignore */ }
    }
  }

  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' security checks passed');
  if (failed.length) {
    console.log('failed: ' + failed.map(f => f.name).join(' | '));
    if (serverLog) console.log('\nserver log:\n' + serverLog.slice(-2000));
  }
  process.exitCode = failed.length ? 1 : 0;
})();
