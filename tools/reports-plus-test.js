// reports-plus-v1 harness: exercises the reports module math and the export/print
// hooks without a device. Runs against the generated bundle (www/index.html).
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const bundlePath = path.join(ROOT, 'android-apk', 'www', 'index.html');
if (!fs.existsSync(bundlePath)) throw new Error('generated bundle missing — run the build first');
const html = fs.readFileSync(bundlePath, 'utf8');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const marker = '/* reports-plus-v1:';
const at = html.indexOf(marker);
check('module present in bundle', at >= 0);
if (at < 0) process.exit(1);
const open = html.lastIndexOf('<script>', at);
const close = html.indexOf('</script>', at);
const moduleCode = html.slice(html.indexOf('>', open) + 1, close);

// ── stubs ─────────────────────────────────────────────────────────────
const storage = {};
const noop = () => {};
function fakeEl() {
  const el = {
    style: {}, dataset: {}, innerHTML: '', textContent: '', className: '', id: '',
    children: [], firstChild: null, nextSibling: null, parentNode: null,
    addEventListener: noop, appendChild: noop, insertBefore: noop, remove: noop,
    setAttribute: noop, focus: noop, querySelector: () => null, querySelectorAll: () => []
  };
  return el;
}
let rangeFrom = null;
let rangeTo = null;
let incResult = { revenue: 0, cogs: 0, expenses: 0, interestProfit: 0, totalDiscounts: 0, ownerDrawings: 0, stocktake: 0, totalCommissions: 0, grossProfit: 0, operatingProfit: 0, netProfit: 0, grossMargin: 0, netMargin: 0 };
let tbResult = { source: 'GL', totals: { difference: 0, unexplained: 0, balanced: true } };
let downloadArgs = null;

const context = {
  console: { log() {}, warn() {}, error() {} },
  localStorage: {
    getItem(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
    setItem(k, v) { storage[k] = String(v); },
    removeItem(k) { delete storage[k]; }
  },
  document: {
    readyState: 'complete',
    body: fakeEl(),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => fakeEl(),
    addEventListener: noop,
    removeEventListener: noop
  },
  performance: { now: () => Date.now() },
  Date, Math, Number, String, Array, Object, JSON, Boolean, RegExp, Set, Map,
  isFinite, parseInt, parseFloat, Error, Promise, setTimeout: noop
};
context.window = context;
vm.createContext(context);

vm.runInContext(`
var transactions = [];
var installments = [];
var products = [];
var accounts = [];
var merchantSales = [];
var merchantPurchases = [];
var arabonSales = [];
var employees = [];
var stockMovements = [];
var merchants = [];
var stocktakeSessions = [];
window.__branchId = 'main';
function getDateRange() { return { from: __from, to: __to }; }
function inRange(d, r) {
  if (!r.from && !r.to) return true;
  if (!d) return false;
  var x = new Date(d);
  if (isNaN(x.getTime())) return false;
  if (r.from && x < r.from) return false;
  if (r.to && x > r.to) return false;
  return true;
}
function computeIncomeStatement() { return JSON.parse(JSON.stringify(__inc)); }
function getFinancials() { return { equity: __equity, cash: 0, bank: 0, vodafone: 0, liquid: 0 }; }
function saveData() { return Promise.resolve(); }
function switchBranch() {}
function downloadCSV(filename, header, rows) { __capture(filename, header, rows); }
function getCommissionRows() { return []; }
function getTotalCommissions() { return 0; }
function installmentInterestEarnedAt() { return 0; }
function categoryNatureOf(kind, cat) { return /سلفي|جمعي|مسحوب/.test(String(cat || '')) ? 'drawings' : 'expense'; }
function showToast() {}
function showError() {}
function openReportDetail() {}
function renderReportTab() {}
function esc(v) { return String(v == null ? '' : v); }
function reportPeriodLabel() { return 'period'; }
var BusinessLogic = {
  buildTrialBalance: function () { return JSON.parse(JSON.stringify(__tb)); },
  accountBalance: function (id) { return 0; },
  receivablesTotal: function () { return __ar; },
  stockValue: function () { return 0; },
  merchantBalanceParts: function () { return { balance: 0 }; },
  recordUnitCost: function (o) { return Number(o && o.unitCost) || 0; }
};
window.__from = null;
window.__to = null;
window.__inc = ${JSON.stringify(incResult)};
window.__tb = ${JSON.stringify(tbResult)};
window.__equity = 0;
window.__capture = function (filename, header, rows) { __download = { filename: filename, header: header, rows: rows }; };
var __download = null;
var __ar = 0;
`, context);

// wire mutable state
context.__from = null;
context.__to = null;
vm.runInContext(moduleCode, context);

function setInc(patch) {
  const inc = Object.assign({ revenue: 0, cogs: 0, expenses: 0, interestProfit: 0, totalDiscounts: 0, ownerDrawings: 0, stocktake: 0, totalCommissions: 0, grossProfit: 0, operatingProfit: 0, netProfit: 0, grossMargin: 0, netMargin: 0 }, patch);
  vm.runInContext('window.__inc = ' + JSON.stringify(inc) + ';', context);
}
function run(code) { return vm.runInContext(code, context); }

check('module initialised', run('!!window.__reportsPlusV1'));
check('build version matches version.json', (() => {
  const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'android-apk', 'version.json'), 'utf8'));
  return !!info.version && info.version === run('window.__repMetaRows()[4][1]');
})(), run('window.__repMetaRows()[4][1]'));

