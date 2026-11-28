#!/usr/bin/env node
/**
 * اختبارات وحدة الإضافات (Extras) — تُشغَّل على الكود المحقون فعلاً في app_fixed.html.
 * لا تُعدّل أي اختبار قائم؛ هذه حزمة مستقلة تُضاف إلى tests/accounting.test.js.
 *
 * التشغيل: node tests/extras.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
const failures = [];

function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✅ ' + name);
  } catch (e) {
    fail++;
    failures.push({ name, err: e && e.message ? e.message : String(e) });
    console.log('  ❌ ' + name + ' — ' + (e && e.message ? e.message : e));
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg ? msg + ' — ' : '') + 'متوقع ' + b + ' ووجد ' + a);
}
function ok(v, msg) { if (!v) throw new Error(msg || 'الشرط غير متحقق'); }
function near(a, b, eps, msg) {
  if (Math.abs(Number(a) - Number(b)) > (eps == null ? 0.001 : eps)) {
    throw new Error((msg ? msg + ' — ' : '') + 'متوقع ' + b + ' ووجد ' + a);
  }
}
function group(title) { console.log('\n▶ ' + title); }

/* ── استخراج الوحدة من app_fixed.html وتشغيلها في vm ── */
const htmlPath = path.join(__dirname, '..', 'app_fixed.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const m = html.match(/<script id="extrasModule">([\s\S]*?)<\/script>/);
if (!m) {
  console.error('❌ لم أجد <script id="extrasModule"> في app_fixed.html — شغّل node tools/inline-extras.js أولاً.');
  process.exit(1);
}
const src = m[1];

function makeStorage(seed) {
  const map = new Map();
  if (seed) Object.keys(seed).forEach(k => map.set(k, typeof seed[k] === 'string' ? seed[k] : JSON.stringify(seed[k])));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    clear: () => map.clear(),
    key: i => Array.from(map.keys())[i],
    get length() { return map.size; },
    _map: map
  };
}

function loadExtras(seed) {
  const localStorage = makeStorage(seed);
  const sandbox = {
    window: {},
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    encodeURIComponent,
    decodeURIComponent
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'extrasModule.js' });
  const X = sandbox.window.Extras;
  if (!X) throw new Error('لم تُصدَّر window.Extras');
  return { X, localStorage, sandbox };
}

const { X } = loadExtras();

/* ═════════════════════════════ 1) أساسيات ═════════════════════════════ */
group('أساسيات رقمية وتاريخية');
t('xNum يحوّل غير الرقم إلى صفر', () => { eq(X.xNum('abc'), 0); eq(X.xNum('12.5'), 12.5); eq(X.xNum(undefined), 0); });
t('xRound يقرّب لخانتين', () => { eq(X.xRound(1.2345, 2), 1.23); eq(X.xRound(1.2355, 2), 1.24); eq(X.xRound(2.5, 0), 3); });
t('xIsoDay يتعامل مع كائن تاريخ', () => { eq(X.xIsoDay(new Date(2026, 0, 5)), '2026-01-05'); });
t('xDaysBetween يحسب فرق الأيام', () => { eq(X.xDaysBetween('2026-01-01', '2026-01-10'), 9); eq(X.xDaysBetween('2026-01-10', '2026-01-01'), -9); });
t('xDaysBetween يرفض تاريخاً غير صالح', () => { ok(isNaN(X.xDaysBetween('x', '2026-01-01'))); });
t('xNorm يوحّد الهمزات والتاء المربوطة', () => { eq(X.xNorm('أحمد'), 'احمد'); eq(X.xNorm('فاطمة'), 'فاطمه'); eq(X.xNorm('  آيفون  '), 'ايفون'); });

