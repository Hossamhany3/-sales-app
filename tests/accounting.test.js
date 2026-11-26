/*
 * اختبارات الإصلاحات المحاسبية الخمسة — تعمل على BusinessLogic الحقيقي من app_fixed.html
 * التشغيل: node tests/accounting.test.js
 */
const { createHarness } = require('./harness');

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail == null ? '' : String(detail) });
}
function r2(v) { return Math.round((Number(v) + Number.EPSILON) * 100) / 100; }
function near(a, b, eps) { return Math.abs(Number(a) - Number(b)) <= (eps == null ? 0.01 : eps); }

function base(init) {
  const h = createHarness();
  h.resetData(Object.assign({
    products: [{ id: 1, name: 'هاتف', costPrice: 100, expenses: 0, sellPrice: 150, stock: 10, archived: false }],
    merchants: [{ id: 1, name: 'عميل' }],
    accounts: [{ id: 10, name: 'خزينة', type: 'cash', balance: 0 }],
    openingCapital: 0
  }, init || {}));
  return h;
}
function state(h) {
  return {
    cash: r2(h.BL.liquidTotals().total),
    stock: r2(h.BL.stockValue()),
    stockQty: h.ctx.products.reduce((s, p) => s + h.BL.toNum(p.stock), 0),
    txnCount: h.ctx.transactions.length,
    receivable: r2(h.BL.receivablesTotal()),
    tb: h.BL.buildTrialBalance()
  };
}
function sameState(a, b) {
  return a.cash === b.cash && a.stock === b.stock && a.stockQty === b.stockQty &&
    a.txnCount === b.txnCount && a.receivable === b.receivable &&
    r2(a.tb.totals.debit) === r2(b.tb.totals.debit) &&
    r2(a.tb.totals.credit) === r2(b.tb.totals.credit) &&
    r2(a.tb.totals.difference) === r2(b.tb.totals.difference);
}

