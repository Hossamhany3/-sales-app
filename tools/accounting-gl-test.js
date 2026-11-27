// Phase 1a accounting engine harness: exercises the GL module injected into
// android-apk/www/index.html by prepare.js. app_fixed.html is never modified.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* accounting-engine-1a:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('accounting 1a module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('accounting 1a script anchors not found');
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

vm.runInContext(`
let chartOfAccounts = [];
let journalEntries = [];
let journalLines = [];
let generalLedger = [];
let glMeta = [];
let accounts = [{ id: 1, name: 'نقدية', type: 'cash', balance: 100 }];
let periodLockDate = null;
let saveFailures = 0;
function saveData() {
  if (saveFailures > 0) { saveFailures -= 1; throw new Error('idb_fail'); }
  return Promise.resolve();
}
function logAudit() {}
function isDateLocked() { return false; }
function __setSaveFailures(n) { saveFailures = n; }
function __resetStores() {
  chartOfAccounts.length = 0;
  journalEntries.length = 0;
  journalLines.length = 0;
  generalLedger.length = 0;
  glMeta.length = 0;
  window.__glReconciled = false;
}
`, context);

vm.runInContext(moduleCode, context);
const A = context.Accounting;

function expectThrow(label, promise, expected) {
  return promise.then(function () {
    check(label, false, 'expected rejection ' + expected);
  }, function (error) {
    check(label, String(error && error.message) === expected, String(error && error.message));
  });
}

