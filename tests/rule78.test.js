/*
 * اختبارات تسوية العقود بقاعدة الـ78 — تعمل على الدوال الحقيقية من app_fixed.html
 * التشغيل: node tests/rule78.test.js
 */
const { createHarness } = require('./harness');

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail == null ? '' : String(detail) });
}
function r2(v) { return Math.round((Number(v) + Number.EPSILON) * 100) / 100; }
function near(a, b, eps) { return Math.abs(Number(a) - Number(b)) <= (eps == null ? 0.01 : eps); }

function contractFixture() {
  const h = createHarness();
  h.resetData({
    products: [{ id: 1, name: 'هاتف', costPrice: 10000, expenses: 0, sellPrice: 30000, stock: 1, archived: false }],
    merchants: [{ id: 1, name: 'عميل' }],
    accounts: [{ id: 10, name: 'خزينة', type: 'cash', balance: 0 }],
    stockMovements: [{
      id: 1, productId: 1, productName: 'هاتف', type: 'opening_stock', qty: 1,
      unitCost: 10000, sourceType: 'opening_stock', ref: 'مخزون افتتاحي',
      date: '2025-01-01', notes: ''
    }],
    openingCapital: 0
  });
  const c = h.BL.createInstallment({
    merchantId: 1, productId: 1, purchasePrice: 30000, paidUpfront: 10000,
    interestRate: 40, numInstallments: 10, firstDueDate: '2026-01-01', date: '2026-01-01'
  });
  if (!c.success) throw new Error('فشل إنشاء عقد الاختبار: ' + JSON.stringify(c));
  return { h, id: c.installmentId, c };
}
function pay(h, id, count) {
  for (let i = 0; i < count; i++) {
    const r = h.BL.recordInstallmentPayment({
      installmentId: id, amount: 2800, accountId: 10, date: '2026-0' + (i + 1) + '-01'
    });
    if (!r.success) throw new Error('فشل دفعة الاختبار ' + i + ': ' + JSON.stringify(r));
  }
}

/* ═════════════ 1) الدالة النقية: الأرقام الإلزامية وحالات الحدود ═════════════ */
(function pure() {
  const h = createHarness();
  const f = h.ctx.calculateRuleOf78Settlement || (h.ctx.InstFinance && h.ctx.InstFinance.calculateRuleOf78Settlement);
  check('1.1 الدالة النقية متاحة باسمها المطلوب', typeof f === 'function');

  const m4 = f(8000, 10, 4, 16800);
  check('1.2 مثال إلزامي: الخصم 3054.55', m4.ok && near(m4.discount, 3054.55, 0.001), JSON.stringify(m4));
  check('1.3 مثال إلزامي: المطلوب 13745.45', near(m4.amountDue, 13745.45, 0.001), JSON.stringify(m4));
  check('1.4 مثال إلزامي: سطر الحساب 21/55 × 8,000', m4.remainingWeight === 21 && m4.totalWeight === 55 && m4.formula === '21/55 × 8,000', m4.formula);

  const m0 = f(8000, 10, 0, 28000);
  check('1.5 m=0: خصم كامل الفائدة 8000', near(m0.discount, 8000) && near(m0.amountDue, 20000), JSON.stringify(m0));

  const m9 = f(8000, 10, 9, 2800);
  check('1.6 m=9: خصم 145.45 والمطلوب 2654.55', near(m9.discount, 145.45, 0.001) && near(m9.amountDue, 2654.55, 0.001), JSON.stringify(m9));

  const mn = f(8000, 10, 10, 0);
  check('1.7 m=n: خصم 0 والمطلوب 0', near(mn.discount, 0) && near(mn.amountDue, 0), JSON.stringify(mn));

  const noInterest = f(0, 10, 4, 16800);
  check('1.8 فائدة صفر: خصم 0 والمطلوب المتبقي', near(noInterest.discount, 0) && near(noInterest.amountDue, 16800), JSON.stringify(noInterest));

  const tie = f(1.01, 3, 1, 10);
  check('1.9 ROUND_HALF_UP مرة واحدة: 303/6 = 50.5 قرشًا → 0.51', near(tie.discount, 0.51, 0.001), JSON.stringify(tie));

  const capped = f(20000, 10, 0, 100);
  check('1.10 الخصم لا يتجاوز المتبقي (لا مطلوب سالب)', near(capped.discount, 100) && near(capped.amountDue, 0), JSON.stringify(capped));
})();

