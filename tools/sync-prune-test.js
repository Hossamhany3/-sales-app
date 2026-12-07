// Sync pruning regression test.
// Boots sync-server/server.js with a tiny soft limit, pushes ops, takes a
// snapshot, and verifies that only snapshot-covered old ops are pruned and
// that stale cursors receive resyncRequired instead of silently losing data.
//
// Usage: node tools/sync-prune-test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 19000 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const DB_PATH = path.join(os.tmpdir(), 'sm-prune-' + Date.now() + '.db');
const ROOT = path.resolve(__dirname, '..');
const SOFT = 8;
const KEEP = 5;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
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
  const res = await fetch(BASE + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  let data = {};
  try { data = await res.json(); } catch (e) { data = {}; }
  return { status: res.status, data };
}

async function createWorkspace(name) {
  const res = await api('/api/pair', {
    method: 'POST',
    body: { deviceName: name, platform: 'test' }
  });
  if (res.status !== 200 || !res.data.token) throw new Error('pair failed: ' + JSON.stringify(res.data));
  return res.data;
}

function opsBatch(prefix, count, store, offset) {
  const now = Date.now();
  const ops = [];
  for (let i = 0; i < count; i++) {
    const id = (offset || 0) + i + 1;
    ops.push({
      opId: prefix + '-' + id,
      store,
      entityId: String(id),
      kind: 'upsert',
      ts: new Date(now - (count - i) * 1000).toISOString(),
      payload: { id: id, name: 'record ' + id }
    });
  }
  return ops;
}

/* ---------------- static wiring checks ---------------- */
const bundle = fs.readFileSync(path.join(ROOT, 'android-apk', 'www', 'index.html'), 'utf8');
const worker = fs.readFileSync(path.join(ROOT, 'sync-server', 'worker.js'), 'utf8');
const schema = fs.readFileSync(path.join(ROOT, 'sync-server', 'schema.sql'), 'utf8');
check('worker persists prune watermark', worker.indexOf('workspace_prune') !== -1
  && worker.indexOf('async function maybePruneOps') !== -1
  && worker.indexOf('async function prunedThroughFor') !== -1);
check('schema includes workspace_prune', schema.indexOf('CREATE TABLE IF NOT EXISTS workspace_prune') !== -1);
check('client handles resyncRequired', bundle.indexOf('page.resyncRequired') !== -1
  && bundle.indexOf('async function resyncFromSnapshot') !== -1
  && bundle.indexOf('function applyFullSnapshotPayload') !== -1);

/* ---------------- live server ---------------- */
(async () => {
  const child = spawn(process.execPath, ['--experimental-sqlite', 'sync-server/server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DB_PATH,
      APP_ORIGIN: '',
      DEBUG: '',
      OPS_SOFT_LIMIT: String(SOFT),
      OPS_KEEP: String(KEEP)
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d.toString(); });
  child.stderr.on('data', d => { serverLog += d.toString(); });

  try {
    const health = await waitForServer();
    check('server boots with prune limits', health && health.ok === true, JSON.stringify(health));

    const ws = await createWorkspace('prune-admin');
    const admin = ws.token;

    // 10 ops > soft 8; keep 5 ⇒ 5 oldest are pruned once a snapshot covers them.
    const push = await api('/api/ops', {
      method: 'POST', token: admin,
      body: { ops: opsBatch('p', 10, 'products', 0) }
    });
    check('ten ops accepted before snapshot', push.status === 200 && push.data.accepted === 10,
      'status=' + push.status + ' accepted=' + push.data.accepted);

    const beforeSnap = await api('/api/ops?since=0&limit=500', { token: admin });
    check('no pruning without a covering snapshot',
      !beforeSnap.data.resyncRequired && (beforeSnap.data.ops || []).length === 10,
      'ops=' + (beforeSnap.data.ops || []).length);

    const snap = await api('/api/snapshot', {
      method: 'POST', token: admin,
      body: { ts: new Date().toISOString(), kind: 'full', payload: { products: [{ id: 6, name: 'record 6' }], __meta: { at: new Date().toISOString() } } }
    });
    check('snapshot triggers pruning above the soft limit',
      snap.status === 200 && snap.data.pruned === 5 && snap.data.prunedThrough === 5,
      'status=' + snap.status + ' pruned=' + snap.data.pruned + ' through=' + snap.data.prunedThrough);

    const stale = await api('/api/ops?since=0&limit=500', { token: admin });
    check('stale cursor gets resyncRequired with watermark',
      stale.data.resyncRequired === true && stale.data.prunedThrough === 5
      && stale.data.cursor === 5 && !!stale.data.snapshot,
      JSON.stringify({ required: stale.data.resyncRequired, through: stale.data.prunedThrough, cursor: stale.data.cursor }));

    const fresh = await api('/api/ops?since=5&limit=500', { token: admin });
    check('cursor at the watermark receives only retained ops',
      !fresh.data.resyncRequired && (fresh.data.ops || []).length === 5
      && fresh.data.ops[0].seq === 6,
      'ops=' + (fresh.data.ops || []).length + ' first=' + (fresh.data.ops[0] && fresh.data.ops[0].seq));

    const latest = await api('/api/snapshot/latest', { token: admin });
    check('latest full snapshot remains available after pruning',
      latest.status === 200 && latest.data.snapshot && latest.data.snapshot.payload
      && Array.isArray(latest.data.snapshot.payload.products),
      'ts=' + (latest.data.snapshot && latest.data.snapshot.ts));

    // Second workspace with no snapshot: pruning must never run.
    const ws2 = await createWorkspace('prune-no-snap');
    const push2 = await api('/api/ops', {
      method: 'POST', token: ws2.token,
      body: { ops: opsBatch('q', 10, 'products', 0) }
    });
    check('oversized workspace without snapshot is not pruned',
      push2.data.accepted === 10 && push2.data.pruned === 0,
      'accepted=' + push2.data.accepted + ' pruned=' + push2.data.pruned);
    const pull2 = await api('/api/ops?since=0&limit=500', { token: ws2.token });
    check('workspace without pruning keeps a normal cursor',
      !pull2.data.resyncRequired && (pull2.data.ops || []).length === 10,
      'ops=' + (pull2.data.ops || []).length);

    // A new op after pruning must remain visible from the watermark.
    const after = await api('/api/ops', {
      method: 'POST', token: admin,
      body: { ops: [{ opId: 'p-11', store: 'products', entityId: '11', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 11, name: 'record 11' } }] }
    });
    check('push after pruning is accepted', after.data.accepted === 1, JSON.stringify(after.data));
    const tail = await api('/api/ops?since=5&limit=500', { token: admin });
    check('tail pull includes post-prune op', !tail.data.resyncRequired && (tail.data.ops || []).length === 6
      && tail.data.ops[5].entityId === '11',
      'ops=' + (tail.data.ops || []).length);
  } finally {
    child.kill();
    await sleep(150);
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { }
    }
  }

  const failed = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' sync-prune checks passed');
  if (failed) {
    console.log('\n--- server log ---\n' + serverLog);
    process.exit(1);
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
