#!/usr/bin/env node
/* patch-batch8.js — تبسيط عزل الفروع: اعتراض واحد كامل + مصدر واحد لقفل الإقفال */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

function fail(msg) { console.error('✗ ' + msg); process.exit(1); }
function replaceBlock(startMarker, endMarker, replacement, name) {
    const start = src.indexOf(startMarker);
    if (start < 0) fail(name + ': بداية غير موجودة');
    const endPos = src.indexOf(endMarker, start);
    if (endPos < 0) fail(name + ': نهاية غير موجودة');
    src = src.slice(0, start) + replacement + src.slice(endPos + endMarker.length);
    console.log('✓ ' + name);
}
function replaceOnce(find, replace, name) {
    const c = src.split(find).length - 1;
    if (c !== 1) fail(name + ': مطابقات=' + c);
    src = src.replace(find, () => replace);
    console.log('✓ ' + name);
}

/* 1) اعتراض واحد كامل بدل النسخة الناقصة */
const newIIFE = `    (function initBranchNamespace() {
        try {
            var proto = Storage.prototype;
            var rawGet = proto.getItem, rawSet = proto.setItem, rawRemove = proto.removeItem;
            var rawClear = proto.clear, rawKey = proto.key;
            var lenDesc = Object.getOwnPropertyDescriptor(proto, 'length');
            var rawLen = function () { return lenDesc && lenDesc.get ? lenDesc.get.call(window.localStorage) : window.localStorage.length; };

            // مفاتيح مشتركة بين كل الفروع: إعدادات الجهاز/الدخول + قائمة الفروع.
            var SHARED = {
                'appPassword': 1, 'lockUntil': 1, 'esOwnerUnlocked': 1, 'secureScreen': 1,
                'notifEnabled': 1, 'autoBackup': 1, 'driveClientId': 1,
                'branch.active': 1, 'branches.v1': 1
            };
            var isShared = function (k) { return !!SHARED[k] || String(k).indexOf('branch.') === 0; };
            var isLocal = function (s) { try { return s === window.localStorage; } catch (e) { return false; } };

            var active = '';
            try { active = rawGet.call(window.localStorage, 'branch.active') || ''; } catch (e) { }
            var prefix = active ? ('b:' + active + ':') : '';
            window.__branchId = active || 'main';
            window.__branchDbSuffix = active ? ('__' + active) : '';
            window.__branchKeyPrefix = prefix;
            // مرجع واحد للعزل في كل الأسطح: تخزين الصفحة + خزنة الأسرار.
            window.__branchScope = function (k) { return prefix ? (String(k) + '@' + active) : String(k); };

            var physical = function (k) { k = String(k); return (prefix && !isShared(k)) ? prefix + k : k; };
            var allKeys = function () {
                var out = [], n = rawLen();
                for (var i = 0; i < n; i++) { var k = rawKey.call(window.localStorage, i); if (k) out.push(k); }
                return out;
            };
            var isMine = function (k) {
                return prefix
                    ? (k.indexOf(prefix) === 0 && !isShared(k.slice(prefix.length)))
                    : (k.indexOf('b:') !== 0 && !isShared(k));
            };

            if (prefix) {
                // داخل الفرع: التطبيق يرى مفاتيحه فقط — قراءةً وكتابةً وحذفاً وعدّاً وتعداداً.
                proto.getItem = function (k) { return rawGet.call(this, isLocal(this) ? physical(k) : k); };
                proto.setItem = function (k, v) { return rawSet.call(this, isLocal(this) ? physical(k) : k, v); };
                proto.removeItem = function (k) { return rawRemove.call(this, isLocal(this) ? physical(k) : k); };
                proto.key = function (i) {
                    if (!isLocal(this)) return rawKey.call(this, i);
                    var keys = allKeys().filter(isMine);
                    return keys[i] ? keys[i].slice(prefix.length) : null;
                };
                Object.defineProperty(proto, 'length', {
                    configurable: true,
                    get: function () {
                        if (!isLocal(this)) return rawLen();
                        return allKeys().filter(isMine).length;
                    }
                });
            }

            // المسح: مفاتيح الفرع النشط فقط، ولا يمسّ الفروع الأخرى ولا المفاتيح المشتركة.
            window.clearActiveBranchStorage = function () {
                var removed = 0;
                allKeys().forEach(function (k) {
                    if (!isMine(k)) return;
                    try { rawRemove.call(window.localStorage, k); removed++; } catch (e) { }
                });
                return removed;
            };
            proto.clear = function () {
                if (!isLocal(this)) return rawClear.call(this);
                return window.clearActiveBranchStorage();
            };
        } catch (e) { console.warn('branch namespace', e); }
    })();`;
replaceBlock('    (function initBranchNamespace() {', '    })();\n\n    if (!CanvasRenderingContext2D.prototype.roundRect)', newIIFE + '\n\n    if (!CanvasRenderingContext2D.prototype.roundRect)', 'branch-iife');

/* 2) خزنة الأسرار تستخدم المرجع نفسه (حذف الدالة المكرّرة) */
replaceBlock('    function __branchSecretKey(key) {', '\n    window.__secureStoreGet = function (key, def) {', '    window.__secureStoreGet = function (key, def) {', 'secure-scope-dedupe');
replaceOnce('A.secretGet(__branchSecretKey(key))', 'A.secretGet(window.__branchScope(key))', 'secure-get-scope');
replaceOnce('var sk = __branchSecretKey(key);', 'var sk = window.__branchScope(key);', 'secure-set-scope');

/* 3) قفل الإقفال: مصدر واحد (initPeriodLock) بدل تكراره في الترحيل */
replaceOnce(`            var lastClose = list.length ? list[list.length - 1] : null;
            if (lastClose && lastClose.lockTo && (!periodLockDate || String(periodLockDate).slice(0, 10) < String(lastClose.lockTo).slice(0, 10))) {
                periodLockDate = String(lastClose.lockTo).slice(0, 10);
                lsSet('periodLockDate', periodLockDate);
                changed = true;
            }
`, '', 'migration-lock-dedupe');

/* 4) واجهة قفل الفترة: دالة واحدة بدل تكرار النص */
replaceOnce(`            const input = document.getElementById('periodLockInput');
            if (input && periodLockDate) input.value = periodLockDate;
            const st = document.getElementById('periodLockStatus');
            if (st) st.textContent = periodLockDate ? ('🔒 مغلق حتى ' + periodLockDate) : '🔓 غير مغلق';
`, `            window.updatePeriodLockStatus();
`, 'lock-ui-dedupe');

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم تطبيق التبسيط');
