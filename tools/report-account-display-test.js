// Bundle-only contract: trial-balance report shows organised account codes
// (111 cash / 112 banks / 113 wallets) instead of raw ACC-<timestamp> ids,
// sorts by those display codes, and aligns numeric columns for reading.
// Stored GL account codes and values are never changed.
const fs = require('fs');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

check('report account formatter injected once',
  (html.match(/function reportAccountCode\(l\)/g) || []).length === 1
  && (html.match(/window\.__esReportAccountCode = reportAccountCode/g) || []).length === 1);
check('cash/bank/wallet prefixes defined',
  html.indexOf("if (type === 'cash') prefix = '111-CASH';") !== -1
  && html.indexOf("else if (type === 'bank') prefix = '112-BANK';") !== -1
  && html.indexOf("else if (type === 'vodafone') prefix = '113-VODAFONE';") !== -1);
check('duplicate account types get a stable suffix',
  html.indexOf("return count > 1 ? prefix + '-' + ('0' + index).slice(-2) : prefix;") !== -1);
check('report rows use display code and sorted leaves',
  html.indexOf('leaves.sort(function (a, b) { return reportAccountSort(a).localeCompare(reportAccountSort(b)); });') !== -1
  && html.indexOf("rows.push([reportAccountCode(l), l.name || '', money(l.debit || 0), money(l.credit || 0)]);") !== -1);
check('raw timestamp code no longer used directly in report rows',
  html.indexOf("rows.push([l.code || '', l.name || '', money(l.debit || 0), money(l.credit || 0)]);") === -1);
check('numeric columns isolated and tabular in on-screen report',
  (html.match(/direction:ltr;unicode-bidi:isolate;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;/g) || []).length >= 2);
check('numeric columns isolated and tabular in printed report',
  html.indexOf("var num = rep.kind === 'trialbalance' && (i === 0 || i >= 2);") !== -1);
check('stored GL account codes untouched',
  html.indexOf("var code = String(r.accountCode || '');") !== -1
  && html.indexOf('code: code, name: code, nature: nature, source: \'GL\'') !== -1);
check('totals still use whole-number money display',
  html.indexOf("rows.push(['الإجمالي', '', money(tt.debit || 0), money(tt.credit || 0)]);") !== -1);

console.log('\n' + passed + '/' + (passed + failed) + ' report account display checks passed');
if (failed) process.exitCode = 1;
