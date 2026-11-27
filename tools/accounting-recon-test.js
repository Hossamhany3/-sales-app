// Phase 1d harness: read-only reconciliation report extracted from the
// generated bundle. No store, file, or production data is modified.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* accounting-engine-1a:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('accounting module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('accounting script anchors not found');
const moduleCode = html.slice(html.indexOf('>', openAt) + 1, closeAt);

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const storage = {};
const context = {
  console: { log() {}, warn() {}, error() {} },
  localStorage: {
    getItem(key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null; },
    setItem(key, value) { storage[key] = String(value); },
    removeItem(key) { delete storage[key]; }
  },
  Date, Math, Number, String, Array, Object, JSON, Boolean, RegExp, Set,
  isFinite, parseInt, parseFloat, Error, Promise
};
context.window = context;
vm.createContext(context);

let legacyCalls = 0;
vm.runInContext(`
let chartOfAccounts = [];
let journalEntries = [];
let journalLines = [];
let generalLedger = [];
let glMeta = [];
let accounts = [];
let transactions = [];
let stockMovements = [];
let merchantSales = [];
let merchantPurchases = [];
let periodLockDate = null;
function saveData() { return Promise.resolve(); }
function logAudit() {}
function isDateLocked() { return false; }
function __resetGL() {
  chartOfAccounts.length = 0;
  journalEntries.length = 0;
  journalLines.length = 0;
  generalLedger.length = 0;
  glMeta.length = 0;
  window.__glReconciled = false;
}
function __snapshot() {
  return JSON.stringify({
    je: journalEntries, jl: journalLines, gl: generalLedger, meta: glMeta, coa: chartOfAccounts
  });
}
window.BusinessLogic = {
  registeredOpenings: function () { window.__legacyCalls = (window.__legacyCalls || 0) + 1; return { capital: 0, seed: 1000, openingStock: 80, total: 1080 }; },
  unexplainedDiagnostics: function () { return [{ code: 'NONE' }]; }
};
`, context);

vm.runInContext(moduleCode, context);
const A = context.Accounting;

const fixture = {
  openingCapital: 0,
  accounts: [{ id: 7, name: 'نقدية', type: 'cash', balance: 1000 }],
  stockMovements: [{ id: 'SM1', sourceType: 'opening_stock', qty: 2, unitCost: 40 }],
  transactions: [{
    id: 'tx1', type: 'expense', amount: '10.00', accountId: 7,
    sourceType: 'expense', sourceId: 'T1', operationType: 'create', date: '2026-05-01T10:00:00.000Z'
  }]
};

async function post(key, sourceType, sourceId, operationType, lines) {
  return A.postSync({
    sourceType: sourceType, sourceId: sourceId, operationType: operationType,
    sourceKey: key, date: '2026-05-01T10:00:00.000Z', branch: 'MAIN', lines: lines
  });
}

async function fullGL() {
  context.__resetGL();
  await post('opening|legacy-account|7|seed', 'opening', '7', 'legacy-account', [
    { accountCode: 'ACC-7', debit: '1000.00', credit: 0 },
    { accountCode: '311-CAP', debit: 0, credit: '1000.00' }
  ]);
  await post('opening|opening_stock|SM1|stock', 'opening', 'SM1', 'opening_stock', [
    { accountCode: '114-INV', debit: '80.00', credit: 0 },
    { accountCode: '311-CAP', debit: 0, credit: '80.00' }
  ]);
  await post('expense|T1|create|expense', 'expense', 'T1', 'create', [
    { accountCode: '521-EXP', debit: '10.00', credit: 0 },
    { accountCode: 'ACC-7', debit: 0, credit: '10.00' }
  ]);
  A.reconcile();
}

