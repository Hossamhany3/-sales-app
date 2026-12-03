#!/usr/bin/env node
/* patch-batch5.js — إصلاح: عدّاد حركات الفروع الأخرى + إعادة محاولة حفظ IndexedDB */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(n, f, r) { patches.push({ name: n, find: f, replace: r }); }

/* 1) قراءة عدّاد حركة الفرع الآخر من المفتاح النهائي مباشرة (تجاوز بادئة الفرع الحالي) */
patch('branch-count-raw',
`        var countOf = function (bid) {
            try {
                var p = bid === '' ? '' : ('b:' + bid + ':');
                var arr = JSON.parse(localStorage.getItem(p + 'transactions') || '[]');
                return Array.isArray(arr) ? arr.length : 0;
            } catch (e) { return 0; }
        };`,
`        var countOf = function (bid) {
            try {
                var p = bid === '' ? '' : ('b:' + bid + ':');
                // قراءة خام: localStorage هنا يحمل بادئة الفرع الحالي
                var rawGet = Storage.prototype.getItem;
                var v = rawGet.call(window.localStorage, p + 'transactions');
                var arr = JSON.parse(v || '[]');
                return Array.isArray(arr) ? arr.length : 0;
            } catch (e) { return 0; }
        };`);

/* 2) إعادة محاولة حفظ IDB (قاعدة فرع جديد تُفتح للتو) */
patch('idb-retry',
`        try {
            const __phase2IdbOk = await saveAllToIDB();
            if (__phase2IdbOk !== true) throw new Error('idb_save_failed');
        } catch (e) {
            showToast('❌ فشل حفظ قاعدة البيانات — لم تُحفظ العملية', 'error');
            throw e;
        }`,
`        try {
            let __phase2IdbOk = false;
            for (let __attempt = 0; __attempt < 3; __attempt++) {
                __phase2IdbOk = await saveAllToIDB();
                if (__phase2IdbOk === true) break;
                await new Promise(r => setTimeout(r, 200 * (__attempt + 1)));
            }
            if (__phase2IdbOk !== true) throw new Error('idb_save_failed');
        } catch (e) {
            showToast('❌ فشل حفظ قاعدة البيانات — لم تُحفظ العملية', 'error');
            throw e;
        }`);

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
