// قياس أداء داخل WebView التطبيق عبر CDP مع إعادة محاولة
const http = require('http');
const { execFileSync } = require('child_process');

const ADB = process.env.ADB_PATH || 'tools/platform-tools/adb.exe';
const PORT = 9222;

function adb(args) {
  return execFileSync(ADB, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function getJSON(path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path, timeout: 8000 }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function connect(pid) {
  adb(['forward', '--remove-all']);
  adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
}

async function withRetry(fn, tries = 8) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise(r => setTimeout(r, 700)); }
  }
  throw last;
}

function evaluate(wsUrl, expression, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('eval timeout')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({
      id, method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true, userGesture: true }
    }));
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      const r = msg.result || {};
      if (r.exceptionDetails) {
        reject(new Error('EXCEPTION: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text)));
      } else {
        resolve(r.result ? r.result.value : null);
      }
      try { ws.close(); } catch (e) {}
    };
    ws.onerror = e => { clearTimeout(timer); reject(new Error('ws: ' + (e.message || e))); };
  });
}

(async () => {
  const pid = adb(['shell', 'pidof', 'com.salesapp.manager']).trim();
  if (!pid) { console.error('التطبيق غير مشغّل'); process.exit(2); }
  const expression = require('fs').readFileSync(process.argv[2], 'utf8');

  const result = await withRetry(async () => {
    connect(pid);
    const targets = await getJSON('/json/list');
    const pages = (targets || []).filter(t => t.webSocketDebuggerUrl);
    const target = pages.find(t => /index\.html|appassets/.test(t.url)) || pages.find(t => t.type === 'page') || pages[0];
    if (!target) throw new Error('لا يوجد هدف');
    return evaluate(target.webSocketDebuggerUrl, expression);
  });
  console.log(JSON.stringify(result, null, 1));
})().catch(e => { console.error('FAIL: ' + e.message); process.exit(1); });