/* ═════════════════════════════ 2) ختم سجل التدقيق ═════════════════════════════ */
group('ختم سجل التدقيق (hash chain)');
const log3 = [
  { id: 1, ts: '2026-01-01T10:00:00Z', action: 'create', entity: 'صنف', ref: 'p1', detail: 'إضافة' },
  { id: 2, ts: '2026-01-01T11:00:00Z', action: 'update', entity: 'صنف', ref: 'p1', detail: 'تعديل سعر' },
  { id: 3, ts: '2026-01-02T09:00:00Z', action: 'delete', entity: 'حركة', ref: 't9', detail: 'حذف' }
];
t('الختم حتمي لنفس السجل', () => { eq(X.xSealLog(log3).seal, X.xSealLog(JSON.parse(JSON.stringify(log3))).seal); });
t('عدد الأسطر في الختم صحيح', () => { eq(X.xSealLog(log3).count, 3); });
t('تغيير أي حقل يغيّر البصمة', () => {
  const altered = log3.map(x => Object.assign({}, x));
  altered[1].detail = 'تعديل مبلغ';
  ok(X.xSealLog(altered).seal !== X.xSealLog(log3).seal);
});
t('التحقق ينجح على سجل مطابق', () => {
  const seal = X.xSealLog(log3);
  eq(X.xVerifySeal(log3, seal).ok, true);
});
t('التحقق يكشف تعديل سطر داخل النطاق', () => {
  const seal = X.xSealLog(log3);
  const altered = log3.map(x => Object.assign({}, x));
  altered[0].ref = 'p2';
  const v = X.xVerifySeal(altered, seal);
  eq(v.ok, false); eq(v.reason, 'tampered');
});
t('التحقق يكشف حذف أسطر مختمة', () => {
  const seal = X.xSealLog(log3);
  const v = X.xVerifySeal(log3.slice(0, 2), seal);
  eq(v.ok, false); eq(v.reason, 'entries_removed');
});
t('إضافة أسطر جديدة بعد الختم لا تكسر التحقق', () => {
  const seal = X.xSealLog(log3.slice(0, 2));
  const v = X.xVerifySeal(log3, seal);
  eq(v.ok, true); eq(v.added, 1);
});
t('ختم بلا بيانات يُرفض', () => { eq(X.xVerifySeal(log3, null).ok, false); });

/* ═════════════════════════════ 3) المخزون ═════════════════════════════ */
group('تدقيق المخزون والمراجع');
t('xStockOf يجمع in ويطرح out ويضيف adjustment', () => {
  const mv = [
    { productId: 1, type: 'in', qty: 10 },
    { productId: 1, type: 'out', qty: 3 },
    { productId: 1, type: 'adjustment', qty: -2 },
    { productId: 2, type: 'in', qty: 99 }
  ];
  eq(X.xStockOf(1, mv), 5);
});
t('xStockDrift يرصد الفرق فقط', () => {
  const products = [{ id: 1, name: 'A', stock: 8 }, { id: 2, name: 'B', stock: 4 }];
  const mv = [{ productId: 1, type: 'in', qty: 5 }, { productId: 1, type: 'out', qty: 1 }, { productId: 2, type: 'in', qty: 4 }];
  const d = X.xStockDrift(products, mv);
  eq(d.length, 1);
  eq(d[0].productId, 1);
  eq(d[0].computed, 4);
  eq(d[0].diff, 4);
});
t('الصنف بلا حركات لا يُعدّ انحرافاً', () => {
  eq(X.xStockDrift([{ id: 9, name: 'Z', stock: 3 }], []).length, 0);
});
t('xOrphanRefs يرصد حركة تشير لصنف مفقود', () => {
  const issues = X.xOrphanRefs({
    products: [{ id: 1 }], merchants: [{ id: 5 }], installments: [{ id: 7, productId: 1, merchantId: 5 }],
    transactions: [{ id: 100, productId: 404 }]
  });
  eq(issues.length, 1);
  eq(issues[0].missing, 'صنف 404');
});

/* ═════════════════════════════ 4) الائتمان ═════════════════════════════ */
group('حدود الائتمان');
t('xOutstanding يجمع المتبقي من العقود والعربون', () => {
  const out = X.xOutstanding(
    [{ merchantId: 1, remainingBalance: 300 }, { merchantId: 1, remainingBalance: 200 }, { merchantId: 2, remainingBalance: 50, isPaid: true }],
    [{ merchantId: 1, remainingAmount: 100 }]
  );
  eq(out['1'], 600);
  ok(out['2'] === undefined);
});
t('حالة ok داخل الحد', () => {
  const s = X.xCreditStatus(1000, 300, 0);
  eq(s.status, 'ok'); eq(s.allowed, true); eq(s.remaining, 700);
});
t('حالة near عند 80% وأكثر', () => {
  const s = X.xCreditStatus(1000, 700, 100);
  eq(s.status, 'near'); eq(s.percent, 80);
});
t('حالة over عند التجاوز', () => {
  const s = X.xCreditStatus(1000, 900, 200);
  eq(s.status, 'over'); eq(s.allowed, false); eq(s.remaining, -100);
});
t('حد صفر يعني بلا حد', () => {
  const s = X.xCreditStatus(0, 5000, 0);
  eq(s.status, 'none'); eq(s.allowed, true); eq(s.percent, null);
});

