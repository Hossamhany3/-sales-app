// Phase 2ب harness: success toasts wait for durable save; native KV failures surface.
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
const tick = () => new Promise(r => setTimeout(r, 5));

function makeEnv(opts) {
  opts = opts || {};
  const shown = [];
  const store = opts.store || {};
  const deferreds = [];
  const bridgeCalls = [];
  const ctx = {
    console, Promise, Error, JSON, Date, Array, String, Number, Object, Boolean, undefined,
    setTimeout, clearTimeout,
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
      dbSet: (k, v) => { bridgeCalls.push(['dbSet', k]); return opts.dbSetFails ? false : true; },
      dbRemove: () => true,
      dbClear: () => true,
      dbSetBatch: () => opts.batchFails ? '{"ok":false,"error":"test"}' : '{"ok":true}'
    },
    BusinessLogic: {
      sellCash: (o) => ({ success: true, transactionId: 't1', sourceId: o.idempotencyKey || 'auto' }),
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
  return { ctx, shown, store, deferreds, bridgeCalls };
}

(async function () {
  check('gate installed', html.includes('/* phase2-save-gate:')
    && html.includes('window.__phase2SaveGateReady = true;'));
  check('boot repairs gated', html.includes('/* phase2-save-safety: generated boot repairs gated */'));

  // 1) toast without any save flushes on next tick
  let e = makeEnv();
  check('gate ready flag', e.ctx.__phase2SaveGateReady === true);
  e.ctx.showToast('عادي');
  check('standalone toast held until tick', e.shown.length === 0);
  await tick();
  check('standalone toast shown after tick', e.shown.length === 1 && e.shown[0].message === 'عادي');

  // 2) toast then synchronous save: held until save resolves
  e = makeEnv();
  e.ctx.showToast('تم بيع X');
  e.ctx.saveData();
  await tick();
  check('success toast held while save pending', e.shown.length === 0, JSON.stringify(e.shown));
  e.deferreds[0].resolve(undefined);
  await tick();
  check('success toast shown after save resolves', e.shown.length === 1
    && e.shown[0].message === 'تم بيع X');

  // 3) save rejects: success toast dropped, failure recorded, no token
  e = makeEnv();
  e.ctx.showToast('تم تحصيل X');
  const p = e.ctx.saveData();
  e.deferreds[0].reject(new Error('idb_save_failed'));
  let rejected = null;
  try { await p; } catch (err) { rejected = err; }
  await tick();
  check('rejected save propagates', !!rejected && rejected.message === 'idb_save_failed');
  check('success toast dropped on failure', e.shown.length === 0, JSON.stringify(e.shown));
  const failures = JSON.parse(e.store['__phase2SaveFailures'] || '[]');
  check('failure recorded durably', failures.length === 1
    && failures[0].reason === 'save_rejected');
  check('failure record has no token', !/token|syncToken/i.test(JSON.stringify(failures)));

  // 4) native KV write fails although save resolved
  e = makeEnv({ dbSetFails: true });
  e.ctx.showToast('تم صرف X');
  const p2 = e.ctx.saveData();
  e.ctx.AndroidBridge.dbSet('products', '[]');
  e.deferreds[0].resolve(undefined);
  let kvErr = null;
  try { await p2; } catch (err) { kvErr = err; }
  await tick();
  check('native KV failure rejects save', !!kvErr && kvErr.message === 'native_kv_write_failed',
    kvErr && kvErr.message);
  check('native KV failure drops success toast', !e.shown.some(t => t.message === 'تم صرف X'));
  check('native KV failure shows error toast', e.shown.some(t => t.type === 'error'));
  const f2 = JSON.parse(e.store['__phase2SaveFailures'] || '[]');
  check('native KV failure recorded', f2.some(f => f.reason === 'native_kv_write_failed'));

  // 5) dbSetBatch failure path
  e = makeEnv({ batchFails: true });
  const p3 = e.ctx.saveData();
  e.ctx.AndroidBridge.dbSetBatch('{}');
  e.deferreds[0].resolve(undefined);
  let batchErr = null;
  try { await p3; } catch (err) { batchErr = err; }
  check('dbSetBatch failure rejects save', !!batchErr && batchErr.message === 'native_kv_write_failed');

  // 6) error toasts are immediate
  e = makeEnv();
  e.ctx.showToast('خطأ صريح', 'error');
  check('error toast immediate', e.shown.length === 1 && e.shown[0].type === 'error');

  // 7) two concurrent saves: flush only after both settle
  e = makeEnv();
  e.ctx.showToast('عملية أولى');
  const a = e.ctx.saveData();
  e.ctx.showToast('عملية ثانية');
  const b = e.ctx.saveData();
  await tick();
  check('both toasts held while two saves pending', e.shown.length === 0);
  e.deferreds[0].resolve(undefined);
  await tick();
  check('first save alone does not flush queued toasts', e.shown.length === 0, JSON.stringify(e.shown));
  e.deferreds[1].resolve(undefined);
  await tick();
  check('queued success toasts flush after last save', e.shown.length === 2, JSON.stringify(e.shown));
  await a; await b;

  // 8) Phase 2ج idempotency: double click, resend, restart, distinct intent.
  e = makeEnv();
  const firstSale = e.ctx.BusinessLogic.sellCash({ productId: 7, qty: 1, idempotencyKey: 'SC-7-1000' });
  const secondSale = e.ctx.BusinessLogic.sellCash({ productId: 7, qty: 1, idempotencyKey: 'SC-7-1000' });
  check('first sale succeeds', firstSale.success === true);
  check('double-click sale refused', secondSale.success === false && secondSale.reason === 'duplicate_operation');
  check('duplicate warning shown', e.shown.some(t => /مُسجّلة مسبقاً/.test(t.message)));
  const distinctSale = e.ctx.BusinessLogic.sellCash({ productId: 7, qty: 1, idempotencyKey: 'SC-7-1001' });
  check('distinct sale allowed', distinctSale.success === true);

  // Restart: same persisted ledger, fresh runtime.
  const restart = makeEnv({ store: e.store });
  const afterRestart = restart.ctx.BusinessLogic.sellCash({ productId: 7, qty: 1, idempotencyKey: 'SC-7-1000' });
  check('restarted app refuses same key', afterRestart.success === false && afterRestart.reason === 'duplicate_operation');

  // Payment resend: stable fields produce the same key.
  const pay1 = e.ctx.BusinessLogic.recordInstallmentPayment({ installmentId: 12, amount: 250, accountId: 1, idempotencyKey: 'PAY-12-250' });
  const pay2 = e.ctx.BusinessLogic.recordInstallmentPayment({ installmentId: 12, amount: 250, accountId: 1, idempotencyKey: 'PAY-12-250' });
  const pay3 = e.ctx.BusinessLogic.recordInstallmentPayment({ installmentId: 12, amount: 250, accountId: 1 });
  check('unkeyed legitimate payment allowed', pay3.success === true);
  check('first payment succeeds', pay1.success === true);
  check('payment resend refused', pay2.success === false && pay2.reason === 'duplicate_operation');
  const ledger = JSON.parse(e.store['__phase2IdemLedger'] || '{}');
  check('ledger records done operations', Object.keys(ledger).some(k => k.indexOf('sellCash|SC-7-1000') === 0)
    && Object.keys(ledger).some(k => k.indexOf('recordInstallmentPayment|') === 0));
  check('no token in idempotency ledger', !/test-token/.test(JSON.stringify(ledger)));

  console.log('\n' + passed + '/' + (passed + failed) + ' phase 2ب/ج save-gate checks passed');
  process.exitCode = failed ? 1 : 0;
})().catch(err => {
  console.error('phase 2ب harness failed: ' + String(err && err.stack || err));
  process.exitCode = 1;
});