// meta rows
setInc({});
vm.runInContext("localStorage.setItem('branches.v1', JSON.stringify([{ id: 'main', name: 'الرئيسي' }]));", context);
let meta = run('window.__repMetaRows("قائمة الدخل")');
check('meta rows carry branch', meta.some((r) => r[0] === 'الفرع' && r[1] === 'الرئيسي'), JSON.stringify(meta));
check('meta rows carry period and stamp', meta.some((r) => r[0] === 'الفترة') && meta.some((r) => r[0] === 'تاريخ التصدير'));
check('meta rows carry verification state', meta.some((r) => r[0] === 'حالة المطابقة' && /متوازن/.test(r[1])));

vm.runInContext("window.__tb = { source: 'GL', totals: { difference: 25, unexplained: 5, balanced: false } };", context);
meta = run('window.__repMetaRows("x")');
check('unbalanced trial balance marks export', meta.some((r) => r[0] === 'حالة المطابقة' && /غير مُتحقق/.test(r[1])), JSON.stringify(meta));
vm.runInContext("window.__tb = { source: 'GL', totals: { difference: 0, unexplained: 0, balanced: true } };", context);

// comparison ranges
vm.runInContext("window.__from = new Date('2026-01-01T00:00:00'); window.__to = new Date('2026-01-31T23:59:59');", context);
const cmp = run('window.__repCompareRanges()');
check('previous period ends right before current start', new Date(cmp.previous.to).getFullYear() === 2025
  && new Date(cmp.previous.to).getMonth() === 11 && new Date(cmp.previous.to).getDate() === 31, JSON.stringify(cmp.previous));
check('same period last year shifted one year', new Date(cmp.lastYear.from).getFullYear() === 2025
  && new Date(cmp.lastYear.from).getMonth() === 0 && new Date(cmp.lastYear.from).getDate() === 1, JSON.stringify(cmp.lastYear));
const lengthPrev = new Date(cmp.previous.to) - new Date(cmp.previous.from);
check('previous period keeps the same span', lengthPrev === (new Date('2026-01-31T23:59:59') - new Date('2026-01-01T00:00:00')), String(lengthPrev));
check('no range means no comparison', (() => {
  vm.runInContext('window.__from = null; window.__to = null;', context);
  return run('window.__repCompareRanges().previous') === null;
})());

// memoisation
vm.runInContext("window.__from = new Date('2026-02-01T00:00:00'); window.__to = new Date('2026-02-28T23:59:59');", context);
setInc({ netProfit: 700 });
run('computeIncomeStatement()');
run('computeIncomeStatement()');
check('income statement memoised', run('window.__repPerf.incomeHits') === 1 && run('window.__repPerf.incomeMisses') === 1,
  JSON.stringify(run('window.__repPerf')));
run('saveData()');
run('computeIncomeStatement()');
check('cache invalidated on saveData', run('window.__repPerf.incomeMisses') >= 2, JSON.stringify(run('window.__repPerf')));

