// verifies that an edited settlement amount keeps the app trial balance tied
const fs = require('fs');
const vm = require('vm');
const harness = require('../tests/harness');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let m, moduleCode = null;
while ((m = re.exec(html))) {
  if (m[1].includes('window.__esReady = true')) { moduleCode = m[1]; break; }
}
if (!moduleCode) throw new Error('early settlement module not found');

function r2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
}

function scenario(delta, ratePct) {
  harness.setSource(html); // bundle carries the computeIncomeStatement patch
  const h = harness.createHarness();
  const ctx = h.ctx;
  ctx.safeParse = (raw, fallback) => { try { return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; } };
  ctx.currentSession = { name: 'tb-test' };
  ctx.showToast = () => {};
  ctx.showError = () => {};
  ctx.syncArabonArchive = () => {};
  ctx.todayLocalKey = () => '2026-06-15';
  ctx.localDateKey = d => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  ctx.settlementEvents = [];
  ctx.settlementLedger = [];
  vm.runInContext(moduleCode, ctx, { filename: 'es-module.js' });

  const financed = r2(10000 * (1 + ratePct / 100));
  const monthly = r2(financed / 10);
  const schedule = [];
  for (let i = 0; i < 10; i++) {
    const d = new Date(2026, i, 15);
    const due = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-15';
    schedule.push({ id: 's' + (i + 1), dueDate: due, amountDue: monthly,
      isPaid: i < 5, paidAmount: i < 5 ? monthly : 0, paidDate: i < 5 ? due : null });
  }
  const inst = {
    id: 1, contractNo: 'TB-1', merchantId: 1, date: '2025-12-15',
    purchasePrice: 12000, paidUpfront: 2000, totalAfterInterest: financed,
    remainingBalance: r2(monthly * 5), monthlyAmount: monthly, numInstallments: 10,
    schedule, isPaid: false, contractStatus: 'ACTIVE', settlementBasis: null
  };
  h.resetData({
    installments: [inst],
    accounts: [{ id: 10, name: 'خزينة', type: 'cash' }],
    merchants: [{ id: 1, name: 'عميل' }],
    openingCapital: 0
  });
  ctx.settlementEvents = [];
  ctx.settlementLedger = [];
  ctx.BusinessLogic.postTransaction({
    type: 'payment_in', amount: 2000, accountId: 10, sourceType: 'installment_upfront',
    sourceId: 'u1', operationType: 'create', date: '2025-12-15T00:00:00Z'
  });
  for (let i = 0; i < 5; i++) {
    ctx.BusinessLogic.postTransaction({
      type: 'payment_in', amount: monthly, accountId: 10, sourceType: 'installment_payment',
      sourceId: 'p' + (i + 1), operationType: 'payment', date: schedule[i].dueDate + 'T00:00:00Z'
    });
  }
  const live = ctx.installments[0]; // resetData deep-copies the fixture
  const before = ctx.BusinessLogic.buildTrialBalance().totals;
  const q = ctx.esQuote(live, '2026-06-15');
  if (!q.ok) return { before, q, res: { success: false, reason: q.reason }, after: null };
  const res = ctx.esSettle(live, { date: '2026-06-15', amount: r2(q.final + delta), quote: q, accountId: 10, reason: 'ضبط تسوية' });
  const after = ctx.BusinessLogic.buildTrialBalance().totals;
  return { before, q, res, after };
}

[
  { name: '0% discount', delta: -500, rate: 0 },
  { name: '0% extra', delta: 500, rate: 0 },
  { name: '10% discount', delta: -500, rate: 10 },
  { name: '10% extra', delta: 500, rate: 10 }
].forEach(s => {
  const out = scenario(s.delta, s.rate);
  check(s.name + ' quote ok', out.q.ok, out.q.reason || ('final=' + out.q.final));
  check(s.name + ' settled', out.res.success, out.res.reason || '');
  check(s.name + ' balance before', out.before.balanced, JSON.stringify(out.before));
  check(s.name + ' balance after', !!out.after && out.after.balanced, JSON.stringify(out.after));
});

results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')));
const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
if (failed.length) process.exit(1);