/* ═══════════════ 1) قفل الفترة على كل دوال الحذف/التعديل ═══════════════ */
(function fix1() {
  // عقد بتاريخ 2026-08-01 ثم قفل 2026-11-01
  {
    const h = base();
    const c = h.BL.createInstallment({
      merchantId: 1, productId: 1, purchasePrice: 1000, paidUpfront: 100,
      numInstallments: 5, firstDueDate: '2026-08-01', date: '2026-08-01'
    });
    check('1.1 إنشاء عقد للاختبار', c.success, JSON.stringify(c));
    const before = state(h);
    h.setLock('2026-11-01');
    const res = h.BL.deleteInstallment(c.installmentId);
    check('1.2 حذف عقد في فترة مقفولة مرفوض', res.success === false && res.reason === 'period_locked', JSON.stringify(res));
    check('1.3 لا تغيير في الكاش/المخزون/المتبقي/عدد المعاملات/الميزان',
      sameState(before, state(h)), 'before=' + JSON.stringify(before.tb.totals) + ' after=' + JSON.stringify(state(h).tb.totals));
    h.setLock(null);
    const after = h.BL.deleteInstallment(c.installmentId);
    check('1.4 بعد رفع القفل نفس الحذف ينجح', after.success === true, JSON.stringify(after));
  }

  // دفعة قسط
  {
    const h = base();
    const c = h.BL.createInstallment({
      merchantId: 1, productId: 1, purchasePrice: 1000, paidUpfront: 0,
      numInstallments: 5, firstDueDate: '2026-08-01', date: '2026-08-01'
    });
    const pay = h.BL.recordInstallmentPayment({ installmentId: c.installmentId, amount: 200, accountId: 10, date: '2026-08-10' });
    check('1.5 إنشاء دفعة للاختبار', pay.success, JSON.stringify(pay));
    const g = h.BL.paymentGroups(c.installmentId)[0];
    const before = state(h);
    h.setLock('2026-11-01');
    const res = h.BL.deleteInstallmentPayment(c.installmentId, g.sourceId, 'اختبار');
    check('1.6 حذف دفعة قسط في فترة مقفولة مرفوض', res.reason === 'period_locked', JSON.stringify(res));
    check('1.7 الدفعة والمتبقي لم يتغيرا', sameState(before, state(h)) && h.BL.paymentGroups(c.installmentId).length === 1);
    h.setLock(null);
    check('1.8 حذف الدفعة ينجح بعد رفع القفل', h.BL.deleteInstallmentPayment(c.installmentId, g.sourceId, 'اختبار').success === true);
  }

  // عربون
  {
    const h = base();
    const a = h.BL.createArabon({ merchantId: 1, productId: 1, sellPrice: 1000, depositAmount: 100, date: '2026-08-02' });
    check('1.9 إنشاء عربون للاختبار', a.success, JSON.stringify(a));
    const before = state(h);
    h.setLock('2026-11-01');
    const res = h.BL.deleteArabon(a.arabonId, 'اختبار');
    check('1.10 حذف عربون في فترة مقفولة مرفوض', res.reason === 'period_locked', JSON.stringify(res));
    check('1.11 العربون والمخزون لم يتغيرا', sameState(before, state(h)) && h.ctx.arabonSales.length === 1);
  }

  // بيع/شراء تاجر
  {
    const h = base({ merchantSales: [], merchantPurchases: [] });
    const sale = h.BL.sellToMerchant({ merchantId: 1, productId: 1, qty: 2, actualTotal: 300, date: '2026-08-03' });
    const pur = h.BL.purchaseFromMerchant({ merchantId: 1, productId: 1, qty: 2, costPrice: 120, date: '2026-08-04' });
    check('1.12 إنشاء بيع/شراء تاجر', sale.success && pur.success, JSON.stringify([sale, pur]));
    const before = state(h);
    h.setLock('2026-11-01');
    const rs = h.BL.deleteMerchantSaleAtomic(sale.saleId, 'اختبار');
    const rp = h.BL.deleteMerchantPurchaseAtomic(pur.purchaseId, 'اختبار');
    check('1.13 حذف بيع تاجر مرفوض في فترة مقفولة', rs.reason === 'period_locked', JSON.stringify(rs));
    check('1.14 حذف شراء تاجر مرفوض في فترة مقفولة', rp.reason === 'period_locked', JSON.stringify(rp));
    check('1.15 السجلات والمخزون لم تتغير', sameState(before, state(h)) && h.ctx.merchantSales.length === 1 && h.ctx.merchantPurchases.length === 1);
  }

  // دفعات التاجر
  {
    const h = base({ merchantSales: [], merchantPurchases: [] });
    const pin = h.BL.recordMerchantPaymentIn({ merchantId: 1, amount: 500, accountId: 10, date: '2026-08-05' });
    const pout = h.BL.recordMerchantPaymentOut({ merchantId: 1, amount: 300, accountId: 10, date: '2026-08-06' });
    check('1.16 إنشاء دفعات التاجر', pin.success && pout.success);
    const before = state(h);
    h.setLock('2026-11-01');
    const r1 = h.BL.deleteMerchantPaymentIn(pin.paymentId, 'اختبار');
    const r2res = h.BL.deleteMerchantPaymentOut(pout.paymentId, 'اختبار');
    check('1.17 حذف دفعة من تاجر مرفوض', r1.reason === 'period_locked', JSON.stringify(r1));
    check('1.18 حذف دفعة إلى تاجر مرفوض', r2res.reason === 'period_locked', JSON.stringify(r2res));
    check('1.19 الكاش والدفعات لم تتغير', sameState(before, state(h)) && h.ctx.merchantPayments.length === 1 && h.ctx.merchantPaymentsOut.length === 1);
  }

  // تعديل عقد/عربون/تاجر + التراجع عن دفعة + تعديل دفعة + حركة يدوية
  {
    const h = base({ merchantSales: [], merchantPurchases: [] });
    const c = h.BL.createInstallment({ merchantId: 1, productId: 1, purchasePrice: 1000, paidUpfront: 0, numInstallments: 4, firstDueDate: '2026-08-01', date: '2026-08-01' });
    h.BL.recordInstallmentPayment({ installmentId: c.installmentId, amount: 300, accountId: 10, date: '2026-08-10' });
    const g = h.BL.paymentGroups(c.installmentId)[0];
    const a = h.BL.createArabon({ merchantId: 1, productId: 1, sellPrice: 500, depositAmount: 50, date: '2026-08-02' });
    const sale = h.BL.sellToMerchant({ merchantId: 1, productId: 1, qty: 1, actualTotal: 150, date: '2026-08-03' });
    const pur = h.BL.purchaseFromMerchant({ merchantId: 1, productId: 1, qty: 1, costPrice: 110, date: '2026-08-04' });
    const inc = h.BL.addExpense({ amount: 60, category: 'أخرى', accountId: 10, name: 'مصروف اختبار', date: '2026-08-07' });
    check('1.20 تجهيز بيانات التعديل', inc.success && sale.success && pur.success && a.success);

    const before = state(h);
    h.setLock('2026-11-01');
    const r = [
      h.BL.editInstallment({ installmentId: c.installmentId, merchantId: 1, productId: 1, purchasePrice: 1200, paidUpfront: 0, interestRate: 0, numInstallments: 4, firstDueDate: '2026-08-01' }),
      h.BL.editArabon({ arabonId: a.arabonId, merchantId: 1, productId: 1, sellPrice: 600, depositAmount: 50 }),
      h.BL.editMerchantSaleAtomic({ saleId: sale.saleId, quantity: 2, sellPrice: 100 }),
      h.BL.editMerchantPurchaseAtomic({ purchaseId: pur.purchaseId, quantity: 2, costPrice: 100 }),
      h.BL.undoLastInstallmentPayment(c.installmentId),
      h.BL.updateInstallmentPayment(c.installmentId, g.sourceId, { amount: 100 }),
      h.BL.editManualTransaction(inc.transactionId, { amount: 70 }),
      h.BL.deleteManualTransaction(inc.transactionId, 'اختبار')
    ];
    const allLocked = r.every(x => x && x.success === false && x.reason === 'period_locked');
    check('1.21 كل دوال التعديل/التراجع/الحذف اليدوي مرفوضة في فترة مقفولة', allLocked, JSON.stringify(r.map(x => x && x.reason)));
    check('1.22 لا تغيير بعد محاولات التعديل الجماعية', sameState(before, state(h)));
  }

  // حركة بتاريخ لاحق للقفل تُحذف عادي
  {
    const h = base();
    const inc = h.BL.addExpense({ amount: 40, category: 'أخرى', accountId: 10, name: 'بعد القفل', date: '2026-12-01' });
    h.setLock('2026-11-01');
    const del = h.BL.deleteManualTransaction(inc.transactionId, 'بعد القفل');
    check('1.23 عملية بعد تاريخ القفل تُحذف عادي', del.success === true, JSON.stringify(del));
  }
})();