/* ═════════════════════════════ 5) الضريبة ═════════════════════════════ */
group('الضريبة');
t('ضريبة غير شاملة تُضاف', () => {
  const b = X.xTaxBreakdown(1000, 14, false);
  eq([b.net, b.tax, b.gross], [1000, 140, 1140]);
});
t('ضريبة شاملة تُستخرج من الإجمالي', () => {
  const b = X.xTaxBreakdown(1140, 14, true);
  eq([b.net, b.tax, b.gross], [1000, 140, 1140]);
});
t('نسبة صفر لا تُغيّر المبلغ', () => {
  const b = X.xTaxBreakdown(500, 0, false);
  eq([b.net, b.tax, b.gross], [500, 0, 500]);
});

/* ═════════════════════════════ 6) الكشف البنكي ═════════════════════════════ */
group('تحليل كشف البنك');
t('xParseAmount يفهم الفاصلة العشرية الأوروبية', () => { near(X.xParseAmount('1.234,56'), 1234.56); });
t('xParseAmount يفهم الأقواس سالبة', () => { eq(X.xParseAmount('(500)'), -500); });
t('xParseAmount يزيل رمز العملة', () => { near(X.xParseAmount('ج.م 1,000'), 1000); });
t('xParseAmount يفهم السالب العادي', () => { near(X.xParseAmount('-1,200.50'), -1200.5); });
t('xParseDate يفهم dd/mm/yyyy', () => { eq(X.xParseDate('15/01/2026'), '2026-01-15'); });
t('xParseDate يفهم yyyy-mm-dd', () => { eq(X.xParseDate('2026-1-5'), '2026-01-05'); });
t('xParseDate يفهم سنة مختصرة', () => { eq(X.xParseDate('5-1-26'), '2026-01-05'); });
t('CSV برأس إنجليزي وفاصلة', () => {
  const rows = X.xParseBankCsv('date,description,amount\n2026-01-15,ايداع,5000\n2026-01-16,سحب,1200');
  eq(rows.length, 2);
  eq(rows[0].date, '2026-01-15'); eq(rows[0].amount, 5000);
  eq(rows[1].amount, 1200);
});
t('CSV عربي بفاصلة منقوطة', () => {
  const rows = X.xParseBankCsv('التاريخ;البيان;المبلغ\n15/01/2026;تحويل;1.234,56');
  eq(rows.length, 1);
  eq(rows[0].date, '2026-01-15');
  near(rows[0].amount, 1234.56);
});
t('CSV بلا رأس جدول', () => {
  const rows = X.xParseBankCsv('2026-01-15,شراء بطارية,1200');
  eq(rows.length, 1);
  eq(rows[0].amount, 1200);
  eq(rows[0].date, '2026-01-15');
});
t('السطور التالفة تُتجاهل', () => {
  eq(X.xParseBankCsv('كلام بلا أرقام\n\n').length, 0);
});
t('المطابقة تجد الحركة المطابقة', () => {
  const txs = [{ id: 11, amount: 5000, date: '2026-01-15T10:00:00.000Z' }];
  const rows = [{ date: '2026-01-16', amount: 5000, desc: '' }];
  const r = X.xMatchBank(txs, rows, { tolAmount: 1, tolDays: 3 });
  eq(r.pairs.length, 1);
  eq(r.pairs[0].txId, 11);
  eq(r.unmatchedRows.length, 0);
  eq(r.unmatchedTxs.length, 0);
});
t('المطابقة تتجاوز فرق مبلغ صغير', () => {
  const txs = [{ id: 1, amount: 5000.5, date: '2026-01-15' }];
  const rows = [{ date: '2026-01-15', amount: 5000, desc: '' }];
  eq(X.xMatchBank(txs, rows, { tolAmount: 1, tolDays: 0 }).pairs.length, 1);
});
t('المطابقة ترفض فرق المبلغ الكبير', () => {
  const txs = [{ id: 1, amount: 5100, date: '2026-01-15' }];
  const rows = [{ date: '2026-01-15', amount: 5000, desc: '' }];
  const r = X.xMatchBank(txs, rows, { tolAmount: 1 });
  eq(r.pairs.length, 0);
  eq(r.unmatchedRows.length, 1);
  eq(r.unmatchedTxs.length, 1);
});
t('المطابقة لا تستخدم حركة مرتين', () => {
  const txs = [{ id: 1, amount: 100, date: '2026-01-15' }];
  const rows = [{ date: '2026-01-15', amount: 100 }, { date: '2026-01-15', amount: 100 }];
  const r = X.xMatchBank(txs, rows, { tolAmount: 0.01, tolDays: 0 });
  eq(r.pairs.length, 1);
  eq(r.unmatchedRows.length, 1);
});

