// Bundle-only contract: money is displayed as rounded whole numbers with
// thousands separators (490400.93 -> 490,401). Stored values and all
// arithmetic keep their original two-decimal precision.
const fs = require('fs');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const script = html.match(/<script id="wholeNumberDisplayRuntime">([\s\S]*?)<\/script>/i);
const runtime = script ? script[1] : '';
check('whole-number runtime injected once', (html.match(/<script id="wholeNumberDisplayRuntime">/g) || []).length === 1);
check('runtime uses en-US grouping with zero decimals',
  runtime.indexOf("new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 })") !== -1);
check('runtime overrides numeric toLocaleString only',
  runtime.indexOf('Number.prototype.toLocaleString = function (locale)') !== -1
  && runtime.indexOf("locale === 'ar-EG-u-nu-latn'") !== -1
  && runtime.indexOf('nativeToLocale.apply(this, arguments)') !== -1);
check('runtime exposed for verification', runtime.indexOf('window.__esWholeNumber = whole') !== -1
  && runtime.indexOf('window.__wholeNumberDisplayReady = true') !== -1);

const whole = n => new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 }).format(n);
check('490400.93 formats as 490,401', whole(490400.93) === '490,401', whole(490400.93));
check('negative amounts round away from zero', whole(-490400.93) === '-490,401', whole(-490400.93));

check('dashboard KPI amounts use whole display',
  html.indexOf("setTxt('ccCash', (fin.liquid != null ? fin.liquid : fin.cash).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج')") !== -1);
check('money displays use whole formatting',
  html.indexOf("document.getElementById('modalSplitTotal').textContent = total.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج'") !== -1);
check('calculation rounding is untouched',
  html.indexOf('parseFloat((inst.totalAfterInterest / inst.numInstallments).toFixed(2))') !== -1
  && html.indexOf('parseFloat(diff.toFixed(2))') !== -1);
check('percentages use whole display too',
  html.indexOf("fin.grossMargin.toLocaleString('en-US', { maximumFractionDigits: 0 }) + '%'") !== -1);
check('report and message amounts use whole display',
  html.indexOf("+unexplained.toLocaleString('en-US', { maximumFractionDigits: 0 })") !== -1
  && html.indexOf("issue.stored.toLocaleString('en-US', { maximumFractionDigits: 0 })") !== -1);
check('input values keep two decimals for safe parsing',
  html.indexOf('bankInput.value = Math.max(total - cash, 0).toFixed(2);') !== -1
  && html.indexOf("document.getElementById('monthlyInstallment').value = monthly.toFixed(2) + ' ج';") !== -1);
check('numeric input attributes are never grouped',
  !/type="number"[^;\n]{0,220}?(?:value|min)="'[^;\n]{0,160}?toLocaleString\('en-US'/.test(html));
check('settlement confirm amount keeps two decimals',
  /id="esAmount" value="' \+ quote\.final\.toFixed\(2\)/.test(html)
  && /id="esCash" value="' \+ quote\.final\.toFixed\(2\)/.test(html));
check('payment modal amounts keep two decimals',
  /id="payAmount-' \+ instId \+ '" value="' \+ remaining\.toFixed\(2\)/.test(html)
  && /id="arabonPayAmount" value="' \+ remaining\.toFixed\(2\)/.test(html));
check('remaining .toFixed(2) are calculation contexts only',
  (html.match(/\.toFixed\(2\)/g) || []).length <= 115
  && !/\.toFixed\(2\)\s*\+\s*' ج—/.test(html)
  && (html.match(/\.toFixed\(2\)\s*\+\s*' ج'/g) || []).length <= 2);

check('treasury totals and balances use grouped whole display',
  html.indexOf("totalBank.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</div></div>'") !== -1
  && html.indexOf("bal.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</div>'") !== -1
  && html.indexOf("runningBalCalc.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</td></tr>'") !== -1);
check('transaction rows and day totals use grouped whole display',
  html.indexOf("dayTotal.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</span>'") !== -1
  && html.indexOf("sign + t.amount.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</strong>'") !== -1
  && !/dayTotal\.toFixed\(0\)/.test(html)
  && !/t\.amount\.toFixed\(0\)/.test(html));
check('grouped display rewrite is marked for bundle verification',
  html.indexOf('/* whole-number-display-v2: grouped display for toFixed(0) labels */') !== -1);
check('stored numeric and audit values keep their precision',
  html.indexOf('calcStock.toFixed(0),String(p.stock)') !== -1
  && html.indexOf('bankInput.value = Math.max(total - cash, 0).toFixed(2);') !== -1);
check('only the audit value keeps toFixed(0)',
  (html.match(/\.toFixed\(0\)/g) || []).length === 1);

console.log('\n' + passed + '/' + (passed + failed) + ' whole-number display checks passed');
if (failed) process.exitCode = 1;
