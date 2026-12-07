// Dev-only harness for the end-to-end test: serves app_fixed.html and proxies
// /api/* and /dashboard to the local sync worker, so the app and the API share
// one origin (the app's CSP only allows 'self' + https to connect).
//
// Usage: node tools/e2e-harness.js <listenPort> <workerPort>
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 8899);
const WORKER = Number(process.argv[3] || 8898);
const APP = path.resolve(__dirname, '..', 'app_fixed.html');

function proxy(req, res) {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const headers = Object.assign({}, req.headers);
    delete headers.host;
    headers.host = '127.0.0.1:' + WORKER;
    const up = http.request({
      host: '127.0.0.1',
      port: WORKER,
      method: req.method,
      path: req.url,
      headers
    }, (ur) => {
      res.writeHead(ur.statusCode || 502, ur.headers);
      ur.pipe(res);
    });
    up.on('error', (e) => {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'proxy_failed', message: String(e && e.message) }));
    });
    if (body.length) up.write(body);
    up.end();
  });
}

http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/' || url === '/index.html' || url === '/app_fixed.html') {
    fs.readFile(APP, (err, buf) => {
      if (err) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('app_fixed.html not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(buf);
    });
    return;
  }
  if (url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  proxy(req, res);
}).listen(PORT, '127.0.0.1', () => {
  console.log('e2e harness on http://127.0.0.1:' + PORT + ' (worker :' + WORKER + ')');
});