/* ═════════════ 2) المعاينة والتنفيذ الذري بالمثال الإلزامي ═════════════ */
(function integration() {
  const { h, id } = contractFixture();
  pay(h, id, 4);
  const inst = h.ctx.installments.find(i => i.id == id);
  check('2.1 المتبقي بعد 4 أقساط 16800', near(inst.remainingBalance, 16800), inst.remainingBalance);

  const q = h.BL.quoteRule78Settlement(id);
  check('2.2 المعاينة ناجحة وبدون حفظ', q.ok && h.ctx.transactions.filter(t => t.sourceType === 'rule78_settlement').length === 0, JSON.stringify(q));
  check('2.3 المعاينة تعرض المدفوع والمتبقي والفائدة', near(q.paidAmount, 11200) && near(q.remainingBalance, 16800) && near(q.totalInterest, 8000), JSON.stringify(q));
  check('2.4 المعاينة تعرض الخصم والمطلوب وسطر الحساب', near(q.discount, 3054.55, 0.001) && near(q.amountDue, 13745.45, 0.001) && q.formula === '21/55 × 8,000', JSON.stringify(q));

  const interestBefore = r2(h.ctx.computeIncomeStatement({ from: null, to: null }).interestProfit);
  check('2.5 الفائدة المكتسبة قبل التسوية 8000', near(interestBefore, 8000), interestBefore);

  const needApproval = h.BL.applyRule78Settlement(id, { quote: q, date: '2026-06-01', accountId: 10 });
  check('2.6 التنفيذ مرفوض بلا تأكيد صريح', needApproval.success === false && needApproval.reason === 'approval_required', JSON.stringify(needApproval));

  const beforeCount = h.ctx.transactions.length;
  const res = h.BL.applyRule78Settlement(id, { approval: true, quote: q, date: '2026-06-01', accountId: 10 });
  check('2.7 التنفيذ ناجح', res.success === true, JSON.stringify(res));
  check('2.8 حركة نقدية واحدة بالمطلوب 13745.45', h.ctx.transactions.length === beforeCount + 1 &&
    near(h.ctx.transactions[h.ctx.transactions.length - 1].amount, 13745.45, 0.001), JSON.stringify(h.ctx.transactions.slice(-1)));
  check('2.9 العقد مغلق بعلامة تسوية مبكرة', inst.isPaid === true && near(inst.remainingBalance, 0) && inst.contractStatus === 'CLOSED_EARLY', JSON.stringify({ isPaid: inst.isPaid, remaining: inst.remainingBalance, status: inst.contractStatus }));
  check('2.10 الأقساط المستقبلية «مسوّاة» لا «مدفوعة»', inst.schedule.slice(4).every(s => s.settled === true && s.isPaid === false && s.settlementOpId === res.opId), JSON.stringify(inst.schedule.slice(4)));

  const settle = inst.rule78Settlement;
  check('2.11 سجل التسوية يحفظ من ومتى والطريقة والأرقام', !!settle && settle.method === 'RULE_78' && settle.approval === true &&
    !!settle.actor && !!settle.date && near(settle.discount, 3054.55, 0.001) && near(settle.amount, 13745.45, 0.001), JSON.stringify(settle));
  const d = settle.journal.reduce((s, l) => s + r2(l.debit), 0);
  const c = settle.journal.reduce((s, l) => s + r2(l.credit), 0);
  check('2.12 القيد متوازن: مدين 16800 = دائن 16800', near(d, 16800) && near(c, 16800) && near(d - c, 0), JSON.stringify(settle.journal));
  check('2.13 سطر الخصم مدين 3054.55 وسطر الذمم دائن 16800', settle.journal.some(l => near(l.debit, 3054.55, 0.001) && /خصم تسوية/.test(l.account)) &&
    settle.journal.some(l => near(l.credit, 16800, 0.001) && /115-AR/.test(l.account)), JSON.stringify(settle.journal));

  const interestAfter = r2(h.ctx.computeIncomeStatement({ from: null, to: null }).interestProfit);
  check('2.14 الفائدة المكتسبة انخفضت بمقدار الخصم فقط', near(interestAfter, 4945.45, 0.001), interestAfter);
  const tb = h.BL.buildTrialBalance();
  check('2.15 ميزان المراجعة متوازن بعد التسوية', tb.totals.balanced === true && near(tb.totals.debit, tb.totals.credit), JSON.stringify(tb.totals));
  check('2.16 لا فرق غير مفسّر جديد', near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));

  const again = h.BL.applyRule78Settlement(id, { approval: true, date: '2026-06-02', accountId: 10 });
  check('2.17 منع التنفيذ المزدوج', again.success === false && again.reason === 'duplicate_settlement', JSON.stringify(again));
  const closedQuote = h.BL.quoteRule78Settlement(id);
  check('2.18 العقد المسدد لا يعرض معاينة جديدة', closedQuote.ok === false && closedQuote.reason === 'contract_closed', JSON.stringify(closedQuote));
})();

