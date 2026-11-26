// Restore app arrays from a localStorage dump by assigning them in-page,
// then persist through the app's own saveData() so native storage is updated.
const http = require('http');
const fs = require('fs');

const inFile = process.argv[2];
if (!inFile) { console.error('usage: cdp-restore-vars.js <dump.json>'); process.exit(2); }
const rawText = fs.readFileSync(inFile, 'utf8');
const raw = JSON.parse(rawText);

const arrayKeys = [
  'products', 'merchants', 'transactions', 'installments', 'merchantSales',
  'merchantPayments', 'merchantPurchases', 'merchantPaymentsOut', 'partners',
  'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses',
  'auditLog', 'expenseCategories', 'incomeCategories', 'backups'
];
const assignments = arrayKeys.map(k => asg(k, k)).join('\n');
function asg(varName, key) { return `  if (typeof ${varName} !== 'undefined') ${varName} = pv(${JSON.stringify(key)}, []);`; }

const expression = `(async function(){
  var raw = ${JSON.stringify(raw)};
  function pv(k, fb) { var v = raw[k]; if (v === undefined || v === null) return fb; try { return JSON.parse(v); } catch (e) { return v; } }
  ${assignments}
  if (typeof msgTemplates !== 'undefined') msgTemplates = pv('msgTemplates', msgTemplates);
  if (typeof openingCapital !== 'undefined') openingCapital = parseFloat(raw.openingCapital) || 0;
  if (typeof periodLockDate !== 'undefined') periodLockDate = raw.periodLockDate || '';
  try { await saveData(); } catch (e) {}
  return JSON.stringify({ products: products.length, transactions: transactions.length, installments: installments.length, arabon: arabonSales.length, accounts: accounts.length, auditLog: auditLog.length });
})()`;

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
  const timer = setTimeout(() => { console.error('CDP timeout'); process.exit(4); }, 60000);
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
