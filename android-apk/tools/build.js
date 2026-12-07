/*
 * Builds a signed release APK using the Android SDK build tools directly
 * (aapt2 + javac + d8 + zipalign + apksigner). No Gradle / Android Studio needed.
 *
 * Usage:  node tools/build.js
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const apkDir = path.resolve(__dirname, '..');
const build = path.join(apkDir, 'build');
const dist = path.join(apkDir, 'dist');
const pkg = 'com.salesapp.manager';
const versionInfo = JSON.parse(fs.readFileSync(path.join(apkDir, 'version.json'), 'utf8'));
const version = String(versionInfo.version || '').trim();
const versionCode = Number(versionInfo.versionCode) || 0;
if (!/^\d+\.\d+\.\d+$/.test(version) || !versionCode) {
  throw new Error('invalid android-apk/version.json (version, versionCode)');
}

/* كل ظهورات الإصدار في الحزمة تُشتق من version.json وقت البناء. */
function stampVersion(html) {
  return String(html)
    .replace(/let version = '[^']+';/g, "let version = '" + version + "';")
    .replace(/var BUILD = '[^']+';/g, "var BUILD = '" + version + "';")
    .replace(/(<span style="font-weight:700;">)v\d+\.\d+\.\d+(<\/span>)/g, '$1v' + version + '$2');
}

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  || path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk');

function findBuildTools() {
  const dir = path.join(sdk, 'build-tools');
  const versions = fs.existsSync(dir) ? fs.readdirSync(dir).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })) : [];
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i];
    if (fs.existsSync(path.join(dir, v, 'aapt2.exe')) || fs.existsSync(path.join(dir, v, 'aapt2'))) {
      return path.join(dir, v);
    }
  }
  throw new Error('Android build-tools not found in ' + dir);
}

const bt = findBuildTools();
const isWin = process.platform === 'win32';
const exe = (name) => path.join(bt, isWin ? name + '.exe' : name);
const bat = (name) => path.join(bt, isWin ? name + '.bat' : name);
const androidJar = path.join(sdk, 'platforms', 'android-35', 'android.jar');
const AAPT2 = exe('aapt2');
const ZIPALIGN = exe('zipalign');
const APKSIGNER_JAR = path.join(bt, 'lib', 'apksigner.jar');
const D8_JAR = path.join(bt, 'lib', 'd8.jar');

function runApkSigner(args) {
  run('java', ['-jar', APKSIGNER_JAR].concat(args));
}

function runD8(args) {
  run('java', ['-cp', D8_JAR, 'com.android.tools.r8.D8'].concat(args));
}

function log(msg) { console.log('\n=== ' + msg + ' ==='); }

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd: cwd || apkDir, stdio: 'inherit', shell: false, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error('Command failed (' + r.status + '): ' + path.basename(cmd) + ' ' + args.join(' '));
  }
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function walk(dir, ext, out) {
  out = out || [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, ext, out);
    else if (p.toLowerCase().endsWith(ext)) out.push(p);
  }
  return out;
}

if (!fs.existsSync(androidJar)) {
  throw new Error('android.jar not found: ' + androidJar);
}

/* ---------------------------------------------------------------- */
log('1/8  Prepare web bundle');
// The working bundle is tools/index-cached-source.html: it already contains every
// patch and every added module. prepare.js is a legacy generator that rebuilds
// from app_fixed.html and would drop modules that exist only in the cached source
// (payroll, module permissions, ...), so it is only a fallback.
const cachedBundle = path.join(__dirname, 'index-cached-source.html');
if (fs.existsSync(cachedBundle)) {
  // The published bundle must be LF: several checks and regexes match '\n' only.
  var bundleHtml = stampVersion(fs.readFileSync(cachedBundle, 'utf8').replace(/\r\n/g, '\n'));
  fs.writeFileSync(path.join(apkDir, 'www', 'index.html'), bundleHtml, 'utf8');
  console.log('bundle: copied tools/index-cached-source.html -> www/index.html (LF)');
} else {
  run(process.execPath, [path.join(__dirname, 'prepare.js')]);
}

// اسم كاش الـSW مرتبط بالإصدار، فأي إصدار جديد يحذف كاش الأصول القديم.
const swPath = path.join(apkDir, 'www', 'service-worker.js');
if (fs.existsSync(swPath)) {
  const sw = fs.readFileSync(swPath, 'utf8')
    .replace(/var SW_VERSION = '[^']+';/, "var SW_VERSION = '" + version + "';");
  fs.writeFileSync(swPath, sw, 'utf8');
}

log('2/8  Clean build folder');
rmrf(build);
fs.mkdirSync(path.join(build, 'assets'), { recursive: true });
fs.mkdirSync(path.join(build, 'gen'), { recursive: true });
fs.mkdirSync(path.join(build, 'classes'), { recursive: true });
fs.mkdirSync(path.join(build, 'dex'), { recursive: true });
fs.mkdirSync(dist, { recursive: true });

