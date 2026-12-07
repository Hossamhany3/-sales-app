#!/usr/bin/env node
/* run-all-tests.js — مشغّل واحد للفحوص الحرجة بدل 108 سكربت متناثر.
   يستخدم exit code فعليًا لكل سكربت. */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// الفحوص التي تعمل محليًا بلا جهاز/شبكة (بقية السكربتات تحتاج الهاتف أو خادمًا).
const SUITE = [
    ['بوابة البناء', 'tools/verify-build.js'],
    ['وحدة الإصدار والتوثيق', 'tools/check-versions.js'],
    ['نحوية الخادم', 'sync-server/worker.js', ['syntax']],
    ['نحوية خادم محلي', 'sync-server/server.js', ['syntax']]
];
for (const extra of ['tools/security-hardening-test.js', 'tools/accounting-gl-test.js', 'tools/reports-plus-test.js', 'tools/cash-forecast-test.js', 'tools/backup-coverage-test.js', 'tools/payroll-module-test.js', 'tools/bridge-e2e-test.js', 'tools/startup-login-test.js']) {
    if (fs.existsSync(path.join(ROOT, extra))) SUITE.push([path.basename(extra), extra]);
}

let failed = 0;
const rows = [];
for (const item of SUITE) {
    const [label, file, args] = item;
    const p = path.join(ROOT, file);
    if (!fs.existsSync(p)) { rows.push([label, 'SKIP', 'غير موجود']); continue; }
    const started = Date.now();
    const nodeArgs = (args && args[0] === 'syntax') ? ['--check', p] : [p, ...(args || [])];
    const r = spawnSync(process.execPath, nodeArgs, { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    const ok = r.status === 0;
    if (!ok) failed++;
    const tail = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-2).join(' | ').slice(0, 160);
    rows.push([label, ok ? 'PASS' : 'FAIL', Math.round((Date.now() - started) / 100) / 10 + 's ' + tail]);
}
for (const [label, state, detail] of rows) console.log(state.padEnd(5) + label.padEnd(28) + ' ' + detail);
console.log('\n' + (failed ? '❌ فشل ' + failed + ' من ' + rows.length : '✅ نجح كل الفحوص (' + rows.length + ')'));
process.exit(failed ? 1 : 0);