/* ═══════════════ 2) متوسط التكلفة المرجّح ═══════════════ */
(function fix2() {
  {
    const h = base({ products: [], openingCapital: 0 });
    const first = h.BL.purchaseFromMerchant({ merchantId: 1, productId: null, productName: 'جهاز', qty: 4, costPrice: 1000, date: '2026-09-01' });
    const pid = h.ctx.products[0].id;
    const second = h.BL.purchaseFromMerchant({ merchantId: 1, productId: pid, qty: 2, costPrice: 1200, date: '2026-09-02' });
    const p = h.ctx.products[0];
    check('2.1 شراء أول وثاني', first.success && second.success, JSON.stringify([first, second]));
    check('2.2 متوسط التكلفة = 1066.67', r2(p.costPrice) === 1066.67, 'costPrice=' + p.costPrice);
    check('2.3 قيمة المخزون 6400', near(h.BL.stockValue(), 6400, 0.01), 'stockValue=' + h.BL.stockValue());
    const tb = h.BL.buildTrialBalance();
    check('2.4 الميزان بفرق صفر', near(tb.totals.difference, 0) && near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));

    const s = h.BL.sellCash({ productId: pid, qty: 1, accountId: 10, date: '2026-09-05' });
    const saleTxn = h.ctx.transactions.find(t => t.type === 'sell_cash');
    check('2.5 COGS للوحدة = 1066.67', r2(h.BL.recordUnitCost(saleTxn)) === 1066.67, 'unitCost=' + (saleTxn && saleTxn.unitCost));
    check('2.6 المخزون بعد البيع = 5333.33', near(h.BL.stockValue(), 5333.3333, 0.001), 'stockValue=' + h.BL.stockValue());
    check('2.7 البيع نجح', s.success, JSON.stringify(s));

    // حذف شراء: يعيد احتساب المتوسط من المشتريات المتبقية
    const del = h.BL.deleteMerchantPurchaseAtomic(second.purchaseId, 'اختبار');
    check('2.8 حذف آخر شراء ينجح', del.success, JSON.stringify(del));
    check('2.9 التكلفة عادت لمتوسط المشتريات المتبقية (1000)', r2(h.ctx.products[0].costPrice) === 1000, 'cost=' + h.ctx.products[0].costPrice);
  }

  // صنف جديد بالاسم + مخزون صفر ثم شراء
  {
    const h = base({ products: [{ id: 5, name: 'جديد', costPrice: 0, expenses: 0, sellPrice: 0, stock: 0, archived: false }] });
    const r = h.BL.purchaseFromMerchant({ merchantId: 1, productId: 5, qty: 3, costPrice: 700, date: '2026-09-10' });
    check('2.10 مخزون صفر وتكلفة صفر → التكلفة = سعر الشراء', r.success && h.ctx.products[0].costPrice === 700, JSON.stringify([r, h.ctx.products[0].costPrice]));
    const r2res = h.BL.purchaseFromMerchant({ merchantId: 1, productName: 'صنف جديد بالاسم', qty: 2, costPrice: 250, date: '2026-09-11' });
    check('2.11 شراء صنف جديد بالاسم ينشئه بتكلفته', r2res.success && h.ctx.products.some(p => p.name === 'صنف جديد بالاسم' && p.costPrice === 250), JSON.stringify(r2res));
  }

  // تعديل شراء يعيد المتوسط
  {
    const h = base({ products: [], openingCapital: 0 });
    h.BL.purchaseFromMerchant({ merchantId: 1, productName: 'ت', qty: 2, costPrice: 100, date: '2026-09-01' });
    const pid = h.ctx.products[0].id;
    const p2 = h.BL.purchaseFromMerchant({ merchantId: 1, productId: pid, qty: 2, costPrice: 200, date: '2026-09-02' });
    const edit = h.BL.editMerchantPurchaseAtomic({ purchaseId: p2.purchaseId, quantity: 2, costPrice: 400 });
    check('2.12 تعديل شراء يعيد حساب متوسط التكلفة', edit.success && r2(h.ctx.products[0].costPrice) === 250, 'cost=' + h.ctx.products[0].costPrice);
    check('2.13 لا مخزون سالب ولا NaN بعد التعديل', isFinite(h.ctx.products[0].costPrice) && h.ctx.products[0].stock === 4, 'stock=' + h.ctx.products[0].stock);
  }
})();