/* Manifest يُختم من version.json أيضًا، ويُحفظ في المستودع ليبقى مرئيًا. */
const manifestPath = path.join(apkDir, 'AndroidManifest.xml');
const manifest = fs.readFileSync(manifestPath, 'utf8')
  .replace(/android:versionCode="\d+"/, 'android:versionCode="' + versionCode + '"')
  .replace(/android:versionName="[^"]+"/, 'android:versionName="' + version + '"');
fs.writeFileSync(manifestPath, manifest, 'utf8');
fs.writeFileSync(path.join(build, 'AndroidManifest.xml'), manifest, 'utf8');
copyDir(path.join(apkDir, 'www'), path.join(build, 'assets', 'assets', 'www'));

log('3/8  Compile resources (aapt2)');
run(AAPT2, ['compile', '--dir', path.join(apkDir, 'res'), '-o', path.join(build, 'res.zip')]);

log('4/8  Link resources (aapt2)');
run(AAPT2, [
  'link',
  '-o', path.join(build, 'base.apk'),
  '-I', androidJar,
  '--manifest', path.join(build, 'AndroidManifest.xml'),
  '-R', path.join(build, 'res.zip'),
  '--java', path.join(build, 'gen'),
  '--auto-add-overlay'
]);

log('5/8  Compile Java sources (javac)');
const sources = walk(path.join(apkDir, 'src'), '.java')
  .concat(walk(path.join(build, 'gen'), '.java'));
if (!sources.length) throw new Error('No Java sources found');
const sourcesFile = path.join(build, 'sources.txt');
fs.writeFileSync(sourcesFile, sources.map(s => '"' + s.replace(/\\/g, '\\\\') + '"').join('\r\n'), 'utf8');
run('javac', [
  '-encoding', 'UTF-8',
  '-source', '8',
  '-target', '8',
  '-nowarn',
  '-Xlint:-options',
  '-bootclasspath', androidJar,
  '-classpath', androidJar,
  '-d', path.join(build, 'classes'),
  '@' + sourcesFile
]);

log('6/8  Dex (d8)');
run('jar', ['--create', '--file', path.join(build, 'classes.jar'), '-C', path.join(build, 'classes'), '.']);
runD8([
  '--release',
  '--min-api', '24',
  '--lib', androidJar,
  '--output', path.join(build, 'dex'),
  path.join(build, 'classes.jar')
]);

// نضيف الأصول و classes.dex عبر jar حتى تكون فواصل المسارات "/" (شرط Android)
run('jar', [
  '--update', '--file', path.join(build, 'base.apk'),
  '-C', path.join(build, 'assets'), 'assets',
  '-C', path.join(build, 'dex'), 'classes.dex'
]);

log('7/8  Align + sign');
run(ZIPALIGN, ['-p', '-f', '4', path.join(build, 'base.apk'), path.join(build, 'aligned.apk')]);

const keystoreDir = path.join(apkDir, 'keystore');
fs.mkdirSync(keystoreDir, { recursive: true });
const keystore = path.join(keystoreDir, 'salesapp.jks');
// كلمة مرور التوقيع لا تُكتب في المستودع: تُقرأ من البيئة (أو من أسرار CI).
const storePass = String(process.env.KEYSTORE_PASS || process.env.SALESAPP_KEYSTORE_PASS || '').trim();
const keyAlias = String(process.env.KEYSTORE_ALIAS || 'salesapp').trim();
if (!storePass) {
  throw new Error('KEYSTORE_PASS is not set — export the signing password before building (CI: repository secret KEYSTORE_PASS)');
}
if (!fs.existsSync(keystore)) {
  log('     generating signing key (first run only)');
  run('keytool', [
    '-genkeypair', '-v',
    '-keystore', keystore,
    '-storetype', 'JKS',
    '-alias', keyAlias,
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10950',
    '-storepass', storePass,
    '-keypass', storePass,
    '-dname', 'CN=Sales Manager, OU=Mobile, O=Sales App, L=Cairo, C=EG'
  ]);
}

const apkOut = path.join(dist, 'SalesManager-' + version + '.apk');
runApkSigner([
  'sign',
  '--ks', keystore,
  '--ks-key-alias', keyAlias,
  '--ks-pass', 'pass:' + storePass,
  '--key-pass', 'pass:' + storePass,
  '--min-sdk-version', '24',
  '--out', apkOut,
  path.join(build, 'aligned.apk')
]);

log('8/8  Verify');
runApkSigner(['verify', '--verbose', '--print-certs', apkOut]);
run(ZIPALIGN, ['-c', '-v', '4', apkOut]);

const size = fs.statSync(apkOut).size;
console.log('\n==============================================');
console.log('APK: ' + apkOut);
console.log('Size: ' + (size / (1024 * 1024)).toFixed(2) + ' MB');
console.log('==============================================');
