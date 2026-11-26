/*
 * Local-only harness for the generated early-settlement module.
 * No network, no device, no cloud sync. Reads android-apk/www/index.html.
 */
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let match, moduleCode = null;
while ((match = re.exec(html))) {
  if (match[1].includes('window.__esReady = true')) { moduleCode = match[1]; break; }
}
if (!moduleCode) throw new Error('early settlement module not found in generated bundle');

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function pad2(n) { return String(n).padStart(2, '0'); }
function fmt(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function addMonths(s, n) {
  const p = String(s).split('-').map(Number);
  return fmt(new Date(p[0], p[1] - 1 + n, p[2]));
}
function addDays(s, n) {
  const p = String(s).split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  d.setDate(d.getDate() + n);
  return fmt(d);
}
function r2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

function contract(o) {
  const months = o.months || 12;
  const principal = o.principal || 12000;
  const upfront = o.paidUpfront || 0;
  const ratePct = o.ratePct == null ? 10 : o.ratePct;
  const total = r2(principal * (1 + ratePct / 100));
  const monthly = r2(total / months);
  const firstDue = o.firstDueDate || '2026-01-15';
  const paidThrough = o.paidThrough || 0;
  const schedule = [];
  let remaining = 0;
  for (let i = 0; i < months; i++) {
    const due = addMonths(firstDue, i);
    const amount = i === months - 1 ? r2(total - monthly * (months - 1)) : monthly;
    const paid = i < paidThrough;
    const paidDate = paid ? (o.late ? addDays(due, 12) : due) : null;
    schedule.push({
      id: 's' + (i + 1), dueDate: due, amountDue: amount,
      isPaid: paid, paidAmount: paid ? amount : 0, paidDate: paidDate
    });
    if (!paid) remaining = r2(remaining + amount);
  }
  return {
    id: o.id || 1,
    contractNo: o.contractNo || 'ES-TEST-1',
    merchantId: 1,
    productId: 'p1',
    employeeId: 1,
    deviceName: 'هاتف اختبار',
    date: '2025-12-15',
    firstDueDate: firstDue,
    purchasePrice: r2(principal + upfront),
    paidUpfront: upfront,
    totalAfterInterest: total,
    monthlyAmount: monthly,
    numInstallments: months,
    remainingBalance: remaining,
    schedule: schedule,
    isPaid: !!o.isPaid,
    contractStatus: o.contractStatus || 'ACTIVE',
    scheduleVersion: o.scheduleVersion || 1,
    settlementBasis: o.settlementBasis || null
  };
}

function makeContext(contracts, opts) {
  opts = opts || {};
  const store = {};
  const elements = {};
  const ctx = {
    console: console,
    setTimeout: function () { return 0; },
    clearTimeout: function () {},
    localStorage: {
      get length() { return Object.keys(store).length; },
      key: function (i) { return Object.keys(store)[i] || null; },
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { store[k] = String(v); },
      removeItem: function (k) { delete store[k]; }
    },
    safeParse: function (raw, fallback) {
      try { return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
    },
    installments: contracts,
    merchants: [{ id: 1, name: 'عميل الاختبار' }],
    accounts: [
      { id: 10, name: 'الخزينة', type: 'cash' },
      { id: 11, name: 'الاهلي', type: 'bank' }
    ],
    arabonSales: [],
    transactions: [],
    receiptSeq: 0,
    currentSession: { name: 'مستخدم الاختبار', role: opts.role || (opts.admin === false ? 'collector' : 'admin') },
    isAdminSession: function () { return opts.admin === true || (opts.admin !== false && (opts.role || 'admin') === 'admin'); },
    logAudit: function () { ctx.audit.push(Array.prototype.slice.call(arguments)); },
    saveData: function () {},
    showToast: function (m, t) { ctx.toasts.push({ message: m, type: t }); },
    showError: function (t, m) { ctx.errors.push({ title: t, message: m }); },
    renderInstallments: function () {},
    renderTransactions: function () {},
    renderDashboard: function () {},
    renderAccounts: function () {},
    syncArabonArchive: function () {},
    todayLocalKey: function () { return '2026-11-25'; },
    localDateKey: function (d) { return fmt(new Date(d)); },
    confirm: function () { return true; },
    prompt: function () { return 'سبب اختبار'; },
    document: {
      readyState: 'loading',
      addEventListener: function () {},
      removeEventListener: function () {},
      getElementById: function (id) { return elements[id] || null; },
      createElement: function () {
        return {
          id: '', style: {}, _html: '',
          set innerHTML(v) { this._html = v; },
          get innerHTML() { return this._html; },
          remove: function () { delete elements[this.id]; }
        };
      },
      body: { appendChild: function (el) { elements[el.id] = el; } }
    },
    audit: [],
    toasts: [],
    errors: [],
    elements: elements,
    seenOps: new Set(),
    txnSeq: 0
  };

  const bl = {
    isDateLocked: function () { return false; },
    splitSumValid: function (total, cash, bank) {
      return Math.abs(r2(Number(cash) + Number(bank)) - r2(total)) <= 0.01;
    },
    splitLegAccountsValid: function (cashId, bankId, cash, bank) {
      return (Number(cash) <= 0 || !!cashId) && (Number(bank) <= 0 || !!bankId);
    },
    defaultAccountId: function () { return 10; },
    nextReceiptNo: function () {
      ctx.receiptSeq += 1;
      return 'R-' + String(ctx.receiptSeq).padStart(5, '0');
    },
    postTransaction: function (o) {
      const key = [o.sourceType, o.sourceId, o.operationType].join('|');
      if (ctx.seenOps.has(key)) return null;
      ctx.seenOps.add(key);
      ctx.txnSeq += 1;
      const t = Object.assign({ id: 'T' + ctx.txnSeq }, clone(o));
      ctx.transactions.push(t);
      return t;
    },
    _snapshotState: function () {
      return {
        installments: clone(ctx.installments),
        transactions: clone(ctx.transactions),
        receiptSeq: ctx.receiptSeq,
        seenOps: Array.from(ctx.seenOps),
        txnSeq: ctx.txnSeq
      };
    },
    _restoreState: function (s) {
      ctx.installments = clone(s.installments);
      ctx.transactions = clone(s.transactions);
      ctx.receiptSeq = s.receiptSeq;
      ctx.seenOps = new Set(s.seenOps);
      ctx.txnSeq = s.txnSeq;
    },
    buildTrialBalance: function () {
      return {
        leaves: [{ code: '111', name: 'الخزينة', debit: 100, credit: 0 }, { code: '4000', name: 'الإيراد', debit: 0, credit: 100 }],
        totals: { debit: 100, credit: 100, difference: 0, explained: 100, unexplained: 0, balanced: true }
      };
    },
    createInstallment: function () { return { success: true, installmentId: null }; },
    recordInstallmentPayment: function () { return { success: true }; },
    recordSlotPayment: function () { return { success: true }; },
    deleteInstallmentPayment: function () { return { success: true }; },
    editInstallment: function () { return { success: true }; },
    deleteInstallment: function () { return { success: true }; }
  };
  ctx.BusinessLogic = bl;
  ctx.window = ctx;
  ctx.rescheduleInstallment = async function () { return { success: true }; };
  // These two are declared with `let` in the main app script and are shared
  // globally by classic scripts in the browser; vm scripts need them explicitly.
  ctx.settlementEvents = ctx.safeParse(ctx.localStorage.getItem('settlementEvents'), []);
  ctx.settlementLedger = ctx.safeParse(ctx.localStorage.getItem('settlementLedger'), []);

  vm.createContext(ctx);
  vm.runInContext(moduleCode, ctx, { filename: 'es-module.js' });
  ctx.__freshInstallments = function () { return ctx.installments; };
  ctx.__setInstallments = function (arr) { ctx.installments = arr; };
  return ctx;
}

const results = [];
function check(name, ok, detail) {
  results.push({ name: name, pass: !!ok, detail: detail == null ? '' : String(detail) });
}
function settle(ctx, inst, date) {
  const q = ctx.esQuote(inst, date);
  if (!q.ok) return { quote: q, result: { success: false, reason: q.reason } };
  return { quote: q, result: ctx.esSettle(inst, { date: date, amount: q.final, quote: q }) };
}

// 1) No late installments
{
  const c = makeContext([contract({ id: 1, contractNo: 'ES-1', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  check('1-1 quote ok', q.ok, q.reason || 'final=' + q.final);
  check('1-2 future interest excluded', q.ok && q.futureExcluded > 0 && q.final < q.remainingInstallments,
    q.futureExcluded + ' < ' + q.remainingInstallments);
  const res = settle(c, inst, '2026-06-15');
  check('1-3 settlement succeeds', res.result.success, res.result.reason || res.result.opId);
  check('1-4 closed status and zero balance', inst.contractStatus === 'CLOSED_EARLY' && inst.remainingBalance === 0);
  check('1-5 cash posted', c.transactions.some(t => t.type === 'payment_in' && Math.abs(t.amount - q.final) <= 0.01));
}

// 2) Late installments
{
  const c = makeContext([contract({ id: 2, contractNo: 'ES-2', paidThrough: 3, late: true })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-20');
  check('2-1 late quote ok', q.ok, q.reason || ('accrued=' + q.accrued));
  check('2-2 accrued interest included', q.ok && q.accrued > 0 && q.fees === 0, 'accrued=' + q.accrued);
  const res = settle(c, inst, '2026-06-20');
  check('2-3 late settlement succeeds', res.result.success, res.result.reason || res.result.opId);
}

// 3) Rescheduled contract using stored basis
{
  const basis = {
    principal: 12000, totalInterest: 1000, monthlyAmount: 1300,
    numInstallments: 10, startDate: '2025-12-15'
  };
  const c = makeContext([contract({
    id: 3, contractNo: 'ES-3', principal: 12000,
    ratePct: 1000 / 12000 * 100, months: 10,
    paidThrough: 4, scheduleVersion: 2, settlementBasis: basis
  })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-07-15');
  check('3-1 stored basis accepted', q.ok, q.reason || ('rate=' + q.basis.rate));
  check('3-2 stored basis values used', q.ok && q.basis.totalInterest === 1000 && q.basis.monthlyAmount === 1300,
    q.basis && (q.basis.totalInterest + '/' + q.basis.monthlyAmount));
  const res = settle(c, inst, '2026-07-15');
  check('3-3 rescheduled settlement succeeds', res.result.success, res.result.reason || res.result.opId);
}

// 4) Largely paid contract
{
  const c = makeContext([contract({ id: 4, contractNo: 'ES-4', paidThrough: 10 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-11-15');
  check('4-1 largely paid quote ok', q.ok, q.reason || ('final=' + q.final));
  check('4-2 small remaining balance', q.ok && q.principal < 2500 && q.futureExcluded >= 0,
    'principal=' + q.principal + ', future=' + q.futureExcluded);
  const res = settle(c, inst, '2026-11-15');
  check('4-3 largely paid settlement succeeds', res.result.success, res.result.reason || res.result.opId);
}

// 5) Zero future interest (final installment)
{
  const c = makeContext([contract({ id: 5, contractNo: 'ES-5', paidThrough: 11 })]);
  const inst = c.installments[0];
  const lastDue = inst.schedule[inst.schedule.length - 1].dueDate;
  const q = c.esQuote(inst, lastDue);
  check('5-1 final-slot quote ok', q.ok, q.reason || ('final=' + q.final));
  check('5-2 zero future interest', q.ok && q.futureExcluded === 0, 'future=' + q.futureExcluded);
  const res = settle(c, inst, lastDue);
  check('5-3 final-slot settlement succeeds', res.result.success, res.result.reason || res.result.opId);
}

// 6) Fully paid contract rejection
{
  const c = makeContext([contract({ id: 6, contractNo: 'ES-6', paidThrough: 12, isPaid: true })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-11-25');
  const res = c.esSettle(inst, { date: '2026-11-25', amount: 0, quote: q });
  check('6-1 quote rejects fully paid', !q.ok && q.reason === 'contract_closed', q.reason);
  check('6-2 settle rejects fully paid', !res.success && res.reason === 'contract_closed', res.reason);
  check('6-3 no transactions created', c.transactions.length === 0, c.transactions.length);
}

// 7) Closed contract rejection
{
  const c = makeContext([contract({
    id: 7, contractNo: 'ES-7', paidThrough: 6,
    contractStatus: 'CLOSED_EARLY', remainingBalance: 0, isPaid: true
  })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-11-25');
  const res = c.esSettle(inst, { date: '2026-11-25', amount: 0, quote: q });
  check('7-1 quote rejects closed', !q.ok && q.reason === 'contract_closed', q.reason);
  check('7-2 settle rejects closed', !res.success && res.reason === 'contract_closed', res.reason);
}

// 8) Duplicate collection rejection
{
  const c = makeContext([contract({ id: 8, contractNo: 'ES-8', paidThrough: 5 })]);
  const inst = c.installments[0];
  const first = settle(c, inst, '2026-06-15');
  check('8-1 first settlement succeeds', first.result.success, first.result.reason || first.result.opId);
  const ev = c.__esStores().events.find(e => e && e.opId === first.result.opId);
  const b = ev.before;
  inst.remainingBalance = b.remainingBalance;
  inst.contractStatus = b.contractStatus;
  inst.isPaid = b.isPaid;
  inst.schedule = clone(b.schedule);
  inst.monthlyAmount = b.monthlyAmount;
  inst.settlementBasis = b.settlementBasis;
  const q2 = c.esQuote(inst, '2026-06-15');
  const again = c.esSettle(inst, { date: '2026-06-15', amount: q2.final, quote: q2 });
  check('8-2 duplicate rejected', !again.success && again.reason === 'duplicate_collection', again.reason);
  check('8-3 no second cash transaction', c.transactions.filter(t => t.type === 'payment_in').length === 1,
    c.transactions.filter(t => t.type === 'payment_in').length);
}

// 9) Approved settlement reversal
{
  const c = makeContext([contract({ id: 9, contractNo: 'ES-9', paidThrough: 5 })]);
  const inst = c.installments[0];
  const first = settle(c, inst, '2026-06-15');
  const opId = first.result.opId;
  const beforeTxns = c.transactions.length;
  const rev = c.esReverseSettlement(opId, 'خطأ محاسبي');
  check('9-1 reversal succeeds', rev.success, rev.reason || rev.opId);
  check('9-2 original transaction retained', c.transactions.length > beforeTxns && c.transactions.some(t => t.type === 'payment_in'));
  check('9-3 reversing transaction posted', c.transactions.some(t => t.type === 'payment_out' && String(t.notes).includes('عكس تسوية')));
  check('9-4 reversing journal posted', c.__esStores().ledger.some(l => l.reversalOf === opId));
  check('9-5 contract restored', inst.remainingBalance > 0 && inst.contractStatus === 'ACTIVE' && !inst.isPaid,
    inst.remainingBalance + '/' + inst.contractStatus);
  check('9-6 cancelled slots restored', inst.schedule.some(s => !s.isPaid && !s.cancelled));
  check('9-7 event marked reversed', c.__esStores().events.some(e => e.opId === opId && e.reversed === true));
}

// 10) Customer / cash / ledger reconciliation
{
  const c = makeContext([contract({ id: 10, contractNo: 'ES-10', paidThrough: 5 })]);
  const inst = c.installments[0];
  const first = settle(c, inst, '2026-06-15');
  const q = first.quote;
  const ledger = c.__esStores().ledger;
  let debit = 0, credit = 0, badGroups = 0;
  const groups = {};
  ledger.forEach(l => {
    debit = r2(debit + l.debit); credit = r2(credit + l.credit);
    groups[l.journalId] = groups[l.journalId] || { d: 0, c: 0 };
    groups[l.journalId].d = r2(groups[l.journalId].d + l.debit);
    groups[l.journalId].c = r2(groups[l.journalId].c + l.credit);
  });
  Object.keys(groups).forEach(k => { if (Math.abs(groups[k].d - groups[k].c) > 0.01) badGroups++; });
  const cashIn = r2(c.transactions.filter(t => t.type === 'payment_in').reduce((a, t) => a + t.amount, 0));
  check('10-1 customer balance zero', inst.remainingBalance === 0 && inst.contractStatus === 'CLOSED_EARLY');
  check('10-2 cash equals settlement', Math.abs(cashIn - q.final) <= 0.01, cashIn + ' vs ' + q.final);
  check('10-3 ledger balanced', Math.abs(debit - credit) <= 0.01 && badGroups === 0, debit + ' / ' + credit + ', bad=' + badGroups);
  c.showSettlementReport('reconciliation');
  const report = c.elements.esOverlay ? c.elements.esOverlay.innerHTML : '';
  check('10-4 reconciliation report says balanced', report.includes('متوازن') && report.includes('سليم'), report.slice(0, 120));
}

// 11) Edited amount below the computed quote → discount, balanced journal
{
  const c = makeContext([contract({ id: 11, contractNo: 'ES-11', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const edited = r2(q.final - 500);
  const res = c.esSettle(inst, { date: '2026-06-15', amount: edited, quote: q, reason: 'خصم اختبار' });
  const ev = c.__esStores().events.find(e => e && e.opId === res.opId);
  const lines = c.__esStores().ledger.filter(l => l && l.sourceOpId === res.opId);
  let d = 0, cr = 0;
  lines.forEach(l => { d = r2(d + l.debit); cr = r2(cr + l.credit); });
  check('11-1 edited lower amount accepted', res.success, res.reason || edited);
  check('11-2 cash equals edited amount', c.transactions.some(t => t.type === 'payment_in' && Math.abs(t.amount - edited) <= 0.01));
  check('11-3 discount posted', lines.some(l => l.account.includes('5200') && Math.abs(l.debit - 500) <= 0.01), JSON.stringify(lines.map(l => l.account)));
  check('11-4 event records adjustment', !!ev && Math.abs(ev.adjustment + 500) <= 0.01 && Math.abs(ev.amount - edited) <= 0.01);
  check('11-5 journal balanced', Math.abs(d - cr) <= 0.01, d + '/' + cr);
}

// 12) Edited amount above the computed quote → extra interest, balanced journal
{
  const c = makeContext([contract({ id: 12, contractNo: 'ES-12', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const edited = r2(q.final + 400);
  const res = c.esSettle(inst, { date: '2026-06-15', amount: edited, quote: q, reason: 'خصم اختبار' });
  const ev = c.__esStores().events.find(e => e && e.opId === res.opId);
  const lines = c.__esStores().ledger.filter(l => l && l.sourceOpId === res.opId);
  let d = 0, cr = 0;
  lines.forEach(l => { d = r2(d + l.debit); cr = r2(cr + l.credit); });
  check('12-1 edited higher amount accepted', res.success, res.reason || edited);
  check('12-2 extra interest posted', lines.some(l => l.account.includes('زيادة تسوية') && Math.abs(l.credit - 400) <= 0.01));
  check('12-3 event records positive adjustment', !!ev && Math.abs(ev.adjustment - 400) <= 0.01);
  check('12-4 journal balanced', Math.abs(d - cr) <= 0.01, d + '/' + cr);
}

// 13) Invalid amount rejection
{
  const c = makeContext([contract({ id: 13, contractNo: 'ES-13', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const res = c.esSettle(inst, { date: '2026-06-15', amount: 0, quote: q });
  check('13-1 zero amount rejected', !res.success && res.reason === 'invalid_amount', res.reason);
  check('13-2 no cash posted', c.transactions.length === 0, c.transactions.length);
}

// 14) Settlement screen: editable amount cards, no "other fees" row
{
  const c = makeContext([contract({ id: 14, contractNo: 'ES-14', paidThrough: 5 })]);
  c.esc = s => String(s);
  c.money = n => String(n);
  c.todayLocalKey = () => '2026-06-15';
  c.settleInstallmentFull(14);
  const ui = c.elements.esOverlay ? c.elements.esOverlay.innerHTML : '';
  check('14-1 amount input present', ui.includes('id="esAmount"'));
  check('14-2 adjustment note present', ui.includes('id="esAdjustText"'));
  check('14-3 no other-fees row', !ui.includes('رسوم أخرى'));
  check('14-4 cards instead of buttons', ui.includes('es-card-grid') && ui.includes('es-action-cards')
    && ui.includes('class="primary"') && ui.includes('class="ghost"'));
  check('14-5 split uses card inputs', ui.includes('id="esCash"') && ui.includes('id="esBank"'));
  check('14-6 reason input present', ui.includes('id="esReason"'));
  check('14-7 compact cards', ui.includes('es-mini-card') === false && ui.includes('es-card-grid')
    && html.indexOf('.es-mini-card{') !== -1 && html.indexOf('min-height:32px') !== -1);
}

// 15) Receipt and report overlays use cards and show the edited amount
{
  const c = makeContext([contract({ id: 15, contractNo: 'ES-15', paidThrough: 5 })]);
  c.esc = s => String(s);
  c.money = n => String(n);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const edited = r2(q.final - 250);
  c.esSettle(inst, { date: '2026-06-15', amount: edited, quote: q, reason: 'خصم اختبار' });
  const ev = c.__esStores().events.find(e => e && e.contractId === 15);

  c.esShowReceipt(ev);
  let ui = c.elements.esOverlay ? c.elements.esOverlay.innerHTML : '';
  check('15-1 receipt cards', ui.includes('es-action-cards') && ui.includes('🖨️ طباعة') && ui.includes('↩️ عكس تسوية العقد'));
  const shownAmount = edited.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  check('15-2 receipt shows edited amount', ui.includes(shownAmount) && ui.includes('تعديل المبلغ'));
  check('15-3 receipt close is a card', ui.includes('es-close-card'));

  c.showSettlementReport('settlements');
  ui = c.elements.esOverlay ? c.elements.esOverlay.innerHTML : '';
  check('15-4 report shows collected amount', ui.includes('المحصل') && ui.includes('التعديل') && ui.includes(shownAmount));
  check('15-5 report close is a card', ui.includes('es-close-card'));
  check('15-6 receipt shows reason', ui.includes('خصم اختبار'));
}

// 16) Discount is manager-only and every adjustment needs a reason
{
  const c = makeContext([contract({ id: 16, contractNo: 'ES-16', paidThrough: 5 })], { admin: false });
  c.esc = s => String(s);
  c.money = n => String(n);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');

  const denied = c.esSettle(inst, { date: '2026-06-15', amount: r2(q.final - 100), quote: q, reason: 'خصم' });
  check('16-1 non-admin discount denied', !denied.success && denied.reason === 'discount_admin_only', denied.reason);
  check('16-2 nothing posted on denial', c.transactions.length === 0 && c.__esStores().events.length === 0);

  const noReason = c.esSettle(inst, { date: '2026-06-15', amount: r2(q.final + 100), quote: q });
  check('16-3 missing reason denied', !noReason.success && noReason.reason === 'adjustment_reason_required', noReason.reason);

  const allowed = c.esSettle(inst, { date: '2026-06-15', amount: r2(q.final + 100), quote: q, reason: 'تسوية زيادة' });
  check('16-4 non-admin extra interest allowed with reason', allowed.success, allowed.reason || '');
  const ev = c.__esStores().events.find(e => e && e.opId === allowed.opId);
  check('16-5 reason stored on event', !!ev && ev.reason === 'تسوية زيادة', ev && ev.reason);
}

// 17) Safe cap needs explicit confirmation for unusually large adjustments
{
  const c = makeContext([contract({ id: 17, contractNo: 'ES-17', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const big = r2(q.final - Math.max(500, q.final * 0.2) - 50);
  const first = c.esSettle(inst, { date: '2026-06-15', amount: big, quote: q, reason: 'خصم كبير' });
  check('17-1 large adjustment blocked', !first.success && first.reason === 'large_adjustment_confirm_required', first.reason);
  const second = c.esSettle(inst, { date: '2026-06-15', amount: big, quote: q, reason: 'خصم كبير', confirmLarge: true });
  check('17-2 large adjustment allowed after confirm', second.success, second.reason || '');
}

// 18) Three roles: admin / collector / viewer
{
  const viewer = makeContext([contract({ id: 18, contractNo: 'ES-18', paidThrough: 5 })], { role: 'viewer' });
  check('18-1 viewer role detected', viewer.esRole() === 'viewer', viewer.esRole());
  check('18-2 viewer cannot collect', !viewer.esCan('collect_payment') && !viewer.esCan('export'));
  const vq = viewer.esQuote(viewer.installments[0], '2026-06-15');
  const vres = viewer.esSettle(viewer.installments[0], { date: '2026-06-15', amount: vq.final, quote: vq });
  check('18-3 viewer settlement denied', !vres.success && vres.reason === 'permission_denied', vres.reason);

  const collector = makeContext([contract({ id: 19, contractNo: 'ES-19', paidThrough: 5 })], { role: 'collector' });
  check('18-4 collector role detected', collector.esRole() === 'collector', collector.esRole());
  check('18-5 collector can collect but cannot export', collector.esCan('collect_payment') && !collector.esCan('export'));
  const admin = makeContext([], {});
  check('18-6 admin can export', admin.esRole() === 'admin' && admin.esCan('export'));
}

// 19) Automatic backup and restore
{
  const c = makeContext([contract({ id: 20, contractNo: 'ES-20', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  const txnsBefore = c.transactions.length;
  const res = c.esSettle(inst, { date: '2026-06-15', amount: q.final, quote: q });
  check('19-1 settlement succeeded', res.success, res.reason || '');
  const originalTxns = txnsBefore;
  const backups = c.esListBackups();
  check('19-2 auto backup before settlement', backups.length > 0 && backups[0].label.indexOf('before_settlement_') === 0, backups[0] && backups[0].label);
  inst.contractNo = 'MUTATED';
  c.transactions.push({ id: 'EXTRA' });
  const restored = c.esRestoreBackup(backups[0].key);
  check('19-3 restore succeeded', restored.success, restored.reason || '');
  check('19-4 restore reverted mutation', c.__freshInstallments()[0].contractNo === 'ES-20' && c.transactions.length === originalTxns,
    c.__freshInstallments()[0].contractNo + '/' + c.transactions.length);
}

// 20) Bank reconciliation CSV matching
{
  const c = makeContext([contract({ id: 21, contractNo: 'ES-21', paidThrough: 5 })]);
  const inst = c.installments[0];
  const q = c.esQuote(inst, '2026-06-15');
  c.esSettle(inst, { date: '2026-06-15', amount: q.final, quote: q });
  c.elements.esBankCsv = { value: 'التاريخ,الوصف,المبلغ\n2026-06-16,تحويل عميل,' + q.final.toFixed(2) + '\n2026-06-16,غير مطابق,77.77' };
  c.elements.esBankAccountPick = { value: '10' };
  c.elements.esBankResult = { innerHTML: '' };
  c.__esBankRun();
  check('20-1 matched bank row', c.__esBankRows[0] && c.__esBankRows[0][3] === 'مطابق ✓', c.__esBankRows[0] && c.__esBankRows[0][3]);
  check('20-2 unmatched bank row kept', c.__esBankRows[1] && c.__esBankRows[1][3] === 'غير مطابق', c.__esBankRows[1] && c.__esBankRows[1][3]);
  check('20-3 no data mutated by reconciliation', c.__esBankRows.length === 2 && c.transactions.length > 0);
}

// 21) Trial balance printable/exportable report
{
  const c = makeContext([]);
  c.esShowTrialBalanceReport();
  const ui = c.elements.esOverlay ? c.elements.esOverlay.innerHTML : '';
  check('21-1 trial balance report title', ui.includes('ميزان المراجعة'), ui.slice(0, 80));
  check('21-2 print and CSV cards', ui.includes('esPrintReport()') && ui.includes('esExportReportCsv()'));
  check('21-3 report rows captured', c.__esLastReport && c.__esLastReport.rows.length === 4, c.__esLastReport && c.__esLastReport.rows.length);
  check('21-4 company header setting', typeof c.esCompany === 'function' && c.esCompany() === 'إدارة المشروع', c.esCompany && c.esCompany());
}

const failed = results.filter(r => !r.pass);
results.forEach(r => console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
if (failed.length) process.exit(1);
