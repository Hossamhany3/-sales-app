// Live, read-only WebView monitor for the early-settlement trial.
// Streams JS exceptions, console/log entries and short visible-text snapshots.
const fs = require('fs');

const OUT = 'tools/es-live-monitor.jsonl';
const DURATION_MS = Number(process.argv[2] || 120000);
const SNAPSHOT_MS = 10000;

function line(obj) {
  fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), ...obj }) + '\n', 'utf8');
}

(async () => {
  fs.writeFileSync(OUT, '', 'utf8');
  const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const target = list.find(t => /index\.html|appassets/.test(t.url)) || list[0];
  if (!target) throw new Error('no WebView target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      line({ kind: 'exception', text: d.exception && d.exception.description || d.text, url: d.url, line: d.lineNumber, col: d.columnNumber });
    } else if (m.method === 'Log.entryAdded') {
      const e = m.params.entry || {};
      line({ kind: 'log:' + e.level, text: e.text, url: e.url, line: e.lineNumber });
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const args = (m.params.args || []).map(a => a.value != null ? a.value : a.description).join(' ');
      line({ kind: 'console:' + m.params.type, text: args });
    } else if (m.method === 'Page.loadEventFired') {
      line({ kind: 'page-load' });
    } else if (m.method === 'Page.frameNavigated') {
      line({ kind: 'navigate', url: m.params.frame && m.params.frame.url });
    }
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  function send(method, params) {
    const id = ++seq;
    return new Promise(resolve => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  }
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  line({ kind: 'monitor-start', target: target.url });

  const timer = setInterval(async () => {
    try {
      const r = await send('Runtime.evaluate', {
        expression: "({text:(document.body.innerText||'').slice(-1200), errors:JSON.parse(localStorage.getItem('errorLog')||'[]').length, sync:localStorage.getItem('syncEnabled'), outbox:localStorage.getItem('syncOutbox')})",
        returnByValue: true
      });
      line({ kind: 'snapshot', value: r.result && r.result.result ? r.result.result.value : null });
    } catch (e) {
      line({ kind: 'snapshot-error', text: String(e) });
    }
  }, SNAPSHOT_MS);

  await new Promise(r => setTimeout(r, DURATION_MS));
  clearInterval(timer);
  line({ kind: 'monitor-end' });
  ws.close();
})().catch(e => { line({ kind: 'monitor-fatal', text: e && e.stack ? e.stack : String(e) }); process.exit(1); });
