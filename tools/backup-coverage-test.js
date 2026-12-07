// backup-coverage-test.js — كل مسار نسخ احتياطي في الحزمة المشحونة والمولّدة
// يجب أن يضم حقول المحاسبة المزدوجة الخمسة، وإلا فاستعادة نسخة تفقد دفتر الأستاذ.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BUNDLES = [
    ['المشحونة', path.join(ROOT, 'android-apk', 'tools', 'index-cached-source.html')],
    ['المولّدة', path.join(ROOT, 'android-apk', 'www', 'index.html')]
];
const GL = ['chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta'];
// كل مسارات النسخ الخمسة (buildBackupPayload، الرفع اليدوي، preRestoreBackup،
// autoBackup_last، buildDriveBackup) تحمل هذا الزوج بعد حقنة التسويات.
const HEAD = 'settlementEvents, settlementLedger';
const EXPECTED_PATHS = 5;

let passed = 0, failed = 0;
function check(label, ok, detail) {
    if (ok) { passed += 1; console.log('OK   ' + label); }
    else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

for (const [name, file] of BUNDLES) {
    if (!fs.existsSync(file)) { check(name + ': الحزمة موجودة', false, file); continue; }
    const html = fs.readFileSync(file, 'utf8');

    const starts = [];
    for (let at = html.indexOf(HEAD); at !== -1; at = html.indexOf(HEAD, at + 1)) starts.push(at);
    check(name + ': عدد مسارات النسخ = ' + EXPECTED_PATHS, starts.length === EXPECTED_PATHS, String(starts.length));

    const missing = [];
    starts.forEach((at, i) => {
        // حقول GL تُحقن مباشرة بعد زوج التسويات في نفس الكائن.
        const window = html.slice(at, at + 300);
        const absent = GL.filter((f) => !window.includes(f));
        if (absent.length) {
            const line = html.slice(0, at).split('\n').length;
            missing.push('سطر ' + line + ' ينقصه ' + absent.join(','));
        }
    });
    check(name + ': كل مسار نسخ يضم الحقول الخمسة', missing.length === 0, missing.join(' | '));

    // ترتيب ثابت: حقول GL مباشرة بعد زوج التسويات في كل مسار (لا مسار يغلق الكائن قبله).
    const ordered = HEAD + ', ' + GL.join(', ');
    const badOrder = starts.filter((at) => html.slice(at, at + ordered.length) !== ordered).length;
    check(name + ': حقول GL مباشرة بعد زوج التسويات في كل مسار', badOrder === 0, String(badOrder));
}

console.log('\n' + passed + '/' + (passed + failed) + ' backup coverage checks passed');
process.exitCode = failed ? 1 : 0;
