// Bundle-only contract for addition 37 (approved commission statement) and
// 38 (persisted manual light/dark mode). No app_fixed.html source is used.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}
function styleOf(id) {
  const m = html.match(new RegExp('<style id="' + id + '">([\\s\\S]*?)<\\/style>', 'i'));
  return m ? m[1] : '';
}
function scriptAfter(marker) {
  const start = html.indexOf('<script>\n' + marker);
  if (start < 0) return '';
  const body = html.indexOf('>', start) + 1;
  const end = html.indexOf('</script>', body);
  return end < 0 ? '' : html.slice(body, end);
}
function run(script, context) {
  const ctx = context;
  vm.createContext(ctx);
  ctx.window = ctx;
  vm.runInContext(script, ctx);
  return ctx;
}

const themeCss = styleOf('themeLightCss');
const themeScript = scriptAfter('/* theme-mode-toggle-v1: persisted manual light/dark mode */');
const themeEarly = scriptAfter('/* theme-mode-early-v1: apply the saved mode before the first paint */');
const neonCss = styleOf('neonLoanThemeCss');
const neonScript = scriptAfter('/* neon-loan-theme-v1: palette and settings control */');
const payrollCss = styleOf('payrollStatementCss');
const payrollScript = scriptAfter('/* payroll-statement-approval-v1: admin-only approval, append-only audit */');

check('light theme CSS present', !!themeCss && themeCss.indexOf('html[data-theme=""]') !== -1);
check('light palette is high contrast', themeCss.includes('--background: #F8FAFC;')
  && themeCss.includes('--text-main: #0F172A;') && themeCss.includes('--card-bg: rgba(255,255,255,0.94);'));
check('selected accent colours survive light mode', ['emerald', 'ocean', 'warm', 'crypto']
  .every(c => themeCss.includes('html[data-theme=""][data-color="' + c + '"]')));
check('dark palette untouched in source convention', html.includes("setAttribute('data-theme', theme)")
  && html.includes("const theme = currentMode === 'dark' ? 'dark' : '';"));
check('theme scripts syntax valid', (() => {
  try { new Function(themeEarly); new Function(themeScript); return true; } catch (e) { return false; }
})());
check('IDB version stays 8', html.includes('const DB_VERSION = 8;') && !html.includes('const DB_VERSION = 9;'));

function themeDocument() {
  return { documentElement: { attributes: {}, setAttribute(k, v) { this.attributes[k] = String(v); }, getAttribute(k) { return this.attributes[k] == null ? null : this.attributes[k]; } } };
}
function themeStorage(mode, color) {
  const data = { themeMode: mode };
  if (color) data.themeColor = color;
  return { getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; }, setItem(k, v) { data[k] = String(v); }, data };
}
function themeContext(mode, color) {
  const ctx = { localStorage: themeStorage(mode, color), document: themeDocument(), console, addEventListener() { } };
  ctx.window = ctx;
  return ctx;
}
const darkCtx = run(themeEarly, themeContext('dark'));
check('saved dark mode applied before paint', darkCtx.document.documentElement.getAttribute('data-theme') === 'dark');
const lightCtx = run(themeEarly, themeContext('light'));
check('saved light mode applied before paint', lightCtx.document.documentElement.getAttribute('data-theme') === '');

const runtimeCtx = themeContext('dark');
runtimeCtx.window.setThemeMode = function (mode) {
  runtimeCtx.localStorage.setItem('themeMode', mode);
  runtimeCtx.document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : '');
};
run(themeScript, runtimeCtx);
runtimeCtx.window.setThemeMode('light');
check('toggle persists light and uses empty data-theme', runtimeCtx.localStorage.data.themeMode === 'light'
  && runtimeCtx.document.documentElement.getAttribute('data-theme') === '');
runtimeCtx.window.setThemeMode('unknown');
check('toggle normalises unknown values to dark', runtimeCtx.localStorage.data.themeMode === 'dark'
  && runtimeCtx.document.documentElement.getAttribute('data-theme') === 'dark');
check('theme runtime ready', runtimeCtx.window.__themeModeReady === true);

check('neon theme CSS present', !!neonCss
  && neonCss.includes('[data-color="neonLoan"]')
  && neonCss.includes('html[data-theme=""][data-color="neonLoan"]'));
