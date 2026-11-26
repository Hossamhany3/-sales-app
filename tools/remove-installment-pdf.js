// Remove the low-value PDF button from the installment action bar.
// Generated-bundle patch only; app_fixed.html is untouched.
const fs = require('fs');
const files = ['android-apk/tools/prepare.js', 'tools/es-patch-function.txt'];
const marker = 'es remove installment PDF button';
const anchor = '  // Persistent, append-only settlement history.';

const patch = [
  '  s = repOnce(s,',
  '    "                    \'<button class=\\"btn-sm btn-outline\\" onclick=\\"printInstallmentMergedPDF(\' + inst.id + \')\\">📋 PDF</button>\' +\\n",',
  "    '',",
  "    'es remove installment PDF button');",
  '',
  ''
].join('\n');

for (const file of files) {
  let s = fs.readFileSync(file, 'utf8');
  if (s.includes(marker)) { console.log(file + ': already patched'); continue; }
  const i = s.indexOf(anchor);
  if (i < 0) throw new Error(file + ': anchor not found');
  s = s.slice(0, i) + patch + s.slice(i);
  fs.writeFileSync(file, s, 'utf8');
  console.log(file + ': patched');
}