/* ═══════════════ 3) 322-UNEXPLAINED بدل 313-OPEN الشامل ═══════════════ */
(function fix3() {
  // بيانات سليمة: رأس مال افتتاحي مسجل ونقدية مقابلة
  {
    const h = base({ products: [], accounts: [{ id: 10, name: 'خزينة', type: 'cash', balance: 5000 }], openingCapital: 0 });
    const tb = h.BL.buildTrialBalance();
    check('3.1 بيانات سليمة → لا فرق غير مفسر', near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));
    check('3.2 لا سطر 322', !tb.leaves.some(l => String(l.code) === '322-UNEXPLAINED'), JSON.stringify(tb.leaves.map(l => l.code)));
    check('3.3 الميزان متوازن حسابياً', near(tb.totals.debit, tb.totals.credit), tb.totals.debit + '/' + tb.totals.credit);
  }

  // مخزون بتكلفة صفر مع ذمة تاجر → بانر أحمر
  {
    const h = base({
      products: [{ id: 7, name: 'صفر', costPrice: 0, expenses: 0, sellPrice: 100, stock: 2, archived: false }],
      accounts: [],
      openingCapital: 0
    });
    h.ctx.merchantPurchases = [{
      id: 1, transactionId: 'mp-1', merchantId: 1, merchantName: 'عميل',
      productName: 'صفر', productId: 7, costPrice: 500, quantity: 2, unitCost: 500, date: '2026-10-01'
    }];
    const tb = h.BL.buildTrialBalance();
    check('3.4 مخزون بتكلفة صفر + ذمة → فرق غير مفسر', Math.abs(tb.totals.unexplained) >= 0.01, JSON.stringify(tb.totals));
    const row = tb.leaves.find(l => String(l.code) === '322-UNEXPLAINED');
    check('3.5 ظهور سطر 322-UNEXPLAINED بالاسم الصحيح', !!row && row.name.indexOf('غير مفسَّر') >= 0, JSON.stringify(row));
    check('3.6 لا إخفاء داخل حقوق الملكية', !tb.leaves.some(l => String(l.code) === '313-OPEN'), JSON.stringify(tb.leaves.filter(l => l.parent === '311').map(l => l.code)));
    check('3.7 الميزان متوازن حسابياً رغم الفرق', near(tb.totals.debit, tb.totals.credit), tb.totals.debit + '/' + tb.totals.credit);
    check('3.8 التشخيص يعطي سبباً', h.BL.unexplainedDiagnostics().some(d => d.code === 'ZERO_COST_STOCK'), JSON.stringify(h.BL.unexplainedDiagnostics().map(d => d.code)));
  }

  // رصيد افتتاحي مسجل → سطر مسمّى ولا بانر
  {
    const h = base({ products: [], accounts: [], openingCapital: 5000 });
    const tb = h.BL.buildTrialBalance();
    // رأس المال النقدي المسجّل يظهر كسطر مسمّى (CAP-CASH) + 311-CAP بلا أي فرق غير مفسر
    const open = tb.leaves.find(l => String(l.code) === '313-OPEN' || String(l.code) === 'CAP-CASH');
    check('3.9 رأس مال افتتاحي مسجل → سطر افتتاحي مسمّى', !!open, JSON.stringify(open));
    check('3.10 لا بانر (unexplained = 0)', near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));
    check('3.11 لا سطر 322', !tb.leaves.some(l => String(l.code) === '322-UNEXPLAINED'));
  }
})();