(async function run() {
  check('reconciler exported', typeof A.reconcileLegacy === 'function'
    && typeof context.__runAccountingReconciliation === 'function');

  await fullGL();
  const before = context.__snapshot();
  const okReport = A.reconcileLegacy(fixture);
  check('reconciler is read-only', context.__snapshot() === before
    && context.localStorage.getItem('__accounting_migration_snapshot_v1__') === null);
  check('fully explained dataset passes', okReport.balanced === true
    && okReport.stop === false && okReport.migrationAllowed === true
    && okReport.unexplained === 0 && okReport.issues.length === 0,
    JSON.stringify({ issues: okReport.issues, unexplained: okReport.unexplained,
      expected: okReport.expected, actual: okReport.actual }));
  check('documented sources only', okReport.sources.length === 3
    && okReport.sources.every(function (s) {
      return /^(opening:|legacy-transaction:|legacy-merchant-)/.test(s.source);
    })
    && okReport.sources.some(function (s) { return s.source === 'opening:legacy-account'; })
    && okReport.sources.some(function (s) { return s.source === 'opening:opening_stock'; }));
  check('legacy diagnostics attached read-only', !!okReport.legacyRegisteredOpenings
    && Array.isArray(okReport.legacyDiagnostics) && context.__legacyCalls === 1);

  context.__glReconciled = false;
  const restarted = A.reconcileLegacy(fixture);
  check('restart-safe GL consistency flag', restarted.glBalanced === true
    && restarted.balanced === true && restarted.unexplained === 0);

  const stored = context.__runAccountingReconciliation(fixture);
  check('global runner stores report', stored === context.__accountingReconciliation
    && stored.migrationAllowed === true);

  context.__resetGL();
  await post('opening|legacy-account|7|seed', 'opening', '7', 'legacy-account', [
    { accountCode: 'ACC-7', debit: '1000.00', credit: 0 },
    { accountCode: '311-CAP', debit: 0, credit: '1000.00' }
  ]);
  await post('opening|opening_stock|SM1|stock', 'opening', 'SM1', 'opening_stock', [
    { accountCode: '114-INV', debit: '80.00', credit: 0 },
    { accountCode: '311-CAP', debit: 0, credit: '80.00' }
  ]);
  A.reconcile();
  const missing = A.reconcileLegacy(fixture);
  check('missing GL entry stops migration', missing.stop === true
    && missing.migrationAllowed === false && missing.unexplained === 20
    && missing.issues.some(function (i) { return i.code === 'MISSING_GL'; }),
    JSON.stringify(missing.issues));

  await fullGL();
  await post('unknown|mystery|post', 'unknown', 'mystery', 'post', [
    { accountCode: 'ACC-7', debit: '5.00', credit: 0 },
    { accountCode: '411-SAL', debit: 0, credit: '5.00' }
  ]);
  A.reconcile();
  const unknown = A.reconcileLegacy(fixture);
  check('unknown GL source stops migration', unknown.stop === true
    && unknown.unexplained === 10
    && unknown.issues.some(function (i) { return i.code === 'UNEXPECTED_GL_SOURCE' && i.ref === 'unknown|mystery|post'; }),
    JSON.stringify(unknown.issues));

  await fullGL();
  const double = A.reconcileLegacy({
    openingCapital: 100,
    accounts: [{ id: 7, name: 'نقدية', type: 'cash', balance: 50 }],
    transactions: [], stockMovements: []
  });
  check('double opening source stops migration', double.stop === true
    && double.issues.some(function (i) { return i.code === 'ACC_DOUBLE_OPENING'; }));

  await fullGL();
  const unmapped = A.reconcileLegacy({
    openingCapital: 0, accounts: [], stockMovements: [],
    transactions: [{ id: 'x1', type: 'mystery_operation', amount: 5, accountId: 7,
      sourceType: 'mystery', sourceId: 'M1', operationType: 'create' }]
  });
  check('unmapped legacy operation documented and stopped', unmapped.stop === true
    && unmapped.skipped.some(function (s) { return s.code === 'UNMAPPED_OPERATION'; })
    && unmapped.issues.some(function (i) { return i.code === 'UNMAPPED_LEGACY_OPERATION'; }));

  await fullGL();
  context.Accounting.stores().gl[0].debit += 1;
  const broken = A.reconcileLegacy(fixture);
  check('GL–journal mismatch stops migration', broken.stop === true
    && broken.issues.some(function (i) { return i.code === 'GL_JOURNAL_MISMATCH'; })
    && A.reconcile().ok === false);

  context.__resetGL();
  const backfill = await A.backfillLegacyGL(fixture);
  check('protected backfill posts only documented plans', backfill.added === 3
    && backfill.plans === 3 && backfill.reconcile.ok === true
    && backfill.after.migrationAllowed === true && backfill.after.issues.length === 0,
    JSON.stringify(backfill.after));
  const replay = await A.backfillLegacyGL(fixture);
  check('backfill replay adds no duplicates', replay.added === 0 && replay.skipped.length === 3
    && replay.after.migrationAllowed === true);
  let blocked = false;
  try {
    await A.backfillLegacyGL({
      openingCapital: 0, accounts: [], stockMovements: [],
      transactions: [{ id: 'x2', type: 'mystery', amount: 5, accountId: 7,
        sourceType: 'mystery', sourceId: 'M2', operationType: 'create' }]
    });
  } catch (e) { blocked = String(e.message || e).indexOf('backfill_blocked:') === 0; }
  check('backfill refuses unmapped sources', blocked);

  check('bundle 1d reconciliation markers', html.indexOf('function buildReconciliationReport') !== -1
    && html.indexOf('reconcileLegacy: buildReconciliationReport') !== -1
    && html.indexOf('window.__runAccountingReconciliation') !== -1
    && html.indexOf('function backfillLegacyGL') !== -1
    && html.indexOf('window.__backfillAccountingGL') !== -1);

  console.log('\n' + passed + '/' + (passed + failed) + ' accounting 1d reconciliation checks passed');
  process.exit(failed ? 1 : 0);
})().catch(function (error) {
  console.error(error && error.stack || error);
  process.exit(1);
});
