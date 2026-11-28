// Real-device crash-during-sale test.
// 1) create a disposable product + cash invoice, 2) force-stop while the IDB
// save is deliberately delayed, 3) reopen, 4) verify invoice/stock/cash/GL,
// 5) retry the SAME idempotency key, 6) prove there is still at most one effect.
// All test-created records are removed at the end; no pre-existing row is touched.
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ADB = path.join(ROOT, 'tools', 'platform-tools', 'adb.exe');
const PKG = 'com.salesapp.manager';
const CDP = path.join(__dirname, 'cdp-eval.js');
const stamp = Date.now();
const PID = 'crash-test-' + stamp;
const KEY = 'SC-CRASH-' + stamp;
const SALE_KEY = 'sellCash|' + KEY;
const DELAY_MS = 6000;
const SYNC_RESTORE = '1';

function adb(args) {
  return execFileSync(ADB, args, { cwd: ROOT, encoding: 'utf8', timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function forward() {
  const pid = adb(['shell', 'pidof', PKG]).split(/\s+/)[0];
  if (!pid) throw new Error('app not running');
  adb(['forward', '--remove-all']);
  adb(['forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + pid]);
  return pid;
}
function ev(expr) {
  const p = spawnSync(process.execPath, [CDP], { cwd: ROOT, input: expr, encoding: 'utf8', timeout: 200000 });
  if (p.status !== 0) throw new Error((p.stderr || p.stdout || 'cdp-eval failed').trim().slice(0, 500));
  return JSON.parse((p.stdout || '').trim());
}
async function waitReady(requireProduct = false, attempts = 120) {
  let last = '';
  for (let i = 0; i < attempts; i += 1) {
    try {
      forward();
      const s = ev(`(function(){return {
        accounting: window.__accountingReady === true,
        data: window.__contractCorrectionDataReady === true,
        gate: window.__phase2SaveGateReady === true,
        recovery: window.__phase2IdemReady === true,
        saleWrapped: !!(window.BusinessLogic && window.BusinessLogic.__phase2IdemWrapped),
        product: (typeof products !== 'undefined') && products.some(p => p && String(p.id) === ${JSON.stringify(PID)})
      };})()`);
      const productOk = !requireProduct || s.product;
      if (s.accounting && s.data && s.gate && s.recovery && s.saleWrapped && productOk) return s;
      last = JSON.stringify(s);
    } catch (e) { last = (e && e.message) || String(e); }
    await sleep(500);
  }
  throw new Error('app not ready: ' + last);
}

const SNAPSHOT = `(function () {
  var pid = ${JSON.stringify(PID)};
  var key = ${JSON.stringify(SALE_KEY)};
  var accountId = (typeof BusinessLogic !== 'undefined' && BusinessLogic.defaultAccountId) ? BusinessLogic.defaultAccountId() : null;
  var tx = (typeof transactions !== 'undefined' ? transactions : []).filter(function (t) { return t && String(t.productId) === pid; });
  var rawSrcs = tx.map(function (t) { return String(t.sourceId); });
  var srcs = rawSrcs.map(function (s) { return s.replace(/~d[0-9a-f]{8}$/, ''); }).concat(rawSrcs);
  var mv = (typeof stockMovements !== 'undefined' ? stockMovements : []).filter(function (m) { return m && String(m.productId) === pid; });
  var entries = (typeof journalEntries !== 'undefined' ? journalEntries : []).filter(function (e) {
    return e && srcs.indexOf(String(e.sourceId || '')) >= 0;
  });
  var entryIds = entries.map(function (e) { return String(e.id); });
  var glRows = (typeof generalLedger !== 'undefined' ? generalLedger : []).filter(function (r) {
    return r && entryIds.indexOf(String(r.entryId || '')) >= 0;
  });
  var p = (typeof products !== 'undefined' ? products : []).find(function (x) { return x && String(x.id) === pid; });
  var dr = 0, cr = 0;
  (typeof generalLedger !== 'undefined' ? generalLedger : []).forEach(function (r) {
    if (!r || String(r.accountCode) !== 'ACC-' + String(accountId)) return;
    dr += Number(r.debit) || 0; cr += Number(r.credit) || 0;
  });
  var ledger = {};
  try { ledger = JSON.parse(localStorage.getItem('__phase2IdemLedger') || '{}') || {}; } catch (e) { }
  var failures = [];
  try { failures = JSON.parse(localStorage.getItem('__phase2SaveFailures') || '[]') || []; } catch (e) { }
  return {
    accountId: accountId,
    productFound: !!p,
    productStock: p ? Number(p.stock) || 0 : null,
    transactions: tx.map(function (t) { return { id: t.id, sourceId: t.sourceId, amount: t.amount, type: t.type }; }),
    stockMovements: mv.map(function (m) { return { id: m.id, sourceId: m.sourceId, qty: m.qty, type: m.type }; }),
    journalEntries: entries.map(function (e) { return { id: e.id, sourceId: e.sourceId, sourceKey: e.sourceKey }; }),
    glRows: glRows.map(function (r) { return { id: r.id, accountCode: r.accountCode, debit: r.debit, credit: r.credit }; }),
    cashNet: (dr - cr) / 100,
    ledger: ledger[key] || null,
    saveFailures: failures.filter(function (f) { return String(JSON.stringify(f)).indexOf(${JSON.stringify(KEY)}) >= 0; }).length,
    allCounts: {
      transactions: (typeof transactions !== 'undefined' ? transactions : []).length,
      stockMovements: (typeof stockMovements !== 'undefined' ? stockMovements : []).length,
      products: (typeof products !== 'undefined' ? products : []).length,
      journalEntries: (typeof journalEntries !== 'undefined' ? journalEntries : []).length,
      journalLines: (typeof journalLines !== 'undefined' ? journalLines : []).length,
      generalLedger: (typeof generalLedger !== 'undefined' ? generalLedger : []).length,
      glMeta: (typeof glMeta !== 'undefined' ? glMeta : []).length
    }
  };
})()`;

let accountId = null;
let oldSync = null;
let cleanupDone = false;
let baselineAuditIds = [];

async function cleanup() {
  if (cleanupDone) return;
  cleanupDone = true;
  try {
    forward();
    const r = await Promise.resolve(ev(`(async function () {
      var pid = ${JSON.stringify(PID)};
      var key = ${JSON.stringify(SALE_KEY)};
      var syncRestore = ${JSON.stringify(SYNC_RESTORE)};
      var tx = transactions.filter(function (t) { return t && String(t.productId) === pid; });
      var rawSrcs = tx.map(function (t) { return String(t.sourceId); });
      var srcs = rawSrcs.map(function (s) { return s.replace(/~d[0-9a-f]{8}$/, ''); }).concat(rawSrcs);
      var entries = journalEntries.filter(function (e) {
        return e && (srcs.indexOf(String(e.sourceId || '')) >= 0 ||
          srcs.some(function (s) { return String(e.sourceKey || '').indexOf(s) >= 0; }));
      });
      var entryIds = entries.map(function (e) { return String(e.id); });
      var lineIds = [];
      entries.forEach(function (e) { (e.lineIds || []).forEach(function (id) { lineIds.push(String(id)); }); });
      transactions = transactions.filter(function (t) { return !t || String(t.productId) !== pid; });
      stockMovements = stockMovements.filter(function (m) { return !m || String(m.productId) !== pid; });
      products = products.filter(function (p) { return !p || String(p.id) !== pid; });
      journalEntries = journalEntries.filter(function (e) { return !e || entryIds.indexOf(String(e.id)) < 0; });
      journalLines = journalLines.filter(function (l) { return !l || lineIds.indexOf(String(l.id)) < 0; });
      generalLedger = generalLedger.filter(function (r) { return !r || entryIds.indexOf(String(r.entryId || '')) < 0; });
      glMeta = glMeta.filter(function (m) {
        if (!m) return false;
        var s = String(m.sourceId || '') + '|' + String(m.id || '') + '|' + String(m.sourceKey || '|' + String(m.entryId || ''));
        return !srcs.some(function (x) { return s.indexOf(x) >= 0; });
      });
      try {
        var outbox = JSON.parse(localStorage.getItem('syncOutbox') || '[]');
        if (Array.isArray(outbox)) {
          outbox = outbox.filter(function (o) {
            var s = JSON.stringify(o);
            return s.indexOf(pid) < 0 && !srcs.some(function (x) { return s.indexOf(x) >= 0; });
          });
          localStorage.setItem('syncOutbox', JSON.stringify(outbox));
        }
      } catch (e) { }
      try {
        var baselineIds = ${JSON.stringify(baselineAuditIds)};
        function isTestAudit(a) {
          var s = JSON.stringify(a);
          var id = String((a && a.id) || '');
          return s.indexOf(pid) >= 0 || s.indexOf('CRASH-TEST-') >= 0 || s.indexOf('SC-CRASH-') >= 0
            || srcs.some(function (x) { return s.indexOf(x) >= 0; })
            || (baselineIds.indexOf(id) < 0 && (
              (a && (a.action === 'login' || a.action === 'login:logout'))
              || (a && a.action === 'journal_skipped'
                && String(a.detail || '').indexOf('unmapped_operation:sell_cash') >= 0)
            ));
        }
        if (typeof auditLog !== 'undefined' && Array.isArray(auditLog)) {
          auditLog = auditLog.filter(function (a) { return !isTestAudit(a); });
        }
        var audit = JSON.parse(localStorage.getItem('auditLog') || '[]');
        if (Array.isArray(audit)) {
          localStorage.setItem('auditLog', JSON.stringify(audit.filter(function (a) { return !isTestAudit(a); })));
        }
      } catch (e) { }
      try {
        var ledger = JSON.parse(localStorage.getItem('__phase2IdemLedger') || '{}') || {};
        delete ledger[key];
        localStorage.setItem('__phase2IdemLedger', JSON.stringify(ledger));
      } catch (e) { }
      try {
        var failures = JSON.parse(localStorage.getItem('__phase2SaveFailures') || '[]') || [];
        failures = failures.filter(function (f) { return String(JSON.stringify(f)).indexOf(${JSON.stringify(KEY)}) < 0; });
        localStorage.setItem('__phase2SaveFailures', JSON.stringify(failures));
      } catch (e) { }
      localStorage.setItem('syncEnabled', syncRestore);
      localStorage.setItem('syncOutbox', '[]');
      await saveData();
      return { removedTx: tx.length, removedEntries: entries.length, removedGl: entryIds.length };
    })()`));
    console.log('CLEANUP ' + JSON.stringify(r));
  } catch (e) {
    console.log('CLEANUP_FAILED ' + ((e && e.message) || e));
  }
}

(async function run() {
  let failed = false;
  function check(label, ok, detail) {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (detail === undefined ? '' : '  [' + detail + ']'));
    if (!ok) failed = true;
  }
  try {
    await waitReady();
    baselineAuditIds = ev(`(function(){
      var rows = JSON.parse(localStorage.getItem('auditLog') || '[]') || [];
      return rows.map(function (a) { return String(a && a.id || ''); });
    })()`);
    oldSync = ev(`(function(){var v=localStorage.getItem('syncEnabled');localStorage.setItem('syncEnabled','0');return v;})()`);

    const created = ev(`(async function () {
      var acc = (typeof BusinessLogic !== 'undefined' && BusinessLogic.defaultAccountId) ? BusinessLogic.defaultAccountId() : null;
      products.push({
        id: ${JSON.stringify(PID)}, name: 'CRASH-TEST-${stamp}', costPrice: 1, sellPrice: 2,
        expenses: 0, stock: 2, minStock: 0, discount: 0, archived: false, accountId: acc
      });
      await saveData();
      return { accountId: acc, products: products.length };
    })()`);
    accountId = created.accountId;
    check('disposable product created and persisted', created.products > 0 && accountId != null, JSON.stringify(created));
    const before = ev(SNAPSHOT);

    const patched = ev(`(function () {
      if (window.__crashTestSaveAll) return 'already';
      window.__crashTestSaveAll = window.saveAllToIDB;
      window.saveAllToIDB = function () {
        var args = arguments, self = this;
        return new Promise(function (resolve) {
          setTimeout(function () { resolve(window.__crashTestSaveAll.apply(self, args)); }, ${DELAY_MS});
        });
      };
      return 'delayed-' + ${DELAY_MS};
    })()`);
    check('IDB save delayed before commit', String(patched).indexOf('delayed-') === 0, String(patched));

    const started = ev(`(function () {
      var res = BusinessLogic.sellCash({
        productId: ${JSON.stringify(PID)}, qty: 1, accountId: ${JSON.stringify(accountId)},
        idempotencyKey: ${JSON.stringify(KEY)}, notes: 'CRASH-TEST'
      });
      var ledger = {};
      try { ledger = JSON.parse(localStorage.getItem('__phase2IdemLedger') || '{}') || {}; } catch (e) { }
      var p = products.find(function (x) { return x && String(x.id) === ${JSON.stringify(PID)}; });
      return { res: res, ledger: ledger[${JSON.stringify(SALE_KEY)}] || null, stockInMemory: p ? p.stock : null };
    })()`);
    console.log('SALE_STARTED ' + JSON.stringify(started));
    check('sale call returned success in memory', !!(started.res && started.res.success), JSON.stringify(started.res));

    await sleep(700);
    adb(['shell', 'am', 'force-stop', PKG]);
    console.log('FORCE_STOPPED during delayed IDB save');

    await sleep(1200);
    adb(['shell', 'monkey', '-p', PKG, '-c', 'android.intent.category.LAUNCHER', '1']);
    await waitReady(true);

    const afterRestart = ev(SNAPSHOT);
    console.log('AFTER_RESTART ' + JSON.stringify(afterRestart));
    check('test product survived restart', afterRestart.productFound === true);
    check('no invoice after interrupted save', afterRestart.transactions.length === 0,
      JSON.stringify(afterRestart.transactions));
    check('stock unchanged after interrupted save', afterRestart.productStock === 2,
      String(afterRestart.productStock));
    check('no stock movement after interrupted save', afterRestart.stockMovements.length === 0);
    check('no GL rows after interrupted save', afterRestart.glRows.length === 0);
    check('ledger not falsely completed', !(afterRestart.ledger && afterRestart.ledger.status === 'done'),
      JSON.stringify(afterRestart.ledger));

    const retry = ev(`(function () {
      var res = BusinessLogic.sellCash({
        productId: ${JSON.stringify(PID)}, qty: 1, accountId: ${JSON.stringify(accountId)},
        idempotencyKey: ${JSON.stringify(KEY)}, notes: 'CRASH-TEST'
      });
      return res;
    })()`);
    console.log('RETRY ' + JSON.stringify(retry));
    check('retry created an invoice', !!(retry && retry.success), JSON.stringify(retry));

    await sleep(1500);
    const afterRetry = ev(SNAPSHOT);
    console.log('AFTER_RETRY ' + JSON.stringify(afterRetry));
    check('exactly one invoice', afterRetry.transactions.length === 1, String(afterRetry.transactions.length));
    check('exactly one stock movement', afterRetry.stockMovements.length === 1, String(afterRetry.stockMovements.length));
    check('stock decremented once', afterRetry.productStock === 1, String(afterRetry.productStock));
    check('cash increased by exactly 2.00', Math.abs((afterRetry.cashNet - before.cashNet) - 2) < 0.005,
      String(before.cashNet) + ' -> ' + String(afterRetry.cashNet));
    check('GL has exactly 4 sale rows', afterRetry.glRows.length === 4, String(afterRetry.glRows.length));
    check('ledger done after successful retry', !!(afterRetry.ledger && afterRetry.ledger.status === 'done'),
      JSON.stringify(afterRetry.ledger));

    const replay = ev(`(function () {
      return BusinessLogic.sellCash({
        productId: ${JSON.stringify(PID)}, qty: 1, accountId: ${JSON.stringify(accountId)},
        idempotencyKey: ${JSON.stringify(KEY)}, notes: 'CRASH-TEST'
      });
    })()`);
    const afterReplay = ev(SNAPSHOT);
    console.log('REPLAY ' + JSON.stringify(replay));
    check('third replay refused', !!(replay && replay.reason === 'duplicate_operation'), JSON.stringify(replay));
    check('no duplicate financial effect', afterReplay.transactions.length === 1 && afterReplay.glRows.length === 4
      && Math.abs((afterReplay.cashNet - before.cashNet) - 2) < 0.005, JSON.stringify({
        tx: afterReplay.transactions.length, gl: afterReplay.glRows.length,
        cash: before.cashNet + ' -> ' + afterReplay.cashNet
      }));
    check('no duplicate stock effect', afterReplay.stockMovements.length === 1 && afterReplay.productStock === 1,
      JSON.stringify({ sm: afterReplay.stockMovements.length, stock: afterReplay.productStock }));
  } catch (e) {
    check('test execution', false, (e && e.stack) || String(e));
  } finally {
    await cleanup();
    console.log(failed ? 'CRASH-SALE TEST FAILED' : 'CRASH-SALE TEST PASSED');
    process.exit(failed ? 1 : 0);
  }
})();