/* ═════════════════════════════ 7) إعادة الطلب والباركود ═════════════════════════════ */
group('إعادة الطلب والباركود');
t('xReorderList يرصد النقص مرتباً', () => {
  const products = [
    { id: 1, name: 'A', stock: 3 }, { id: 2, name: 'B', stock: 1 }, { id: 3, name: 'C', stock: 50 }
  ];
  const meta = { 1: { reorder: 5 }, 2: { reorder: 10 }, 3: { reorder: 5 } };
  const list = X.xReorderList(products, meta);
  eq(list.length, 2);
  eq(list[0].productId, 2);
  eq(list[0].deficit, 9);
  eq(list[1].deficit, 2);
});
t('xReorderList يتجاهل صنفاً بلا حد', () => {
  eq(X.xReorderList([{ id: 1, name: 'A', stock: 0 }], {}).length, 0);
});
t('Code39 ينتج SVG صالحاً', () => {
  const svg = X.xCode39Svg('ABC123');
  ok(svg.indexOf('<svg') === 0);
  ok(svg.indexOf('</svg>') > 0);
  ok((svg.match(/<rect/g) || []).length > 20);
  ok(svg.indexOf('ABC123') > -1);
});
t('Code39 يرفع الحروف الصغيرة ويزيل غير المدعوم', () => {
  const svg = X.xCode39Svg('ab@#12');
  ok(svg.indexOf('AB12') > -1);
});
t('Code39 فارغ يعيد نصاً فارغاً', () => { eq(X.xCode39Svg(''), ''); });

/* ═════════════════════════════ 8) IMEI والضمان ═════════════════════════════ */
group('IMEI والضمان');
t('Luhn يقبل IMEI صحيحاً', () => { eq(X.xImeiOk('490154203237518'), true); });
t('Luhn يرفض رقماً تحقق خاطئاً', () => { eq(X.xImeiOk('490154203237510'), false); });
t('Luhn يرفض طولاً غير 15', () => { eq(X.xImeiOk('12345'), false); });
t('xWarrantyEnd يضيف الأشهر', () => { eq(X.xWarrantyEnd('2026-01-15', 12), '2027-01-15'); });
t('xWarrantyEnd يقصّ نهاية الشهر', () => { eq(X.xWarrantyEnd('2026-01-31', 1), '2026-02-28'); });
t('xWarrantyEnd يحترم السنة الكبيسة', () => { eq(X.xWarrantyEnd('2024-01-31', 1), '2024-02-29'); });
t('حالة الضمان سارية', () => {
  const s = X.xWarrantyStatus('2026-01-01', 12, '2026-06-01');
  eq(s.status, 'active'); eq(s.end, '2027-01-01');
});
t('حالة الضمان تنتهي قريباً', () => {
  const s = X.xWarrantyStatus('2026-01-01', 12, '2026-12-20');
  eq(s.status, 'soon');
});
t('حالة الضمان منتهية', () => {
  const s = X.xWarrantyStatus('2026-01-01', 12, '2027-02-01');
  eq(s.status, 'expired');
});

