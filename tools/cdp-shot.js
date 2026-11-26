// التقاط صورة من WebView التطبيق عبر CDP
// الاستخدام: node tools/cdp-shot.js [output.png]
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
  const outPath = process.argv[2] || 'phone-screen.png';
  const targets = await getTargets();
  const target = targets.find(t => /index\.html|localhost|appassets/.test(t.url)) || targets[0];
  if (!target) throw new Error('لا يوجد هدف WebView');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const id = 1;
  const timer = setTimeout(() => { console.error('انتهت المهلة'); process.exit(4); }, 30000);
  ws.onopen = () => ws.send(JSON.stringify({
    id, method: 'Page.captureScreenshot',
    params: { format: 'png', captureBeyondViewport: false }
  }));
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== id) return;
    clearTimeout(timer);
    if (msg.error) { console.error(JSON.stringify(msg.error)); process.exit(5); }
    fs.writeFileSync(outPath, Buffer.from(msg.result.data, 'base64'));
    console.log(outPath);
    ws.close();
    process.exit(0);
  };
  ws.onerror = e => { console.error('WS error: ' + (e.message || e)); process.exit(6); };
})();
