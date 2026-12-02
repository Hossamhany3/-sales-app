/*
 * Harness for the single-file app: يقرأ app_fixed.html ويشغّل BusinessLogic
 * والدوال النقية المرتبطة به داخل vm مع بدائل بسيطة للـDOM/localStorage.
 * لا يعدّل أي ملف من التطبيق.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_PATH = path.join(__dirname, '..', 'app_fixed.html');
let SOURCE = fs.readFileSync(APP_PATH, 'utf8');

/* ---------- استخراج كتلة بالتوازن بين الأقواس (يتجاهل النصوص والتعليقات) ---------- */
function matchBrace(s, openIdx) {
  let depth = 0;
  let i = openIdx;
  let state = 'code';
  let tplDepth = 0;
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { const e = s.indexOf('\n', i); if (e < 0) return -1; i = e; continue; }
      if (c === '/' && n === '*') { const e = s.indexOf('*/', i + 2); if (e < 0) return -1; i = e + 2; continue; }
      if (c === "'") { state = 'sq'; i++; continue; }
      if (c === '"') { state = 'dq'; i++; continue; }
      if (c === '`') { state = 'tpl'; i++; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return i + 1; }
      i++; continue;
    }
    if (state === 'sq' || state === 'dq') {
      if (c === '\\') { i += 2; continue; }
      if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"')) { state = 'code'; }
      i++; continue;
    }
    if (state === 'tpl') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`' && tplDepth === 0) { state = 'code'; i++; continue; }
      if (c === '$' && n === '{') { tplDepth++; depth++; state = 'code'; i += 2; continue; }
      i++; continue;
    }
    i++;
  }
  return -1;
}

function extractFrom(needle, fromIdx) {
  const start = SOURCE.indexOf(needle, fromIdx || 0);
  if (start < 0) throw new Error('لم أجد بداية الكتلة: ' + needle);
  const brace = SOURCE.indexOf('{', start + needle.length - 1);
  const end = matchBrace(SOURCE, brace);
  if (end < 0) throw new Error('كتلة غير مغلقة: ' + needle);
  return { start, end, code: SOURCE.slice(start, end) };
}

function extractFunction(name) {
  const fn = extractFrom('function ' + name + '(');
  return fn.code + '\n';
}

function extractMethod(name) {
  const fn = extractFrom('\n        ' + name + '(', SOURCE.indexOf('window.BusinessLogic = {'));
  return fn;
}

/* ---------- بناء السياق ---------- */
function createHarness() {
  const store = {};
  const audit = [];
  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
    Math,
    JSON,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    parseFloat,
    parseInt,
    isFinite,
    isNaN,
    localStorage: {
      getItem: k => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; },
      key: i => Object.keys(store)[i] || null,
      get length() { return Object.keys(store).length; }
    },
    document: {
      readyState: 'complete',
      addEventListener: () => {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains() { return false; } }, appendChild() {}, set innerHTML(v) {}, get innerHTML() { return ''; } }),
      body: { appendChild() {}, classList: { add() {}, remove() {} } }
    },
    crypto: { randomUUID: (() => { let i = 0; return () => 'uuid-' + (++i); })() },
    navigator: { userAgent: 'node' },
    __audit: audit,
    __store: store,
    __idSeq: 0,
    isAdminSession: () => true,
    logAudit: (...args) => { audit.push(args); },
    saveData: () => {},
    refreshSelectors: () => {},
    showToast: () => {},
    showError: () => {},
    renderProducts: () => {},
    renderTransactions: () => {},
    renderDashboard: () => {},
    renderAccounts: () => {},
    renderInstallments: () => {},
    renderMerchantSales: () => {},
    renderArabonSales: () => {},
    renderPartners: () => {},
    toast: () => {}
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.moveToRecycleBin = () => {};
  ctx.window.moveToRecycleBin = () => {};
  ctx.BusinessLogic = null;

  vm.createContext(ctx);

  // الحالة الأساسية (تحاكي let في السكربت الرئيسي)
  function resetData(init) {
    init = init || {};
    ctx.products = init.products ? JSON.parse(JSON.stringify(init.products)) : [];
    ctx.merchants = init.merchants ? JSON.parse(JSON.stringify(init.merchants)) : [];
    ctx.transactions = init.transactions ? JSON.parse(JSON.stringify(init.transactions)) : [];
    ctx.installments = init.installments ? JSON.parse(JSON.stringify(init.installments)) : [];
    ctx.merchantSales = init.merchantSales ? JSON.parse(JSON.stringify(init.merchantSales)) : [];
    ctx.merchantPayments = init.merchantPayments ? JSON.parse(JSON.stringify(init.merchantPayments)) : [];
    ctx.merchantPurchases = init.merchantPurchases ? JSON.parse(JSON.stringify(init.merchantPurchases)) : [];
    ctx.merchantPaymentsOut = init.merchantPaymentsOut ? JSON.parse(JSON.stringify(init.merchantPaymentsOut)) : [];
    ctx.partners = init.partners ? JSON.parse(JSON.stringify(init.partners)) : [];
    ctx.accounts = init.accounts ? JSON.parse(JSON.stringify(init.accounts)) : [];
    ctx.stockMovements = init.stockMovements ? JSON.parse(JSON.stringify(init.stockMovements)) : [];
    ctx.arabonSales = init.arabonSales ? JSON.parse(JSON.stringify(init.arabonSales)) : [];
    ctx.employees = init.employees ? JSON.parse(JSON.stringify(init.employees)) : [];
    ctx.recurringExpenses = [];
    ctx.expenseCategories = [];
    ctx.incomeCategories = [];
    ctx.auditLog = [];
    ctx.openingCapital = init.openingCapital || 0;
    ctx.periodLockDate = init.periodLockDate || null;
    ctx.receiptSeq = 0;
    ctx.voidLog = init.voidLog ? JSON.parse(JSON.stringify(init.voidLog)) : [];
    ctx.stocktakeSessions = init.stocktakeSessions ? JSON.parse(JSON.stringify(init.stocktakeSessions)) : [];
    ctx.msgTemplates = {};
  }

  resetData();

  // InstFinance (IIFE)
  const ifStart = SOURCE.indexOf('window.InstFinance = (function () {');
  const ifEnd = SOURCE.indexOf('})();', ifStart);
  if (ifStart < 0 || ifEnd < 0) throw new Error('لم أجد InstFinance');
  vm.runInContext(SOURCE.slice(ifStart, ifEnd + 5) + ';', ctx, { filename: 'instfinance.js' });
  // localDateKey / todayLocalKey
  vm.runInContext(extractFrom('window.localDateKey = function localDateKey').code + ';', ctx, { filename: 'dates.js' });
  vm.runInContext('window.todayLocalKey = function todayLocalKey() { return window.localDateKey(new Date()); };', ctx, { filename: 'today.js' });
  ctx.localDateKey = ctx.window.localDateKey;
  ctx.todayLocalKey = ctx.window.todayLocalKey;
  // getNextContractNo
  vm.runInContext(extractFunction('getNextContractNo'), ctx, { filename: 'contractno.js' });
  // getInstSchedule
  vm.runInContext(extractFunction('getInstSchedule'), ctx, { filename: 'instschedule.js' });
  // inRange
  vm.runInContext(extractFunction('inRange'), ctx, { filename: 'inrange.js' });
  // لقطات التراجع (لاختبار حفظ جلسات الجرد في اللقطة)
  try {
    vm.runInContext(extractFunction('__cloneDeep'), ctx, { filename: 'clone.js' });
    vm.runInContext(extractFunction('snapshotAll'), ctx, { filename: 'snapshot.js' });
    vm.runInContext(extractFunction('restoreAllSnap'), ctx, { filename: 'restore-snap.js' });
  } catch (e) { /* Lقطات اختيارية */ }
  // calcCommission / calcTransactionProfit / getCommissionEvents / getTotalCommissions
  vm.runInContext(extractFunction('calcCommission'), ctx, { filename: 'commission-calc.js' });
  vm.runInContext(extractFunction('calcTransactionProfit'), ctx, { filename: 'txn-profit.js' });
  vm.runInContext(extractFunction('getCommissionEvents'), ctx, { filename: 'commission-events.js' });
  vm.runInContext(extractFunction('getTotalCommissions'), ctx, { filename: 'commissions.js' });
  // دوال فائدة التقسيط — تُحقن في حزمة أندرويد فقط (المصدر الأصلي لا يحتويها)
  try {
    if (SOURCE.indexOf('function installmentTotalInterest(') !== -1) {
      vm.runInContext(extractFunction('installmentTotalInterest'), ctx, { filename: 'inst-interest-total.js' });
      vm.runInContext(extractFunction('installmentInterestEarnedAt'), ctx, { filename: 'inst-interest-earned.js' });
    }
  } catch (e) { /* المصدر لا يحتويها */ }
  // computeIncomeStatement
  vm.runInContext(extractFunction('computeIncomeStatement'), ctx, { filename: 'income.js' });
  // أنواع الحركات
  const inc = /const INCOME_TRANS_TYPES = \[[^\]]*\];/.exec(SOURCE);
  const exp = /const EXPENSE_TRANS_TYPES = \[[^\]]*\];/.exec(SOURCE);
  if (!inc || !exp) throw new Error('لم أجد أنواع الحركات');
  vm.runInContext('var ' + inc[0].replace('const ', '') + '\nvar ' + exp[0].replace('const ', '') + '\n', ctx, { filename: 'types.js' });
  // BusinessLogic
  vm.runInContext(extractFrom('window.BusinessLogic = {').code + ';', ctx, { filename: 'businesslogic.js' });

  const BL = ctx.BusinessLogic;
  if (!BL) throw new Error('BusinessLogic لم يُحمّل');

  return {
    ctx,
    BL,
    resetData,
    extractFrom,
    extractMethod,
    source: SOURCE,
    setLock(d) { ctx.periodLockDate = d ? String(d).slice(0, 10) : null; },
    callMethod(name, ...args) {
      // تنفيذ نسخة محدّثة من دالة داخل BusinessLogic من المصدر الحالي
      const code = extractMethod(name);
      const fn = vm.runInContext('(' + code.trim().replace(/,$/, '') + ')', ctx);
      return fn.apply(BL, args);
    }
  };
}

module.exports = {
  createHarness, extractFrom,
  get SOURCE() { return SOURCE; },
  setSource(html) { SOURCE = html; }
};
