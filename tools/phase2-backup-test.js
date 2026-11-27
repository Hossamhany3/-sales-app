// Phase 2د harness: integrity on every export and before every restore.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

function extractFn(marker, endMarker) {
  const start = html.indexOf(marker);
  if (start < 0) throw new Error('function not found: ' + marker);
  const end = html.indexOf(endMarker, start);
  if (end < 0) throw new Error('function end not found: ' + marker);
  return html.slice(start, end);
}

(async function () {
  const attaches = (html.match(/await attachBackupIntegrity\(backup\);/g) || []).length;
  check('all export paths attach integrity', attaches >= 4, String(attaches));
  check('central restore verification', html.includes('const __phase2Integrity = await verifyBackupIntegrity(data);'));
  check('local backups carry checksum', (html.match(/entry\.integrity = \{ alg: 'FNV-1a'/g) || []).length >= 2);
  check('local restores verify checksum', (html.match(/window\.__phase2Checksum\(entry\.snapshot\) !== entry\.integrity\.value/g) || []).length >= 2);

  // Checksum from the injected phase2 gate: stable, tamper-detecting.
  const gateStart = html.indexOf('<script>\n/* phase2-save-gate:');
  const gateBodyStart = html.indexOf('>', gateStart) + 1;
  const gateEnd = html.indexOf('</script>', gateBodyStart);
  const gate = html.slice(gateBodyStart, gateEnd);
  const ctx = { console: { log() {}, warn() {} }, Promise, Error, JSON, Date, Array, String, Number, Object, Boolean, undefined, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem: () => {} }, showToast: () => {}, saveData: () => Promise.resolve(), AndroidBridge: null };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(gate, ctx);
  check('checksum helper installed', typeof ctx.__phase2Checksum === 'function');
  const sample = { transactions: [{ id: 1, amount: 10 }], accounts: [] };
  const a = ctx.__phase2Checksum(sample);
  const b = ctx.__phase2Checksum(JSON.parse(JSON.stringify(sample)));
  sample.transactions[0].amount = 11;
  const c = ctx.__phase2Checksum(sample);
  check('checksum stable for identical data', a === b, a + '/' + b);
  check('checksum changes on tamper', a !== c, a + '/' + c);

  // verifyBackupIntegrity: legacy accepted, tampered rejected.
  const vMatch = html.match(/async function verifyBackupIntegrity\(backup\) \{[\s\S]*?\r?\n    \}\r?\n    async function deriveBackupKey/);
  if (!vMatch) throw new Error('verifyBackupIntegrity body not found');
  const vCode = vMatch[0].replace(/\n    async function deriveBackupKey$/, '');
  const verifyCtx = { console, Error, Object, JSON, String, Boolean, undefined,
    sha256HexOfText: async () => 'abcdef',
    timingSafeEqualHex: (x, y) => x === y };
  vm.createContext(verifyCtx);
  vm.runInContext(vCode, verifyCtx);
  const legacy = await verifyCtx.verifyBackupIntegrity({ version: 3, products: [] });
  check('legacy backup accepted', legacy.ok === true && legacy.legacy === true);
  const good = await verifyCtx.verifyBackupIntegrity({ version: 3, integrity: { value: 'abcdef' }, products: [] });
  check('matching hash accepted', good.ok === true && good.legacy === false);
  const bad = await verifyCtx.verifyBackupIntegrity({ version: 3, integrity: { value: '000000' }, products: [] });
  check('tampered hash rejected', bad.ok === false);

  console.log('\n' + passed + '/' + (passed + failed) + ' phase 2د backup checks passed');
  process.exitCode = failed ? 1 : 0;
})().catch(err => {
  console.error('phase 2د harness failed: ' + String(err && err.stack || err));
  process.exitCode = 1;
});
