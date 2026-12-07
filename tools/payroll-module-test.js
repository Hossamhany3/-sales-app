// Bundle-only contract for payroll-module-v2 (monthly accrual + payout).
// The source of truth stays android-apk/tools/index-cached-source.html; this checks the generated bundle.
const fs = require('fs');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const bridge = fs.readFileSync('android-apk/www/bridge.js', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
function count(needle) { return html.split(needle).length - 1; }

// ── 1) الواجهة والملف الوظيفي ──
check('payroll runtime marker and ready flag',
  html.indexOf('/* payroll-module-v2:') !== -1
  && html.indexOf('window.__payrollModuleReady = true') !== -1
  && html.indexOf('window.__payrollModule = {') !== -1);

check('employee payroll fields rendered (no tax/insurance fields)',
  ['empFormBase', 'empFormAllow', 'empFormDeduct', 'empFormHire', 'empFormEnd', 'empFormPayDay']
    .every(id => bridge.indexOf('id="' + id + '"') !== -1)
  && bridge.indexOf('id="empTaxRate"') === -1
  && bridge.indexOf('id="empSocialSecurity"') === -1
  && bridge.indexOf('id="empInsuranceSalary"') === -1);

check('employee save stores payroll fields (edit and create)',
  html.indexOf('baseSalary: baseSalary, allowance: allowance, deduction: deduction') !== -1
  && html.indexOf('hireDate: hireDate, endDate: endDate, commissionRates: commissionRates') !== -1
  && html.indexOf("role: role || emp.role || 'employee'") !== -1
  && html.indexOf("role: role || 'employee'") !== -1
  && bridge.indexOf("baseSalary: Number(g('empFormBase').value) || 0") !== -1
  && bridge.indexOf("allowance: Number(g('empFormAllow').value) || 0") !== -1
  && bridge.indexOf("deduction: Number(g('empFormDeduct').value) || 0") !== -1
  && bridge.indexOf("hireDate: hire") !== -1
  && bridge.indexOf("endDate: end") !== -1);

check('employee card shows net salary and service period',
  html.indexOf('💼 أساسي: ') !== -1
  && html.indexOf('salaryLine + serviceLine') !== -1);

check('monthly adjustment is stored on the employee record (synced + backed up)',
  html.indexOf('function setAdj(') !== -1
  && html.indexOf('emp.payrollMonthly[month] = next') !== -1
  && html.indexOf('window.esPayrollAdj') !== -1
  && html.indexOf("ADJ_KEY = 'payrollAdjustmentsV1'") === -1);

check('legacy localStorage payroll data is migrated once',
  html.indexOf('payrollLocalMigratedV2') !== -1
  && html.indexOf('migrateLegacyLocal') !== -1);

check('monthly accrual and partial payout actions exist',
  html.indexOf('window.esPayrollAccrueAll') !== -1
  && html.indexOf('window.esPayrollAccrueOne') !== -1
  && html.indexOf('window.esPayrollPayOne') !== -1
  && html.indexOf("sourceType: 'salary_payout'") !== -1);

check('accrual can be reversed with a reason',
  html.indexOf('window.esPayrollReverse') !== -1
  && html.indexOf('reverseAdvance') === -1
  && html.indexOf("logAudit('reverse', 'استحقاق راتب'") !== -1);

check('no tax, insurance or leave deductions in the net salary',
  html.indexOf('var taxRate = num(emp') === -1
  && html.indexOf('var ss = num(emp') === -1
  && html.indexOf('unpaidLeaveDays') === -1
  && html.indexOf('window.esPayrollLeave') === -1);

check('suspended employees do not accrue; probation does',
  html.indexOf('function payableStatus(') !== -1
  && html.indexOf("!== 'suspended'") !== -1);

check('partial month is pro-rated by days of service',
  html.indexOf('function serviceDays(') !== -1
  && html.indexOf('partial ? round2(netFull * factor) : netFull') !== -1);

check('month salary comes from salaryHistory',
  html.indexOf('function salaryAt(') !== -1
  && html.indexOf('salaryHistory') !== -1);

check('month commission is included in the salary accrual',
  html.indexOf('txn.commissionIncluded = net.commissionIncluded') !== -1
  && html.indexOf('function commissionFor(') !== -1
  && html.indexOf('payrollIncludedComm') !== -1);

check('advance is a cash payout recorded against the chosen account',
  html.indexOf("sourceType: 'salary_advance'") !== -1
  && html.indexOf("operationType: 'advance'") !== -1
  && html.indexOf('emp.salaryAdvances.push') !== -1);

check('payroll actions require the manage_payroll permission',
  html.indexOf('function adminGate()') !== -1
  && html.indexOf("requirePermission('manage_payroll'") !== -1
  && count('if (!adminGate()) return;') >= 3);

check('manage_payroll is granted through the function permission matrix',
  html.indexOf("['admin','esPayrollPayOne','صرف راتب موظف','manage_payroll','']") !== -1
  && html.indexOf("['admin','esPayrollPayAll','صرف مرتبات الشهر','manage_payroll','']") !== -1
  && html.indexOf("['admin','esPayrollAccrueAll','احتساب مرتبات الشهر','manage_payroll','']") !== -1);

check('payroll payout supports a cash + bank split',
  html.indexOf('function payoutSpec(') !== -1
  && html.indexOf('function postPayoutTxn(') !== -1
  && html.indexOf("tag: '_c'") !== -1
  && html.indexOf("tag: '_b'") !== -1
  && html.indexOf('defaultDate: payDateFor(emp, month), defaultAccountId:') !== -1);

check('pay-all distributes the split proportionally and rolls back on failure',
  html.indexOf('function splitShare(') !== -1
  && html.indexOf('cashBefore = round2(cashBefore + share.cash);') !== -1
  && html.indexOf('removePosted(created);') !== -1);

check('WhatsApp payslip uses the same net as the payroll screen',
  html.indexOf('window.__payrollModule) ? window.__payrollModule') !== -1
  && html.indexOf('pm.netFor(emp, month)') !== -1);

// ── 2) القيد المزدوج ──
check('accrual posts expense against 213-SAL',
  html.indexOf("add('salary_accrual', [line('521-EXP', amount, 0), line('213-SAL', 0, amount)]);") !== -1);
check('payout settles 213-SAL against the chosen cash account',
  html.indexOf("add('salary_payout', [line('213-SAL', amount, 0), line(cash, 0, amount)]);") !== -1);

const accrualAt = html.indexOf("sourceType === 'salary_accrual' || type === 'salary_accrual'");
const cashGuard = html.indexOf("if (!cash) {\n      if (!silent) audit('journal_skipped', baseKey, 'missing_legacy_account');");
check('accrual is mapped before the cash-account guard',
  accrualAt !== -1 && cashGuard !== -1 && accrualAt < cashGuard, 'accrual=' + accrualAt + ' cash=' + cashGuard);

check('213-SAL exists in the chart of accounts',
  count("'213-SAL', 'رواتب مستحقة', 'liability', 'credit'") >= 2);

// ── 3) نقاط التكامل المحاسبي ──
check('salary payout is not charged to expenses twice',
  count("t.sourceType !== 'commission_payout' && t.sourceType !== 'salary_payout'") >= 2);
check('salary accrual is always an operating expense',
  html.indexOf("var __nature = (t.sourceType === 'salary_accrual') ? 'expense' : categoryNatureOf('expense', t.category);") !== -1);
check('salary accrual is excluded from cash movement',
  html.indexOf("if (t2.sourceType === 'salary_accrual') return;") !== -1
  && html.indexOf("if (t && t.sourceType === 'salary_accrual') return false;") !== -1
  && html.indexOf("if (t.sourceType === 'salary_accrual') return s;") !== -1);
check('salary accrual is excluded from cash flow exports',
  html.indexOf("if (t.sourceType === 'salary_accrual') return 0;") !== -1
  && html.indexOf("if (t.sourceType === 'salary_accrual') return;") !== -1);
check('trial balance shows 213-SAL payable',
  html.indexOf("push('213', '213-SAL', 'رواتب مستحقة غير مدفوعة'") !== -1
  && html.indexOf("['213', 'التزامات مستحقة (عمولات/رواتب)', '21']") !== -1);
check('financial position adds the salary liability',
  html.indexOf('let salaryPayable = Math.round((salaryAccrued - salaryPaidOut) * 100) / 100;') !== -1
  && html.indexOf('partnerInvest + merchantPayable + Math.max(salaryPayable, 0)') !== -1);
check('payroll rows are protected from manual edit/delete',
  html.indexOf("'commission_payout', 'recurring_expense', 'transfer', 'salary_accrual', 'salary_payout']") !== -1);
check('payroll rows are never reclassified as asset/liability categories',
  html.indexOf("t.sourceType === 'salary_accrual' || t.sourceType === 'salary_payout'") !== -1);
check('nature totals skip payroll sources',
  html.indexOf("if (srcType === 'salary_accrual' || srcType === 'salary_payout') return;") !== -1);
check('commission already inside a salary accrual is not paid twice',
  html.indexOf('const paid = getCommissionPaidForEmp(emp.id, range) + payrollIncludedComm(emp.id, range);') !== -1
  && html.indexOf('return total - included;') !== -1);

// ── 4) القيود الحرجة ──
check('DB version stays 8',
  html.indexOf('const DB_VERSION = 8;') !== -1
  && html.indexOf('const DB_VERSION = 9;') === -1);
check('accrual duplicate detection uses the R13 base id',
  html.indexOf('baseId(t.sourceId) === sourceId') !== -1
  && html.indexOf('window.__r13Base') !== -1);
check('payroll has its own expense category',
  html.indexOf("PAY_CATEGORY = 'رواتب وأجور'") !== -1);
check('no automatic payroll posting at boot',
  (html.match(/esPayrollAccrueAll\(\)/g) || []).length === 1);

console.log('\n' + passed + '/' + (passed + failed) + ' payroll module checks passed');
if (failed) process.exitCode = 1;