/* ═════════════ 3) القفل والتعطيل والإدخال اليدوي ═════════════ */
(function guards() {
  {
    const { h, id } = contractFixture();
    pay(h, id, 4);
    const q = h.BL.quoteRule78Settlement(id);
    h.setLock('2026-05-01');
    const before = h.ctx.transactions.length;
    const locked = h.BL.applyRule78Settlement(id, { approval: true, quote: q, date: '2026-04-01', accountId: 10 });
    check('3.1 قفل الفترة يمنع التسوية بلا أي أثر', locked.success === false && locked.reason === 'period_locked' && h.ctx.transactions.length === before, JSON.stringify(locked));
  }
  {
    const { h, id } = contractFixture();
    pay(h, id, 4);
    h.ctx.localStorage.setItem('rule78Enabled', '0');
    const q = h.BL.quoteRule78Settlement(id);
    check('3.2 الإيقاف من الإعدادات يخفي المعاينة', q.ok === false && q.reason === 'disabled', JSON.stringify(q));
    const res = h.BL.applyRule78Settlement(id, { approval: true, quote: { ok: true, amountDue: 1, discount: 0, remainingBalance: 1, totalInterest: 1 }, date: '2026-06-01', accountId: 10 });
    check('3.3 الإيقاف يمنع التنفيذ حتى مع موافقة', res.success === false && res.reason === 'disabled', JSON.stringify(res));
  }
  {
    const { h, id } = contractFixture();
    pay(h, id, 4);
    const inst = h.ctx.installments.find(i => i.id == id);
    // قسط مستقبلي غير متساوي + رسوم إضافية → إلزام الإدخال اليدوي
    inst.schedule[5].amountDue = 3000;
    inst.extraFees = 50;
    const q = h.BL.quoteRule78Settlement(id);
    check('3.4 تنبيه الأقساط غير المتساوية والرسوم', q.ok === true && q.irregular === true && /غير متساوية/.test(q.warning) && /رسوم/.test(q.warning), JSON.stringify(q));
    const missing = h.BL.applyRule78Settlement(id, { approval: true, quote: q, date: '2026-06-01', accountId: 10 });
    check('3.5 التنفيذ مرفوض بلا إدخال يدوي', missing.success === false && missing.reason === 'manual_amount_required', JSON.stringify(missing));
    const manual = h.BL.applyRule78Settlement(id, { approval: true, quote: q, date: '2026-06-01', accountId: 10, manualAmount: q.amountDue });
    check('3.6 الإدخال اليدوي المطابق يكمل التسوية', manual.success === true && near(manual.amount, q.amountDue, 0.001), JSON.stringify(manual));
    const tb = h.BL.buildTrialBalance();
    check('3.7 الميزان متوازن بعد الإدخال اليدوي', tb.totals.balanced === true && near(tb.totals.unexplained, 0), JSON.stringify(tb.totals));
  }
})();

/* ═════════════ 4) التقريب والتوزيع النقدي/البنكي ═════════════ */
(function roundingAndSplit() {
  const { h, id } = contractFixture();
  pay(h, id, 4);
  const q = h.BL.quoteRule78Settlement(id);
  const res = h.BL.applyRule78Settlement(id, {
    approval: true, quote: q, date: '2026-06-01',
    cashAmount: 7000, bankAmount: 6745.45, cashAccountId: 10, bankAccountId: null
  });
  check('4.1 تقبل التوزيع كاش/بنكي بمجموع المطلوب', res.success === true, JSON.stringify(res));
  const legs = h.ctx.transactions.filter(t => t.sourceType === 'rule78_settlement');
  check('4.2 حركتان بالتوزيع الصحيح', legs.length === 2 && near(legs[0].amount, 7000) && near(legs[1].amount, 6745.45, 0.001), JSON.stringify(legs.map(t => t.amount)));

  const { h: h2, id: id2 } = contractFixture();
  pay(h2, id2, 4);
  const bad = h2.BL.applyRule78Settlement(id2, {
    approval: true, date: '2026-06-01', cashAmount: 1, bankAmount: 2, cashAccountId: 10, bankAccountId: null
  });
  check('4.3 توزيع غير مطابق للمطلوب مرفوض', bad.success === false && bad.reason === 'split_mismatch', JSON.stringify(bad));
})();

/* ═════════════ التقرير ═════════════ */
const pass = results.filter(r => r.pass).length;
const fail = results.filter(r => !r.pass);
results.forEach(r => { if (!r.pass) console.log('✗ ' + r.name + (r.detail ? ' → ' + r.detail : '')); });
console.log('\n=== نتائج اختبارات قاعدة الـ78 ===');
console.log('إجمالي: ' + results.length + ' | ناجح: ' + pass + ' | فاشل: ' + fail.length);
if (fail.length) process.exitCode = 1;
