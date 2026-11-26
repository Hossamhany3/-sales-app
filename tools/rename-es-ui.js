// Simplified, clearer labels for the early-settlement UI. Generated bundle only.
const fs = require('fs');

const targets = ['android-apk/tools/prepare.js', 'tools/es-patch-function.txt'];
const reps = [
  ['💳 سداد كامل المتبقي', '🏁 تسوية العقد'],
  ["CLOSED_EARLY: ['🏁 تسوية مبكرة', 'badge-info']", "CLOSED_EARLY: ['🏁 مُسوّى', 'badge-info']"],
  ['🏁 سداد كامل المتبقي', 'تسوية العقد'],
  ['إجمالي الأقساط المتبقية', 'المتبقي قبل التسوية'],
  ['عدد أقساط العقد', 'عدد الأقساط'],
  ['أصل المديونية المتبقي', 'الأصل المتبقي'],
  ['العائد المستحق حتى التاريخ', 'الفوائد المستحقة'],
  ['العائد المستقبلي المستبعد', 'الفوائد المشطوبة'],
  ['مستحقات أخرى مسموحة', 'رسوم أخرى'],
  ['مبلغ التسوية النهائي', 'المبلغ المطلوب'],
  ['لا يشمل المبلغ أي خصم تجاري أو نسبة يدوية. يُستبعد فقط العائد المستقبلي غير المستحق.', 'تُشطب الفوائد المستقبلية فقط، بدون أي خصم على الأصل.'],
  ['✅ تأكيد التحصيل وإغلاق العقد', '✅ تحصيل وإغلاق العقد'],
  ['🧾 إيصال تسوية نهائية ومخالصة', '🧾 إيصال تسوية العقد'],
  ['إيصال تسوية نهائية ومخالصة', 'إيصال تسوية العقد'],
  ['تسوية مبكرة نهائية — عقد', 'تسوية العقد — عقد'],
  ["logAudit('settlement', 'تسوية مبكرة'", "logAudit('settlement', 'تسوية العقد'"],
  ['عكس تسوية ' + "'", 'عكس تسوية العقد ' + "'"],
  ['عكس التسوية', 'عكس تسوية العقد'],
  ["logAudit('settlement_reversal', 'عكس تسوية'", "logAudit('settlement_reversal', 'عكس تسوية العقد'"],
  ['تمت التسوية وإغلاق العقد', 'تمت تسوية العقد'],
  ['تم عكس التسوية بقيود عكسية', 'تم عكس تسوية العقد بقيود عكسية'],
  ['تقرير التسويات النهائية', 'تقرير تسوية العقود'],
  ['تقرير العائد المستبعد', 'تقرير الفوائد المشطوبة']
];

for (const file of targets) {
  let s = fs.readFileSync(file, 'utf8');
  const counts = [];
  for (const [from, to] of reps) {
    let n = 0;
    let idx = 0;
    while ((idx = s.indexOf(from, idx)) >= 0) { s = s.slice(0, idx) + to + s.slice(idx + from.length); idx += to.length; n++; }
    counts.push({ from, to, n });
  }
  fs.writeFileSync(file, s, 'utf8');
  console.log(file);
  counts.filter(c => c.n).forEach(c => console.log('  ' + c.n + 'x  ' + c.from + '  ->  ' + c.to));
}
