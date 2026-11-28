// Bundle-only contract: smart dashboard keeps Arabic text on the right and
// isolates numeric values on the left, without changing document RTL.
const fs = require('fs');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
const match = html.match(/<style id="dashboardDirectionCss">([\s\S]*?)<\/style>/i);
const css = match ? match[1] : '';

check('dashboard direction style injected', !!css && css.indexOf('/* dashboard-direction-v1:') !== -1);
check('style injected once', (html.match(/<style id="dashboardDirectionCss">/g) || []).length === 1);
check('document stays RTL', html.indexOf('<html lang="ar" dir="rtl">') !== -1
  && html.indexOf("d.documentElement.setAttribute('dir', 'rtl')") !== -1
  && css.indexOf('#dashboard .cc-kpi-row { direction: rtl !important; }') !== -1);
check('KPI labels move right and values left', css.indexOf('#dashboard .cc-kpi-row .stat-card {') !== -1
  && css.indexOf('flex-direction: row !important;') !== -1
  && css.indexOf('#dashboard .cc-kpi-row .stat-card > div:first-child {') !== -1
  && css.indexOf('#dashboard .cc-kpi-row .stat-card > .value {') !== -1
  && css.indexOf('direction: ltr !important;') !== -1
  && css.indexOf('unicode-bidi: isolate !important;') !== -1);
check('summary labels right, counts left', css.indexOf('#dashboard #ccDataSummary > div > div:last-child {') !== -1
  && css.indexOf('grid-template-columns: minmax(0, 1fr) auto !important;') !== -1
  && css.indexOf('#dashboard #ccDataSummary > div > div:last-child > div:last-child {') !== -1);
check('recent-activity amounts left', css.indexOf('#dashboard #ccRecentActivity strong {') !== -1
  && css.indexOf('font-variant-numeric: tabular-nums;') !== -1);
check('layout stays inside small screens', css.indexOf('@media (max-width: 380px)') !== -1
  && css.indexOf('font-size: 0.92rem !important;') !== -1);
check('no global direction or theme rules added', !/^\s*(html|body)\s*[{,]/m.test(css)
  && css.indexOf('localStorage') === -1 && css.indexOf('setAttribute') === -1);

console.log('\n' + passed + '/' + (passed + failed) + ' dashboard direction checks passed');
if (failed) process.exitCode = 1;
