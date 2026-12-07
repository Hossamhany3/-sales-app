// Phase 2أ harness: real generated saveData() must fail closed when IDB does.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const start = html.indexOf('async function saveData() {');
if (start < 0) throw new Error('saveData not found in generated bundle');
let depth = 0, end = -1;
for (let i = html.indexOf('{', start); i < html.length; i += 1) {
  if (html[i] === '{') depth += 1;
  else if (html[i] === '}') { depth -= 1; if (depth === 0) { end = i + 1; break; } }
}
if (end < 0) throw new Error('saveData closing brace not found');
const saveCode = html.slice(start, end);

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

function run(idbResult) {
  const writes = [];
  const toasts = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Error, JSON, String, Number, Array, Object, Boolean, undefined,
    setTimeout: function() { return -1; }, // dummy - real setTimeout may be called by code
    clearTimeout: function() {},
    saveAllToIDB: async function () {
      if (idbResult instanceof Error) throw idbResult;
      return idbResult;
    },
    lsSet: function (k, v) { writes.push({ k, v }); },
    showToast: function (m, type) { toasts.push({ m, type }); },
    checkStorageBudget: function () {},
    updateStorageInfo: function () { return {}; },
    renderDashboard: function () {},
    scheduleDriveSync: function () {},
    document: { getElementById: function () { return null; } }
  };
  ctx.window = ctx;
  const prelude = [
    'var products=[],merchants=[],transactions=[],installments=[],msgTemplates={},merchantSales=[],',
    'merchantPayments=[],merchantPurchases=[],merchantPaymentsOut=[],partners=[],accounts=[],',
    'stockMovements=[],arabonSales=[],employees=[],recurringExpenses=[],auditLog=[],',
    'stocktakeSessions=[],voidLog=[],expenseCategories=[],incomeCategories=[],settlementEvents=[],',
    'settlementLedger=[],chartOfAccounts=[],',
    'journalEntries=[],journalLines=[],generalLedger=[],glMeta=[],receiptSeq=0,openingCapital=0,',
    'periodLockDate="",fiscalClosings=[];'
  ].join('');
  vm.createContext(ctx);
  vm.runInContext(prelude + saveCode, ctx);
  return { promise: ctx.saveData(), writes, toasts };
}

(async function () {
  check('fail-closed source present', html.includes("if (__phase2IdbOk !== true) throw new Error('idb_save_failed');"));
  check('legacy rewrites frozen', html.includes('/* phase2-save-safety: legacy rewrites frozen by default */')
    && html.includes('if (window.__phase2AllowLegacyRepairs === true)'));

  const ok = run(true);
  await ok.promise;
  check('success writes mirrors only after IDB true', ok.writes.length === 31, String(ok.writes.length));
  check('success does not show error toast', ok.toasts.length === 0);

  let rejected = null;
  let fail = null;
  try { fail = run(false); await fail.promise; } catch (e) { rejected = e; }
  check('IDB false rejects saveData', !!rejected && rejected.message === 'idb_save_failed',
    rejected && rejected.message);
  check('IDB false leaves mirrors untouched', fail && fail.writes.length === 0,
    fail ? String(fail.writes.length) : 'no run');
  check('IDB false shows explicit error toast', fail && fail.toasts.some(t => t.type === 'error'
    && String(t.m).includes('لم تُحفظ العملية')));

  const boom = new Error('idb_transaction_aborted');
  let thrown = null, fail2 = null;
  try { fail2 = run(boom); await fail2.promise; } catch (e) { thrown = e; }
  check('IDB exception rethrown unchanged', !!thrown && thrown.message === 'idb_transaction_aborted',
    thrown && thrown.message);
  check('IDB exception leaves mirrors untouched', fail2 && fail2.writes.length === 0);

  console.log('\n' + passed + '/' + (passed + failed) + ' phase 2a save checks passed');
  process.exitCode = failed ? 1 : 0;
})().catch(e => {
  console.error('phase 2a harness failed: ' + String(e && e.stack || e));
  process.exitCode = 1;
});