// cash bridge arithmetic
vm.runInContext('transactions.length = 0; accounts.length = 0; installments.length = 0; merchantSales.length = 0; merchantPurchases.length = 0; arabonSales.length = 0;', context);
vm.runInContext("accounts.push({ id: 1, name: 'خزينة', type: 'cash' });", context);
setInc({ netProfit: 1000 });
let bridge = run('window.__repBridge()');
check('bridge expects profit with no cash', Math.abs(bridge.expected - 1000) < 0.01 && Math.abs(bridge.residual + 1000) < 0.01,
  JSON.stringify({ expected: bridge.expected, residual: bridge.residual }));

vm.runInContext("transactions.push({ id: 't1', type: 'sell_cash', amount: 1000, accountId: 1, date: '2026-02-10T10:00:00.000Z', sourceType: 'sale_cash' });", context);
setInc({ netProfit: 1000 });
bridge = run('window.__repBridge()');
check('cash sale closes the bridge', Math.abs(bridge.cashMove - 1000) < 0.01 && Math.abs(bridge.residual) < 0.01,
  JSON.stringify({ cashMove: bridge.cashMove, expected: bridge.expected, residual: bridge.residual }));

// receivables reduce expected cash (closing receivables, inception-to-date)
vm.runInContext('transactions.length = 0; __ar = 3000;', context);
setInc({ netProfit: 1000 });
bridge = run('window.__repBridge()');
check('credit sale raises receivables (reduces expected cash)', Math.abs(bridge.dAR - 3000) < 0.01 && Math.abs(bridge.expected - (-2000)) < 0.01,
  JSON.stringify({ dAR: bridge.dAR, expected: bridge.expected, residual: bridge.residual }));
check('bridge always measures from inception', bridge.rangeFrom === null, String(bridge.rangeFrom));

// export header injection
vm.runInContext("downloadCSV('تقرير_tabPnl_2026-02-10.csv', ['بند'], [['إيراد', '10']]);", context);
let dl = run('__download');
check('report CSV gets meta header', !!dl && dl.rows.some((r) => r[0] === 'الفرع') && dl.rows.some((r) => r[0] === 'بصمة البناء'), JSON.stringify(dl && dl.rows.slice(0, 4)));
vm.runInContext("downloadCSV('المنتجات_x.csv', ['بند'], [['أ', '1']]);", context);
dl = run('__download');
check('non-report CSV untouched', !!dl && dl.rows.length === 1 && dl.rows[0][0] !== 'الفرع', JSON.stringify(dl));

// static wiring checks on the generated bundle
check('P&L export prepends meta', html.includes("__repPrependMeta(rows, 'قائمة الدخل')"));
check('commissions export prepends meta', html.includes("__repPrependMeta(csv, 'العمولات')"));
check('product profit export prepends meta', html.includes("__repPrependMeta(rows, 'أرباح الأصناف')"));
check('stock movement export prepends meta', html.includes("__repPrependMeta(rows, 'حركة المخزون')"));
check('empty report export refuses file', html.includes('لا توجد بيانات للتصدير في هذه الفترة'));
check('print subtitle uses branch and build', html.includes('window.__repPrintSubtitle'));
check('bridge tab is created at runtime', html.includes('tabCashBridge') && html.includes('cashBridgeContent'));
check('drill lines are wired', html.includes('__repDrill') && html.includes('repRevenue'));
check('balance comparison present', html.includes('balCompareBlock'));
check('commissions/payroll reconciliation present', html.includes('commPayrollMatch'));
check('imbalance badge sits on the reports page only',
  html.includes('repHealthHome') && !html.includes('content.insertBefore(d, content.firstChild)'));

// every report tab exists and the overlay offers export/print for whichever is open
const tabs = ['tabPnl', 'tabBalance', 'tabCashFlow', 'tabStatement', 'tabDaily', 'tabProdProfit', 'tabCompare',
  'tabCommissions', 'tabDebt', 'tabAgeing', 'tabStockMov', 'tabStocktake', 'tabCoA', 'tabRepair', 'tabChart', 'tabAuditLog'];
const missing = tabs.filter((id) => !html.includes('id="' + id + '" class="report-tab"') && !html.includes('id="' + id + '" class="report-tab"'));
check('all 16 report tabs render in the bundle', missing.length === 0, missing.join(', '));
check('overlay exposes export and print for every tab',
  html.includes('onclick="printCurrentReport()"') && html.includes('onclick="exportCurrentReportCSV()"'));

console.log('\n' + passed + '/' + (passed + failed) + ' reports-plus checks passed');
process.exit(failed ? 1 : 0);
