#!/usr/bin/env node
/* check-versions.js — رقم إصدار واحد: version.json هو المرجع،
   وCHANGELOG + ملفات README + اسم ملف APK تتبعه.
   يفشل إذا اختلف أي مصدر أو عادت كلمة مرور التوقيع إلى المستودع. */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => {
    const p = path.join(ROOT, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};

let failed = 0;
function check(name, ok, detail) {
    if (!ok) failed++;
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' — ' + detail : ''));
}

const versionInfo = JSON.parse(read('android-apk/version.json') || '{}');
const version = String(versionInfo.version || '');
const code = Number(versionInfo.versionCode) || 0;
check('version.json صالح', /^\d+\.\d+\.\d+$/.test(version) && code > 0, version + ' / ' + code);

// 1) CHANGELOG: أول إصدار مسجّل يجب أن يطابق version.json
const changelog = read('CHANGELOG.md');
const firstLog = (changelog.match(/^##\s*\[(\d+\.\d+\.\d+)\]/m) || [])[1] || '';
check('أحدث إصدار في CHANGELOG يطابق version.json', firstLog === version, firstLog || 'غير موجود');

// 2) ملفات README: رقم الإصدار واسم ملف APK
for (const rel of ['README-APK.md', 'android-apk/README-AR.md']) {
    const txt = read(rel);
    const apkName = 'SalesManager-' + version + '.apk';
    check(rel + ': رقم الإصدار', txt.indexOf(version) !== -1, version);
    check(rel + ': اسم ملف APK', txt.indexOf(apkName) !== -1, apkName);
    const names = txt.match(/SalesManager-\d+\.\d+\.\d+\.apk/g) || [];
    const stale = names.filter(n => n !== apkName);
    check(rel + ': لا اسم إصدار قديم لملف APK', stale.length === 0, stale.join(', '));
}

// 3) لا كلمة مرور توقيع مكتوبة في أي ملف متعقَّب
const leaked = [];
for (const rel of ['README-APK.md', 'android-apk/README-AR.md', 'android-apk/tools/build.js', 'CHANGELOG.md', 'README.md']) {
    const txt = read(rel);
    if (/salesapp2026/.test(txt)) leaked.push(rel);
}
check('لا كلمة مرور keystore في المستودع', leaked.length === 0, leaked.join(', '));

// 4) بناء APK يقرأ كلمة السر من البيئة فقط
const buildJs = read('android-apk/tools/build.js');
check('build.js يقرأ KEYSTORE_PASS من البيئة',
    /process\.env\.KEYSTORE_PASS/.test(buildJs) && !/storePass\s*=\s*'[^']+'/.test(buildJs));

// 5) CI لا يعتمد إجراءً غير رسمي من مستودع شخصي
const workflow = read('.github/workflows/android-build.yml');
check('CI بلا إجراءات من فرع master طرف ثالث',
    workflow.indexOf('@master') === -1 && !/uses:\s+(?!actions\/|reactivecircus\/)/.test(workflow),
    workflow ? 'actions/* فقط' : 'workflow غير موجود');

// 6) لا نسخة APK متعقَّبة في Git
const { spawnSync } = require('child_process');
const ls = spawnSync('git', ['ls-files', '*.apk'], { cwd: ROOT, encoding: 'utf8' });
const trackedApks = (ls.stdout || '').trim().split('\n').filter(Boolean);
check('لا ملفات APK متعقَّبة في Git', trackedApks.length === 0, trackedApks.join(', '));

console.log('\n' + (failed ? '❌ فشل ' + failed + ' فحص إصدار' : '✅ الإصدار موحّد (' + version + ')'));
process.exit(failed ? 1 : 0);
