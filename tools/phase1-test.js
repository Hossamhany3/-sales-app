/*
 * Phase 1 harness — لا شبكة ولا جهاز. يختبر سكربت المرحلة الأولى المحقون
 * داخل android-apk/www/index.html: جلسة المدير، شاشة الدخول الموحّدة،
 * طابور الفترة المقفلة، وأثر فشل إنشاء القيد، مع فحوص سكونية لترتيب الحفظ
 * ومنع IMEI المكرر وإخفاء شاشة القفل القديمة.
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
const queueDefIdx = html.indexOf('window.esQueueLockedOps = function');
const queueIdx = html.indexOf('esQueueLockedOps(', pullIdx);
const cursorIdx = html.indexOf('cfg.cursor = page.cursor || cfg.cursor', pullIdx);
check('locked ops queued before cursor advance', pullIdx >= 0 && queueDefIdx >= 0 && queueIdx > pullIdx && queueIdx < cursorIdx,
  'queue=' + queueIdx + ' cursor=' + cursorIdx);
check('no-session is not admin', /return\s+!!\(currentSession\s*&&\s*currentSession\.role\s*===\s*'admin'\)/.test(html)
  && html.indexOf('return !currentSession || currentSession.role') === -1);
check('logout returns viewer', html.indexOf('أنت الآن في وضع المشاهد') !== -1
  || html.indexOf('تسجيل خروج — وضع المشاهد') !== -1);

const lockFn = html.indexOf('function checkAppLock()');
check('legacy lock screen never shown again', lockFn >= 0
  && html.indexOf("lockScreen.classList.remove('hidden')", lockFn) === -1
  && html.indexOf("lockScreen.style.display = 'none'", lockFn) > lockFn
  && html.indexOf("window.__lockNow()", lockFn) > lockFn);
check('login UI unified on modern gate with no owner button', html.indexOf('function esUnifyLogin()') !== -1
  && html.indexOf('adminBtn.parentNode.replaceChild(placeholder, adminBtn);') !== -1
  && html.indexOf("document.getElementById('empStartupAdmin')") !== -1
  && html.indexOf('esUnifiedLoginCss') !== -1);
check('logout reopens modern gate without recursion', html.indexOf('__esLoggingOut') !== -1
  && html.indexOf('window.__lockNow(); } finally') !== -1);

check('IMEI guard precedes product save', html.indexOf('IMEI مكرر للصنف') > 0
  && html.indexOf('var imeiValue = String(p.imei') < html.indexOf('products.push(p)'));
check('master data protected from older sync', html.indexOf('var MASTER_PROTECTED = {') !== -1
  && html.indexOf('MASTER_PROTECTED[op.store]') !== -1
  && html.indexOf("products: 1, merchants: 1, installments: 1, accounts: 1, employees: 1") !== -1);
check('arabon conversion audited', html.indexOf("logAudit('arabon_to_installment'") !== -1);

/* ---------------- سياق اختبار للسكربت المحقون ---------------- */
function node(id, tag) {
  return {
    id,
    tagName: (tag || 'DIV').toUpperCase(),
    style: { display: '' },
    classList: { add() {}, remove() {}, contains() { return true; } },
    setAttribute() {},
    appendChild() {},
    onclick: null,
    textContent: ''
  };
}