/* ═════════════════════════════ 9) التذكيرات ═════════════════════════════ */
group('تذكير الأقساط');
t('xScheduleOf يقرأ جدولاً كائناً', () => {
  const sc = X.xScheduleOf({ monthlyAmount: 500, schedule: [{ dueDate: '2026-01-05', amount: 500, paid: false }] });
  eq(sc.length, 1); eq(sc[0].dueDate, '2026-01-05'); eq(sc[0].amount, 500);
});
t('xScheduleOf يقبل نصاً كتاريخ', () => {
  const sc = X.xScheduleOf({ monthlyAmount: 300, schedule: ['2026-02-01'] });
  eq(sc[0].amount, 300);
});
t('xScheduleOf بلا جدول يعيد []', () => { eq(X.xScheduleOf({}).length, 0); });
t('xReminderList يرصد المستحق داخل النافذة', () => {
  const inst = [{ id: 1, merchantId: 9, remainingBalance: 1000, schedule: [
    { dueDate: '2026-01-05', amount: 500, paid: false },
    { dueDate: '2026-03-05', amount: 500, paid: false }
  ] }];
  const list = X.xReminderList(inst, [{ id: 9, name: 'أحمد' }], '2026-01-01', 7);
  eq(list.length, 1);
  eq(list[0].name, 'أحمد');
  eq(list[0].dueDate, '2026-01-05');
  eq(list[0].daysLate, -4);
});
t('xReminderList يحسب التأخير', () => {
  const inst = [{ id: 1, merchantId: 9, remainingBalance: 500, schedule: [{ dueDate: '2025-12-30', amount: 500, paid: false }] }];
  const list = X.xReminderList(inst, [{ id: 9, name: 'س' }], '2026-01-01', 7);
  eq(list[0].daysLate, 2);
});
t('xReminderList يتجاهل المدفوع والعقود المنتهية', () => {
  const inst = [
    { id: 1, merchantId: 9, isPaid: true, remainingBalance: 0, schedule: [{ dueDate: '2026-01-05', amount: 500, paid: false }] },
    { id: 2, merchantId: 9, remainingBalance: 0, schedule: [{ dueDate: '2026-01-05', amount: 500, paid: true }] }
  ];
  eq(X.xReminderList(inst, [], '2026-01-01', 30).length, 0);
});
t('xReminderList يعمل بلا جدول محفوظ', () => {
  const inst = [{ id: 3, merchantId: 1, remainingBalance: 900, monthlyAmount: 300, firstDueDate: '2026-01-02' }];
  const list = X.xReminderList(inst, [], '2026-01-01', 10);
  eq(list.length, 1);
  eq(list[0].estimated, true);
});
t('xReminderMessage يستبدل المتغيرات', () => {
  const msg = X.xReminderMessage('مرحبا {الاسم} قسط {المبلغ} في {التاريخ} والمتبقي {المتبقي}',
    { name: 'محمد', amount: 250.5, dueDate: '2026-02-01', totalRemaining: 1000 });
  eq(msg, 'مرحبا محمد قسط 250.50 في 2026-02-01 والمتبقي 1000.00');
});
t('xWaNumber يضيف كود مصر', () => { eq(X.xWaNumber('01012345678'), '201012345678'); });
t('xWaNumber يقبل صيغة دولية', () => { eq(X.xWaNumber('+20 101 234 5678'), '201012345678'); });
t('xWaNumber بلا رقم يعيد فراغاً', () => { eq(X.xWaNumber(''), ''); });

/* ═════════════════════════════ 10) التحويل والفروع ═════════════════════════════ */
group('الفروع والتحويلات');
const productsT = [{ id: 1, name: 'جهاز', stock: 10 }];
t('التحويل الصالح يُقبل', () => {
  const v = X.xValidateTransfer(productsT, { productId: 1, qty: 3, fromBranch: 'a', toBranch: 'b' });
  eq(v.ok, true); eq(v.qty, 3);
});
t('التحويل يرفض كمية أكبر من المخزون', () => {
  eq(X.xValidateTransfer(productsT, { productId: 1, qty: 11, fromBranch: 'a', toBranch: 'b' }).reason, 'insufficient_stock');
});
t('التحويل يرفض نفس الفرع', () => {
  eq(X.xValidateTransfer(productsT, { productId: 1, qty: 1, fromBranch: 'a', toBranch: 'a' }).reason, 'same_branch');
});
t('التحويل يرفض كمية صفرية', () => {
  eq(X.xValidateTransfer(productsT, { productId: 1, qty: 0, fromBranch: 'a', toBranch: 'b' }).reason, 'invalid_qty');
});
t('التحويل يرفض فرعاً ناقصاً', () => {
  eq(X.xValidateTransfer(productsT, { productId: 1, qty: 1, fromBranch: '', toBranch: 'b' }).reason, 'missing_branch');
});
t('xBranchStock يجمع حركات الفرع فقط', () => {
  const mv = [
    { branchId: 'a', type: 'in', qty: 5 }, { branchId: 'a', type: 'out', qty: 2 },
    { branchId: 'b', type: 'in', qty: 9 }, { type: 'in', qty: 100 }
  ];
  eq(X.xBranchStock(mv, 'a'), 3);
  eq(X.xBranchStock(mv, 'b'), 9);
});
t('xBranchSummary يحسب إيراد ومصروف كل فرع', () => {
  const txs = [
    { id: 1, type: 'sell_cash', amount: 1000, date: '2026-01-05' },
    { id: 2, type: 'expense', amount: 200, date: '2026-01-06' },
    { id: 3, type: 'income', amount: 500, date: '2026-01-07' }
  ];
  const r = X.xBranchSummary(txs, { 1: 'a', 2: 'a' }, '2026-01-01', '2026-01-31');
  eq(r.byBranch.a.revenue, 1000);
  eq(r.byBranch.a.expenses, 200);
  eq(r.byBranch.a.net, 800);
  eq(r.unassigned.count, 1);
  eq(r.unassigned.revenue, 500);
});
t('xBranchSummary يستثني صرف العمولات من المصروف', () => {
  const txs = [{ id: 1, type: 'expense', amount: 300, date: '2026-01-05', sourceType: 'commission_payout' }];
  const r = X.xBranchSummary(txs, { 1: 'a' }, '2026-01-01', '2026-01-31');
  ok(!r.byBranch.a);
});
t('xBranchSummary يطرح المرتجع', () => {
  const txs = [
    { id: 1, type: 'sell_cash', amount: 1000, date: '2026-01-05' },
    { id: 2, type: 'sale_return', amount: 100, date: '2026-01-06' }
  ];
  const r = X.xBranchSummary(txs, { 1: 'a', 2: 'a' }, '2026-01-01', '2026-01-31');
  eq(r.byBranch.a.revenue, 900);
});
t('xBranchSummary يحترم حدود الفترة', () => {
  const txs = [{ id: 1, type: 'sell_cash', amount: 1000, date: '2026-02-05' }];
  const r = X.xBranchSummary(txs, { 1: 'a' }, '2026-01-01', '2026-01-31');
  eq(Object.keys(r.byBranch).length, 0);
});

