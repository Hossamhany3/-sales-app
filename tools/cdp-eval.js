// طھظ‚ظٹظٹظ… طھط¹ط¨ظٹط± JavaScript ط¯ط§ط®ظ„ WebView ط§ظ„طھط·ط¨ظٹظ‚ ط¹ط¨ط± Chrome DevTools Protocol
// ط§ظ„ط§ط³طھط®ط¯ط§ظ…: node tools/cdp-eval.js  (ظٹظ‚ط±ط£ ط§ظ„طھط¹ط¨ظٹط± ظ…ظ† stdin)
const http = require('http');
const fs = require('fs');

function getTargets() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json/list', res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

(async () => {
  const fileArg = process.argv[2];
  let expression;
  if (fileArg) {
    expression = fs.readFileSync(fileArg, 'utf8');
  } else {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    expression = Buffer.concat(chunks).toString('utf8');
  }
  if (!expression.trim()) { console.error('ط§ظ„طھط¹ط¨ظٹط± ظپط§ط±ط؛'); process.exit(2); }

  const targets = (await getTargets()).filter(t => t.type === 'page' || t.webSocketDebuggerUrl);
  const target = targets.find(t => /index\.html|localhost|appassets/.test(t.url)) || targets[0];
  if (!target) { console.error('ظ„ط§ ظٹظˆط¬ط¯ ظ‡ط¯ظپ WebView'); process.exit(3); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const id = 1;
  const timer = setTimeout(() => { console.error('ط§ظ†طھظ‡طھ ط§ظ„ظ…ظ‡ظ„ط©'); process.exit(4); }, 180000);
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
      console.error('EXCEPTION: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      process.exit(5);
    }
    console.log(JSON.stringify(r.result ? r.result.value : null, null, 1));
    ws.close();
    process.exit(0);
  };
  ws.onerror = e => { console.error('WS error: ' + (e.message || e)); process.exit(6); };
})();


