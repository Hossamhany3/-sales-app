// Bundle-only contract: the chart-of-accounts tree, trial-balance table,
// print view and CSV export show the same organised account codes as the
// report. Raw ACC-<timestamp> codes stay in storage and in drill-down links.
const fs = require('fs');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
function count(needle) { return html.split(needle).length - 1; }

check('shared account-code formatter available',
  count('window.__esReportAccountCode = reportAccountCode') === 1
  && count("if (type === 'cash') prefix = '111-CASH';") === 1);
check('tree and print tree use formatted codes',
  count('esc(window.__esReportAccountCode(n))') === 2);
check('trial table and print table use formatted codes',
  count('esc(window.__esReportAccountCode(l))') === 2);
check('CSV export uses formatted code column',
  html.indexOf('rows.push([window.__esReportAccountCode(l), l.name, ') !== -1);
check('raw code cells removed from chart of accounts',
  count("' + esc(n.code) + '</td>'") === 0
  && count("' + esc(l.code) + '</td>'") === 0);
check('drill-down still targets the stored account code',
  html.indexOf("onclick=\"coaDrillDown(\\'' + esc(l.code) + '\\')\"") !== -1);
check('stored GL codes untouched',
  html.indexOf("var code = String(r.accountCode || '');") !== -1
  && html.indexOf('code: code, name: code, nature: nature, source: \'GL\'') !== -1);
check('tree lists groups only; accounts stay once in the trial balance',
  count('return tb.tree.filter(n => n.level <= 2).map(n => {') === 1
  && count('const treeRows = tb.tree.filter(n => n.level <= 2).map(n => {') === 1
  && count('🌳 الهيكل (المجموعات فقط)') === 2
  && count('🌳 الهيكل (5 مجموعات / 3 مستويات)') === 0);

console.log('\n' + passed + '/' + (passed + failed) + ' chart-of-accounts code checks passed');
if (failed) process.exitCode = 1;