/* ═════════════════════════════ 11) البحث الشامل ═════════════════════════════ */
group('البحث الشامل');
const sdata = {
  products: [
    { id: 1, name: 'آيفون 15', stock: 2, sellPrice: 50000 },
    { id: 2, name: 'شاحن', stock: 20, sellPrice: 200 },
    { id: 3, name: 'ايفون 13', stock: 0, sellPrice: 30000 }
  ],
  merchants: [{ id: 7, name: 'محمد علي', phone: '01012345678' }],
  accounts: [{ id: 'ACC1', name: 'الخزنة', code: '101', type: 'نقدية' }],
  installments: [{ id: 55, productName: 'آيفون', remainingBalance: 3000, numInstallments: 6 }],
  transactions: [{ id: 900, notes: 'بيع نقدي شاحن', amount: 200, date: '2026-01-01' }],
  arabonSales: [{ id: 4, remainingAmount: 800 }]
};
t('البحث يوحّد الهمزات ويجد «ايفون»', () => {
  const r = X.xSearchAll('ايفون', sdata, 5);
  ok(r.total >= 2);
  const g = r.groups.filter(x => x.name === 'أصناف')[0];
  eq(g.items.length, 2);
});
t('البحث يحترم حد النتائج لكل مجموعة', () => {
  const r = X.xSearchAll('ايفون', sdata, 1);
  eq(r.groups.filter(x => x.name === 'أصناف')[0].items.length, 1);
});
t('البحث يجد العميل بالهاتف', () => {
  const r = X.xSearchAll('1012345678', sdata, 5);
  ok(r.groups.some(g => g.name === 'هاتف'));
});
t('البحث القصير لا يعيد شيئاً', () => { eq(X.xSearchAll('ا', sdata, 5).total, 0); });
t('البحث بلا نتائج يعيد صفراً', () => { eq(X.xSearchAll('zzzz', sdata, 5).total, 0); });

/* ═════════════════════════════ 12) الاستعادة الآمنة ═════════════════════════════ */
group('معاينة الاستعادة');
t('xBackupDiff يرصد النقص والزيادة', () => {
  const cur = { products: [{}, {}], transactions: [{}], installments: [] };
  const inc = { products: [{}], transactions: [{}, {}, {}], installments: [{}] };
  const d = X.xBackupDiff(cur, inc);
  eq(d.removedTotal, 1);
  eq(d.addedTotal, 3);
  const p = d.rows.filter(r => r.key === 'products')[0];
  eq([p.current, p.incoming, p.delta], [2, 1, -1]);
});
t('xBackupDiff يحذّر من نسخة بلا حقول جوهرية', () => {
  const d = X.xBackupDiff({ products: [{}] }, { foo: 1 });
  ok(d.warnings.some(w => /الجوهرية/.test(w)));
});
t('xBackupDiff يحذّر من الحذف الكبير', () => {
  const d = X.xBackupDiff({ products: [{}, {}, {}] }, { products: [{}, {}, {}], transactions: [], installments: [] });
  ok(d.warnings.some(w => /تحذف/.test(w)) === false);
  const d2 = X.xBackupDiff({ products: [{}, {}] }, { products: [], transactions: [], installments: [] });
  ok(d2.warnings.some(w => /تحذف/.test(w)));
});
t('xBackupDiff يرصد المراجع المفقودة في النسخة', () => {
  const inc = {
    products: [{ id: 1 }], merchants: [], installments: [],
    transactions: [{ id: 1, productId: 999 }, { id: 2, productId: 999 }, { id: 3, productId: 999 }, { id: 4, productId: 1 }]
  };
  const d = X.xBackupDiff({}, inc);
  ok(d.warnings.some(w => /مرجع/.test(w)));
});

