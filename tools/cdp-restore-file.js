// Restore a JSON object of localStorage keys into the WebView from a file.
const http = require('http');
const fs = require('fs');

const inFile = process.argv[2];
if (!inFile) { console.error('usage: cdp-restore-file.js <input.json>'); process.exit(2); }
const json = fs.readFileSync(inFile, 'utf8');
JSON.parse(json); // validate before touching the device
const expression = '(function(){var d=' + json + ';Object.keys(d).forEach(function(k){localStorage.setItem(k,d[k]);});return JSON.stringify({keys:Object.keys(d).length});})()';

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
    console.log(JSON.stringify(r.result ? r.result.value : null));
    ws.close();
    process.exit(0);
  };
  ws.onerror = e => { console.error('WS error: ' + (e.message || e)); process.exit(7); };
})();
