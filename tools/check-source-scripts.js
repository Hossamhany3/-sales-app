const fs = require('fs');
const { spawnSync } = require('child_process');
const html = fs.readFileSync('app_fixed.html', 'utf8');
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let m, i = 0, bad = 0;
while ((m = re.exec(html))) {
  i++;
  const f = `C:/Users/TECH FAZ/AppData/Local/Temp/opencode/src-script-${i}.js`;
  fs.writeFileSync(f, m[1], 'utf8');
  const r = spawnSync('node', ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    console.log(`SCRIPT ${i} FAILED`);
    console.log((r.stderr || '').split('\n').slice(0, 8).join('\n'));
  }
}
console.log(`checked ${i} source scripts, failed ${bad}`);
