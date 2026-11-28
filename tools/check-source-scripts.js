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

// The original source must stay byte-for-byte identical to the Git blob,
// including LF line endings. Only the generated bundle may differ.
const head = spawnSync('git', ['cat-file', 'blob', 'HEAD:app_fixed.html'], {
  maxBuffer: 20 * 1024 * 1024
});
const work = fs.readFileSync('app_fixed.html');
const identical = head.status === 0 && Buffer.isBuffer(head.stdout) && head.stdout.equals(work);
console.log('app_fixed byte-identical to HEAD', identical);
if (!identical) process.exitCode = 1;
