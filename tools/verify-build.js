#!/usr/bin/env node
/* verify-build.js — بوابة تحقق قبل أي بناء/رفع.
   تفشل (exit 1) إذا اختلفت الحزمة عن المصدر أو فشل أي فحص قائم. */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'android-apk', 'tools', 'index-cached-source.html');
const WWW = path.join(ROOT, 'android-apk', 'www', 'index.html');
const VERSION_FILE = path.join(ROOT, 'android-apk', 'version.json');
let versionInfo = null;
try { versionInfo = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8')); } catch (e) { }

function stampVersion(html) {
    const version = versionInfo && versionInfo.version;
    if (!version) return html;
    return String(html)
        .replace(/let version = '[^']+';/g, "let version = '" + version + "';")
        .replace(/var BUILD = '[^']+';/g, "var BUILD = '" + version + "';")
        .replace(/(<span style="font-weight:700;">)v\d+\.\d+\.\d+(<\/span>)/g, '$1v' + version + '$2');
}

const results = [];
function record(name, ok, detail) {
    results.push({ name, ok, detail });
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' — ' + detail : ''));
}

/* 1) الحزمة مشتقة حرفياً من المصدر (بسطر LF) */
try {
    const src = stampVersion(fs.readFileSync(SRC, 'utf8').split('\r\n').join('\n'));
    const www = fs.readFileSync(WWW, 'utf8').split('\r\n').join('\n');
    const h = s => crypto.createHash('md5').update(s, 'utf8').digest('hex');
    record('bundle matches source', h(src) === h(www),
        src === www ? 'md5 ' + h(src).slice(0, 12) : 'الحزمة لا تطابق المصدر — أعد توليدها من build.js');
} catch (e) {
    record('bundle matches source', false, e.message);
}

/* 1b) الإصدار واحد: version.json هو المرجع، وManifest/الحزمة/الـSW تتبعه. */
try {
    const v = versionInfo && versionInfo.version;
    const code = versionInfo && versionInfo.versionCode;
    record('version.json valid', !!v && /^\d+\.\d+\.\d+$/.test(v) && Number(code) > 0,
        v ? 'v' + v + ' code=' + code : 'قيم غير صالحة');
    const manifest = fs.readFileSync(path.join(ROOT, 'android-apk', 'AndroidManifest.xml'), 'utf8');
    const name = (manifest.match(/android:versionName="([^"]+)"/) || [])[1];
    const mcode = Number((manifest.match(/android:versionCode="(\d+)"/) || [])[1]);
    record('manifest matches version.json', name === v && mcode === Number(code), name + '/' + mcode);
    const sw = fs.readFileSync(path.join(ROOT, 'android-apk', 'www', 'service-worker.js'), 'utf8');
    const swv = (sw.match(/var SW_VERSION = '([^']+)'/) || [])[1];
    record('service-worker cache version matches', swv === v, swv || 'missing');
} catch (e) {
    record('version consistency', false, e.message);
}

/* 2) فحوص المصدر القائمة */
for (const script of ['check-source-scripts.js', 'check-bundle.js']) {
    const p = path.join(__dirname, script);
    if (!fs.existsSync(p)) { record(script, false, 'السكربت غير موجود'); continue; }
    const r = spawnSync(process.execPath, [p], { cwd: ROOT, encoding: 'utf8' });
    record(script, r.status === 0, (r.status === 0 ? 'ok' : ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-3).join(' | ')));
}

/* 3) الملفات الحرجة للخادم سليمة نحوياً */
for (const f of ['sync-server/worker.js', 'sync-server/server.js']) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) { record(f + ' syntax', false, 'غير موجود'); continue; }
    const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
    record(f + ' syntax', r.status === 0, r.status === 0 ? 'ok' : (r.stderr || '').trim().split('\n')[0]);
}
try {
    JSON.parse(fs.readFileSync(path.join(ROOT, 'sync-server', 'deploy.json'), 'utf8'));
    record('deploy.json', true, 'json ok');
} catch (e) {
    record('deploy.json', false, e.message);
}

/* 4) علامات لا يجوز أن تختفي (حماية من حزمة ناقصة) */
try {
    const src = fs.readFileSync(SRC, 'utf8');
    const markers = [
        ['getFiscalClosings', /getFiscalClosings/],
        ['periodLockDate', /periodLockDate/],
        ['installmentInterestEarnedAt', /installmentInterestEarnedAt/],
        ['DEFAULT_URL syssc74-preview', /sales-manager-sync-yssc74-preview\.freebuff\.site/],
        ['schemaVersion', /schemaVersion/],
        // بطاقة الملخص اليومي التلقائي تُبنى لكنها تُحقن في الإعدادات بهذين السطرين؛
        // حذفهما يجعل الإرسال اليومي على واتساب يختفي من التطبيق بلا خطأ.
        ['daily summary card attached', /var anchor = document\.getElementById\('settingsCollapseBtn'\);/],
        ['daily summary card in settings', /page\.insertBefore\(box, page\.firstChild\);/],
    ];
    for (const [label, re] of markers) record('marker ' + label, re.test(src), '');
} catch (e) {
    record('markers', false, e.message);
}

const failed = results.filter(r => !r.ok);
console.log('\n' + (failed.length ? '❌ ' + failed.length + ' فحص فاشل من ' + results.length : '✅ كل الفحوص ناجحة (' + results.length + ')'));
process.exit(failed.length ? 1 : 0);
