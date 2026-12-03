#!/usr/bin/env node
/* patch-batch9.js — كاش لقائمة المفاتيح الفعلية (القضاء على O(n²) في التعداد) */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const oldBlock = `            var physical = function (k) { k = String(k); return (prefix && !isShared(k)) ? prefix + k : k; };
            var allKeys = function () {
                var out = [], n = rawLen();
                for (var i = 0; i < n; i++) { var k = rawKey.call(window.localStorage, i); if (k) out.push(k); }
                return out;
            };`;

const newBlock = `            var physical = function (k) { k = String(k); return (prefix && !isShared(k)) ? prefix + k : k; };
            // قائمة المفاتيح الفعلية: تُبنى مرة وتُبطَل عند أي كتابة (بدل إعادة الترتيب في كل نداء).
            var keyCache = null;
            var invalidate = function () { keyCache = null; };
            var allKeys = function () {
                if (keyCache) return keyCache;
                var out = [], i = 0, k;
                while ((k = rawKey.call(window.localStorage, i++)) != null) out.push(k);
                keyCache = out;
                return out;
            };`;

if (src.split(oldBlock).length - 1 !== 1) { console.error('block not found'); process.exit(1); }
src = src.replace(oldBlock, () => newBlock);

/* إبطال الكاش عند أي كتابة/حذف/مسح */
const patchOnce = (find, replace, name) => {
    const c = src.split(find).length - 1;
    if (c !== 1) { console.error('✗ ' + name + ': ' + c); process.exit(1); }
    src = src.replace(find, () => replace);
    console.log('✓ ' + name);
};
patchOnce(
`                proto.setItem = function (k, v) { return rawSet.call(this, isLocal(this) ? physical(k) : k, v); };`,
`                proto.setItem = function (k, v) { invalidate(); return rawSet.call(this, isLocal(this) ? physical(k) : k, v); };`,
    'invalidate-set');
patchOnce(
`                proto.removeItem = function (k) { return rawRemove.call(this, isLocal(this) ? physical(k) : k); };`,
`                proto.removeItem = function (k) { invalidate(); return rawRemove.call(this, isLocal(this) ? physical(k) : k); };`,
    'invalidate-remove');
patchOnce(
`            window.clearActiveBranchStorage = function () {
                var removed = 0;
                allKeys().forEach(function (k) {
                    if (!isMine(k)) return;
                    try { rawRemove.call(window.localStorage, k); removed++; } catch (e) { }
                });
                return removed;
            };`,
`            window.clearActiveBranchStorage = function () {
                var removed = 0;
                allKeys().forEach(function (k) {
                    if (!isMine(k)) return;
                    try { rawRemove.call(window.localStorage, k); removed++; } catch (e) { }
                });
                invalidate();
                return removed;
            };`,
    'invalidate-clear');

/* rawLen لم يبق له استخدام */
patchOnce(
`            var lenDesc = Object.getOwnPropertyDescriptor(proto, 'length');
            var rawLen = function () { return lenDesc && lenDesc.get ? lenDesc.get.call(window.localStorage) : window.localStorage.length; };
`,
``,
    'drop-rawlen');
patchOnce(
`                        if (!isLocal(this)) return rawLen();`,
`                        if (!isLocal(this)) return rawKeyLength();`,
    'length-fallback');
patchOnce(
`            var rawClear = proto.clear, rawKey = proto.key;`,
`            var rawClear = proto.clear, rawKey = proto.key;
            var rawKeyLength = Object.getOwnPropertyDescriptor(proto, 'length').get
                ? function () { return Object.getOwnPropertyDescriptor(proto, 'length').get.call(window.localStorage); }
                : function () { return 0; };`,
    'rawkeylength');

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم');
