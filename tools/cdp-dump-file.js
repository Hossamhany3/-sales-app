// Evaluate a CDP expression and write the raw string result to a file.
const http = require('http');
const fs = require('fs');

const outFile = process.argv[2];
if (!outFile) { console.error('usage: cdp-dump-file.js <output>'); process.exit(2); }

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
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const expression = Buffer.concat(chunks).toString('utf8');
  const targets = (await getTargets()).filter(t => t.type === 'page' || t.webSocketDebuggerUrl);
  const target = targets.find(t => /index\.html|localhost|appassets/.test(t.url)) || targets[0];
  if (!target) throw new Error('no WebView target');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const id = 1;
  const timer = setTimeout(() => { console.error('CDP timeout'); process.exit(4); }, 30000);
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
      console.error('EXCEPTION: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
      process.exit(5);
    }
    const value = r.result && r.result.value;
    if (typeof value !== 'string') { console.error('expected string result'); process.exit(6); }
    fs.writeFileSync(outFile, value, 'utf8');
    console.log('written ' + outFile + ' (' + Buffer.byteLength(value, 'utf8') + ' bytes)');
    ws.close();
    process.exit(0);
  };
  ws.onerror = e => { console.error('WS error: ' + (e.message || e)); process.exit(7); };
})();