(async function run() {
  check('module loaded', !!A && A.moduleVersion === '1a');
  check('decimal 0.1 + 0.2 = 0.30', A.decimalToMinor('0.1') + A.decimalToMinor('0.2') === 30);
  check('negative decimal', A.decimalToMinor('-12.34') === -1234);
  await expectThrow('reject >2 decimals', Promise.resolve().then(function () { A.decimalToMinor('1.001'); }), 'amount_precision');
  await expectThrow('reject invalid amount', Promise.resolve().then(function () { A.decimalToMinor('abc'); }), 'invalid_amount');

  const sale = await A.post({
    date: '2026-01-05T10:00:00.000Z', branch: 'MAIN', memo: 'بيع نقدي',
    sourceType: 'sale', sourceId: 'S-1', operationType: 'cash', actor: 'tester',
    lines: [
      { accountCode: 'ACC-1', debit: '100.00', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '100.00' },
      { accountCode: '511-COGS', debit: '40.00', credit: 0 },
      { accountCode: '114-INV', debit: 0, credit: '40.00' }
    ]
  });
  check('sale posted', !!sale && sale.status === 'posted' && A.stores().je.length === 1);
  check('four journal + four GL lines', A.stores().jl.length === 4 && A.stores().gl.length === 4);
  check('integer minor units only', A.stores().gl.every(function (r) { return Number.isInteger(r.debit) && Number.isInteger(r.credit); }));
  check('source traceability', A.stores().gl.every(function (r) { return r.sourceType === 'sale' && r.sourceId === 'S-1' && r.entryId === sale.id; }));

  const lenBeforeBad = A.stores().gl.length;
  await expectThrow('unbalanced rejected', A.post({
    sourceType: 'bad', sourceId: 'B-1', operationType: 'post',
    lines: [
      { accountCode: 'ACC-1', debit: '10.00', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '9.99' }
    ]
  }), 'unbalanced_journal');
  check('unbalanced wrote nothing', A.stores().gl.length === lenBeforeBad);

  await expectThrow('mixed debit+credit line rejected', A.post({
    sourceType: 'bad', sourceId: 'B-2', operationType: 'post',
    lines: [
      { accountCode: 'ACC-1', debit: '1', credit: '1' },
      { accountCode: '411-SAL', debit: '1', credit: '1' }
    ]
  }), 'invalid_journal_line');

  await expectThrow('unknown source rejected', A.post({
    lines: [
      { accountCode: 'ACC-1', debit: '1', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '1' }
    ]
  }), 'missing_source');

  await expectThrow('duplicate posting rejected', A.post({
    sourceType: 'sale', sourceId: 'S-1', operationType: 'cash',
    lines: [
      { accountCode: 'ACC-1', debit: '100', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '100' }
    ]
  }), 'duplicate_posting');
  check('duplicate wrote nothing', A.stores().je.length === 1);

  const originalSnapshot = JSON.stringify(A.stores().je[0]);
  const reversal = await A.reverse(sale.id, 'تصحيح');
  check('reversal posted', !!reversal && reversal.reversalOf === sale.id && A.stores().je.length === 2);
  check('posted entry immutable', JSON.stringify(A.stores().je[0]) === originalSnapshot);
  await expectThrow('duplicate reversal rejected', A.reverse(sale.id), 'duplicate_posting');

  const reconciliation = A.reconcile();
  check('GL reconciled with journal', reconciliation.ok && reconciliation.issues.length === 0
    && reconciliation.glDebitMinor === reconciliation.glCreditMinor
    && reconciliation.glDebitMinor === reconciliation.journalDebitMinor,
    JSON.stringify(reconciliation.issues));

  const statement = A.statement({ accountCode: 'ACC-1', branch: 'MAIN' });
  check('statement filters and totals', statement.lines.length === 2
    && statement.debitMinor === 10000 && statement.creditMinor === 10000 && statement.closingMinor === 0);
  check('statement exposes source document', statement.lines.every(function (l) { return l.sourceType && l.sourceId && l.entryNo; }));

  await A.post({
    date: '2026-02-01T10:00:00.000Z', branch: 'BR-2', memo: 'بيع فرع ثانٍ',
    sourceType: 'sale', sourceId: 'S-2', operationType: 'cash',
    lines: [
      { accountCode: 'ACC-1', debit: '50', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '50' }
    ]
  });
  check('statement branch filter', A.statement({ accountCode: 'ACC-1', branch: 'MAIN' }).lines.length === 2
    && A.statement({ accountCode: 'ACC-1', branch: 'BR-2' }).lines.length === 1);

  A.reconcile();
  const tb = A.buildGLTrialBalance();
  check('trial balance source is GL', tb.source === 'GL' && tb.leaves.length > 0);
  check('no plug or balancing accounts', !tb.leaves.some(function (l) { return /UNEXPLAINED|OPEN|UNALLOC|323/.test(l.code); }));
  check('trial balance balanced from GL', tb.totals.balanced === true && tb.totals.difference === 0
    && tb.totals.unexplained === 0 && tb.totals.debit === tb.totals.credit, JSON.stringify(tb.totals));

  const glLenBeforeFail = A.stores().gl.length;
  context.__setSaveFailures(1);
  await expectThrow('save failure blocks posting', A.post({
    sourceType: 'sale', sourceId: 'S-fail', operationType: 'cash',
    lines: [
      { accountCode: 'ACC-1', debit: '10', credit: 0 },
      { accountCode: '411-SAL', debit: 0, credit: '10' }
    ]
  }), 'idb_fail');
  check('save failure leaves no partial GL rows', A.stores().gl.length === glLenBeforeFail
    && !A.stores().meta.some(function (m) { return m.id === 'sale|S-fail|cash'; }));

  context.__setSaveFailures(1);
  const concurrent = await Promise.allSettled([
    A.post({
      sourceType: 'sale', sourceId: 'C-fail', operationType: 'cash',
      lines: [{ accountCode: 'ACC-1', debit: '10', credit: 0 }, { accountCode: '411-SAL', debit: 0, credit: '10' }]
    }),
    A.post({
      sourceType: 'sale', sourceId: 'C-ok', operationType: 'cash',
      lines: [{ accountCode: 'ACC-1', debit: '20', credit: 0 }, { accountCode: '411-SAL', debit: 0, credit: '20' }]
    })
  ]);
  check('interrupted posting does not affect next posting', concurrent[0].status === 'rejected'
    && concurrent[1].status === 'fulfilled'
    && A.stores().gl.length === glLenBeforeFail + 2
    && A.stores().meta.some(function (m) { return m.id === 'sale|C-ok|cash'; })
    && !A.stores().meta.some(function (m) { return m.id === 'sale|C-fail|cash'; }));

  context.__resetStores();
  const added = await A.migrate();
  check('migration is additive with backup marker', added >= 10
    && !!context.localStorage.getItem('__accounting_migration_snapshot_v1__')
    && A.stores().coa.some(function (a) { return a.code === '114-INV'; }));
  check('migration source metadata present', A.stores().coa.every(function (a) { return !!a.source && !!a.code; }));

  check('bundle DB version 8', html.indexOf('const DB_VERSION = 8;') !== -1);
  check('bundle mirrors new stores', html.indexOf("lsSet('glMeta', JSON.stringify(glMeta));") !== -1);
  check('bundle sync append-only stores', html.indexOf('journalEntries: 1, journalLines: 1, generalLedger: 1, glMeta: 1') !== -1);
  check('bundle native backup hook', html.indexOf('__gl1aAutoWrapped') !== -1);
  check('app_fixed.html untouched by harness', !moduleCode.includes('app_fixed.html ='));

  console.log('\n' + passed + '/' + (passed + failed) + ' accounting 1a checks passed');
  process.exit(failed ? 1 : 0);
})().catch(function (error) {
  console.error(error && error.stack || error);
  process.exit(1);
});
