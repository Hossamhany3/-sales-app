// Ensure the standalone settlement patch copy matches prepare.js exactly.
const fs = require('fs');
const src = fs.readFileSync('android-apk/tools/prepare.js', 'utf8');
const copy = fs.readFileSync('tools/es-patch-function.txt', 'utf8');
const start = src.indexOf('function patchInstallmentEarlySettlement(input) {');
if (start < 0) throw new Error('source function not found');
const marker = '\n  return s;\n}\n\n\nfunction patchArabonArchive(input) {';
const end = src.indexOf(marker, start);
if (end < 0) throw new Error('source function end not found');
const fromSource = src.slice(start, end + '\n  return s;\n}'.length).replace(/\r\n/g, '\n').trim();
const fromCopy = copy.replace(/\r\n/g, '\n').trim();
console.log(JSON.stringify({ inSync: fromSource === fromCopy, sourceChars: fromSource.length, copyChars: fromCopy.length }));
if (fromSource !== fromCopy) process.exit(1);
