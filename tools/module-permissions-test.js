// Bundle-only contract for the 11-module per-employee function permissions layer.
// app_fixed.html is never used: only the generated bundle is inspected/executed.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const marker = '/* module-permissions-v1: per-employee function use matrix */';
const start = html.indexOf('<script>\n' + marker);
if (start < 0) throw new Error('module permissions runtime marker missing');
const bodyIdx = html.indexOf('>', start) + 1;
const end = html.indexOf('</script>', bodyIdx);
const code = html.slice(bodyIdx, end);

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

function styleOf(id) {
  const m = html.match(new RegExp('<style id="' + id + '">([\\s\\S]*?)<\\/style>', 'i'));
  return m ? m[1] : '';
}
function storage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    data,
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; }
  };
}
function makeEl(id) {
  return {
    id,
    innerHTML: '',
    value: '',
    textContent: '',
    attrs: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); }
  };
}
function context(options) {
  const o = options || {};
  const role = o.role || 'admin';
  const els = {};
  ['modulePermEmployee', 'modulePermissions', 'modulePermissionsLive'].forEach(id => { els[id] = makeEl(id); });
  if (o.employeeId && els.modulePermEmployee) els.modulePermEmployee.value = String(o.employeeId);
  const ctx = {
    console,
    localStorage: storage(o.storage),
    document: {
      readyState: 'complete',
      getElementById(id) { return els[id] || null; },
      addEventListener() { }
    },
    currentSession: role === 'admin'
      ? { name: 'المدير', role: 'admin' }
      : { employeeId: o.employeeId == null ? 7 : o.employeeId, name: 'موظف اختبار', role: role },
    employees: o.employees || [{ id: 7, name: 'موظف اختبار', role: role === 'admin' ? 'employee' : role }],
    isAdminSession() { return role === 'admin'; },
    esRole() { return role; },
    toasts: [],
    audits: [],
    sellCalls: 0,
    exportCalls: 0,
    adminFnCalls: 0,
    renderCalls: 0,
    showToast(msg, type) { ctx.toasts.push({ msg, type }); },
    logAudit(a, e, r, d) { ctx.audits.push({ a, e, r, d }); },
    sellProduct() { ctx.sellCalls += 1; return 'sold'; },
    exportProductsCSV() { ctx.exportCalls += 1; return 'exported'; },
    renderProducts() { ctx.renderCalls += 1; },
    toggleEmployeePermission() { ctx.adminFnCalls += 1; }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  ctx.els = els;
  return ctx;
}

check('runtime script syntax valid', (() => { try { new Function(code); return true; } catch (e) { return false; } })());
check('module permissions CSS is RTL-safe and touch-sized', (() => {
  const css = styleOf('modulePermissionsCss');
  return !!css && css.includes('max-width:100%') && css.includes('overflow-wrap:anywhere')
    && css.includes('min-height:44px') && css.includes('#modulePermissions button');
})());
check('settings card is injected with named live region', html.includes('id="modulePermissionsCard"')
  && html.includes('id="modulePermEmployee"') && html.includes('id="modulePermissions"')
  && html.includes('id="modulePermissionsLive"') && html.includes('role="status"')
  && html.includes('aria-live="polite"'));
check('every module is navigable and the matrix renders with settings', html.includes('module-permissions-v1: every module is readable')
  && html.includes('window.renderModulePermissions()') && html.includes('module-permissions-v1: navigation is readable'));
check('legacy permission keys resolve through the new matrix', html.includes('window.__moduleLegacyMap = LEGACY')
  && html.includes("if (typeof window.esCanUse === 'function' && window.esCanUse(parts[0], parts[1])) return true;"));
check('function matrix is stored only in localStorage', html.includes("'employeeFunctionUse:' + emp")
  && !html.includes('module-permissions-v1: indexedDB') && !html.includes('DB_VERSION = 9'));
check('legacy role fallback cannot restore a revoked function when matrix is loaded',
  html.includes('// No legacy fallback: a revoked function must stay revoked.')
  && html.includes("if (!map[perm] || typeof window.esCanUse !== 'function') {")
  && html.includes('// Matrix loaded: a revoked use stays revoked, no role fallback.')
  && html.includes('// Matrix not loaded (isolated harness only): keep legacy role defaults.'));

const admin = context();
const stats = admin.window.__modulePerms || {};
check('runtime ready and all eleven modules registered', admin.window.__modulePermissionsReady === true
  && stats.modules === 11, JSON.stringify({ ready: admin.window.__modulePermissionsReady, modules: stats.modules }));
check('catalog covers the module functions', stats.functions >= 200
  && stats.ids.indexOf('products.sellProduct') !== -1
  && stats.ids.indexOf('settings.resetAll') !== -1
  && stats.ids.indexOf('admin.saveEmployee') !== -1, stats.functions);
check('catalog ids are unique', new Set(stats.ids).size === stats.ids.length);
check('payroll functions are grantable under manage_payroll', stats.ids.indexOf('admin.esPayrollPayOne') !== -1
  && stats.ids.indexOf('admin.esPayrollAdvance') !== -1
  && (admin.window.__moduleLegacyMap.manage_payroll || []).indexOf('admin.esPayrollPayAll') !== -1);
check('destructive and accounting functions stay manager-only', ['products.deleteProduct',
  'transactions.deleteTransaction', 'installments.rescheduleInstallment',
  'arabonSales.deleteArabonSale', 'merchantSales.deleteMerchant',
  'partners.deletePartner', 'accounts.purgeAccount', 'reports.payoutCommission',
  'reports.reconcileAllStock', 'settings.resetAll', 'admin.saveEmployee',
  'admin.esApprovePayrollStatement'].every(id => stats.adminOnly.indexOf(id) !== -1),
  stats.adminOnly.length);
check('read functions are always allowed', ['products.renderProducts', 'dashboard.switchPage',
  'reports.renderAuditLog', 'settings.setThemeMode'].every(id => stats.readOnly.indexOf(id) !== -1),
  stats.readOnly.length);
check('employee login form stays available when no session exists',
  stats.readOnly.indexOf('settings.openEmployeeLogin') !== -1
  && stats.adminOnly.indexOf('settings.openEmployeeLogin') === -1
  && !html.includes("['settings','openEmployeeLogin','تسجيل دخول موظف','','a']"));
check('startup gate has no owner-mode button after late boot/auto-lock',
  html.includes('adminBtn.parentNode.replaceChild(placeholder, adminBtn);')
  && !html.includes('adminBtn.onclick = esOwnerHandler;')
  && html.includes('gate.__esGateWatched = true;')
  && html.includes('wrapped.__esUnifiedLock = true;'));
check('globals found in the app are wrapped', stats.wrapped >= 3
  && admin.window.sellProduct !== undefined && admin.window.sellProduct.__modulePermGuard === true);
check('admin can execute every function', admin.window.esCanUse('products', 'sellProduct') === true
  && admin.sellProduct() === 'sold' && admin.sellCalls === 1);

const viewer = context({ role: 'viewer' });
check('viewer has read only and cannot execute', viewer.window.esCanUse('products', 'sellProduct') === false
  && viewer.sellProduct() === undefined && viewer.sellCalls === 0);

const granted = context({
  role: 'employee',
  employeeId: 7,
  storage: { 'employeeFunctionUse:7': JSON.stringify(['products.sellProduct']) }
});
check('per-employee storage grants only the listed functions', granted.window.esCanUse('products', 'sellProduct') === true
  && granted.window.esCanUse('products', 'exportProductsCSV') === false
  && granted.sellProduct() === 'sold' && granted.sellCalls === 1
  && granted.exportProductsCSV() === undefined && granted.exportCalls === 0);
check('denied execution is audited and announced', granted.audits.some(a => a.a === 'permission:denied'
  && a.e === 'products.exportProductsCSV') && granted.toasts.some(t => t.msg.indexOf('صلاحية استخدام') !== -1));
check('admin-only functions stay admin-only even with a grant', (() => {
  const c = context({
    role: 'employee',
    employeeId: 7,
    storage: { 'employeeFunctionUse:7': JSON.stringify(['admin.toggleEmployeePermission']) }
  });
  c.window.toggleEmployeePermission();
  return c.adminFnCalls === 0 && c.audits.some(a => a.a === 'permission:denied' && a.e === 'admin.toggleEmployeePermission');
})());

const legacy = context({ role: 'employee', employeeId: 7, storage: { employeePermissions: JSON.stringify(['sell']) } });
check('legacy employeePermissions migrate to per-employee function use',
  legacy.window.esCanUse('products', 'sellProduct') === true
  && legacy.localStorage.data['employeeFunctionUse:7'] !== undefined);
const collector = context({ role: 'collector', employeeId: 7 });
check('collector role keeps its collection defaults', collector.window.esCanUse('installments', 'executeQuickCollect') === true
  && collector.window.esCanUse('products', 'sellProduct') === true);
const freshViewer = context({ role: 'viewer', employeeId: 7 });
check('viewer role gets no executable functions by default', freshViewer.window.esCanUse('products', 'sellProduct') === false);

const ui = context({ role: 'admin', employeeId: 7, employees: [{ id: 7, name: 'أحمد', role: 'employee' }] });
ui.window.renderModulePermissions();
check('manager UI lists the selected employee', ui.els.modulePermEmployee.innerHTML.indexOf('value="7"') !== -1
  && ui.els.modulePermEmployee.innerHTML.indexOf('أحمد') !== -1);
check('manager UI lists modules and both permission levels', ui.els.modulePermissions.innerHTML.indexOf('data-module="products"') !== -1
  && ui.els.modulePermissions.innerHTML.indexOf('data-module="reports"') !== -1
  && ui.els.modulePermissions.innerHTML.indexOf('قراءة فقط') !== -1
  && ui.els.modulePermissions.innerHTML.indexOf('مدير فقط') !== -1
  && ui.els.modulePermissions.innerHTML.indexOf('data-func="products.sellProduct"') !== -1
  && ui.els.modulePermissions.innerHTML.indexOf('data-func="products.deleteProduct"') === -1
  && ui.els.modulePermissions.innerHTML.indexOf('checked disabled aria-label="قراءة:') !== -1);

ui.els.modulePermEmployee.value = '7';
const cb = { checked: true, getAttribute(k) { return k === 'data-func' ? 'products.sellProduct' : null; } };
ui.window.esToggleModuleFunc(cb);
check('grant writes storage, announces, and audits', JSON.parse(ui.localStorage.data['employeeFunctionUse:7']).indexOf('products.sellProduct') !== -1
  && ui.els.modulePermissionsLive.textContent.indexOf('تم منح استخدام') !== -1
  && ui.audits.some(a => a.a === 'permission:function_use' && a.e === '7'));
cb.checked = false;
ui.window.esToggleModuleFunc(cb);
check('revoke removes the function from storage', JSON.parse(ui.localStorage.data['employeeFunctionUse:7']).indexOf('products.sellProduct') === -1);

ui.window.esModuleBulk('products', 'grant');
const afterBulk = JSON.parse(ui.localStorage.data['employeeFunctionUse:7']);
check('bulk grant covers grantable functions only', afterBulk.indexOf('products.sellProduct') !== -1
  && afterBulk.indexOf('products.renderProducts') === -1
  && afterBulk.indexOf('products.deleteProduct') === -1
  && afterBulk.indexOf('products.saveProduct') !== -1);
ui.window.esModuleBulk('products', 'revoke');
check('bulk revoke clears the module executable functions',
  JSON.parse(ui.localStorage.data['employeeFunctionUse:7']).indexOf('products.sellProduct') === -1);

const employeeUi = context({ role: 'employee', employeeId: 7 });
employeeUi.window.renderModulePermissions();
check('employee sees the manager-only notice', employeeUi.els.modulePermissions.innerHTML.indexOf('متاحة للمدير فقط') !== -1);

console.log('\n' + passed + '/' + (passed + failed) + ' module permission checks passed');
process.exit(failed ? 1 : 0);
