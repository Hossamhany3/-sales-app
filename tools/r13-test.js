// R13 harness: verifies the device-scoped sourceId suffix injected into the
// generated bundle by prepare.js. Reads android-apk/www/index.html only.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* accounting-r13:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('R13 module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('R13 script anchors not found');
const moduleCode = html.slice(html.indexOf('>', openAt) + 1, closeAt);

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

function makeContext(storage, seen) {
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
      setItem(k, v) { storage[k] = String(v); },
      removeItem(k) { delete storage[k]; }
    },
    Uint8Array, Math, Date, Number, String, Array, Object, JSON, Boolean, RegExp, Error
  };
  ctx.window = ctx;
  if (seen) {
    ctx.BusinessLogic = {
      __seen: seen,
      postTransaction(o) { seen.push(o && o.sourceId); return { ok: true, sourceId: o && o.sourceId }; }
    };
  }
  vm.createContext(ctx);
  vm.runInContext(moduleCode, ctx);
  return ctx;
}

(async function run() {
  check('R13 module marker', html.includes('accounting-r13: device sourceId suffix'));
  check('R13 ready flag', html.includes('window.__r13Ready = true;'));
  check('R13 postTransaction wrapper', html.includes('bl.__r13PostWrapped'));
  check('legacy _c/_b normalizers updated', html.includes('window.__r13Base(sid)')
    && !html.includes("String(t.sourceId).replace(/_[cb]$/, '')"));
  check('commission payout sourceId normalizer updated', html.includes('window.__r13Strip(t.sourceId)'));

  const storageA = {};
  const a = makeContext(storageA);
  const fallbackTag = a.__r13Tag();
  check('fallback tag is 8 hex chars', /^[0-9a-f]{8}$/.test(fallbackTag), fallbackTag);
  check('fallback tag persisted', storageA.__r13DeviceTag === fallbackTag);
  check('fallback tag stable', a.__r13Tag() === fallbackTag);

  storageA.syncDeviceId = '80b61a27-1234-5678-9abc-def012345678';
  check('tag derived from syncDeviceId', a.__r13Tag() === '80b61a27', a.__r13Tag());
  check('sourceId tagged', a.__r13WithTag('S-1') === 'S-1~d80b61a27', a.__r13WithTag('S-1'));
  check('tagging idempotent', a.__r13WithTag('S-1~d80b61a27') === 'S-1~d80b61a27');
  check('old tag normalized before re-tag', a.__r13WithTag('S-1~daaaaaaaa_c') === 'S-1_c~d80b61a27',
    a.__r13WithTag('S-1~daaaaaaaa_c'));
  check('strip removes device tag', a.__r13Strip('S-1_c~d80b61a27') === 'S-1_c');
  check('base strips tag and split suffix', a.__r13Base('S-1_c~d80b61a27') === 'S-1');
  check('untagged legacy id unchanged', a.__r13Base('S-1_c') === 'S-1');

  const storageB = {};
  storageB.syncDeviceId = 'ffeeddcc-0000-1111-2222-333344445555';
  const b = makeContext(storageB);
  const idA = a.__r13WithTag('SALE-77');
  const idB = b.__r13WithTag('SALE-77');
  check('two devices never collide', idA !== idB, idA + ' vs ' + idB);
  check('both keep the same legacy base', a.__r13Base(idA) === b.__r13Base(idB));

  const seen = [];
  const storageC = {};
  storageC.syncDeviceId = '80b61a27-1234-5678-9abc-def012345678';
  const c = makeContext(storageC, seen);
  const result = c.BusinessLogic.postTransaction({ type: 'expense', sourceId: 'S-9' });
  check('wrapper tags sourceId before posting', seen.length === 1 && seen[0] === 'S-9~d80b61a27',
    JSON.stringify(seen));
  check('wrapper preserves return value', !!result && result.ok === true);

  console.log('\n' + passed + '/' + (passed + failed) + ' R13 checks passed');
  process.exitCode = failed ? 1 : 0;
})().catch(e => {
  console.error('R13 harness failed: ' + String(e && e.stack || e));
  process.exitCode = 1;
});