function makeCtx(opts) {
  opts = opts || {};
  const store = Object.assign({}, opts.store);
  if (opts.stored && !Object.prototype.hasOwnProperty.call(store, 'appPassword')) store.appPassword = opts.stored;
  const toasts = [];
  const audits = [];
  const answers = (opts.pinPrompt || []).slice();
  const nodes = {};
  ['esOwnerUnlockBtn', 'empStartupAdmin', 'empStartupHint', 'lockScreen', 'appContainer', 'empStartupGate', 'empStartupErr']
    .forEach(id => { nodes[id] = node(id, id === 'empStartupAdmin' ? 'button' : 'div'); });
  nodes.empStartupAdmin.parentNode = {
    replaceChild(placeholder) { nodes.empStartupAdmin = placeholder; }
  };
  nodes.empStartupGate.style.display = 'flex';
  const documentStub = {
    readyState: 'complete',
    head: { appendChild() {} },
    getElementById(id) { return nodes[id] || null; },
    createElement(tag) { return node('created-' + tag, tag); },
    addEventListener() {},
    body: { appendChild() {} },
    documentElement: { appendChild() {} }
  };
  const ctx = {
    console, setTimeout, clearTimeout,
    setInterval() { return 0; }, clearInterval() {},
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
  return { ctx, store, toasts, audits, nodes };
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
  check('floating owner button hidden', h2.nodes.esOwnerUnlockBtn.style.display === 'none');

  h2.ctx.window.esUnifyLogin();
  check('modern gate has no owner-mode button', h2.nodes.empStartupAdmin.tagName === 'SPAN'
    && String(h2.nodes.empStartupAdmin.textContent).indexOf('وضع المدير') === -1
    && typeof h2.nodes.empStartupAdmin.onclick !== 'function'
    && String(h2.nodes.empStartupHint.textContent).indexOf('وضع المدير') === -1);
  check('legacy lock node hidden in DOM', h2.nodes.lockScreen.classList.contains('hidden'));

  /* رمز خاطئ لا يمنح صلاحية */
  const h3 = makeCtx({
    stored: 'PBKDF2$1234',
    pinPrompt: ['0000'],
    verifyPin: async () => ({ ok: false, upgraded: null })
  });
  vm.runInNewContext(runtime, h3.ctx);
  const bad = await h3.ctx.window.esUnlockOwner();
  check('wrong owner PIN denied', bad === false && h3.store.esOwnerUnlocked !== '1');

  /* قفل محاولات المالك: 5 محاولات فاشلة ثم رفض حتى مع رمز صحيح */
  const h3b = makeCtx({
    stored: 'PBKDF2$1234',
    pinPrompt: ['0000', '0000', '0000', '0000', '0000', '1234'],
    verifyPin: async (pin) => ({ ok: String(pin) === '1234', upgraded: null })
  });
  vm.runInNewContext(runtime, h3b.ctx);
  let lastBad = true;
  for (let i = 0; i < 5; i++) lastBad = await h3b.ctx.window.esUnlockOwner();
  const lockedUntil = parseInt(h3b.store.esOwnerLockUntil || '0', 10) || 0;
  const blocked = await h3b.ctx.window.esUnlockOwner();
  check('owner lockout after five failures', lastBad === false
    && lockedUntil > Date.now()
    && blocked === false
    && h3b.store.esOwnerUnlocked !== '1',
    'until=' + lockedUntil);
  h3b.store.esOwnerLockUntil = '0';
  const afterLock = await h3b.ctx.window.esUnlockOwner();
  check('owner lockout expires', afterLock === true && h3b.store.esOwnerUnlocked === '1');

  /* فتح المالك ما زال متاحاً برمجياً للاختبار، دون زر في الواجهة */
  const h4 = makeCtx({
    stored: 'PBKDF2$1234',
    pinPrompt: ['1234'],
    verifyPin: async () => ({ ok: true, upgraded: null })
  });
  vm.runInNewContext(runtime, h4.ctx);
  const ownerOk = await h4.ctx.window.esUnlockOwner();
  check('owner unlock still works programmatically', ownerOk === true
    && h4.store.esOwnerUnlocked === '1'
    && h4.ctx.currentSession.role === 'admin');

  /* فشل postTransaction الصامت يصبح أثراً تدقيقياً */
  const h5 = makeCtx({ postResult: null });
  vm.runInNewContext(runtime, h5.ctx);
  h5.ctx.BusinessLogic.postTransaction({ sourceType: 'installment_payment', notes: 'اختبار' });
  check('silent post failure audited', h5.audits.some(a => a[0] === 'post_failed'));

  console.log('\n' + pass + '/' + (pass + fail) + ' phase-1 checks passed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