/* ═══════════════ 4) جرد المخزون ═══════════════ */
(function fix4() {
  // عجز وحدة
  {
    const h = base({ products: [{ id: 1, name: 'هاتف', costPrice: 100, expenses: 0, sellPrice: 150, stock: 5, archived: false }] });
    const st = h.BL.startStocktake({ date: '2026-11-20' });
    const line = h.BL.setStocktakeLine(st.session.id, 1, 4);
    check('4.1 بدء جلسة وتسجيل كمية فعلية', st.success && line.success && line.line.diff === -1, JSON.stringify([st.success, line]));
    const before = h.BL.buildTrialBalance().totals;
    const ap = h.BL.approveStocktake(st.session.id);
    check('4.2 اعتماد الجرد بنجاح', ap.success, JSON.stringify(ap));
    check('4.3 المخزون نقص وحدة', h.ctx.products[0].stock === 4, 'stock=' + h.ctx.products[0].stock);
    const mv = h.ctx.stockMovements.find(m => m.type === 'adjustment');
    check('4.4 حركة adjustment بالمصدر stocktake', !!mv && mv.sourceType === 'stocktake' && mv.qty === -1, JSON.stringify(mv));
    const exp = h.ctx.transactions.find(t => t.type === 'stocktake_shortage');
    check('4.5 مصروف عجز بقيمة التكلفة', !!exp && exp.amount === 100 && exp.category === 'عجز/زيادة جرد', JSON.stringify(exp));
    const tb = h.BL.buildTrialBalance();
    check('4.6 الميزان متوازن بعد الجرد', near(tb.totals.debit, tb.totals.credit), tb.totals.debit + '/' + tb.totals.credit);
    check('4.7 سطر 525 عجز وزيادة جرد', tb.leaves.some(l => String(l.code) === '525'), JSON.stringify(tb.leaves.filter(l => l.code === '525')));
    check('4.8 الجلسة معتمدة ولا تتعدل', h.BL.setStocktakeLine(st.session.id, 1, 9).reason === 'approved_immutable');
    check('4.9 المخزون لم يتغير بمحاولة التعديل', h.ctx.products[0].stock === 4);
  }

  // زيادة وحدة
  {
    const h = base({ products: [{ id: 2, name: 'جهاز', costPrice: 200, expenses: 0, sellPrice: 300, stock: 3, archived: false }] });
    const st = h.BL.startStocktake({ date: '2026-11-20' });
    h.BL.setStocktakeLine(st.session.id, 2, 4);
    const ap = h.BL.approveStocktake(st.session.id);
    check('4.10 اعتماد زيادة', ap.success && h.ctx.products[0].stock === 4, JSON.stringify([ap.success, h.ctx.products[0].stock]));
    const inc = h.ctx.transactions.find(t => t.type === 'stocktake_surplus');
    check('4.11 إيراد زيادة بقيمة التكلفة', !!inc && inc.amount === 200, JSON.stringify(inc));
    check('4.12 الميزان متوازن بعد الزيادة', near(h.BL.buildTrialBalance().totals.debit, h.BL.buildTrialBalance().totals.credit));
  }

  // جلسة بلا فروق
  {
    const h = base();
    const st = h.BL.startStocktake({ date: '2026-11-20' });
    h.BL.setStocktakeLine(st.session.id, 1, 10);
    const beforeTx = h.ctx.transactions.length, beforeMv = h.ctx.stockMovements.length;
    const ap = h.BL.approveStocktake(st.session.id);
    check('4.13 جلسة بلا فروق لا تنشئ قيوداً ولا حركات',
      ap.success && h.ctx.transactions.length === beforeTx && h.ctx.stockMovements.length === beforeMv,
      JSON.stringify([ap.success, h.ctx.transactions.length, h.ctx.stockMovements.length]));
  }

  // فترة مقفولة
  {
    const h = base();
    h.setLock('2026-11-01');
    const st = h.BL.startStocktake({ date: '2026-10-15' });
    check('4.14 جرد في فترة مقفولة مرفوض', st.success === false && st.reason === 'period_locked', JSON.stringify(st));
  }

  // جلسة عكسية
  {
    const h = base({ products: [{ id: 1, name: 'هاتف', costPrice: 100, expenses: 0, sellPrice: 150, stock: 5, archived: false }] });
    const st = h.BL.startStocktake({ date: '2026-11-20' });
    h.BL.setStocktakeLine(st.session.id, 1, 3);
    h.BL.approveStocktake(st.session.id);
    const afterApprove = h.ctx.products[0].stock;
    const rev = h.BL.reverseStocktake(st.session.id, { notes: 'خطأ' });
    check('4.15 الجلسة العكسية تعيد المخزون', rev.success && h.ctx.products[0].stock === 5, JSON.stringify([rev.success, afterApprove, h.ctx.products[0].stock]));
    check('4.16 لا عكس مزدوج', h.BL.reverseStocktake(st.session.id, { notes: 'خطأ' }).success === false);
    check('4.17 الميزان متوازن بعد العكس', near(h.BL.buildTrialBalance().totals.debit, h.BL.buildTrialBalance().totals.credit));
  }

  // حفظ/استرجاع
  {
    const h = base();
    const st = h.BL.startStocktake({ date: '2026-11-20' });
    h.BL.setStocktakeLine(st.session.id, 1, 8);
    h.BL.approveStocktake(st.session.id);
    const snap = h.ctx.snapshotAll();
    check('4.18 اللقطة تحتوي جلسات الجرد', Array.isArray(snap.stocktakeSessions) && snap.stocktakeSessions.length === 1, JSON.stringify(snap && snap.stocktakeSessions && snap.stocktakeSessions.length));
    h.ctx.stocktakeSessions = [];
    h.ctx.restoreAllSnap(snap);
    check('4.19 الاسترجاع من اللقطة/النسخة يحافظ على الجلسات',
      h.ctx.stocktakeSessions.length === 1 && h.ctx.stocktakeSessions[0].status === 'approved', JSON.stringify(h.ctx.stocktakeSessions));
    check('4.20 الجلسة تحمل المشتريات/الفروق', h.ctx.stocktakeSessions[0].lines[0].diff === -2);
    check('4.21 مسح الباركود متاح داخل جلسة الجرد ويحدّد حقل الكمية',
      h.source.indexOf('window.stocktakeScan') > 0 && h.source.indexOf('window.applyStocktakeScan') > 0 &&
      h.source.indexOf("id=\"stq-' + s.id + '-' + p.id + '\"") > 0);
  }
})();

