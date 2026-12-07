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
let transactions = [];
let installments = [];
let products = [];
let merchantSales = [];
let merchantPurchases = [];
let partners = [];
let periodLockDate = null;
let saveFailures = 0;
let saveCalls = 0;
let directFailure = false;
let auditRows = [];
let txSeq = 0;
function saveData() {
  saveCalls += 1;
  if (saveFailures > 0) { saveFailures -= 1; throw new Error('idb_fail'); }
  return Promise.resolve();
}
function logAudit(action, area, ref, detail) {
  auditRows.push({ action: action, area: area, ref: ref, detail: detail });
}
function isDateLocked() { return false; }
function __setSaveFailures(n) { saveFailures = n; }
function __setDirectFailure(v) { directFailure = !!v; }
function __transactions() { return transactions; }
function __auditRows() { return auditRows; }
function __products() { return products; }
function __merchantSales() { return merchantSales; }
function __partners() { return partners; }
function __resetStores() {
  chartOfAccounts.length = 0;
  journalEntries.length = 0;
  journalLines.length = 0;
  generalLedger.length = 0;
  glMeta.length = 0;
  transactions.length = 0;
  installments.length = 0;
  products.length = 0;
  merchantSales.length = 0;
  merchantPurchases.length = 0;
  partners.length = 0;
  auditRows.length = 0;
  window.__glReconciled = false;
}
window.BusinessLogic = {
  genId: function () { txSeq += 1; return 'tx-' + txSeq; },
  postTransaction: function (o) {
    var amt = parseFloat(o && o.amount);
    if (!isFinite(amt) || amt <= 0) return null;
    var txn = {
      id: this.genId(),
      type: (o && o.type) || '',
      amount: amt,
      accountId: o && o.accountId,
      merchantId: o && o.merchantId,
      instId: o && o.instId,
      arabonId: o && o.arabonId,
      partnerId: o && o.partnerId,
      toAccountId: o && o.toAccountId,
      fromAccountId: o && o.fromAccountId,
      notes: (o && o.notes) || '',
      sourceType: (o && o.sourceType) || '',
      sourceId: (o && o.sourceId) || '',
      operationType: (o && o.operationType) || '',
      date: (o && o.date) || new Date().toISOString()
    };
    transactions.push(txn);
    return txn;
  },
  createInstallment: function (o) {
    var id = 'I' + (installments.length + 1);
    var inst = {
      id: id, contractNo: id, deviceName: (o && o.deviceName) || 'Test',
      purchasePrice: Number((o && o.purchasePrice) || 22000),
      paidUpfront: Number((o && o.paidUpfront) || 10000),
      remainingBalance: Number((o && o.remainingBalance) || 16200),
      unitCost: Number((o && o.unitCost) || 20020),
      date: (o && o.date) || new Date().toISOString()
    };
    installments.push(inst);
    return { success: true, installmentId: inst.id, sourceId: id };
  },
  sellToMerchant: function (o) {
    if (directFailure) return { success: false, reason: 'forced_failure' };
    var sid = o.sourceId || ('MS-' + this.genId());
    var sale = { id: 'S' + txSeq + 1, transactionId: sid, productId: o.productId,
      unitCost: o.unitCost || 0, quantity: o.qty, sellPrice: parseFloat(o.actualTotal) / o.qty,
      date: o.date || new Date().toISOString() };
    merchantSales.push(sale);
    var prod = products.find(function (p) { return p.id == o.productId; });
    if (prod) prod.stock = (prod.stock || 0) - o.qty;
    return { success: true, saleId: sale.id, transactionIds: [], sourceId: sid };
  },
  purchaseFromMerchant: function (o) {
    var sid = o.sourceId || ('MP-' + this.genId());
    var purchase = { id: 'P' + (txSeq + 1), transactionId: sid, productId: o.productId,
      unitCost: o.costPrice, quantity: o.qty, date: o.date || new Date().toISOString() };
    merchantPurchases.push(purchase);
    return { success: true, purchaseId: purchase.id, transactionIds: [], sourceId: sid };
  },
  editMerchantSaleAtomic: function (o) {
    var sale = merchantSales.find(function (s) { return s.id == o.saleId; });
    if (!sale) return { success: false, reason: 'not_found' };
    var oldTotal = sale.quantity * sale.sellPrice;
    var qty = parseInt(o.quantity, 10);
    var price = parseFloat(o.sellPrice);
    sale.quantity = qty;
    sale.sellPrice = price;
    return { success: true, total: qty * price, oldTotal: oldTotal, qty: qty };
  },
  deleteMerchantSaleAtomic: function (id) {
    var i = merchantSales.findIndex(function (s) { return s.id == id; });
    if (i < 0) return { success: false, reason: 'not_found' };
    merchantSales.splice(i, 1);
    return { success: true };
  },
  editMerchantPurchaseAtomic: function (o) {
    var purchase = merchantPurchases.find(function (p) { return p.id == o.purchaseId; });
    if (!purchase) return { success: false, reason: 'not_found' };
    var oldTotal = purchase.quantity * purchase.unitCost;
    var qty = parseInt(o.quantity, 10);
    var price = parseFloat(o.costPrice);
    purchase.quantity = qty;
    purchase.unitCost = price;
    return { success: true, total: qty * price, oldTotal: oldTotal, qty: qty };
  },
  deleteMerchantPurchaseAtomic: function (id) {
    var i = merchantPurchases.findIndex(function (p) { return p.id == id; });
    if (i < 0) return { success: false, reason: 'not_found' };
    merchantPurchases.splice(i, 1);
    return { success: true };
  },
  admitPartner: function (o) {
    var id = 'AD-' + this.genId();
    var newId = o.existingPartnerId || ('P' + (partners.length + 1));
    var rec = { id: id, date: o.date || new Date().toISOString(),
      amountPaid: parseFloat(o.amount) || 0, accountId: o.accountId,
      sellerId: o.sellerId, capitalTransferred: parseFloat(o.amount) || 0 };
    partners.push({ id: newId, name: o.name || 'شريك', balance: 0, profitPercent: 0 });
    return { success: true, admissionId: id, record: rec, amount: rec.amountPaid,
      capitalTransferred: rec.capitalTransferred, newPartnerId: newId, journal: [] };
  },
  reversePartnerAdmission: function () { return { success: true }; },
  convertArabonToInstallment: function () { return { success: true, installmentId: 'I-1' }; },
  voidOperation: function (type, id, reason, txns) {
    var list = Array.isArray(txns) ? txns : [txns];
    transactions = transactions.filter(function (t) {
      return !list.some(function (x) { return x && String(x.id) === String(t.id); });
    });
    return { success: true, entityType: type, entityId: id };
  },
  editManualTransaction: function (id, updates) {
    var t = transactions.find(function (x) { return String(x.id) === String(id); });
    if (!t) return { success: false, reason: 'not_found' };
    ['type', 'amount', 'date', 'accountId', 'notes'].forEach(function (k) {
      if (updates[k] !== undefined) t[k] = updates[k];
    });
    return { success: true };
  }
};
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

  // ── المرحلة 1ب: BusinessLogic.postTransaction bridge ───────────────
  context.__resetStores();
  const pt = function (o) { return context.BusinessLogic.postTransaction(o); };
  const date1b = '2026-03-01T10:00:00.000Z';

  const sale1b = pt({
    type: 'sale_cash', amount: '100.00', accountId: 7, qty: 2, unitCost: '40.00',
    discount: 0, notes: 'بيع نقدي', sourceType: 'sale_cash', sourceId: 'BL-S1',
    operationType: 'create', date: date1b
  });
  check('bridge preserves transaction return shape', !!sale1b
    && context.__transactions()[0] === sale1b
    && JSON.stringify(sale1b).indexOf('journalEntryIds') === -1);
  check('sale posts revenue and COGS', A.stores().je.length === 2 && A.stores().gl.length === 4
    && A.stores().gl.some(function (r) { return r.accountCode === '411-SAL' && r.credit === 10000; })
    && A.stores().gl.some(function (r) { return r.accountCode === '511-COGS' && r.debit === 8000; })
    && A.stores().gl.some(function (r) { return r.accountCode === '114-INV' && r.credit === 8000; }));
  check('sale bridge journals balanced', A.reconcile().ok && A.stores().gl.every(function (r) {
    return Number.isInteger(r.debit) && Number.isInteger(r.credit);
  }));
  await context.saveData();

  pt({ type: 'purchase', amount: '250.50', accountId: 7, sourceType: 'purchase',
    sourceId: 'BL-P1', operationType: 'create', date: date1b });
  pt({ type: 'expense', amount: '12.34', accountId: 7, sourceType: 'expense',
    sourceId: 'BL-E1', operationType: 'create', date: date1b });
  pt({ type: 'income', amount: '50.00', accountId: 7, sourceType: 'income',
    sourceId: 'BL-I1', operationType: 'create', date: date1b });
  pt({ type: 'payment_in', amount: '30.75', accountId: 7, merchantId: 3,
    sourceType: 'merchant_payment', sourceId: 'BL-R1', operationType: 'create', date: date1b });
  pt({ type: 'payment_out', amount: '10.25', accountId: 7, merchantId: 3,
    sourceType: 'merchant_payment_out', sourceId: 'BL-O1', operationType: 'create', date: date1b });
  check('purchase/expense/receipt/payment posted', A.stores().je.length === 7 && A.stores().gl.length === 14);
  check('pattern account mapping', ['114-INV', '521-EXP', '412-OTH', '116-MAR', '211-AP'].every(function (code) {
    return A.stores().gl.some(function (r) { return r.accountCode === code; });
  }));
  check('pattern journals balanced', A.reconcile().ok);
  await context.saveData();

  pt({ type: 'transfer_out', amount: '20.00', accountId: 7, fromAccountId: 7, toAccountId: 9,
    sourceType: 'transfer', sourceId: 'BL-T1', operationType: 'out', date: date1b });
  pt({ type: 'transfer_in', amount: '20.00', accountId: 9, fromAccountId: 7, toAccountId: 9,
    sourceType: 'transfer', sourceId: 'BL-T1', operationType: 'in', date: date1b });
  check('transfer posts one balanced journal', A.stores().je.length === 8
    && A.stores().gl.some(function (r) { return r.accountCode === 'ACC-9' && r.debit === 2000; })
    && A.stores().gl.some(function (r) { return r.accountCode === 'ACC-7' && r.credit === 2000; })
    && context.__auditRows().some(function (a) { return a.action === 'journal_skipped' && /transfer_in/.test(a.detail); }));
  await context.saveData();

  const jeBeforeDup = A.stores().je.length;
  const txBeforeDup = context.__transactions().length;
  const duplicate1b = pt({
    type: 'sale_cash', amount: '100.00', accountId: 7, qty: 2, unitCost: '40.00',
    sourceType: 'sale_cash', sourceId: 'BL-S1', operationType: 'create', date: date1b
  });
  check('bridge duplicate rejected without partial rows', duplicate1b === null
    && A.stores().je.length === jeBeforeDup
    && context.__transactions().length === txBeforeDup);

  const glBeforeBridgeFail = A.stores().gl.length;
  const txBeforeBridgeFail = context.__transactions().length;
  context.__setSaveFailures(1);
  pt({ type: 'expense', amount: '5.00', accountId: 7, sourceType: 'expense',
    sourceId: 'BL-F1', operationType: 'create', date: date1b });
  await expectThrow('bridge save failure surfaced', context.saveData(), 'idb_fail');
  check('bridge save failure rolls back journal and source txn', A.stores().gl.length === glBeforeBridgeFail
    && context.__transactions().length === txBeforeBridgeFail
    && !A.stores().meta.some(function (m) { return m.id === 'expense|BL-F1|create|expense'; }),
    JSON.stringify({ gl: A.stores().gl.length, expectedGl: glBeforeBridgeFail,
      tx: context.__transactions().length, expectedTx: txBeforeBridgeFail,
      meta: A.stores().meta.map(function (m) { return m.id; }) }));
  check('all bridge journals reconcile', A.reconcile().ok);

  check('bundle 1b bridge markers', html.indexOf('window.BusinessLogic.__gl1aPostWrapped') !== -1
    && html.indexOf('function journalPlansFor') !== -1
    && /qty: q,\r?\n\s*date: txnDate/.test(html));

  // ── المرحلة 1ج: المسارات المباشرة التي تتجاوز postTransaction ──────
  context.__resetStores();
  await context.saveData();
  const bl = context.BusinessLogic;
  const date1c = '2026-04-01T08:00:00.000Z';
  const hasGL = function (code, side, minor) {
    return A.stores().gl.some(function (r) {
      return r.accountCode === code && r[side] === minor;
    });
  };

  context.__products().push({ id: 11, name: 'هاتف', stock: 10, costPrice: 40 });
  const merchantSale = bl.sellToMerchant({ merchantId: 2, productId: 11,
    qty: 2, actualTotal: 300, unitCost: 40, date: date1c });
  check('merchant sale posts receivable + revenue + COGS', !!merchantSale.success
    && A.stores().je.length === 2
    && hasGL('116-MAR', 'debit', 30000) && hasGL('411-SAL', 'credit', 30000)
    && hasGL('511-COGS', 'debit', 8000) && hasGL('114-INV', 'credit', 8000));
  check('merchant sale journals balanced', A.reconcile().ok);
  await context.saveData();

  bl.editMerchantSaleAtomic({ saleId: merchantSale.saleId, quantity: 3, sellPrice: 90 });
  check('merchant sale edit reverses then corrects', A.stores().je.length === 6
    && hasGL('116-MAR', 'credit', 30000) && hasGL('116-MAR', 'debit', 27000)
    && hasGL('411-SAL', 'debit', 30000) && hasGL('411-SAL', 'credit', 27000),
    JSON.stringify({ je: A.stores().je.length,
      keys: A.stores().je.map(function (e) { return e.sourceKey; }),
      mar: A.stores().gl.filter(function (r) { return r.accountCode === '116-MAR'; }) }));
  check('merchant sale edit stays balanced', A.reconcile().ok);
  await context.saveData();

  bl.deleteMerchantSaleAtomic(merchantSale.saleId, 'إلغاء بيع تاجر');
  check('merchant sale deletion reverses posted entries', A.stores().je.length === 8
    && A.stores().je.filter(function (e) { return e.sourceType === 'reversal'; }).length === 4,
    JSON.stringify({ je: A.stores().je.length,
      reversals: A.stores().je.filter(function (e) { return e.sourceType === 'reversal'; }).length,
      keys: A.stores().je.map(function (e) { return e.sourceKey; }) }));
  check('merchant sale deletion stays balanced', A.reconcile().ok);
  await context.saveData();

  const jeBeforeFailedDirect = A.stores().je.length;
  context.__setDirectFailure(true);
  bl.sellToMerchant({ merchantId: 2, productId: 11, qty: 1,
    actualTotal: 100, unitCost: 40, date: date1c });
  context.__setDirectFailure(false);
  check('failed direct operation writes no journal', A.stores().je.length === jeBeforeFailedDirect
    && A.reconcile().ok);
  await context.saveData();

  context.__resetStores();
  await context.saveData();
  const merchantPurchase = bl.purchaseFromMerchant({ merchantId: 2, productId: 11,
    qty: 3, costPrice: 25, date: date1c });
  check('merchant purchase posts inventory + payable', !!merchantPurchase.success
    && A.stores().je.length === 1
    && hasGL('114-INV', 'debit', 7500) && hasGL('211-AP', 'credit', 7500));
  bl.purchaseFromMerchant({ merchantId: 2, productId: 11, qty: 3, costPrice: 25,
    sourceId: merchantPurchase.sourceId, date: date1c });
  check('merchant purchase duplicate rejected', A.stores().je.length === 1);
  check('merchant purchase journals balanced', A.reconcile().ok);
  await context.saveData();

  context.__resetStores();
  await context.saveData();
  const admission = bl.admitPartner({ method: 'cash_injection', amount: '1000.00',
    accountId: 7, name: 'شريك جديد', date: date1c });
  const partnerCodes = A.stores().gl.map(function (r) { return String(r.accountCode); });
  check('partner admission posts cash + partner capital', !!admission.success
    && A.stores().je.length === 1
    && hasGL('ACC-7', 'debit', 100000)
    && partnerCodes.some(function (c) { return /^212-PTR-/.test(c); })
    && A.stores().gl.some(function (r) { return /^212-PTR-/.test(r.accountCode) && r.credit === 100000; }));
  bl.reversePartnerAdmission(admission.admissionId);
  check('partner admission reversal balanced', A.stores().je.length === 2 && A.reconcile().ok);
  await context.saveData();

  context.__resetStores();
  await context.saveData();
  const voidTxn = pt({ type: 'expense', amount: '15.00', accountId: 7,
    sourceType: 'expense', sourceId: 'V-1', operationType: 'create', date: date1c });
  await context.saveData();
  bl.voidOperation('expense', voidTxn.id, 'إلغاء مصروف', [voidTxn]);
  check('void reverses original journal', A.stores().je.length === 2
    && A.stores().je.some(function (e) { return e.reversalOf === A.stores().je[0].id; })
    && hasGL('521-EXP', 'credit', 1500));
  check('void stays balanced', A.reconcile().ok);
  await context.saveData();

  context.__resetStores();
  await context.saveData();
  const editTxn = pt({ type: 'income', amount: '20.00', accountId: 7,
    sourceType: 'income', sourceId: 'E-1', operationType: 'create', date: date1c });
  await context.saveData();
  bl.editManualTransaction(editTxn.id, { amount: '25.00' });
  check('direct edit reverses old leg and posts correction', A.stores().je.length === 3
    && hasGL('412-OTH', 'debit', 2000) && hasGL('ACC-7', 'credit', 2000)
    && hasGL('ACC-7', 'debit', 2500) && hasGL('412-OTH', 'credit', 2500),
    JSON.stringify({ je: A.stores().je.length,
      keys: A.stores().je.map(function (e) { return e.sourceKey; }),
      audit: context.__auditRows().filter(function (a) { return /journal_/.test(a.action); }) }));
  check('direct edit stays balanced', A.reconcile().ok);
  const tb1c = A.buildGLTrialBalance();
  check('trial balance after 1c rebuilds from GL', !!tb1c
    && tb1c.source === 'GL' && tb1c.totals.balanced === true
    && Number(tb1c.totals.difference) === 0);
  await context.saveData();

  // New installment contracts must post their own sale and cost legs; the
  // frozen legacy correction must never be needed for future contracts.
  context.__resetStores();
  await context.saveData();
  const madeInst = bl.createInstallment({ purchasePrice: 22000, paidUpfront: 10000,
    remainingBalance: 16200, unitCost: 20020, deviceName: 'Auto Journal Test',
    date: '2026-11-30T12:00:00.000Z' });
  check('installment created', !!madeInst && madeInst.success === true, JSON.stringify(madeInst));
  check('installment posts revenue and cost automatically', A.stores().je.length === 2
    && hasGL('115-AR', 'debit', 2620000) && hasGL('411-SAL', 'credit', 2620000)
    && hasGL('511-COGS', 'debit', 2002000) && hasGL('114-INV', 'credit', 2002000),
    JSON.stringify({ je: A.stores().je.length,
      keys: A.stores().je.map(function (e) { return e.sourceKey; }) }));
  check('installment auto journals are balanced', A.reconcile().ok);
  const reconAuto = A.reconcileLegacy();
  check('auto installment sources are documented', !reconAuto.issues.some(function (i) {
    return i.code === 'UNEXPECTED_GL_SOURCE' && /installment_(sale|cogs)/.test(String(i.ref || ''));
  }), JSON.stringify(reconAuto.issues));
  let duplicateAuto = false;
  try { bl.createInstallment({ purchasePrice: 1, paidUpfront: 0, remainingBalance: 1, unitCost: 1 }); }
  catch (e) { duplicateAuto = true; }
  check('second contract gets independent source keys', A.stores().je.length === 4 && !duplicateAuto,
    JSON.stringify(A.stores().je.map(function (e) { return e.sourceKey; })));
  await context.saveData();

  bl.convertArabonToInstallment({ arabonId: 'A-1' });
  check('arabon conversion audit instead of invented entry', context.__auditRows()
    .some(function (a) { return a.action === 'journal_skipped' && /arabon_to_installment/.test(a.detail); }));

  // Module-native GL (payroll, recurring expenses) can stay in the ledger after
  // its local mirror row is deleted or reversed. It must be documented as
  // posted, never reported as UNEXPECTED_GL_SOURCE (that flips the UI back to
  // the legacy trial balance).
  await A.post({
    sourceType: 'salary_accrual', sourceId: 'emp-test|2030-01~dabc1234',
    operationType: 'accrue', sourceKey: 'salary_accrual|emp-test|2030-01~dabc1234|accrue|salary_accrual',
    lines: [{ accountCode: '521-EXP', debit: 100, credit: 0 },
      { accountCode: '213-SAL', debit: 0, credit: 100 }]
  });
  await A.post({
    sourceType: 'recurring_expense', sourceId: 'rec_test_2030-01-01~dabc1234',
    operationType: 'create', sourceKey: 'recurring_expense|rec_test_2030-01-01~dabc1234|create|expense',
    lines: [{ accountCode: '521-EXP', debit: 50, credit: 0 },
      { accountCode: '213-SAL', debit: 0, credit: 50 }]
  });
  const reconModule = A.reconcileLegacy();
  check('module-native GL sources are documented', !reconModule.issues.some(function (i) {
    return i.code === 'UNEXPECTED_GL_SOURCE' && /salary_accrual|recurring_expense/.test(String(i.ref || ''));
  }), JSON.stringify(reconModule.issues));

  check('bundle 1c direct hooks', html.indexOf('function wrapDirectMutationPaths') !== -1
    && html.indexOf("wrapMethod('sellToMerchant'") !== -1
    && html.indexOf("wrapMethod('voidOperation'") !== -1
    && html.indexOf('function reverseBySource') !== -1);

  context.__resetStores();
  const added = await A.migrate();
  check('migration is additive with backup marker', added >= 10
    && !!context.localStorage.getItem('__accounting_migration_snapshot_v1__')
    && A.stores().coa.some(function (a) { return a.code === '114-INV'; }));
  check('migration source metadata present', A.stores().coa.every(function (a) { return !!a.source && !!a.code; }));

  check('bundle DB version 8', html.indexOf('const DB_VERSION = 8;') !== -1);
  // glMeta is persisted either by the per-key writer or the bulk-save map.
  check('bundle mirrors new stores', html.indexOf("lsSet('glMeta', JSON.stringify(glMeta));") !== -1
    || html.indexOf('glMeta: JSON.stringify(glMeta),') !== -1
    || html.indexOf('out.glMeta = JSON.stringify(glMeta);') !== -1);
  check('bundle sync append-only stores', html.indexOf('journalEntries: 1, journalLines: 1, generalLedger: 1, glMeta: 1') !== -1);
  check('bundle native backup hook', html.indexOf('__gl1aAutoWrapped') !== -1);
  check('app_fixed.html untouched by harness', !moduleCode.includes('app_fixed.html ='));

  // ── المرحلة 1هـ: محوّل ميزان الواجهة ──────────────────────────────
  const uiMarker = '/* accounting-ui-1e:';
  const uiAt = html.indexOf(uiMarker);
  check('bundle 1e UI adapter present', uiAt >= 0
    && html.indexOf('window.__legacyBuildTrialBalance') !== -1
    && html.indexOf('window.__glUiAdapter') !== -1);
  if (uiAt >= 0) {
    const uiOpen = html.lastIndexOf('<script>', uiAt);
    const uiClose = html.indexOf('</script>', uiAt);
    const uiCode = html.slice(html.indexOf('>', uiOpen) + 1, uiClose);
    context.BusinessLogic.buildTrialBalance = function () {
      return {
        source: 'legacy', leaves: [], tree: [],
        totals: { debit: 1, credit: 1, difference: 0, explained: 0, unexplained: 0, balanced: true },
        summary: { assets: 0, liabilities: 0, capital: 0, netProfit: 0 }
      };
    };
    vm.runInContext(uiCode, context, { filename: 'accounting-ui-1e.js' });

    await A.post({
      sourceType: 'sale', sourceId: 'UI-1', operationType: 'cash',
      lines: [
        { accountCode: 'ACC-1', debit: '10', credit: 0 },
        { accountCode: '411-SAL', debit: 0, credit: '10' }
      ]
    });
    const originalReconLegacy = A.reconcileLegacy;
    const originalReconcile = A.reconcile;
    A.reconcileLegacy = function () {
      return { stop: false, balanced: true, glBalanced: true,
        migrationAllowed: true, unexplained: 0, issues: [] };
    };
    A.reconcile = function () { context.__glReconciled = true; return { ok: true, issues: [] }; };

    const uiTb = context.BusinessLogic.buildTrialBalance();
    check('1e UI balance reads GL only', uiTb.source === 'GL'
      && context.__glUiAdapter.active === true && context.__glUiAdapter.source === 'GL'
      && uiTb.totals.reconciled === true && uiTb.totals.balanced === true
      && uiTb.totals.explained === 0 && uiTb.totals.unexplained === 0
      && uiTb.leaves.length > 0, JSON.stringify({ reason: context.__glUiAdapter.lastReason, totals: uiTb.totals }));
    check('1e adapter keeps legacy report shape', Array.isArray(uiTb.tree)
      && uiTb.tree.some(function (n) { return n.level === 1; })
      && uiTb.leaves.every(function (l) {
        return typeof l.name === 'string' && typeof l.balance === 'number' && !!l.source;
      })
      && !!uiTb.summary && typeof uiTb.summary.netProfit === 'number'
      && typeof uiTb.income.netProfit === 'number');

    A.reconcileLegacy = function () {
      return { stop: true, balanced: false, glBalanced: false,
        migrationAllowed: false, unexplained: 1, issues: [{ code: 'STOP' }] };
    };
    const fallbackTb = context.BusinessLogic.buildTrialBalance();
    check('1e adapter falls back when GL gate fails', fallbackTb.source === 'legacy'
      && context.__glUiAdapter.active === false && context.__glUiAdapter.source === 'legacy');
    A.reconcileLegacy = originalReconLegacy;
    A.reconcile = originalReconcile;
  }

  console.log('\n' + passed + '/' + (passed + failed) + ' accounting 1a/1b/1c/1d/1e checks passed');
  process.exit(failed ? 1 : 0);
})().catch(function (error) {
  console.error(error && error.stack || error);
  process.exit(1);
});
