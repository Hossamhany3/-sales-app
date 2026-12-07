// cash-forecast-report-v1 test: يستخرج دالة التقرير من الحزمة المشحونة ويشغّلها
// على بيانات مصطنعة للتأكد من جمع الأقساط + العربون + المصروفات المتكررة.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const bundlePath = path.join(ROOT, 'android-apk', 'www', 'index.html');
if (!fs.existsSync(bundlePath)) throw new Error('generated bundle missing — run the build first');
const html = fs.readFileSync(bundlePath, 'utf8');

let passed = 0, failed = 0;
function check(label, ok, detail) {
    if (ok) { passed++; console.log('OK   ' + label); }
    else { failed++; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const start = html.indexOf('window.renderCashForecast = function');
check('التقرير موجود في الحزمة', start >= 0);
if (start < 0) { console.log('\n0/' + (passed + failed) + ' cash-forecast checks passed'); process.exit(1); }

// استخراج جسم الدالة بمطابقة الأقواس
let depth = 0, end = -1;
for (let k = html.indexOf('{', start); k < html.length; k++) {
    const ch = html[k];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (!depth) { end = k; break; } }
}
check('جسم الدالة مكتمل', end > start);
const code = html.slice(start, end + 1) + ';';

const pad2 = n => String(n).padStart(2, '0');
const localDateKey = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());

const container = { innerHTML: '' };
const context = {
    console,
    installments: [
        {
            id: 1, isPaid: false, schedule: [
                { index: 1, dueDate: '2026-11-01', amountDue: 500, paidAmount: 0, isPaid: false },
                { index: 2, dueDate: '2026-12-15', amountDue: 1000, paidAmount: 0, isPaid: false },
                { index: 3, dueDate: '2027-01-15', amountDue: 1000, paidAmount: 200, isPaid: false },
                { index: 4, dueDate: '2027-02-15', amountDue: 1000, paidAmount: 1000, isPaid: true }
            ]
        }
    ],
    arabonSales: [
        { id: 11, isPaid: false, remainingAmount: 300, dueDate: '2027-02-10' },
        { id: 12, isPaid: false, remainingAmount: 200, dueDate: '' },
        { id: 13, isPaid: true, remainingAmount: 0, dueDate: '2026-12-20' }
    ],
    recurringExpenses: [
        { id: 21, name: 'إيجار', amount: 500, frequency: 'monthly', day: 1 }
    ],
    localDateKey,
    getInstSchedule: inst => inst.schedule || [],
    esc: v => String(v == null ? '' : v),
    document: {
        getElementById(id) {
            if (id === 'cashForecastContent') return container;
            if (id === 'cashForecastMonths') return { value: '3' };
            return null;
        }
    },
    window: {}
};
context.window = context;
vm.createContext(context);

try {
    vm.runInContext(code, context, { timeout: 5000 });
    check('renderCashForecast معرّفة', typeof context.renderCashForecast === 'function');
    context.renderCashForecast();
} catch (e) {
    check('تشغيل التقرير بلا أخطاء', false, e.message);
}

const out = container.innerHTML || '';
check('أُنتج محتوى التقرير', out.length > 0, String(out.length));
// أقساط: 500 متأخر (خارج الأشهر) + 1000 ديسمبر + 800 يناير (1000 - 200 مدفوع)
check('قسط ديسمبر 1,000', out.indexOf('1,000.00') !== -1);
check('قسط يناير صافي المدفوع 800', out.indexOf('800.00') !== -1);
check('النقد المتوقع داخل الفترة 2,100 (1800 أقساط + 300 عربون)', out.indexOf('2,100.00') !== -1);
check('العربون 300 داخل الفترة', out.indexOf('300.00') !== -1);
check('المصروف المتكرر 1,500 لثلاثة أشهر', out.indexOf('1,500.00') !== -1);
check('صافي التوقع 600', out.indexOf('600.00') !== -1);
check('المتأخرات معروضة 500', out.indexOf('500.00') !== -1);
check('عربون بلا تاريخ لا يُتجاهل بصمت', out.indexOf('بدون تاريخ استحقاق') !== -1);
check('الجدول يعرض الأشهر الثلاثة', (out.match(/<tr style="border-bottom:1px solid var\(--border\);">/g) || []).length === 3,
    String((out.match(/<tr style="border-bottom:1px solid var\(--border\);">/g) || []).length));

console.log('\n' + passed + '/' + (passed + failed) + ' cash-forecast checks passed');
process.exit(failed ? 1 : 0);
