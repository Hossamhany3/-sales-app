#!/usr/bin/env node
/* patch-batch6.js — قصر إعادة التعيين وlocalStorage.clear على الفرع النشط */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(n, f, r) { patches.push({ name: n, find: f, replace: r }); }

/* 1) استبدال وحدة الفروع بنسخة تفهم المسح */
const oldBlock = `    (function initBranchNamespace() {
        try {
            var rawGet = Storage.prototype.getItem;
            var rawSet = Storage.prototype.setItem;
            var rawRemove = Storage.prototype.removeItem;
            var EXEMPT = {
                'appPassword': 1, 'lockUntil': 1, 'esOwnerUnlocked': 1, 'secureScreen': 1,
                'notifEnabled': 1, 'autoBackup': 1, 'driveClientId': 1,
                'branch.active': 1, 'branches.v1': 1
            };
            var isLocal = function (store) { try { return store === window.localStorage; } catch (e) { return false; } };
            var exempt = function (k) { return !!EXEMPT[String(k)] || String(k).indexOf('branch.') === 0; };
            var active = '';
            try { active = rawGet.call(window.localStorage, 'branch.active') || ''; } catch (e) { active = ''; }
            window.__branchId = active || 'main';
            window.__branchDbSuffix = active ? ('__' + active) : '';
            window.__branchKeyPrefix = active ? ('b:' + active + ':') : '';
            var prefix = window.__branchKeyPrefix;
            if (!prefix) return; // الفرع الرئيسي: لا اعتراض ولا تغيير على بياناتك
            Storage.prototype.getItem = function (k) { return rawGet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
            Storage.prototype.setItem = function (k, v) { return rawSet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k, v); };
            Storage.prototype.removeItem = function (k) { return rawRemove.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
        } catch (e) { console.warn('branch namespace', e); }
    })();`;

const newBlock = `    (function initBranchNamespace() {
        try {
            var rawGet = Storage.prototype.getItem;
            var rawSet = Storage.prototype.setItem;
            var rawRemove = Storage.prototype.removeItem;
            var rawClear = Storage.prototype.clear;
            var EXEMPT = {
                'appPassword': 1, 'lockUntil': 1, 'esOwnerUnlocked': 1, 'secureScreen': 1,
                'notifEnabled': 1, 'autoBackup': 1, 'driveClientId': 1,
                'branch.active': 1, 'branches.v1': 1
            };
            var isLocal = function (store) { try { return store === window.localStorage; } catch (e) { return false; } };
            var exempt = function (k) { return !!EXEMPT[String(k)] || String(k).indexOf('branch.') === 0; };
            var active = '';
            try { active = rawGet.call(window.localStorage, 'branch.active') || ''; } catch (e) { active = ''; }
            window.__branchId = active || 'main';
            window.__branchDbSuffix = active ? ('__' + active) : '';
            window.__branchKeyPrefix = active ? ('b:' + active + ':') : '';
            var prefix = window.__branchKeyPrefix;

            // مسح بيانات الفرع النشط فقط: لا يمسّ مفاتيح الفروع الأخرى ولا قائمة الفروع.
            window.clearActiveBranchStorage = function () {
                var keys = [];
                try {
                    for (var i = 0; i < window.localStorage.length; i++) {
                        var k = window.localStorage.key(i);
                        if (k) keys.push(k);
                    }
                } catch (e) { }
                var removed = 0;
                keys.forEach(function (k) {
                    var mine = prefix
                        ? (k.indexOf(prefix) === 0)
                        : (k.indexOf('b:') !== 0 && k !== 'branches.v1' && k.indexOf('branch.') !== 0);
                    if (!mine) return;
                    try { rawRemove.call(window.localStorage, k); removed++; } catch (e) { }
                });
                try { indexedDB.deleteDatabase('SalesManagementDB' + (window.__branchDbSuffix || '')); } catch (e) { }
                return removed;
            };
            // localStorage.clear() صار مقصوراً على الفرع النشط (كان يمسح كل الفروع والحساب).
            Storage.prototype.clear = function () {
                if (!isLocal(this)) return rawClear.call(this);
                try { return window.clearActiveBranchStorage(); } catch (e) { return 0; }
            };
            if (!prefix) return; // الفرع الرئيسي: لا اعتراض على قراءة/كتابة بياناتك
            Storage.prototype.getItem = function (k) { return rawGet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
            Storage.prototype.setItem = function (k, v) { return rawSet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k, v); };
            Storage.prototype.removeItem = function (k) { return rawRemove.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
        } catch (e) { console.warn('branch namespace', e); }
    })();`;

patch('branch-clear', oldBlock, newBlock);

/* 2) زر إعادة التعيين: مسح الفرع النشط فقط ثم كتابة الحالة الفارغة */
patch('reset-scope',
`        // مسح كل مخازن البيانات (كان العربون وحركات المخزون والموظفون وباقي المخازن تبقى بعد الحذف)
        BusinessLogic.clearAllData();`,
`        // مسح كل مخازن البيانات (كان العربون وحركات المخزون والموظفون وباقي المخازن تبقى بعد الحذف)
        BusinessLogic.clearAllData();
        // قصر المسح على الفرع النشط: مفاتيح الفروع الأخرى وقائمة الفروع لا تُلمس
        try {
            var __clearedKeys = (typeof window.clearActiveBranchStorage === 'function') ? window.clearActiveBranchStorage() : 0;
            logAudit('system', 'إعادة تعيين البيانات', window.__branchId || 'main', 'مسح ' + __clearedKeys + ' مفتاحاً من الفرع النشط فقط');
        } catch (e) { console.warn('clearActiveBranchStorage', e); }`);

/* 3) نص التأكيد يوضّح النطاق */
patch('reset-confirm-text',
`        let ok1 = await showConfirmModal('هذا سيحذف جميع البيانات: المخزون، العملاء، الحركات، العقود، العقود العربون، مبيعات/مشتريات التجار، الموظفون، الشركاء، الحسابات، سجل التدقيق، سلة المحذوفات، والنسخ الاحتياطية.\\n\\nلا يمكن التراجع عن هذا الإجراء!', '⚠️ تحذير شديد');`,
`        let ok1 = await showConfirmModal('هذا سيحذف جميع البيانات: المخزون، العملاء، الحركات، العقود، العقود العربون، مبيعات/مشتريات التجار، الموظفون، الشركاء، الحسابات، سجل التدقيق، سلة المحذوفات، والنسخ الاحتياطية.\\n\\nالمسح يخصّ الفرع النشط فقط — بيانات الفروع الأخرى تبقى سليمة.\\n\\nلا يمكن التراجع عن هذا الإجراء!', '⚠️ تحذير شديد');`);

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
