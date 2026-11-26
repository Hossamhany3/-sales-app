// Local diagnostics: capture JS errors during WebView reload.
(async () => {
  const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const target = list.find(t => /index\.html|localhost|appassets/.test(t.url)) || list[0];
  if (!target) throw new Error('no target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') {
      events.push('EXCEPTION: ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text));
    } else if (m.method === 'Log.entryAdded') {
      if (m.params.entry.level === 'error') events.push('LOG: ' + m.params.entry.text);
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: [
    'window.__esBootErrors = [];',
    "window.addEventListener('error', function (e) { window.__esBootErrors.push('error: ' + e.message + ' @ ' + e.filename + ':' + e.lineno); });",
    "window.addEventListener('unhandledrejection', function (e) { window.__esBootErrors.push('rejection: ' + String(e.reason)); });"
  ].join('\n') });
  await send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2500));
  const r = await send('Runtime.evaluate', {
    expression: '({errors: window.__esBootErrors || [], esReady: window.__esReady, hasQuote: typeof window.esQuote, hasReport: typeof window.showSettlementReport})',
    returnByValue: true
  });
  console.log(JSON.stringify(r.result && r.result.result ? r.result.result.value : r.result, null, 1));
  if (events.length) console.log(events.join('\n'));
  ws.close();
})().catch(e => { console.error(e); process.exit(1); });