/* ═════════════════════════════ 13) التخزين والترحيل ═════════════════════════════ */
group('تخزين الإضافات والترحيل الآمن');
t('الافتراضيات تحتوي كل المفاتيح', () => {
  const d = X.defaults();
  ['productMeta', 'deviceUnits', 'creditLimits', 'branches', 'branchOf', 'bankRecs', 'tax', 'transfers', 'waLog', 'auditSeals', 'settings']
    .forEach(k => ok(d[k] !== undefined, 'مفقود: ' + k));
});
t('الحفظ والقراءة يعيدان نفس البيانات', () => {
  const env = loadExtras();
  const d = env.X.data();
  d.creditLimits['5'] = 1000;
  d.branches.push({ id: 'b1', name: 'فرع' });
  env.X.save();
  env.X.reload();
  const d2 = env.X.data();
  eq(d2.creditLimits['5'], 1000);
  eq(d2.branches.length, 1);
});
t('بيانات قديمة/تالفة تُدمج بأمان', () => {
  const env = loadExtras({ xExtras: { productMeta: null, deviceUnits: 'oops', creditLimits: { 1: 50 } } });
  const d = env.X.data();
  eq(d.productMeta, {});
  eq(d.deviceUnits, []);
  eq(d.creditLimits['1'], 50);
  ok(d.settings && d.settings.reminderDays > 0);
});
t('JSON تالف في xExtras لا يكسر القراءة', () => {
  const env = loadExtras({ xExtras: '{لاشيء' });
  const d = env.X.data();
  eq(d.deviceUnits, []);
});
t('xAppData يقرأ المصفوفات من التخزين', () => {
  const env = loadExtras({
    products: [{ id: 1, name: 'A', stock: 2 }],
    merchants: [{ id: 2, name: 'B' }],
    transactions: [{ id: 3, amount: 100 }]
  });
  const app = env.X.appData();
  eq(app.products.length, 1);
  eq(app.merchants.length, 1);
  eq(app.transactions.length, 1);
  eq(app.installments, []);
});

/* ═════════════════════════════ سيناريو شامل ═════════════════════════════ */
group('سيناريو شامل');
t('محل موبايل: بيع بالتقسيط + حد ائتمان + تذكير + ضمان + تسوية بنكية', () => {
  const env = loadExtras();
  const X2 = env.X;
  const product = { id: 10, name: 'Samsung A55', stock: 1, sellPrice: 20000 };
  const merchant = { id: 20, name: 'سيد', phone: '01000000000' };
  const inst = {
    id: 30, merchantId: 20, productId: 10, purchasePrice: 20000, paidUpfront: 5000,
    remainingBalance: 15000, numInstallments: 5, monthlyAmount: 3000, isPaid: false,
    schedule: [
      { dueDate: '2026-01-10', amount: 3000, paid: true },
      { dueDate: '2026-02-10', amount: 3000, paid: false },
      { dueDate: '2026-03-10', amount: 3000, paid: false }
    ]
  };
  // 1) المديونية وحد الائتمان
  const out = X2.xOutstanding([inst], []);
  eq(out['20'], 15000);
  eq(X2.xCreditStatus(20000, out['20'], 0).status, 'ok');
  eq(X2.xCreditStatus(10000, out['20'], 0).status, 'over');
  // 2) تذكير القسط القادم
  const rem = X2.xReminderList([inst], [merchant], '2026-02-01', 15);
  eq(rem.length, 1);
  eq(rem[0].amount, 3000);
  const msg = X2.xReminderMessage('يا {الاسم} قسطك {المبلغ} يوم {التاريخ}', rem[0], {});
  ok(msg.indexOf('سيد') > -1 && msg.indexOf('3000.00') > -1);
  // 3) الضمان
  eq(X2.xWarrantyStatus('2026-01-10', 12, '2026-07-01').status, 'active');
  eq(X2.xWarrantyStatus('2026-01-10', 6, '2026-08-01').status, 'expired');
  // 4) التسوية البنكية
  const bankTx = { id: 40, amount: 3000, date: '2026-02-10', accountId: 'ACC1' };
  const parsed = X2.xParseBankCsv('2026-02-11,تحصيل قسط سيد,3000');
  const mres = X2.xMatchBank([bankTx], parsed, { tolDays: 2 });
  eq(mres.pairs.length, 1);
  eq(mres.pairs[0].txId, 40);
  // 5) بarcode للملصق + مخزون
  ok(X2.xCode39Svg('10').indexOf('<svg') === 0);
  eq(X2.xReorderList([product], { 10: { reorder: 1 } })[0].deficit, 0);
  // 6) ختم التدقيق بعد ثلاث عمليات
  const log = [
    { id: 1, ts: '2026-02-10T09:00:00Z', action: 'create', entity: 'بيع نقدي', ref: 'A55', detail: '1' },
    { id: 2, ts: '2026-02-10T10:00:00Z', action: 'payment', entity: 'قسط', ref: '30', detail: '3000' },
    { id: 3, ts: '2026-02-10T11:00:00Z', action: 'update', entity: 'عميل', ref: '20', detail: 'هاتف' }
  ];
  const seal = X2.xSealLog(log);
  eq(X2.xVerifySeal(log, seal).ok, true);
});

