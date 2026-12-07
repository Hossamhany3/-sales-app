// Verifies a DEPLOYED sync worker (Cloudflare) with the same assertions as
// tools/security-test.js. Creates one throwaway workspace, so it writes a few
// rows to the live database; it never reads or touches existing workspaces.
//
// Usage: node tools/security-live.js https://your-worker.workers.dev
const BASE = String(process.argv[2] || '').replace(/\/+$/, '');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail == null || detail === '' ? '' : '  [' + detail + ']'));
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

(async () => {
  if (!/^https:\/\//.test(BASE)) {
    console.error('usage: node tools/security-live.js https://deployed-worker-url');
    process.exitCode = 2;
    return;
  }
  console.log('target: ' + BASE + '\n');

  const health = await api('/api/health');
  check('deployed server is healthy with D1', health.status === 200 && health.data.ok === true && health.data.db === true,
    JSON.stringify(health.data));

  const create = await api('/api/pair', { method: 'POST', body: { deviceName: '<img src=x onerror=alert(1)>', platform: 'live-test' } });
  check('workspace creation works, creator is admin',
    create.status === 200 && create.data.role === 'admin' && !!create.data.token, 'status=' + create.status);
  if (create.status === 429) {
    console.log('SKIP  workspace creation is rate limited (5/hour per IP); retry in '
      + Math.ceil((create.data.retryAfter || 0) / 60) + ' min');
    process.exitCode = 2;
    return;
  }
  if (create.status !== 200 || !create.data.token) return;
  const admin = create.data.token;
  const code = create.data.pairCode;

  const devices = await api('/api/devices', { token: admin });
  const first = (devices.data.devices || [])[0] || {};
  check('deployed build sanitizes device names (no markup stored)',
    first.name && first.name.indexOf('<') < 0, 'name=' + JSON.stringify(first.name));

  const join = await api('/api/pair', { method: 'POST', body: { deviceName: 'live-member', platform: 'live-test', code } });
  check('pairing yields a member device', join.status === 200 && join.data.role === 'member' && !!join.data.token,
    'status=' + join.status + ' role=' + join.data.role);
  const member = join.data.token;

  const reuse = await api('/api/pair', { method: 'POST', body: { deviceName: 'live-member2', platform: 'live-test', code } });
  check('pair code is single-use on the deployed server',
    reuse.status === 410 && reuse.data.error === 'code_used', 'status=' + reuse.status + ' error=' + reuse.data.error);

  const now = new Date().toISOString();
  const memberDelete = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId: 'live-del-' + Date.now(), store: 'products', entityId: '1', kind: 'delete', ts: now, payload: null }] }
  });
  check('member delete is rejected', memberDelete.status === 200 && memberDelete.data.accepted === 0
    && memberDelete.data.rejectedCount === 1, JSON.stringify(memberDelete.data));

  const memberAccounts = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId: 'live-acc-' + Date.now(), store: 'accounts', entityId: '1', kind: 'upsert', ts: now, payload: { id: 1 } }] }
  });
  check('member cannot write admin-only stores', memberAccounts.status === 200 && memberAccounts.data.accepted === 0,
    JSON.stringify(memberAccounts.data));

  const future = '2100-01-01T00:00:00.000Z';
  const opId = 'live-prod-' + Date.now();
  const memberUpsert = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId, store: 'products', entityId: '999999', kind: 'upsert', ts: future, payload: { id: 999999, name: 'live', __role: 'admin' } }] }
  });
  check('member can write operational stores', memberUpsert.status === 200 && memberUpsert.data.accepted === 1,
    JSON.stringify(memberUpsert.data));

  // ---- سجلات أنشأها المدير لا يعدّلها العضو ----
  const adminEntityId = 'live-admin-' + Date.now();
  const adminProduct = await api('/api/ops', {
    method: 'POST', token: admin,
    body: { ops: [{ opId: adminEntityId, store: 'products', entityId: adminEntityId, kind: 'upsert', ts: now, payload: { id: adminEntityId, name: 'admin product', sellPrice: 500 } }] }
  });
  check('admin can create a product',
    adminProduct.status === 200 && adminProduct.data.accepted === 1, JSON.stringify(adminProduct.data));

  const memberEditAdmin = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId: 'live-edit-admin-' + Date.now(), store: 'products', entityId: adminEntityId, kind: 'upsert', ts: now, payload: { id: adminEntityId, name: 'tampered', sellPrice: 1 } }] }
  });
  check('member cannot modify an admin-created record',
    memberEditAdmin.status === 200 && memberEditAdmin.data.accepted === 0
    && memberEditAdmin.data.rejected[0] && memberEditAdmin.data.rejected[0].reason === 'admin_record',
    JSON.stringify(memberEditAdmin.data));

  const fieldEntityId = 'live-field-' + Date.now();
  const memberFields = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId: fieldEntityId, store: 'products', entityId: fieldEntityId, kind: 'upsert', ts: now, payload: { id: fieldEntityId, name: 'f', evilField: 'x' } }] }
  });
  check('member fields outside the store whitelist are stripped',
    memberFields.status === 200 && memberFields.data.accepted === 1
    && Array.isArray(memberFields.data.strippedFields) && memberFields.data.strippedFields.length === 1,
    JSON.stringify({ accepted: memberFields.data.accepted, stripped: memberFields.data.strippedFields }));

  const pulled = await api('/api/ops?since=0&limit=200', { token: member });
  const op = (pulled.data.ops || []).find(o => o.opId === opId);
  check('timestamps are clamped', !!op && Date.parse(op.ts) <= Date.now() + 6 * 60 * 1000, 'ts=' + (op && op.ts));
  check('__role flag is stripped for members', !!op && op.payload && op.payload.__role === undefined,
    JSON.stringify(op && op.payload));

  const memberSnap = await api('/api/snapshot', { method: 'POST', token: member, body: { payload: { products: [] } } });
  check('members cannot upload snapshots', memberSnap.status === 403, 'status=' + memberSnap.status);

  const adminSnap = await api('/api/snapshot', { method: 'POST', token: admin, body: { payload: { products: [] } } });
  check('admin snapshot upload works', adminSnap.status === 200, 'status=' + adminSnap.status);

  const unauth = await api('/api/state');
  check('unauthenticated access is rejected', unauth.status === 401, 'status=' + unauth.status);

  const evil = await api('/api/pair', { method: 'POST', origin: 'https://evil.example', body: { deviceName: 'x' } });
  check('foreign Origin rejected (same-origin policy active)',
    evil.status === 403 && evil.data.error === 'origin',
    'status=' + evil.status + ' error=' + (evil.data && evil.data.error));

  const ownOriginCall = await api('/api/health', { origin: BASE });
  check('same-origin browser requests still allowed', ownOriginCall.status === 200, 'status=' + ownOriginCall.status);

  const dash = await fetch(BASE + '/');
  const html = await dash.text();
  const csp = dash.headers.get('content-security-policy') || '';
  check('dashboard served with nonce CSP', dash.status === 200 && /script-src 'nonce-[0-9a-f]+'/.test(csp), csp.slice(0, 70));
  check('dashboard escapes fields', html.indexOf('function esc(') >= 0 && html.indexOf('${esc(d.name') >= 0
    && html.indexOf('${d.name') < 0, '');
  check('dashboard hardening headers present',
    dash.headers.get('x-content-type-options') === 'nosniff' && !!dash.headers.get('referrer-policy'), '');
  check('HSTS header present',
    (dash.headers.get('strict-transport-security') || '').indexOf('max-age=') >= 0, dash.headers.get('strict-transport-security') || '');

  const big = { id: 1, name: 'x'.repeat(600000) };
  const tooBig = await api('/api/ops', {
    method: 'POST', token: member,
    body: { ops: [{ opId: 'live-big-' + Date.now(), store: 'products', entityId: '1', kind: 'upsert', ts: now, payload: big }] }
  });
  check('oversized payload rejected without failing the batch',
    tooBig.status === 200 && tooBig.data.accepted === 0, JSON.stringify({ status: tooBig.status, accepted: tooBig.data.accepted }));

  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' live checks passed');
  if (failed.length) console.log('failed: ' + failed.map(f => f.name).join(' | '));
  process.exitCode = failed.length ? 1 : 0;
})().catch(e => {
  console.error('live test failed: ' + ((e && e.stack) || e));
  process.exitCode = 1;
});
