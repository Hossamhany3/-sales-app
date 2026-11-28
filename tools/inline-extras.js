#!/usr/bin/env node
/**
 * حقن وحدة الإضافات داخل app_fixed.html بين علامتي EXTRAS (idempotent).
 * المصدر: extras/extras.js — الناتج: كتلة <script id="extrasModule"> قبل </body>.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const htmlPath = path.join(root, 'app_fixed.html');
const srcPath = path.join(root, 'extras', 'extras.js');

const src = fs.readFileSync(srcPath, 'utf8');
if (src.indexOf('</script') !== -1) {
  console.error('خطأ: الملف المصدري يحتوي على </script> وسيكسر الصفحة.');
  process.exit(1);
}
let html = fs.readFileSync(htmlPath, 'utf8');

const START = '<!-- EXTRAS:START -->';
const END = '<!-- EXTRAS:END -->';
const block = START + '\n<script id="extrasModule">\n' + src + '\n</script>\n' + END;

const startIdx = html.indexOf(START);
if (startIdx !== -1) {
  const endIdx = html.indexOf(END, startIdx);
  if (endIdx === -1) { console.error('علامة النهاية مفقودة'); process.exit(1); }
  html = html.slice(0, startIdx) + block + html.slice(endIdx + END.length);
  console.log('استُبدلت الكتلة الموجودة.');
} else {
  const idx = html.lastIndexOf('</body>');
  if (idx === -1) { console.error('لم أجد </body>'); process.exit(1); }
  html = html.slice(0, idx) + block + '\n' + html.slice(idx);
  console.log('أُضيفت الكتلة قبل </body>.');
}

fs.writeFileSync(htmlPath, html, 'utf8');
console.log('extras inlined: ' + src.length + ' حرف، الحجم النهائي ' + (html.length / 1024).toFixed(0) + ' KB');
