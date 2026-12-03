#!/usr/bin/env node
/* patch-batch11.js — رفض الصلاحيات بصوت مسموع بدل رجوع صامت */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

function fail(m) { console.error('✗ ' + m); process.exit(1); }

/* 1) دالة موحّدة: تسمح أو ترفض مع رسالة */
const anchor = `  window.esCanUse = esCanUse;
  window.esGuard = esGuard;`;
if (src.split(anchor).length - 1 !== 1) fail('anchor esCanUse/esGuard');
src = src.replace(anchor, () => `  window.esCanUse = esCanUse;
  window.esGuard = esGuard;
  // بوابة استخدام موحّدة: ترفض مع رسالة واضحة بدل رجوع صامت يبدو كزر معطّل.
  window.esRequire = function (module, func) {
    if (typeof esCanUse !== 'function') return true;
    if (esCanUse(module, func)) return true;
    esDeny(module, func);
    return false;
  };`);
console.log('✓ esRequire');

/* 2) استبدال كل الحراسات الصامتة */
const re = /if \(window\.esCanUse && !window\.esCanUse\(([^)]*)\)\) return;/g;
let replaced = 0;
src = src.replace(re, (m, args) => { replaced++; return `if (!window.esRequire(${args})) return;`; });
console.log('✓ replaced guards: ' + replaced);
if (replaced !== 11) fail('عدد الحراسات ' + replaced + ' بدل 11');

/* 3) زر إعادة التعيين: رسالة عند الرفض */
const resetGuard = `        if (window.esCanUse && !window.esCanUse('settings','resetAll')) return;`;
if (src.split(resetGuard).length - 1 === 1) {
    src = src.replace(resetGuard, () => `        if (window.esRequire && !window.esRequire('settings','resetAll')) return;`);
    console.log('✓ reset guard');
} else {
    console.log('• reset guard already unified');
}

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم');
