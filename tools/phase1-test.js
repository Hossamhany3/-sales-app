/*
 * Phase 1 harness — لا شبكة ولا جهاز. يختبر سكربت المرحلة الأولى المحقون
 * داخل android-apk/www/index.html: جلسة المدير، طابور الفترة المقفلة،
 * وأثر فشل إنشاء القيد، مع فحوص سكونية لترتيب الحفظ ومنع IMEI المكرر.
 */
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let m, runtime = null;
while ((m = re.exec(html))) {
  if (m[1].includes('window.esUnlockOwner') && m[1].includes('esQueueLockedOps')) { runtime = m[1]; break; }
}
if (!runtime) throw new Error('phase one runtime script not found in bundle');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

/* ---------------- فحوص سكونية على الحزمة ---------------- */
const saveIdx = html.indexOf('async function saveData()');
const idbIdx = html.indexOf('await saveAllToIDB();', saveIdx);
const mirrorIdx = html.indexOf("lsSet('products'", saveIdx);
check('IDB write precedes localStorage mirror', saveIdx >= 0 && idbIdx > saveIdx && mirrorIdx > idbIdx,
  'save=' + saveIdx + ' idb=' + idbIdx + ' mirror=' + mirrorIdx);
check('no silent IDB failure', html.indexOf("console.warn('saveAllToIDB فشل'") === -1);

const pullIdx = html.indexOf('async function pullAll()');
const queueIdx = html.indexOf('esQueueLockedOps(pendingOps)', pullIdx);
const cursorIdx = html.indexOf('cfg.cursor = page.cursor || cfg.cursor', pullIdx);
check('locked ops queued before cursor advance', pullIdx >= 0 && queueIdx > pullIdx && queueIdx < cursorIdx,
  'queue=' + queueIdx + ' cursor=' + cursorIdx);
check('no-session is not admin', html.indexOf("return !!(currentSession && currentSession.role === 'admin');") !== -1
  && html.indexOf('return !currentSession || currentSession.role') === -1);
check('logout returns viewer', html.indexOf('أنت الآن في وضع المشاهد (قراءة فقط)') !== -1);
check('IMEI guard precedes product save', html.indexOf('IMEI مكرر للصنف') > 0
  && html.indexOf('var imeiValue = String(p.imei') < html.indexOf('products.push(p)'));
check('master data protected from older sync', html.indexOf('MASTER_PROTECTED') !== -1);
check('arabon conversion audited', html.indexOf("logAudit('arabon_to_installment'") !== -1);

/* ---------------- سياق اختبار للسكربت المحقون ---------------- */
function makeCtx(opts) {
  opts = opts || {};
  const store = Object.assign({}, opts.store);
  const toasts = [];
  const audits = [];
  const answers = (opts.pinPrompt || []).slice();
  let button = null;
  const documentStub = {
    readyState: 'complete',
    getElementById(id) { return id === 'esOwnerUnlockBtn' ? button : null; },
    createElement() {
      button = { style: {}, setAttribute() {}, appendChild() {}, onclick: null, textContent: '' };
      return button;
    },
    addEventListener() {},
    body: { appendChild(el) { button = el; } },
    documentElement: { appendChild(el) { button = el; } }
  };
  const ctx = {
    console, setTimeout, clearTimeout,
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem(k, v) { store[k] = String(v); },
      removeItem(k) { delete store[k]; }
    },
    document: documentStub,
    prompt() { return answers.length ? answers.shift() : null; },
    showToast(msg, type) { toasts.push({ msg, type }); },
    verifyPin: opts.verifyPin || (async (pin, stored) => ({ ok: String(pin) === String(stored), upgraded: null })),
    hashPassword: opts.hashPassword || (async (pin) => 'PBKDF2$' + pin),
    applyPermissions() {},
    logAudit() { audits.push(Array.prototype.slice.call(arguments)); },
    isAdminSession() {
      return store.esOwnerUnlocked === '1' || !!(ctx.currentSession && ctx.currentSession.role === 'admin');
    },
    currentSession: opts.session || null,
    appPassword: opts.stored || '',
    BusinessLogic: { postTransaction() { return opts.postResult === undefined ? { id: 'T1' } : opts.postResult; } }
  };
  ctx.window = ctx;
  return { ctx, store, toasts, audits, buttonRef() { return button; } };
}

(async function () {
  /* طابور الفترة المقفلة: إزالة التكرار وعدم فقد العمليات */
  const h1 = makeCtx();
  vm.runInNewContext(runtime, h1.ctx);
  const n = h1.ctx.window.esQueueLockedOps([
    { opId: 'a', store: 'transactions', ts: '2026-01-01T00:00:00Z' },
    { opId: 'a', store: 'transactions', ts: '2026-01-01T00:00:00Z' },
    { opId: 'b', store: 'installments', ts: '2026-01-02T00:00:00Z' }
  ]);
  check('locked ops deduped', n === 2 && h1.ctx.window.esLockedOps().length === 2, 'count=' + n);

  /* أول تشغيل بلا رمز: يُنشئ رمزاً ويفتح وضع المدير */
  const h2 = makeCtx({ stored: '', pinPrompt: ['1234', '1234'] });
  vm.runInNewContext(runtime, h2.ctx);
  const unlocked = await h2.ctx.window.esUnlockOwner();
  check('first-run owner setup unlocks', unlocked === true
    && h2.store.esOwnerUnlocked === '1'
    && h2.store.appPassword === 'PBKDF2$1234'
    && h2.ctx.currentSession.role === 'admin');
  check('unlock button hidden for admin', h2.buttonRef() && h2.buttonRef().style.display === 'none');

  /* رمز خاطئ لا يمنح صلاحية */
  const h3 = makeCtx({ stored: 'PBKDF2$1234', pinPrompt: ['0000'], verifyPin: async () => ({ ok: false, upgraded: null }) });
  vm.runInNewContext(runtime, h3.ctx);
  const bad = await h3.ctx.window.esUnlockOwner();
  check('wrong PIN denied', bad === false && h3.store.esOwnerUnlocked !== '1');

  /* المشاهد يرى زر الفتح */
  const h4 = makeCtx();
  vm.runInNewContext(runtime, h4.ctx);
  check('unlock button visible for viewer', h4.buttonRef() && h4.buttonRef().style.display === 'block');

  /* فشل postTransaction الصامت يصبح أثراً تدقيقياً */
  const h5 = makeCtx({ postResult: null });
  vm.runInNewContext(runtime, h5.ctx);
  h5.ctx.BusinessLogic.postTransaction({ sourceType: 'installment_payment', notes: 'اختبار' });
  check('silent post failure audited', h5.audits.some(a => a[0] === 'post_failed'));

  console.log('\n' + pass + '/' + (pass + fail) + ' phase-1 checks passed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