check('neon palette uses sampled colours', neonCss.includes('--background: #000819;')
  && neonCss.includes('--primary: #00D765;')
  && neonCss.includes('--danger: #FF433F;')
  && neonCss.includes('--neon-purple: #9B44F7;')
  && neonCss.includes('--warning: #F7B512;'));
check('neon light variant stays high contrast', neonCss.includes('--background: #F8FAFC;')
  && neonCss.includes('--text-main: #0F172A;')
  && neonCss.includes('--primary: #047A3C;'));
check('neon theme is named in settings', html.includes('data-color="neonLoan"')
  && html.includes('Neon Arabic Loan Management Dashboard')
  && html.includes('onclick="setColorTheme(\'neonLoan\')"')
  && html.includes("neonLoan: { light: '#F8FAFC', dark: '#000819' }"));
check('neon theme scripts syntax valid', (() => {
  try { new Function(neonScript); return true; } catch (e) { return false; }
})());
const neonCtx = run(neonScript, {});
check('neon theme runtime ready', neonCtx.window.__neonThemeReady === true
  && neonCtx.window.__neonThemePalette.green === '#00D765');
const neonEarlyCtx = run(themeEarly, themeContext('dark', 'neonLoan'));
check('saved neon colour applied before paint', neonEarlyCtx.document.documentElement.getAttribute('data-color') === 'neonLoan');

check('payroll CSS present and RTL-safe', !!payrollCss && payrollCss.includes('#payrollStatementCard')
  && payrollCss.includes('flex-wrap:wrap') && payrollCss.includes('max-width:100%'));
check('payroll script syntax valid', (() => { try { new Function(payrollScript); return true; } catch (e) { return false; } })());
check('approval is admin-only and audited', payrollScript.includes('requireAdmin()')
  && payrollScript.includes("ACTION = 'commission_statement_approve'")
  && payrollScript.includes("logAudit(ACTION, 'كشف العمولات'"));
check('approval awaits durable save', payrollScript.includes('await saveData();')
  && payrollScript.includes('__phase2DbFailMark') && payrollScript.includes('لم يُعتمد الكشف'));
check('approval writes no financial or stock rows', !/transactions\.push|journalEntries\.push|stockMovements\.push|BusinessLogic\.post/.test(payrollScript));

function payrollContext() {
  const elements = {};
  const dateFrom = { value: '2026-11-01', addEventListener() {} };
  const dateTo = { value: '2026-11-30', addEventListener() {} };
  const note = { id: 'payrollStatementNote', value: '', addEventListener() {} };
  const card = { id: 'payrollStatementCard', className: '', innerHTML: '', parentNode: null, addEventListener() {} };
  const content = { id: 'commissionsContent', parentNode: null };
  const tab = { firstChild: null, children: [content], insertBefore(el, anchor) {
    el.parentNode = tab;
    const at = anchor ? tab.children.indexOf(anchor) : -1;
    if (at >= 0) tab.children.splice(at, 0, el); else tab.children.unshift(el);
    elements[el.id] = el;
  } };
  content.parentNode = tab;
  elements.reportDateFrom = dateFrom;
  elements.reportDateTo = dateTo;
  elements.payrollStatementNote = note;
  elements.tabCommissions = tab;
  elements.commissionsContent = content;
  const documentStub = {
    readyState: 'complete',
    documentElement: { attributes: {}, setAttribute(k, v) { this.attributes[k] = String(v); } },
    getElementById(id) { return elements[id] || null; },
    createElement(tag) { return { tagName: tag.toUpperCase(), id: '', className: '', innerHTML: '', parentNode: null, addEventListener() {} }; },
    querySelector() { return { addEventListener() {} }; },
    addEventListener() {}
  };
  const ctx = {
    document: documentStub,
    console,
    setTimeout(fn) { fn(); return 1; },
    auditLog: [],
    employees: [],
    currentSession: { name: 'مدير' },
    admin: true,
    failSave: false,
    saveCalls: 0,
    toasts: [],
    printed: '',
    commissionRows: [
      { emp: { id: 1, name: 'أحمد', commissionType: 'percent', commissionValue: 10 }, count: 2, totalProfit: 1000, due: 100, paid: 40, remaining: 60 },
      { emp: { id: 2, name: 'سارة', commissionType: 'fixed', commissionValue: 25 }, count: 1, totalProfit: 500, due: 25, paid: 0, remaining: 25 }
    ]
  };
  ctx.getDateRange = () => ({ from: null, to: null });
  ctx.getCommissionRows = () => ctx.commissionRows.map(r => ({ ...r }));
  ctx.requireAdmin = () => ctx.admin;
  ctx.esRole = () => 'admin';
  ctx.showToast = (message, type) => { ctx.toasts.push({ message, type }); };
  ctx.logAudit = (action, entity, ref, detail) => {
    ctx.auditLog.push({ id: 'AUD-' + (ctx.auditLog.length + 1), ts: new Date().toISOString(), actor: 'مدير', action, entity, ref, detail });
  };
  ctx.saveData = async function () {
    ctx.saveCalls += 1;
    if (ctx.failSave) throw new Error('idb_save_failed');
    return true;
  };
  ctx.window = ctx;
  ctx.open = () => null;
  ctx.__phase2DbFailMark = () => 0;
  ctx.window.open = (url, name, features) => ({
    document: { write(htmlText) { ctx.printed = htmlText; }, close() { } },
    url, name, features
  });
  return run(payrollScript, ctx);
}

