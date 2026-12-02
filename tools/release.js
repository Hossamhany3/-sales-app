// سكربت إصدار واحد: توليد الحزمة + كل الفحوص + بناء APK + تثبيت مع حفظ البيانات + فحص جهازي.
// الاستخدام: node tools/release.js [--checks-only]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const checksOnly = process.argv.indexOf('--checks-only') !== -1;
const buildJsPath = path.join(root, 'android-apk', 'tools', 'build.js');
const version = (fs.readFileSync(buildJsPath, 'utf8').match(/const version = '([^']+)'/) || [])[1];
if (!version) throw new Error('version not found in android-apk/tools/build.js');

const env = Object.assign({}, process.env);
if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
  env.ANDROID_HOME = path.join(root, 'tools', 'android-sdk');
}
const localAdb = path.join(root, 'tools', 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const adb = fs.existsSync(localAdb) ? localAdb : 'adb';
const steps = [];

function run(label, cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ cwd: root, stdio: 'inherit', env, windowsHide: true }, opts || {}));
  steps.push({ label, ok: r.status === 0 });
  if (r.status !== 0) {
    console.error('\nFAILED: ' + label);
    process.exit(1);
  }
}
function n(script) { return run(script, process.execPath, [script]); }

console.log('\n===== 1/2 الحزمة والفحوص =====');
n('android-apk/tools/prepare.js');
n('tools/check-bundle.js');
n('tools/check-source-scripts.js');
n('tools/phase1-test.js');
n('tools/security-hardening-test.js');
n('tools/sync-prune-test.js');
n('tools/phase2-save-test.js');
n('tools/phase2-savegate-test.js');
n('tools/phase2-outbox-test.js');
n('tools/phase2-backup-test.js');
n('tools/accounting-gl-test.js');
n('tools/r13-test.js');
n('tools/accounting-recon-test.js');
n('tools/accounting-recon-real.js');
n('tools/contract-sales-correction-test.js');
n('tools/capital-correction-test.js');
n('tools/ar-gap-correction-test.js');
n('tools/crash-safe-idempotency-test.js');
n('tools/es-trial-test.js');
n('tools/es-tb-test.js');
n('tools/ui-responsive-test.js');
n('tools/accessibility-test.js');
n('tools/payroll-theme-test.js');
n('tools/payroll-module-test.js');
n('tools/module-permissions-test.js');
n('tools/dashboard-direction-test.js');
n('tools/whole-number-display-test.js');
n('tools/report-account-display-test.js');
n('tools/coa-account-code-test.js');
n('tools/check-real-quote.js');
n('tests/accounting.test.js');

if (!checksOnly) {
  console.log('\n===== 2/2 البناء والتثبيت والفحص الجهازي =====');
  run('android-apk/tools/build.js', process.execPath, [buildJsPath]);
  const apk = path.join(root, 'android-apk', 'dist', 'SalesManager-' + version + '.apk');
  fs.copyFileSync(apk, path.join(root, 'SalesManager-v' + version + '.apk'));
  run('adb install -r', adb, ['install', '-r', apk]);
  run('tools/device-smoke.js', process.execPath,
    [path.join(__dirname, 'device-smoke.js'), version]);
}

console.log('\n===== ملخص =====');
steps.forEach(s => console.log((s.ok ? 'OK   ' : 'FAIL ') + s.label));
console.log(steps.length + ' steps OK' + (checksOnly ? ' (checks only)' : ' — version ' + version));
