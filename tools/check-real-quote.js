// Verify the generated settlement quote ties exactly for a real contract dump.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let m, moduleCode = null;
while ((m = re.exec(html))) {
  if (m[1].includes('window.__esReady = true')) { moduleCode = m[1]; break; }
}
if (!moduleCode) throw new Error('early settlement module not found');

const inst = JSON.parse(fs.readFileSync('tools/real-c1.json', 'utf8'));
function pad2(n) { return String(n).padStart(2, '0'); }
function fmt(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
const store = {};
function clone(v) { return JSON.parse(JSON.stringify(v)); }

const ctx = {
  console,
  setTimeout: () => 0,
  clearTimeout: () => {},
  localStorage: {
    getItem: k => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  },
  safeParse(raw, fallback) { try { return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; } },
  installments: [inst],
  merchants: [],
  accounts: [],
  arabonSales: [],
  transactions: [],
  receiptSeq: 0,
  currentSession: null,
  isAdminSession: () => true,
  logAudit() {},
  saveData() {},
  showToast() {},
  showError() {},
  renderInstallments() {},
  renderTransactions() {},
  renderDashboard() {},
  renderAccounts() {},
  syncArabonArchive() {},
  todayLocalKey: () => '2026-11-25',
  localDateKey: d => fmt(new Date(d)),
  confirm: () => true,
  prompt: () => '',
  document: {
    readyState: 'loading',
    addEventListener() {},
    getElementById: () => null,
    createElement: () => ({ id: '', style: {}, innerHTML: '', remove() {} }),
    body: { appendChild() {} }
  },
  settlementEvents: [],
  settlementLedger: [],
  BusinessLogic: {
    isDateLocked: () => false,
    splitSumValid: () => true,
    splitLegAccountsValid: () => true,
    defaultAccountId: () => 1,
    nextReceiptNo: () => 'R-TEST',
    postTransaction: o => clone(o),
    createInstallment: () => ({ success: true, installmentId: null }),
    recordInstallmentPayment: () => ({ success: true }),
    recordSlotPayment: () => ({ success: true }),
    deleteInstallmentPayment: () => ({ success: true }),
    editInstallment: () => ({ success: true }),
    deleteInstallment: () => ({ success: true })
  }
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(moduleCode, ctx, { filename: 'es-module.js' });

const q = ctx.esQuote(inst, '2026-11-25');
const debit = q.final + q.deferred;
const credit = q.remainingInstallments + q.accrued + q.fees;
const out = {
  ok: q.ok, reason: q.reason,
  remainingInstallments: q.remainingInstallments,
  principal: q.principal,
  accrued: q.accrued,
  futureExcluded: q.futureExcluded,
  deferred: q.deferred,
  final: q.final,
  debit, credit, diff: debit - credit,
  tied: Math.abs(debit - credit) <= 0.01
};
console.log(JSON.stringify(out, null, 2));
if (!q.ok || !out.tied) process.exit(1);
