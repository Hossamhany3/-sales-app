// Phase 2هـ harness: outbox ops are retained on partial server acceptance.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* ==================== المزامنة بين الأجهزة (سجل عمليات) ==================== */';
const start = html.indexOf(marker);
if (start < 0) throw new Error('sync IIFE not found');
const scriptEnd = html.indexOf('</script>', start);
const close = html.lastIndexOf('})();', scriptEnd);
if (close < 0) throw new Error('sync IIFE end not found');
// Expose internals for the harness only; the generated bundle is not modified.
const code = html.slice(start, close)
  + 'window.__phase2Test = { pushOutbox: pushOutbox, outbox: outbox, saveOutbox: saveOutbox, cfg: cfg };\n})();';

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

function makeEnv(acceptedValues) {
  const store = {
    syncEnabled: '1',
    syncToken: 'test-token',
    syncDeviceId: 'test-device',
    syncUrl: 'https://example.invalid',
    syncRole: 'member',
    syncCursor: '0',
    syncOutbox: JSON.stringify([
      { opId: 'op-1', store: 'transactions', entityId: '1', kind: 'upsert', ts: '1', payload: { id: 1 } },
      { opId: 'op-2', store: 'products', entityId: '2', kind: 'upsert', ts: '2', payload: { id: 2 } }
    ]),
    syncFailures: '[]'
  };
  const calls = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Promise, JSON, Date, Array, String, Number, Object, Boolean, Math, undefined,
    setTimeout: function () { return 0; },
    clearTimeout: function () {},
    setInterval: function () { return 0; },
    localStorage: {
      getItem: k => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }
    },
    fetch: function (url, opts) {
      const body = JSON.parse(opts.body || '{}');
      calls.push({ url, method: opts.method, opIds: (body.ops || []).map(o => o.opId) });
      const value = acceptedValues.shift();
      return Promise.resolve({
        ok: value !== 'http_error',
        status: value === 'http_error' ? 500 : 200,
        json: () => Promise.resolve(value === 'http_error' ? { error: 'boom' } : { accepted: value, cursor: 99 })
      });
    },
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    showToast: function () {},
    saveData: function () { return Promise.resolve(); },
    alert: function () {},
    navigator: { onLine: true },
    AndroidBridge: { getPlatform: () => 'android' }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, store, calls, api: ctx.__phase2Test };
}

(async function () {
  check('ack harness available', html.includes("recordSyncFailure('partial_accept', batch.length, accepted)"));

  // Full acceptance drains the batch.
  let e = makeEnv([2]);
  await e.api.pushOutbox();
  check('full accept drains outbox', JSON.parse(e.store.syncOutbox).length === 0,
    e.store.syncOutbox);
  check('full accept writes no failure', JSON.parse(e.store.syncFailures).length === 0);

  // Partial acceptance retains every op and bumps attempts.
  e = makeEnv([1, 1]);
  await e.api.pushOutbox();
  let remaining = JSON.parse(e.store.syncOutbox);
  check('partial accept retains ops', remaining.length === 2, String(remaining.length));
  check('partial accept bumps attempts', remaining.every(o => Number(o.__phase2Attempts) >= 1));
  let failures = JSON.parse(e.store.syncFailures);
  check('partial accept recorded', failures.length >= 1 && failures[0].reason === 'partial_accept');

  // Missing accepted field is treated as partial, not as success.
  e = makeEnv([undefined]);
  await e.api.pushOutbox();
  remaining = JSON.parse(e.store.syncOutbox);
  check('missing accepted retains ops', remaining.length === 2, String(remaining.length));
  check('missing accepted recorded', JSON.parse(e.store.syncFailures).some(f => f.accepted === -1));

  // Retry after partial accept: same op ids are sent again (server dedupes by op_id).
  e = makeEnv([1, 2]);
  await e.api.pushOutbox();
  await e.api.pushOutbox();
  check('retry resends same op ids', e.calls.length === 2
    && JSON.stringify(e.calls[0].opIds) === JSON.stringify(e.calls[1].opIds));
  check('retry eventually drains', JSON.parse(e.store.syncOutbox).length === 0);
  check('no token in failure log', !/test-token/.test(e.store.syncFailures));

  check('native uses separate push/pull cursor', fs.readFileSync(
    'android-apk/src/com/salesapp/manager/SyncManager.java', 'utf8'
  ).includes('pushOutbox(db, baseUrl, token);'));

  console.log('\n' + passed + '/' + (passed + failed) + ' phase 2هـ outbox checks passed');
  process.exitCode = failed ? 1 : 0;
})().catch(err => {
  console.error('phase 2هـ harness failed: ' + String(err && err.stack || err));
  process.exitCode = 1;
});