async function main() {
  const ctx = payrollContext();
  check('payroll runtime ready and card injected', ctx.window.__payrollStatementReady === true
    && !!ctx.document.getElementById('payrollStatementCard'));
  const data = ctx.window.__payrollStatement.data();
  check('statement derives totals from existing commission rows', data.rows.length === 2
    && data.totals.due === 125 && data.totals.paid === 40 && data.totals.remaining === 85,
    JSON.stringify(data.totals));
  check('fingerprint stable across reads', ctx.window.__payrollStatement.data().fingerprint === data.fingerprint);
  check('initial state is draft', ctx.window.__payrollStatement.state().status === 'draft');

  check('print blocked before approval', ctx.window.esPrintApprovedPayrollStatement() === false
    && ctx.printed === '');
  ctx.admin = false;
  check('approval blocked for non-admin', await ctx.window.esApprovePayrollStatement() === false
    && ctx.auditLog.length === 0);
  ctx.admin = true;

  ctx.document.getElementById('payrollStatementNote').value = 'راجعت الأرقام مع المحاسب';
  const approved = await ctx.window.esApprovePayrollStatement();
  const approvals = ctx.window.__payrollStatement.approvals();
  check('admin approval succeeds after save resolves', approved === true
    && approvals.length === 1 && ctx.saveCalls === 1);
  check('approval is written to the audit log', ctx.auditLog.length === 1
    && ctx.auditLog[0].action === 'commission_statement_approve'
    && ctx.auditLog[0].detail.includes('"fingerprint":"' + data.fingerprint + '"'));
  check('success toast follows persisted save', ctx.toasts.some(t => t.type === 'success'
    && t.message.includes('تم اعتماد')));
  check('duplicate approval refused', await ctx.window.esApprovePayrollStatement() === false
    && ctx.auditLog.length === 1);
  check('approved state detected', ctx.window.__payrollStatement.state().status === 'approved');

  ctx.window.esPrintApprovedPayrollStatement();
  check('approved statement prints with stamp and approval id', ctx.printed.includes('✅ معتمد')
    && ctx.printed.includes(approvals[0].approvalId)
    && ctx.printed.includes('راجعت الأرقام مع المحاسب'));

  ctx.document.getElementById('reportDateFrom').value = '2026-12-01';
  ctx.document.getElementById('reportDateTo').value = '2026-12-31';
  ctx.failSave = true;
  const failedApproval = await ctx.window.esApprovePayrollStatement();
  check('save failure blocks approval and rolls back audit row', failedApproval === false
    && ctx.auditLog.length === 1
    && ctx.toasts.some(t => t.type === 'error' && t.message.includes('لم يُعتمد الكشف')));

  ctx.failSave = false;
  const secondApproval = await ctx.window.esApprovePayrollStatement();
  check('new period can be approved append-only', secondApproval === true
    && ctx.auditLog.length === 2 && ctx.window.__payrollStatement.approvals().length === 2);

  ctx.commissionRows[0].due += 10;
  check('post-approval data change is reported as stale', ctx.window.__payrollStatement.state().status === 'stale');
  check('previous approval remains intact when stale', ctx.window.__payrollStatement.approvals().length === 2);
}

main().then(() => {
  console.log('\n' + passed + '/' + (passed + failed) + ' payroll/theme checks passed');
  if (failed) process.exitCode = 1;
}).catch(e => {
  console.error(e);
  process.exitCode = 1;
});
