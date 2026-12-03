#!/usr/bin/env node
/* patch-batch10.js — إسقاط اعتراض key/length + مساعدات صريحة للتعداد (بدل تجاوز النموذج الأولي) */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

function fail(m) { console.error('✗ ' + m); process.exit(1); }
function replaceOnce(find, replace, name) {
    const c = src.split(find).length - 1;
    if (c !== 1) fail(name + ': ' + c);
    src = src.replace(find, () => replace);
    console.log('✓ ' + name);
}

/* 1) حذف rawKeyLength (لم يبق له معنى) */
replaceOnce(`            var lenGet = (Object.getOwnPropertyDescriptor(proto, 'length') || {}).get;
            var rawKeyLength = lenGet ? function () { return lenGet.call(window.localStorage); } : function () { return 0; };
`, ``, 'drop-rawkeylength');

/* 2) استبدال كتلة اعتراض key/length بمساعدات صريحة */
const startMarker = `            if (prefix) {`;
const endMarker = `\n\n            // المسح: مفاتيح الفرع النشط فقط`;
const start = src.indexOf(startMarker);
const end = src.indexOf(endMarker, start);
if (start < 0 || end < 0) fail('branch block markers');
const newBlock = `            if (prefix) {
                // داخل الفرع: قراءة/كتابة/حذف فقط. التعداد له مساعدات صريحة أدناه
                // (تجاوز Storage.prototype.key/length كان يجمّد WebView في حلقات العدّ).
                proto.getItem = function (k) { return rawGet.call(this, isLocal(this) ? physical(k) : k); };
                proto.setItem = function (k, v) { return rawSet.call(this, isLocal(this) ? physical(k) : k, v); };
                proto.removeItem = function (k) { return rawRemove.call(this, isLocal(this) ? physical(k) : k); };
            }

            // مفاتيح الفرع النشط كما يراها التطبيق (بدون البادئة).
            window.__storedKeys = function () {
                return allKeys().filter(isMine).map(function (k) { return prefix ? k.slice(prefix.length) : k; });
            };
            // وصول خام لكل الفروع: للحذف/العدّ عبر الفروع فقط.
            window.__physicalKeys = function () { return allKeys(); };
            window.__physicalGet = function (k) { return rawGet.call(window.localStorage, String(k)); };
            window.__physicalRemove = function (k) { return rawRemove.call(window.localStorage, String(k)); };`;
src = src.slice(0, start) + newBlock + src.slice(end);
console.log('✓ branch-view-helpers');

/* 3) حجم التخزين: تعداد منطقي */
replaceOnce(`            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (!key) continue;
                const val = localStorage.getItem(key);`,
`            for (const key of window.__storedKeys()) {
                const val = localStorage.getItem(key);`, 'datasize-loop');

/* 4) حذف فرع: تعداد/حذف خام لكل الفروع */
replaceOnce(`            var toRemove = [];
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && k.indexOf(prefix) === 0) toRemove.push(k);
            }
            toRemove.forEach(function (k) { localStorage.removeItem(k); });`,
`            var toRemove = window.__physicalKeys().filter(function (k) { return k.indexOf(prefix) === 0; });
            toRemove.forEach(function (k) { window.__physicalRemove(k); });`, 'branch-delete-raw');

/* 5) نسخ es: تعداد منطقي */
replaceOnce(`    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(ES_BACKUP_PREFIX) === 0) keys.push(k);
    }`,
`    var keys = window.__storedKeys().filter(function (k) { return k.indexOf(ES_BACKUP_PREFIX) === 0; });`, 'es-backup-keys');
replaceOnce(`    var out = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf(ES_BACKUP_PREFIX) !== 0) continue;`,
`    var out = [];
    for (const k of window.__storedKeys()) {
      if (!k || k.indexOf(ES_BACKUP_PREFIX) !== 0) continue;`, 'es-list-backups');

/* 6) عدّاد حركات الفروع: قراءة خام صحيحة */
replaceOnce(`                // قراءة خام: localStorage هنا يحمل بادئة الفرع الحالي
                var rawGet = Storage.prototype.getItem;
                var v = rawGet.call(window.localStorage, p + 'transactions');`,
`                // قراءة خام: خارج بادئة الفرع الحالي
                var v = window.__physicalGet(p + 'transactions');`, 'branch-count-raw');

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم');