/* ═════════════════════════════ 14) إقفال الفترة ═════════════════════════════ */
group('إقفال الفترة وقيد الإقفال');
t('قيد الإقفال متوازن مع الربح', () => {
  const e = X.xClosingEntry({ revenue: 1000, cogs: 400, expenses: 100, interest: 50, commissions: 25 });
  eq(e.net, 525);
  eq(e.debit, 1050);
  eq(e.credit, 1050);
  eq(e.balanced, true);
});
t('صافي قيد الإقفال يطابق معادلة التطبيق', () => {
  const e = X.xClosingEntry({ revenue: 205900.93, cogs: 166890, expenses: 12000, interest: 8000, commissions: 1500 });
  near(e.net, 205900.93 + 8000 - 166890 - 12000 - 1500, 0.01);
  eq(e.balanced, true);
});
t('قيد الإقفال يمثل الخسارة بمدين على الأرباح المحتجزة', () => {
  const e = X.xClosingEntry({ revenue: 100, cogs: 0, expenses: 300 });
  eq(e.net, -200);
  eq(e.balanced, true);
  const ret = e.lines.filter(l => l.account === 'الأرباح المحتجزة')[0];
  eq(ret.debit, 200);
  eq(ret.credit, 0);
});
t('فترة بلا حركة تعطي قيداً فارغاً متوازناً', () => {
  const e = X.xClosingEntry({ revenue: 0, cogs: 0, expenses: 0 });
  eq(e.lines.length, 0);
  eq(e.balanced, true);
});
t('قيد الإقفال يقبل اسم حساب محتجز مخصص', () => {
  const e = X.xClosingEntry({ revenue: 500, cogs: 0, expenses: 0 }, 'أرباح محتجزة 2026');
  ok(e.lines.some(l => l.account === 'أرباح محتجزة 2026'));
});
t('xClosedPeriodIssues يرصد الحركة داخل الفترة', () => {
  const tx = [{ id: 1, date: '2026-01-15T10:00:00Z', type: 'sell_cash', amount: 100 }, { id: 2, date: '2026-02-15T10:00:00Z', type: 'sell_cash', amount: 200 }];
  const close = [{ id: 'c1', from: '2026-01-01', to: '2026-01-31' }];
  const out = X.xClosedPeriodIssues(tx, [], close);
  eq(out.length, 1);
  eq(out[0].id, 1);
});
t('xClosedPeriodIssues يرصد العقود بتاريخ أول استحقاق', () => {
  const inst = [{ id: 9, firstDueDate: '2026-01-20', purchasePrice: 5000 }];
  const out = X.xClosedPeriodIssues([], inst, [{ id: 'c1', from: '2026-01-01', to: '2026-01-31' }]);
  eq(out.length, 1);
  eq(out[0].kind, 'عقد');
});
t('xClosedPeriodIssues بلا فترات لا يرصد شيئاً', () => {
  eq(X.xClosedPeriodIssues([{ id: 1, date: '2026-01-01' }], [], []).length, 0);
});
t('ترحيل periodCloses يحفظ اللقطة', () => {
  const env = loadExtras({ xExtras: { periodCloses: 'bad', bankRecs: null } });
  const d = env.X.data();
  eq(d.periodCloses, []);
  eq(d.bankRecs, []);
  d.periodCloses.push({ id: 'c1', from: '2026-01-01', to: '2026-01-31', totals: { net: 100 } });
  env.X.save(); env.X.reload();
  eq(env.X.data().periodCloses.length, 1);
});

/* ═════════════════════════════ النتيجة ═════════════════════════════ */
console.log('\n' + '─'.repeat(52));
console.log('الإضافات: إجمالي ' + (pass + fail) + ' — ناجح: ' + pass + ' — فاشل: ' + fail);
if (fail) {
  console.log('\nالإخفاقات:');
  failures.forEach(f => console.log('  • ' + f.name + ' :: ' + f.err));
  process.exit(1);
}
console.log('كل اختبارات وحدة الإضافات ناجحة ✅');