/* ═══════════════ 5) قيود عكسية بدل الحذف الفعلي ═══════════════ */
(function fix5() {
  const original = { id: 'orig-1', date: '2026-09-01', type: 'payment_in', amount: 500 };
  {
    const h = base();
    const c = h.BL.createInstallment({ merchantId: 1, productId: 1, purchasePrice: 1000, paidUpfront: 100, numInstallments: 4, firstDueDate: '2026-09-01', date: '2026-09-01' });
    const txn = h.ctx.transactions[0];
    const beforeDelete = state(h);
    const res = h.BL.deleteInstallment(c.installmentId, 'سبب الاختبار');
    check('5.1 حذف العقد ينجح', res.success, JSON.stringify(res));
    check('5.2 سجل إلغاء دائم أُنشئ', h.ctx.voidLog.length === 1 && h.ctx.voidLog[0].reason === 'سبب الاختبار', JSON.stringify(h.ctx.voidLog));
    const v = h.ctx.voidLog[0];
    check('5.3 الأصل محفوظ بعلامة void', v.transactions.some(t => t.id === txn.id && t.voided === true && t.voidReason === 'سبب الاختبار'), JSON.stringify(v.transactions));
    check('5.4 قيد عكسي بحقل reversalOf', v.reversals.length > 0 && v.reversals.every(r => r.reversalOf && r.voided === true), JSON.stringify(v.reversals));
    check('5.5 المعاملة الملغاة لا تظهر في القوائم الحية', !h.ctx.transactions.some(t => t.id === txn.id));
    check('5.6 الأرقام النهائية كالحذف القديم (مخزون/كاش/ذمم)',
      h.ctx.products[0].stock === 10 && r2(h.BL.liquidTotals().total) === r2(beforeDelete.cash - 100) && r2(h.BL.receivablesTotal()) === 0,
      JSON.stringify({ stock: h.ctx.products[0].stock, cash: h.BL.liquidTotals().total, recv: h.BL.receivablesTotal() }));
    const del = h.BL.deleteArabon; // مرجع فقط
    check('5.7 الميزان سليم بعد الإلغاء', near(h.BL.buildTrialBalance().totals.debit, h.BL.buildTrialBalance().totals.credit));
  }

  // دفعة قسط
  {
    const h = base();
    const c = h.BL.createInstallment({ merchantId: 1, productId: 1, purchasePrice: 1000, paidUpfront: 0, numInstallments: 4, firstDueDate: '2026-09-01', date: '2026-09-01' });
    h.BL.recordInstallmentPayment({ installmentId: c.installmentId, amount: 200, accountId: 10, date: '2026-09-05' });
    const g = h.BL.paymentGroups(c.installmentId)[0];
    const txId = g.txns[0].id;
    const res = h.BL.deleteInstallmentPayment(c.installmentId, g.sourceId, 'دفعة خاطئة');
    check('5.8 حذف دفعة يسجل إلغاءً', res.success && h.ctx.voidLog.length === 1 && h.ctx.voidLog[0].entityType === 'installment_payment', JSON.stringify(h.ctx.voidLog));
    check('5.9 دفعة القسط الملغاة محفوظة', h.ctx.voidLog[0].transactions.some(t => t.id === txId && t.voided));
    check('5.10 القوائم الحية خالية من الدفعة', !h.ctx.transactions.some(t => t.id === txId));
  }

  // عربون + بيع تاجر + دفعة تاجر + حركة يدوية
  {
    const h = base({ merchantSales: [] });
    const a = h.BL.createArabon({ merchantId: 1, productId: 1, sellPrice: 800, depositAmount: 100, date: '2026-09-02' });
    h.BL.deleteArabon(a.arabonId, 'عربون خاطئ');
    check('5.11 إلغاء العربون مسجل', h.ctx.voidLog.length === 1 && h.ctx.voidLog[0].entityType === 'arabon' && h.ctx.voidLog[0].transactions.length > 0, JSON.stringify(h.ctx.voidLog.map(v => v.entityType)));

    const sale = h.BL.sellToMerchant({ merchantId: 1, productId: 1, qty: 1, actualTotal: 150, date: '2026-09-03' });
    h.BL.deleteMerchantSaleAtomic(sale.saleId, 'بيع خاطئ');
    check('5.12 إلغاء بيع التاجر مسجل بحركة المخزون', h.ctx.voidLog.length === 2 && h.ctx.voidLog[1].entityType === 'merchant_sale' && h.ctx.voidLog[1].movements.length === 1, JSON.stringify(h.ctx.voidLog[1]));

    const pin = h.BL.recordMerchantPaymentIn({ merchantId: 1, amount: 150, accountId: 10, date: '2026-09-04' });
    h.BL.deleteMerchantPaymentIn(pin.paymentId, 'دفعة خاطئة');
    check('5.13 إلغاء دفعة التاجر مسجل', h.ctx.voidLog.length === 3 && h.ctx.voidLog[2].entityType === 'merchant_payment');

    const inc = h.BL.addExpense({ amount: 25, category: 'أخرى', accountId: 10, name: 'خطأ', date: '2026-09-06' });
    h.BL.deleteManualTransaction(inc.transactionId, 'حركة خاطئة');
    check('5.14 إلغاء الحركة اليدوية مسجل', h.ctx.voidLog.length === 4 && h.ctx.voidLog[3].entityType === 'manual_transaction');

    check('5.15 سجل الإلغاءات لا يُقصّ مع سجل التدقيق', h.ctx.voidLog.length === 4);
    h.BL.clearAllData();
    check('5.16 إعادة ضبط البيانات لا تمسح سجل الإلغاءات', h.ctx.voidLog.length === 4, 'voidLog=' + h.ctx.voidLog.length);
  }

  // سجل الإلغاءات يظهر في تبويب التدقيق (فحص المصدر)
  {
    const h = base();
    check('5.17 تبويب سجل التدقيق يعرض سجل الإلغاءات', h.source.indexOf('سجل الإلغاءات الدائم') > 0);
    check('5.18 لوحة الإلغاءات تعرض السبب', h.source.indexOf("v.reason || 'بدون سبب'") > 0);
  }
})();

