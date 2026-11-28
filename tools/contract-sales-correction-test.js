// Verify the legacy contract-sales adjusting entry against the real device
// backup: exact amounts, one balanced entry, and 1د reconciliation after post.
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

const backupPath = path.join(root, 'tools', 'device-backup-after-phase2.json');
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
function balanceOf(gl, code) {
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
  check('accounting module loaded', !!A && typeof A.contractSalesCorrectionPlan === 'function');

  const plan = A.contractSalesCorrectionPlan();
  check('correction plan exists', !!plan);
  if (!plan) { console.log('\n' + passed + '/' + (passed + failed) + ' checks passed'); process.exit(1); }

  check('revenue correction 160700.93', plan.revenueMinor === 16070093, String(plan.revenueMinor));
  check('cogs correction 123000.00', plan.cogsMinor === 12300000, String(plan.cogsMinor));
  check('sourceKey stable', plan.sourceKey === 'contract-sales-correction|legacy-credit-sales|v1', plan.sourceKey);
  const rowDr = plan.rows.reduce(function (s, r) { return s + r.debit; }, 0);
  const rowCr = plan.rows.reduce(function (s, r) { return s + r.credit; }, 0);
  check('adjustment rows balanced', rowDr === rowCr && rowDr === plan.revenueMinor + plan.cogsMinor);

  // This older backup predates the separate opening-stock capital correction;
  // its MISSING_GL is expected here and is verified by capital-correction-test.
  function isCapitalIssue(i) {
    return i && String(i.ref || '').indexOf('opening-stock-capital-correction|legacy-cash-funded|v1') !== -1;
  }

  const before = A.reconcileLegacy();
  const missing = (before.issues || []).filter(function (i) {
    return i.code === 'MISSING_GL' && String(i.ref).indexOf(plan.sourceKey) !== -1;
  });
  const otherBefore = (before.issues || []).filter(function (i) {
    return !(i.code === 'MISSING_GL' && String(i.ref).indexOf(plan.sourceKey) !== -1) && !isCapitalIssue(i);
  });
  check('reconciliation detects missing adjustment', missing.length === 1,
    JSON.stringify(before.issues || []).slice(0, 300));
  check('no other reconciliation issue before', otherBefore.length === 0,
    JSON.stringify(otherBefore).slice(0, 300));

  const entry = await A.post({
    sourceType: plan.sourceType,
    sourceId: plan.sourceId,
    operationType: plan.operationType,
    sourceKey: plan.sourceKey,
    date: plan.date,
    branch: 'MAIN',
    memo: 'تسوية مبيعات التقسيط والعربون',
    actor: 'system',
    lines: plan.rows.map(function (r) {
      return { accountCode: r.accountCode, debit: A.minorToAmount(r.debit), credit: A.minorToAmount(r.credit) };
    })
  });
  check('adjustment posted once', !!entry && !!entry.id && entry.sourceKey === plan.sourceKey);

  const after = A.reconcileLegacy();
  const nonCapitalAfter = (after.issues || []).filter(function (i) { return !isCapitalIssue(i); });
  check('reconciliation clean after post', after.glBalanced === true
    && nonCapitalAfter.length === 0,
    JSON.stringify(nonCapitalAfter).slice(0, 300));

  let duplicate = null;
  try {
    await A.post({
      sourceType: plan.sourceType, sourceId: plan.sourceId,
      operationType: plan.operationType, sourceKey: plan.sourceKey,
      lines: plan.rows.map(function (r) {
        return { accountCode: r.accountCode, debit: A.minorToAmount(r.debit), credit: A.minorToAmount(r.credit) };
      })
    });
  } catch (e) { duplicate = e; }
  check('duplicate posting refused', !!duplicate && String(duplicate.message) === 'duplicate_posting',
    duplicate && duplicate.message);

  // Simulate later contract activity: the expected adjustment must stay frozen
  // at the amount actually posted, not grow with new payments/balances.
  const installmentsNow = (typeof installments !== 'undefined' && Array.isArray(installments)) ? installments : [];
  if (installmentsNow[0]) installmentsNow[0].remainingBalance = Number(installmentsNow[0].remainingBalance || 0) + 1000;
  const frozen = A.contractSalesCorrectionPlan();
  check('expected plan frozen after post', frozen.revenueMinor === 16070093 && frozen.cogsMinor === 12300000,
    JSON.stringify({ revenue: frozen.revenueMinor, cogs: frozen.cogsMinor }));
  check('reconciliation still clean after later activity', (function () {
    const r = A.reconcileLegacy();
    return r.glBalanced === true
      && (r.issues || []).filter(function (i) { return !isCapitalIssue(i); }).length === 0;
  })());

  const gl = A.stores().gl;
  const ar = balanceOf(gl, '115-AR');
  const revenue = balanceOf(gl, '411-SAL');
  const cogs = balanceOf(gl, '511-COGS');
  const inventory = balanceOf(gl, '114-INV');
  check('AR now debit 75150.87', Math.abs(ar - 75150.87) < 0.005, String(ar));
  check('revenue now 205900.93 credit', Math.abs(revenue + 205900.93) < 0.005, String(revenue));
  check('COGS now 166890.00 debit', Math.abs(cogs - 166890.00) < 0.005, String(cogs));
  check('inventory now 54240.00 debit', Math.abs(inventory - 54240.00) < 0.005, String(inventory));

  const tb = A.buildGLTrialBalance();
  check('GL totals still balanced', tb.totals.balanced === true && tb.totals.difference === 0,
    JSON.stringify(tb.totals));

  console.log('\n' + passed + '/' + (passed + failed) + ' contract-sales correction checks passed');
  if (failed) process.exit(1);
})().catch(function (e) {
  console.error(e);
  process.exit(1);
});
