// Runtime smoke test for payroll-module-v2 math (pro-rata, salary history, commission, suspension, accrual).
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const start = html.indexOf('<script id="payrollModuleRuntime">');
const end = html.indexOf('</script>', start);
const code = html.slice(html.indexOf('>', start) + 1, end);

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const toasts = [];
const store = {};

global.window = global;
global.localStorage = {
  _d: {},
  getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; },
  get length() { return Object.keys(this._d).length; },
  key(i) { return Object.keys(this._d)[i]; }
};
global.document = {
  readyState: 'complete',
  getElementById(id) { return id === 'payrollMonth' ? { value: '2026-03' } : null; },
  querySelector() { return null; },
  createElement() { return { style: {}, classList: { add() { }, remove() { }, contains() { return false; } }, setAttribute() { } }; },
  addEventListener() { }
};
global.showToast = (m, k) => toasts.push((k || 'success') + ':' + m);
global.requireAdmin = () => true;
global.showPaymentModal = async () => ({ amount: 3600, cashAmount: 1000, cashAccountId: 1, bankAmount: 2600, bankAccountId: 2, date: '2026-03-31' });
global.saveData = async () => true;
global.refreshAllViews = () => { };
global.logAudit = () => { };
global.triggerPayrollRender = null;

const posted = [];
global.BusinessLogic = {
  postTransaction(opts) {
    if (global.__blockPost) return null;
    const t = Object.assign({ id: posted.length + 1 }, opts);
    transactions.push(t);
    posted.push(t);
    return t;
  },
  defaultAccountId() { return 1; }
};

let employees = [];
let transactions = [];
let chartOfAccounts = [];
global.employees = employees;
global.transactions = transactions;
global.chartOfAccounts = chartOfAccounts;
global.getCommissionRows = (range) => {
  // عمولة ثابتة 200 ج لشهر 2026-03 للموظف 1
  const from = String(range.from || ''), to = String(range.to || '');
  const inRange = from <= '2026-03-31' && to >= '2026-03-01';
  return employees.map(e => ({ emp: e, due: (String(e.id) === '1' && inRange) ? 200 : 0, remaining: 0 }));
};
global.recurringExpenses = [];
global.console = console;

vm.runInThisContext(code, { filename: 'payrollModule.js' });

const PM = window.__payrollModule;
check('module exposed', !!(PM && PM.netFor && PM.salaryAt && PM.serviceDays));

employees.push({
  id: 1, name: 'أحمد', status: 'active', baseSalary: 3000, allowance: 500, deduction: 100,
  hireDate: '2025-01-01', payDay: 5,
  salaryHistory: [
    { from: '2025-01-01T00:00:00.000Z', baseSalary: 3000, allowance: 500, deduction: 100 },
    { from: '2026-05-01T00:00:00.000Z', baseSalary: 5000, allowance: 500, deduction: 100 }
  ]
});

const n1 = PM.netFor(employees[0], '2026-03');
check('net = base + allowance + commission − deduction', n1.net === 3600, JSON.stringify(n1));
check('commission included in march', n1.commission === 200, String(n1.commission));
check('march uses historical salary, not current 5000', n1.base === 3000, String(n1.base));
check('no tax/insurance/leave keys', !('tax' in n1) && !('socialSecurity' in n1) && !('leaveCut' in n1));

const n2 = PM.netFor(employees[0], '2026-06');
check('june uses the new salary', n2.base === 5000, String(n2.base));

// راتب جزئي: تعيين 16 مارس = 16 يوم من 31
employees.push({
  id: 2, name: 'سارة', status: 'probation', baseSalary: 3100, allowance: 0, deduction: 0,
  hireDate: '2026-03-16', payDay: 5
});
const n3 = PM.netFor(employees[1], '2026-03');
check('partial month counts 16/31 days', n3.days === 16 && n3.monthDays === 31, n3.days + '/' + n3.monthDays);
check('partial month is pro-rated', n3.net === Math.round(3100 * (16 / 31) * 100) / 100, String(n3.net));
check('probation employee is payable', PM.netFor(employees[1], '2026-03').net > 0);

// موقوف لا يستحق
employees.push({
  id: 3, name: 'موقوف', status: 'suspended', baseSalary: 4000, allowance: 0, deduction: 0,
  hireDate: '2025-01-01', payDay: 5
});
const before = toasts.length;
const txBefore = transactions.length;
window.esPayrollAccrueOne('3').then(() => {
  check('suspended employee cannot accrue',
    transactions.length === txBefore && /موقوف/.test(toasts[toasts.length - 1] || ''),
    toasts[toasts.length - 1]);
  return window.esPayrollAccrueOne('1');
}).then(() => {
  const acc = posted.filter(t => t.sourceType === 'salary_accrual');
  check('accrual posted once', acc.length === 1, String(acc.length));
  check('accrual amount = net', acc[0] && acc[0].amount === 3600, acc[0] && String(acc[0].amount));
  check('accrual carries commissionIncluded', acc[0] && acc[0].commissionIncluded === 200, acc[0] && String(acc[0].commissionIncluded));
  check('accrual carries service days', acc[0] && acc[0].serviceDays === 31, acc[0] && String(acc[0].serviceDays));
  check('accrual recorded in module', PM.accruedFor('1', '2026-03') === 3600, String(PM.accruedFor('1', '2026-03')));
  check('second accrual is refused', posted.filter(t => t.sourceType === 'salary_accrual').length === 1);
  return window.esPayrollAccrueOne('1');
}).then(() => {
  check('no duplicate accrual', posted.filter(t => t.sourceType === 'salary_accrual').length === 1);
  return window.esPayrollPayOne('1');
}).then(() => {
  const pay = posted.filter(t => t.sourceType === 'salary_payout');
  check('split payout posts one leg per account', pay.length === 2 && pay[0].accountId === 1 && pay[1].accountId === 2, JSON.stringify(pay.map(t => [t.amount, t.accountId])));
  check('split legs keep the requested amounts', !!pay[0] && pay[0].amount === 1000 && !!pay[1] && pay[1].amount === 2600, JSON.stringify(pay.map(t => t.amount)));
  check('split legs share one payment sequence with cash/bank tags', /pay-1_c$/.test(pay[0] && pay[0].sourceId) && /pay-1_b$/.test(pay[1] && pay[1].sourceId), JSON.stringify(pay.map(t => t.sourceId)));
  check('paid total covers the whole split amount', PM.paidFor('1', '2026-03') === 3600, String(PM.paidFor('1', '2026-03')));
  console.log('\n' + passed + '/' + (passed + failed) + ' payroll runtime checks passed');
  if (failed) process.exitCode = 1;
}).catch(err => {
  console.log('FAIL runtime error — ' + (err && err.stack || err));
  process.exitCode = 1;
});
