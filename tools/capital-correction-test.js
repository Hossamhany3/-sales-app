// Verify the opening-stock capital correction against the real device backup:
// capital returns to the cash/bank opening balances, the paying accounts are
// credited, old rows are preserved, and 1د reconciliation stays clean.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'android-apk', 'www', 'index.html'), 'utf8');
const marker = '/* accounting-engine-1a:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('accounting 1a module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('accounting 1a script anchors not found');
const moduleCode = html.slice(html.indexOf('>', openAt) + 1, closeAt);

const backupPath = path.join(root, 'tools', 'device-backup-after-correction.json');
const raw = fs.readFileSync(backupPath);
let text = raw.toString(raw[0] === 255 && raw[1] === 254 ? 'utf16le' : 'utf8');
text = text.replace(/^\uFEFF/, '');
const backup = JSON.parse(text);
function arr(key) {
  const value = backup[key];
  if (Array.isArray(value)) return value;
  try { return JSON.parse(value || '[]'); } catch (e) { return []; }
}

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
function netOf(gl, code) {
  let dr = 0, cr = 0;
  gl.forEach(function (r) {
    if (!r || String(r.accountCode) !== String(code)) return;
    dr += Number(r.debit) || 0;
    cr += Number(r.credit) || 0;
  });
  return (dr - cr) / 100;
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

const names = ['chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta',
  'accounts', 'transactions', 'products', 'merchantSales', 'merchantPurchases', 'partners',
  'stockMovements', 'installments', 'arabonSales'];
let prelude = '';
names.forEach(function (name) {
  prelude += 'let ' + name + ' = ' + JSON.stringify(arr(name)) + ';\n';
});
prelude += `
let openingCapital = 0;
let periodLockDate = null;
let saveCalls = 0;
let auditRows = [];
function saveData() { saveCalls += 1; return Promise.resolve(); }
function logAudit(action, area, ref, detail) {
  auditRows.push({ action: action, area: area, ref: ref, detail: detail });
}
function isDateLocked() { return false; }
`;
vm.runInContext(prelude, context);
vm.runInContext(moduleCode, context);
const A = context.Accounting;

(async function run() {
  check('accounting module loaded', !!A && typeof A.openingStockCapitalCorrectionPlan === 'function');

  const plan = A.openingStockCapitalCorrectionPlan();
  check('capital correction plan exists', !!plan);
  if (!plan) { console.log('\n' + passed + '/' + (passed + failed) + ' checks passed'); process.exit(1); }

  check('correction total 221130.00', plan.totalMinor === 22113000, String(plan.totalMinor));
  check('sourceKey stable', plan.sourceKey === 'opening-stock-capital-correction|legacy-cash-funded|v1', plan.sourceKey);
  check('capital is debited', plan.rows[0].accountCode === '311-CAP' && plan.rows[0].debit === 22113000,
    JSON.stringify(plan.rows[0]));
  const cashCredits = plan.rows.slice(1);
  check('cash split 138050 / 83080', cashCredits.length === 2
    && cashCredits.some(function (r) { return r.accountCode === 'ACC-1795106167761' && r.credit === 13805000; })
    && cashCredits.some(function (r) { return r.accountCode === 'ACC-1795106276761' && r.credit === 8308000; }),
    JSON.stringify(cashCredits));
  const rowDr = plan.rows.reduce(function (s, r) { return s + r.debit; }, 0);
  const rowCr = plan.rows.reduce(function (s, r) { return s + r.credit; }, 0);
  check('adjustment rows balanced', rowDr === rowCr && rowDr === plan.totalMinor);

  const futurePlans = A.journalPlansFor({}, {
    sourceType: 'opening_stock', sourceId: 'unit-test', type: 'purchase',
    amount: 1000, accountId: 1795106167761
  }, true);
  check('new opening-stock template credits cash', futurePlans.length === 1
    && futurePlans[0].lines.some(function (l) { return l.accountCode === 'ACC-1795106167761' && l.credit === 1000; })
    && !futurePlans[0].lines.some(function (l) { return l.accountCode === '311-CAP'; }),
    JSON.stringify(futurePlans));

  const before = A.reconcileLegacy();
  const missing = (before.issues || []).filter(function (i) {
    return i.code === 'MISSING_GL' && String(i.ref).indexOf(plan.sourceKey) !== -1;
  });
  const otherBefore = (before.issues || []).filter(function (i) {
    return !(i.code === 'MISSING_GL' && String(i.ref).indexOf(plan.sourceKey) !== -1);
  });
  check('reconciliation detects missing adjustment', missing.length === 1,
    JSON.stringify(before.issues || []).slice(0, 300));
  check('no other reconciliation issue before', otherBefore.length === 0,
    JSON.stringify(otherBefore).slice(0, 300));

  check('capital before 504130', Math.abs(netOf(A.stores().gl, '311-CAP') + 504130) < 0.005,
    String(netOf(A.stores().gl, '311-CAP')));

  const entry = await A.post({
    sourceType: plan.sourceType,
    sourceId: plan.sourceId,
    operationType: plan.operationType,
    sourceKey: plan.sourceKey,
    date: plan.date,
    branch: 'MAIN',
    memo: 'تسوية تمويل المخزون الافتتاحي',
    actor: 'system',
    lines: plan.rows.map(function (r) {
      return { accountCode: r.accountCode, debit: A.minorToAmount(r.debit), credit: A.minorToAmount(r.credit) };
    })
  });
  check('adjustment posted once', !!entry && !!entry.id && entry.sourceKey === plan.sourceKey);

  const after = A.reconcileLegacy();
  check('reconciliation clean after post', after.stop === false && after.balanced === true
    && after.glBalanced === true && after.unexplained === 0 && (after.issues || []).length === 0,
    JSON.stringify(after.issues || []).slice(0, 300));

  let duplicate = null;
  try {
    await A.post({
      sourceType: plan.sourceType, sourceId: plan.sourceId, operationType: plan.operationType,
      sourceKey: plan.sourceKey,
      lines: plan.rows.map(function (r) {
        return { accountCode: r.accountCode, debit: A.minorToAmount(r.debit), credit: A.minorToAmount(r.credit) };
      })
    });
  } catch (e) { duplicate = e; }
  check('duplicate posting refused', !!duplicate && String(duplicate.message) === 'duplicate_posting',
    duplicate && duplicate.message);

  // New activity must not change the one-time expected adjustment.
  arr('transactions').push({
    id: 'unit-future', type: 'purchase', amount: 5000, accountId: 1795106167761,
    sourceType: 'opening_stock', sourceId: 'unit-future'
  });
  const frozen = A.openingStockCapitalCorrectionPlan();
  check('expected plan frozen after post', frozen.totalMinor === 22113000, String(frozen.totalMinor));

  const gl = A.stores().gl;
  check('capital now 283000', Math.abs(netOf(gl, '311-CAP') + 283000) < 0.005, String(netOf(gl, '311-CAP')));
  check('cash الخزنة now 32000', Math.abs(netOf(gl, 'ACC-1795106167761') - 32000) < 0.005,
    String(netOf(gl, 'ACC-1795106167761')));
  check('cash المشرق now 66915', Math.abs(netOf(gl, 'ACC-1795106276761') - 66915) < 0.005,
    String(netOf(gl, 'ACC-1795106276761')));
  check('bank الاهلي unchanged 37180.06', Math.abs(netOf(gl, 'ACC-1795106193859') - 37180.06) < 0.005,
    String(netOf(gl, 'ACC-1795106193859')));
  check('inventory unchanged 54240', Math.abs(netOf(gl, '114-INV') - 54240) < 0.005,
    String(netOf(gl, '114-INV')));

  const tb = A.buildGLTrialBalance();
  check('GL totals still balanced', tb.totals.balanced === true && tb.totals.difference === 0,
    JSON.stringify(tb.totals));

  console.log('\n' + passed + '/' + (passed + failed) + ' capital correction checks passed');
  if (failed) process.exit(1);
})().catch(function (e) {
  console.error(e);
  process.exit(1);
});
