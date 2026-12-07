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

// app_fixed.html is a legacy reference, not a build input (the shipped bundle
// comes from index-cached-source.html). Compare after normalizing line endings
// and report drift as a warning: it may be active work that has not been ported.
const head = spawnSync('git', ['cat-file', 'blob', 'HEAD:app_fixed.html'], {
  maxBuffer: 20 * 1024 * 1024
});
const work = fs.readFileSync('app_fixed.html');
const normalize = (buf) => Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
const identical = head.status === 0 && Buffer.isBuffer(head.stdout) && normalize(head.stdout).equals(normalize(work));
console.log('app_fixed identical to HEAD (LF-normalized)', identical);
if (!identical) {
  console.log('WARN app_fixed differs from HEAD — legacy reference only; port changes to index-cached-source.html to ship them');
}
if (bad) process.exitCode = 1;
