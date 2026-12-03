#!/usr/bin/env node
/* patch-batch7.js — إزالة deleteDatabase من مسار المسح (كان يجمّد الواجهة) + حماية تكرار */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(n, f, r) { patches.push({ name: n, find: f, replace: r }); }

patch('no-delete-db',
`            window.clearActiveBranchStorage = function () {
                var keys = [];`,
`            var __clearingBranch = false;
            window.clearActiveBranchStorage = function () {
                // لا حذف لقاعدة IndexedDB هنا: القاعدة المفتوحة تجعل deleteDatabase معلّقاً
                // فيتجمّد التطبيق. الحالة الفارغة تُكتب فوقها بعد ذلك بواسطة saveData.
                if (__clearingBranch) return 0;
                __clearingBranch = true;
                var keys = [];`);

patch('clear-finally',
`                try { indexedDB.deleteDatabase('SalesManagementDB' + (window.__branchDbSuffix || '')); } catch (e) { }
                return removed;
            };`,
`                __clearingBranch = false;
                return removed;
            };`);

let failed = 0;
for (const p of patches) {
    const c = src.split(p.find).length - 1;
    if (c !== 1) { console.error('✗ ' + p.name + ': ' + c); failed++; continue; }
    src = src.replace(p.find, () => p.replace);
    console.log('✓ ' + p.name);
}
if (failed) process.exit(1);
fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم');
