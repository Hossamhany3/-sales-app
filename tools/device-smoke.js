// فحص جهازي بعد التثبيت: الإصدار، حفظ البيانات، توازن الميزان، وبطاقات التسوية.
// الاستخدام: node tools/device-smoke.js [versionName]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = 'com.salesapp.manager';
const buildJs = fs.readFileSync(path.join(root, 'android-apk', 'tools', 'build.js'), 'utf8');
const expectedVersion = process.argv[2] || (buildJs.match(/const version = '([^']+)'/) || [])[1];
const localAdb = path.join(root, 'tools', 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const adb = fs.existsSync(localAdb) ? localAdb : 'adb';

function run(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ encoding: 'utf8', cwd: root, windowsHide: true }, opts || {}));
}
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
}

const devices = run(adb, ['devices']);
const deviceLine = (devices.stdout || '').split(/\r?\n/).find(l => /\tdevice\s*$/.test(l));
check('device connected', !!deviceLine, (devices.stderr || '').trim());
if (!deviceLine) return finish();

const dump = run(adb, ['shell', 'dumpsys', 'package', pkg]);
const version = ((dump.stdout || '').match(/versionName=([^\s]+)/) || [])[1];
check('installed version', !!expectedVersion && version === expectedVersion, version + ' (expected ' + expectedVersion + ')');

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function currentPid() {
  const out = run(adb, ['shell', 'pidof', pkg]);
  return (out.stdout || '').trim().split(/\s+/)[0];
}
let pid = currentPid();
if (!pid) {
  run(adb, ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
  for (let i = 0; i < 20 && !pid; i++) { sleep(500); pid = currentPid(); }
}
check('app running', !!pid, pid);
if (pid) {
  sleep(1200);
  run(adb, ['forward', '--remove-all']);
  run(adb, ['forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + pid]);
  let state = null;
  let probeError = '';
  // Both one-time adjustments post asynchronously after data load; wait for
  // them to settle before judging the trial balance.
  const settledStatus = { applied: true, 'already-applied': true, 'not-applicable': true };
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const probe = run(process.execPath, [path.join(__dirname, 'cdp-eval.js'), path.join(__dirname, 'device-state-probe.js')], { timeout: 180000 });
    try {
      state = JSON.parse((probe.stdout || '').trim());
      if (typeof state === 'string') state = JSON.parse(state);
      probeError = '';
    } catch (e) {
      state = null;
      probeError = (probe.stderr || probe.stdout || '').trim().slice(0, 240);
    }
    const contractOk = state && state.correction && settledStatus[state.correction.status];
    const capitalOk = state && state.capitalCorrection && settledStatus[state.capitalCorrection.status];
    const arGapOk = state && state.arGapCorrection && settledStatus[state.arGapCorrection.status];
    const arGapCogsOk = state && state.arGapCogsCorrection && settledStatus[state.arGapCogsCorrection.status];
    if (contractOk && capitalOk && arGapOk && arGapCogsOk) break;
    sleep(500);
  }
  if (!state && probeError) check('CDP probe parsed', false, probeError);
  if (state) {
    const tb = state.tb || {};
    const legacy = state.legacyTb || {};
    check('contracts preserved', Number(state.count) > 0, state.count);
    check('trial balance balanced', tb.balanced === true && Math.abs(Number(tb.difference)) < 0.005
      && legacy.balanced === true && Math.abs(Number(legacy.difference)) < 0.005
      && state.glUiActive === true,
      'GL ' + tb.debit + '/' + tb.credit + ' diff=' + tb.difference
        + ' | legacy ' + legacy.debit + '/' + legacy.credit + ' diff=' + legacy.difference
        + ' | GL-UI=' + state.glUiActive);
    check('no unexplained difference', Number(tb.unexplained) === 0
      && Number(legacy.unexplained) === 0, tb.unexplained + '/' + legacy.unexplained);
    check('receivable gap correction applied', !!state.arGapCorrection
      && settledStatus[state.arGapCorrection.status]
      && Math.abs(Number(state.arGapCorrection.total || 0) - 26200) < 0.01,
      JSON.stringify(state.arGapCorrection));
    check('cost leg correction applied', !!state.arGapCogsCorrection
      && settledStatus[state.arGapCogsCorrection.status]
      && Math.abs(Number(state.arGapCogsCorrection.total || 0) - 20020) < 0.01,
      JSON.stringify(state.arGapCogsCorrection));
    const costLeg = state.costLeg || {};
    check('contract-6 cost leg persisted and balanced', costLeg.balanced === true
      && (costLeg.status === 'applied' || costLeg.status === 'already-applied')
      && Number.isFinite(Number(state.netProfit)),
      JSON.stringify({ costLeg: costLeg, netProfit: state.netProfit }));
    check('receivables tree matches contract drill-down', Number(state.arTree) === Number(state.arDrill),
      'tree=' + state.arTree + ' drill=' + state.arDrill);
    check('settlement cards css', state.cardCss === true, state.cardCss);
    check('discount admin-only in bundle', state.discountAdminOnly === true, state.discountAdminOnly);
    check('adjustment reason enforced', state.reasonRequired === true, state.reasonRequired);
    check('safe adjustment cap enforced', state.safeCap === true, state.safeCap);
    check('three roles available', state.roles === true, state.roles);
    check('audit filters available', state.auditFilters === true, state.auditFilters);
    check('bank reconciliation available', state.bankReconciliation === true, state.bankReconciliation);
    check('trial balance report available', state.trialBalanceReport === true, state.trialBalanceReport);
    check('backup/restore available', state.backups === true, state.backups);
    check('payroll statement approval available', state.payrollStatement === true, state.payrollStatement);
    check('light/dark theme toggle available', state.themeMode === true, state.themeMode);
    const neon = state.neonTheme || {};
    check('neon dashboard theme available',
      neon.ready === true && neon.named === true && neon.differs === true
        && neon.primary === '#00D765' && !!(neon.palette && neon.palette.green === '#00D765'),
      JSON.stringify(neon));
    const mp = state.modulePermissions || {};
    check('module permissions matrix available', mp.ready === true && mp.css === true && mp.card === true
      && mp.modules === 11 && mp.functions >= 200 && mp.wrapped >= 100
      && mp.missing === 0 && mp.preview === true, JSON.stringify(mp));
    check('all module navigation readable and gating callable', mp.navVisible === true
      && mp.allowModuleRead === true && mp.preview === true && typeof mp.adminCanUse === 'boolean',
      JSON.stringify(mp));
    const login = state.startupLogin || {};
    check('startup login screen is unified, PIN-gated and RTL',
      login.lockHidden === true && login.adminPinGated === true && login.rtl === true
      && login.appHiddenWhenLocked === true && login.loginFormUnwrapped === true
      && login.loginFormAvailable === true
      && (!login.gateShown || login.adminShown === true), JSON.stringify(login));
    check('dashboard text right / numbers left', state.dashboardDirection === true, state.dashboardDirection);
    const wn = state.wholeNumberDisplay || {};
    check('whole-number money display', wn.ready === true && wn.formatted === '490,401'
      && wn.noDecimals === true && wn.grouped === true, JSON.stringify(wn));
    const tt = state.treasuryTransactions || {};
    check('treasury and transactions grouped amounts',
      tt.ready === true && tt.allGrouped === true
      && Array.isArray(tt.dayTotals) && tt.dayTotals.length > 0
      && Array.isArray(tt.amounts) && tt.amounts.length > 0
      && Array.isArray(tt.accountTotals) && tt.accountTotals.length > 0
      && Array.isArray(tt.accountBalances) && tt.accountBalances.length > 0,
      JSON.stringify(tt));
    const codes = Array.isArray(state.reportCodes) ? state.reportCodes : [];
    const sortedCodes = codes.slice().sort((a, b) => a.localeCompare(b));
    check('report account codes organised', codes.length > 0
      && codes.every(c => c.indexOf('ACC-') !== 0 && c.indexOf('ERROR:') !== 0)
      && JSON.stringify(codes) === JSON.stringify(sortedCodes), JSON.stringify(codes));
    const coaCodes = Array.isArray(state.coaCodes) ? state.coaCodes : [];
    check('chart of accounts codes organised', coaCodes.length > 0
      && coaCodes.every(c => c.indexOf('ACC-') !== 0 && c.indexOf('ERROR:') !== 0),
      JSON.stringify(coaCodes));
    const a11y = state.a11y || {};
    check('RTL document unified', a11y.css === true && a11y.dir === 'rtl' && a11y.lang === 'ar',
      JSON.stringify({ css: a11y.css, dir: a11y.dir, lang: a11y.lang }));
    check('screen-reader labels complete', a11y.ready === true && Number(a11y.unnamed) === 0,
      JSON.stringify({ ready: a11y.ready, unnamed: a11y.unnamed, visible: a11y.visible, error: a11y.error }));
    check('touch targets at least 44px', Number(a11y.minTap) >= 44,
      a11y.minTap + 'px over ' + a11y.visible + ' controls');
    check('toast/save/sync messages announced', a11y.toastLive === true,
      JSON.stringify({ toastLive: a11y.toastLive, ready: a11y.ready }));
    const vp = state.viewport || {};
    check('no horizontal overflow', Number(vp.scrollWidth) <= Number(vp.clientWidth) + 2,
      vp.scrollWidth + '/' + vp.clientWidth);
  }
}

finish();

function finish() {
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')));
  const bad = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - bad) + '/' + results.length + ' device checks passed');
  process.exitCode = bad ? 1 : 0;
}
