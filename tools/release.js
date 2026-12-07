// سكربت إصدار واحد: توليد الحزمة + كل الفحوص + بناء APK + تثبيت مع حفظ البيانات + فحص جهازي.
// الاستخدام: node tools/release.js [--checks-only]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const checksOnly = process.argv.indexOf('--checks-only') !== -1;
const versionFile = path.join(root, 'android-apk', 'version.json');
const versionInfo = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
const version = versionInfo.version;
if (!version) throw new Error('version not found in android-apk/version.json');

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
// The published bundle is the working bundle (index-cached-source.html): it
// already contains every patch and every added module (payroll, permissions).
// prepare.js is legacy and would drop modules that live only in the cached
// source, so it is only a fallback when the working bundle is missing.
function syncWorkingBundle() {
  // Run the legacy generator first so its strict internal checks still guard
  // the pipeline, then overlay the working bundle (the shipped one).
  n('android-apk/tools/prepare.js');
  const cached = path.join(root, 'android-apk', 'tools', 'index-cached-source.html');
  const target = path.join(root, 'android-apk', 'www', 'index.html');
  if (!fs.existsSync(cached)) return;
  const html = fs.readFileSync(cached, 'utf8').replace(/\r\n/g, '\n')
    .replace(/let version = '[^']+';/g, "let version = '" + version + "';")
    .replace(/var BUILD = '[^']+';/g, "var BUILD = '" + version + "';")
    .replace(/(<span style="font-weight:700;">)v\d+\.\d+\.\d+(<\/span>)/g, '$1v' + version + '$2');
  fs.writeFileSync(target, html, 'utf8');
  console.log('bundle: synced tools/index-cached-source.html -> www/index.html (LF)');
  steps.push({ label: 'sync working bundle', ok: true });
}

console.log('\n===== 1/2 الحزمة والفحوص =====');
syncWorkingBundle();
n('tools/check-bundle.js');
n('tools/check-source-scripts.js');
n('tools/phase1-test.js');
n('tools/security-hardening-test.js');
n('tools/token-vault-test.js');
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