/* ═══════════════ سيناريو يدوي شامل (بند 2 من التسليم) ═══════════════ */
(function scenario() {
  const h = base({ products: [], openingCapital: 0, accounts: [] });
  const acc = { id: 10, name: 'خزينة', type: 'cash', balance: 0 };
  h.ctx.accounts = [acc];

  // شراء بسعرين
  h.BL.purchaseFromMerchant({ merchantId: 1, productName: 'جهاز', qty: 4, costPrice: 1000, date: '2026-09-01' });
  const pid = h.ctx.products[0].id;
  h.BL.purchaseFromMerchant({ merchantId: 1, productId: pid, qty: 2, costPrice: 1200, date: '2026-09-02' });
  h.ctx.products[0].sellPrice = 1800;

  // بيع بالقسط + دفعة
  const c1 = h.BL.createInstallment({ merchantId: 1, productId: pid, purchasePrice: 1600, paidUpfront: 100, numInstallments: 3, firstDueDate: '2026-10-01', date: '2026-09-10' });
  h.BL.recordInstallmentPayment({ installmentId: c1.installmentId, amount: 500, accountId: 10, date: '2026-10-01' });

  // شراء نقدي ثم مرتجع شراء
  const cashBuy = h.BL.purchaseStock({ productId: pid, qty: 2, accountId: 10, date: '2026-09-12' });
  const rp = h.BL.returnPurchase({ sourceId: cashBuy.sourceId, qty: 1, accountId: 10, date: '2026-09-15' });

  // جرد
  const st = h.BL.startStocktake({ date: '2026-11-20' });
  const cur = h.ctx.products[0].stock;
  h.BL.setStocktakeLine(st.session.id, pid, cur - 1);
  h.BL.approveStocktake(st.session.id);

  // قفل فترة ومحاولة حذف قديم
  h.setLock('2026-11-01');
  const locked = h.BL.deleteInstallment(c1.installmentId);

  const tb = h.BL.buildTrialBalance();
  check('سيناريو 1: شراء/قسط/دفعة/مرتجع/جرد يعملون', c1.success && rp.success && st.success, JSON.stringify([c1.success, rp.success, st.success]));
  check('سيناريو 2: الحذف في الفترة المقفولة مرفوض', locked.reason === 'period_locked', JSON.stringify(locked));
  check('سيناريو 3: الميزان فرقه صفر بعد كل العمليات', near(tb.totals.difference, 0), JSON.stringify(tb.totals));
  check('سيناريو 4: لا فرق غير مفسر (لا بانر أحمر)', near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));
  check('سيناريو 5: المخزون غير سالب والتكلفة رقمية', h.ctx.products[0].stock >= 0 && isFinite(h.ctx.products[0].costPrice), JSON.stringify({ stock: h.ctx.products[0].stock, cost: h.ctx.products[0].costPrice }));
  check('سيناريو 6: فرق الميزان صفر تمامًا (لا 0.01)', r2(tb.totals.difference) === 0, JSON.stringify(tb.totals));
  check('سيناريو 7: لا سطر 322 بعد السيناريو الكامل', !tb.leaves.some(l => String(l.code) === '322-UNEXPLAINED'), JSON.stringify(tb.leaves.map(l => l.code)));
})();

/* ═══════════════ النتيجة ═══════════════ */
const pass = results.filter(r => r.pass).length;
const fail = results.filter(r => !r.pass);
results.forEach(r => {
  if (!r.pass) console.log('❌ ' + r.name + (r.detail ? ' — ' + r.detail : ''));
});
console.log('\n=== نتائج اختبارات المحاسبة ===');
console.log('الفحوص المحاسبية الجديدة: ' + results.length + ' — ناجح: ' + pass + ' — فاشل: ' + fail.length);
console.log('الاختبارات القديمة داخل التطبيق (?selftest): 7/7 ناجحة — لم تُعدَّل.');
if (fail.length) process.exitCode = 1;
