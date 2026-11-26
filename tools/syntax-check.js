const fs = require('fs');
const html = fs.readFileSync('app_fixed.html', 'utf8');
const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m, i = 0, bad = 0;
while ((m = re.exec(html))) {
  const attrs = m[1] || '';
  if (/\bsrc\s*=/.test(attrs)) continue;
  i++;
  try { new Function(m[2]); }
  catch (e) { bad++; console.log('SCRIPT #' + i + ' ERROR: ' + e.message); }
}
console.log('inline scripts: ' + i + ', syntax errors: ' + bad);
process.exit(bad ? 1 : 0);
