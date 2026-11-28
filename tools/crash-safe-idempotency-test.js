// Node harness for the crash-during-save idempotency contract:
// the ledger must stay pending until saveData settles, then become done;
// a failed save without a committed source becomes retryable; a committed
// source is never retried; boot recovery heals stale interrupted entries.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const startMark = '<script>\n/* phase2-save-gate:';
const start = html.indexOf(startMark);
if (start < 0) throw new Error('phase2 save gate script not found');
const bodyStart = html.indexOf('>', start) + 1;
const end = html.indexOf('</script>', bodyStart);
if (end < 0) throw new Error('phase2 save gate closing tag not found');
const gateCode = html.slice(bodyStart, end);

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

function makeIdb(rows) {
  return {
    open() {
      const req = {};
      setTimeout(function () {
        req.result = {
          transaction() {
            return {
              objectStore() {
                return {
                  getAll() {
                    const g = {};
                    setTimeout(function () {
                      g.result = rows.slice();
                      if (typeof g.onsuccess === 'function') g.onsuccess();
                    }, 0);
                    return g;
                  }
                };
              },
              onabort: null
            };
          },
          close() { }
        };
        if (typeof req.onsuccess === 'function') req.onsuccess();
      }, 0);
      return req;
    }
  };
}

function makeEnv(opts) {
  opts = opts || {};
  const store = Object.assign({}, opts.store || {});
  const shown = [];
  const deferreds = [];
  const memoryTx = Array.isArray(opts.memoryTx) ? opts.memoryTx.slice() : [];
  const idbRows = Array.isArray(opts.idbRows) ? opts.idbRows.slice() : [];

  let ctx;
  ctx = {
    console, Promise, Error, JSON, Date, Array, String, Number, Object, Boolean, undefined,
    setTimeout, clearTimeout,
    indexedDB: makeIdb(idbRows),
    transactions: memoryTx,
    localStorage: {
      getItem: k => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    showToast: (message, type) => { shown.push({ message, type: type || 'success' }); },
    saveData: function () {
      const d = {};
      d.promise = new Promise((res, rej) => { d.resolve = res; d.reject = rej; });
      deferreds.push(d);
      return d.promise;
    },
    AndroidBridge: {
      dbSet: () => true, dbRemove: () => true, dbClear: () => true,
      dbSetBatch: () => '{"ok":true}'
    },
    BusinessLogic: {
      sellCash: (o) => {
        ctx.saveData();
        return { success: true, transactionId: 'tx-' + o.idempotencyKey,
          sourceId: String(o.idempotencyKey) + '-src' };
      },
      recordInstallmentPayment: () => ({ success: true, transactionId: 'p1', sourceId: 'p1' }),
      recordSlotPayment: () => ({ success: true, transactionId: 's1', sourceId: 's1' }),
      recordArabonPayment: () => ({ success: true, transactionId: 'a1', sourceId: 'a1' }),
      recordMerchantPaymentIn: () => ({ success: true, transactionId: 'mi1', sourceId: 'mi1' }),
      recordMerchantPaymentOut: () => ({ success: true, transactionId: 'mo1', sourceId: 'mo1' })
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(gateCode, ctx);
  return { ctx, shown, store, deferreds, idbRows };
}
function ledger(e, key) {
  return JSON.parse(e.store.__phase2IdemLedger || '{}')['sellCash|' + key] || null;
}
function sell(e, key) {
  return e.ctx.BusinessLogic.sellCash({ idempotencyKey: key, productId: 1, qty: 1 });
}

(async function run() {
  check('gate installed with crash-safe ledger', html.includes('function finalizeSale(')
    && html.includes('window.__phase2IdemRecover')
    && html.includes('window.__phase2IdemReady'));

  // 1) Save still pending: ledger must not be done yet.
  let e = makeEnv();
  check('boot recovery gate starts closed', e.ctx.__phase2IdemReady === false);
  const originalSave = e.ctx.saveData;
  const r1 = sell(e, 'K1');
  check('sale returns success synchronously', !!(r1 && r1.success));
  check('save wrapper restored after call', e.ctx.saveData === originalSave);
  check('ledger pending while save is in flight', !!(ledger(e, 'K1') && ledger(e, 'K1').status === 'in_progress'),
    JSON.stringify(ledger(e, 'K1')));
  check('pending ledger stores sourceId', !!(ledger(e, 'K1') && ledger(e, 'K1').result
    && ledger(e, 'K1').result.sourceId === 'K1-src'), JSON.stringify(ledger(e, 'K1')));
  check('retry blocked while pending', sell(e, 'K1').reason === 'duplicate_operation');
  e.idbRows.push({ id: 't-commit-1', sourceId: 'K1-src' });
  e.deferreds[0].resolve();
  await tick();
  check('ledger done after save resolves', !!(ledger(e, 'K1') && ledger(e, 'K1').status === 'done'),
    JSON.stringify(ledger(e, 'K1')));
  check('retry refused after commit', sell(e, 'K1').reason === 'duplicate_operation');

  // 2) Save rejected and nothing committed: retry must be allowed.
  e = makeEnv({ idbRows: [] });
  sell(e, 'K2');
  e.deferreds[0].reject(new Error('idb_save_failed'));
  await tick(40);
  check('failed uncommitted save becomes retryable', !!(ledger(e, 'K2') && ledger(e, 'K2').status === 'failed'),
    JSON.stringify(ledger(e, 'K2')));
  check('retry after failed save succeeds', sell(e, 'K2').success === true);

  // 3) Save rejected but source already in IDB: never retry.
  e = makeEnv({ idbRows: [{ id: 't1', sourceId: 'K3-src' }] });
  sell(e, 'K3');
  e.deferreds[0].reject(new Error('native_kv_write_failed'));
  await tick(40);
  check('committed source stays done after mirror failure', !!(ledger(e, 'K3') && ledger(e, 'K3').status === 'done'),
    JSON.stringify(ledger(e, 'K3')));
  check('committed source not retried', sell(e, 'K3').reason === 'duplicate_operation');

  // 4) Boot recovery heals an interrupted ledger entry with no committed effect.
  e = makeEnv({
    store: {
      __phase2IdemLedger: JSON.stringify({
        'sellCash|K4': { status: 'in_progress', at: Date.now(), result: { sourceId: 'ghost-src' } },
        'sellCash|K5': { status: 'in_progress', at: Date.now(), result: { sourceId: 'real-src' } }
      })
    },
    memoryTx: [{ id: 't2', sourceId: 'real-src' }]
  });
  check('stale key blocked until boot recovery completes', sell(e, 'K4').reason === 'duplicate_operation');
  const changed = await e.ctx.__phase2IdemRecover();
  e.ctx.__phase2IdemReady = true;
  check('boot recovery changed two stale entries', changed === 2, String(changed));
  check('ghost source marked failed on boot', !!(ledger(e, 'K4') && ledger(e, 'K4').status === 'failed'),
    JSON.stringify(ledger(e, 'K4')));
  check('committed source marked done on boot', !!(ledger(e, 'K5') && ledger(e, 'K5').status === 'done'),
    JSON.stringify(ledger(e, 'K5')));
  check('ghost source retryable after boot', sell(e, 'K4').success === true);
  check('committed source blocked after boot', sell(e, 'K5').reason === 'duplicate_operation');

  console.log('\n' + passed + '/' + (passed + failed) + ' crash-safe idempotency checks passed');
  if (failed) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
