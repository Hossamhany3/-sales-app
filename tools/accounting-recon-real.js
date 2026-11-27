// Phase 1d read-only classification of the real device backup.
// It never writes to localStorage, stores, or the backup file.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* accounting-engine-1a:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('accounting module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('accounting script anchors not found');
const moduleCode = html.slice(html.indexOf('>', openAt) + 1, closeAt);

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const context = {
  console: { log() {}, warn() {}, error() {} },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  Date, Math, Number, String, Array, Object, JSON, Boolean, RegExp, Set,
  isFinite, parseInt, parseFloat, Error, Promise
};
context.window = context;
vm.createContext(context);
vm.runInContext(moduleCode, context);

const file = 'tools/device-backup-before-es.json';
const bytes = fs.readFileSync(file);
const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
const text = bytes.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
const backup = JSON.parse(text);

function arrayOf(key) {
  let value = backup[key];
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { value = []; }
  }
  return Array.isArray(value) ? value : [];
}
function asNumber(value) { return Number(value) || 0; }

const report = context.Accounting.reconcileLegacy({
  openingCapital: asNumber(backup.openingCapital),
  accounts: arrayOf('accounts'),
  transactions: arrayOf('transactions'),
  stockMovements: arrayOf('stockMovements'),
  products: arrayOf('products'),
  partners: arrayOf('partners'),
  merchantSales: arrayOf('merchantSales'),
  merchantPurchases: arrayOf('merchantPurchases')
});

console.log('\n--- منذ القاعدة الفعلية / real backup snapshot ---');
console.log('sources: ' + report.sources.map(function (s) {
  return s.source + ' (' + s.keys + ' keys)';
}).join(', '));
console.log('expected keys: ' + Object.keys(report.expected).length
  + ' | skipped: ' + report.skipped.map(function (s) {
    return s.code + (s.informational === false ? '!' : '');
  }).join(', '));
console.log('issues: ' + report.issues.map(function (i) { return i.code; }).join(', '));
const unmapped = report.skipped.filter(function (s) { return s.informational === false; });
if (unmapped.length) console.log('unmapped detail: ' + JSON.stringify(unmapped));
console.log('unexplained: ' + report.unexplained
  + ' | glBalanced: ' + report.glBalanced
  + ' | migrationAllowed: ' + report.migrationAllowed);
console.log('---\n');

check('real backup parsed', arrayOf('accounts').length === 4
  && arrayOf('transactions').length > 0 && arrayOf('stockMovements').length > 0);
check('only documented opening sources', report.sources.every(function (s) {
  return /^(opening:|legacy-transaction:|legacy-merchant-)/.test(s.source);
}));
check('no double opening flag', !report.issues.some(function (i) {
  return i.code === 'ACC_DOUBLE_OPENING';
}));
check('no unknown-source posting', !report.issues.some(function (i) {
  return i.code === 'UNEXPECTED_GL_SOURCE';
}));
check('no unmapped legacy operation', !report.issues.some(function (i) {
  return i.code === 'UNMAPPED_LEGACY_OPERATION';
}));
check('opening mirrors documented, not posted twice', report.skipped.filter(function (s) {
  return s.code === 'MIRROR_ACCOUNT_OPENING';
}).length === 2 && report.skipped.some(function (s) {
  return s.code === 'MIRROR_OPENING_STOCK';
}) && !report.sources.some(function (s) {
  return s.source === 'opening:opening_stock';
}), 'stock and account openings already have authoritative legacy records');
check('pre-migration stop is explicit', report.stop === true
  && report.migrationAllowed === false && report.issues.some(function (i) {
    return i.code === 'MISSING_GL';
  }), 'GL is empty in this export; migration cannot be allowed');
check('report is read-only', report.readOnly === true
  && context.localStorage.getItem('__accounting_migration_snapshot_v1__') === null);

console.log('\n' + passed + '/' + (passed + failed) + ' real-data reconciliation checks passed');
process.exit(failed ? 1 : 0);
