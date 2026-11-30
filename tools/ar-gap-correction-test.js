// Verify the one-time contract-6 corrections: receivable amount, matching
// cost leg, durable post (save awaited), idempotency, and GL row pairs that tie.
// No store, file, or production data is modified.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'android-apk', 'www', 'index.html'), 'utf8');
const marker = '/* accounting-engine-1a:';
const markerAt = html.indexOf(marker);
if (markerAt < 0) throw new Error('accounting module not found in generated bundle');
const openAt = html.lastIndexOf('<script>', markerAt);
const closeAt = html.indexOf('</script>', markerAt);
if (openAt < 0 || closeAt < 0) throw new Error('accounting script anchors not found');
const moduleCode = html.slice(html.indexOf('>', openAt) + 1, closeAt);

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

const storage = {};
const context = {
  console: { log() {}, warn() {}, error() {} },
  localStorage: {
    getItem(key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null; },
    setItem(key, value) { storage[key] = String(value); },
    removeItem(key) { delete storage[key]; }
  },
  Date, Math, Number, String, Array, Object, JSON, Boolean, RegExp, Set,
  isFinite, parseInt, parseFloat, Error, Promise
};
context.window = context;
vm.createContext(context);

vm.runInContext(`
let chartOfAccounts = [];
let journalEntries = [];
let journalLines = [];
let generalLedger = [
  { id: 'gl-up-bank', accountCode: 'ACC-004', debit: 1000000, credit: 0,
    sourceType: 'installment', sourceId: '1795972464571~d80b61a27',
    operationType: 'upfront', entryId: 'je-up' },
  { id: 'gl-up-ar', accountCode: '115-AR', debit: 0, credit: 1000000,
    sourceType: 'installment', sourceId: '1795972464571~d80b61a27',
    operationType: 'upfront', entryId: 'je-up' }
];
let glMeta = [];
let accounts = [];
let transactions = [];
let stockMovements = [];
let merchantSales = [];
let merchantPurchases = [];
let partners = [];
let installments = [{ id: '1795972464571', contractNo: '6', remainingBalance: 16200, unitCost: 20020 }];
let arabonSales = [];
let openingCapital = 0;
let periodLockDate = null;
let saveCalls = 0;
let auditRows = [];
function saveData() { saveCalls += 1; return Promise.resolve(); }
function logAudit(action, area, ref, detail) { auditRows.push([action, ref, detail]); }
function isDateLocked() { return false; }
window.__testState = function () {
  return { saveCalls: saveCalls, auditRows: auditRows.slice(), gl: generalLedger };
};
`, context);

vm.runInContext(moduleCode, context);
const A = context.Accounting;

(async function run() {
  check('ar gap plan exported', typeof A.arGapCorrectionPlan === 'function'
    && A.AR_GAP_CORRECTION_KEY === 'installment-ar-gap-correction|1795972464571|v1');

  const plan = A.arGapCorrectionPlan();
  check('plan found the contract', !!plan && plan.sourceId === '1795972464571',
    JSON.stringify(plan && plan.sourceId));
  check('amount is remaining + upfront credit', !!plan && plan.amountMinor === 2620000,
    plan && String(plan.amountMinor));
  check('journal rows balanced', !!plan && plan.rows.length === 2
    && plan.rows[0].debit === 2620000 && plan.rows[1].credit === 2620000
    && plan.rows[0].debit === plan.rows[1].credit, JSON.stringify(plan && plan.rows));
  check('fixed source key', !!plan && plan.sourceKey === A.AR_GAP_CORRECTION_KEY,
    plan && plan.sourceKey);

  const opts = {
    sourceType: plan.sourceType,
    sourceId: plan.sourceId,
    operationType: plan.operationType,
    sourceKey: plan.sourceKey,
    date: plan.date,
    branch: 'MAIN',
    memo: 'test',
    actor: 'system',
    lines: plan.rows.map(function (r) {
      return { accountCode: r.accountCode, debit: r.debit / 100, credit: r.credit / 100 };
    })
  };
  const entry = await A.post(opts);
  const stateAfterPost = context.__testState();
  check('post awaited the durable save', stateAfterPost.saveCalls === 1, String(stateAfterPost.saveCalls));
  check('entry posted', !!entry && entry.status === 'posted', entry && entry.status);

  const gl = stateAfterPost.gl;
  const arDebit = gl.filter(function (r) {
    return r.accountCode === '115-AR' && r.debit === 2620000 && r.sourceType === 'installment-ar-gap-correction';
  }).reduce(function (s, r) { return s + r.debit; }, 0);
  const salesCredit = gl.filter(function (r) {
    return r.accountCode === '411-SAL' && r.credit === 2620000 && r.sourceType === 'installment-ar-gap-correction';
  }).reduce(function (s, r) { return s + r.credit; }, 0);
  check('GL has the AR debit and sales credit', arDebit === 2620000 && salesCredit === 2620000,
    arDebit + '/' + salesCredit);

  let duplicateRefused = false;
  try { await A.post(opts); } catch (e) { duplicateRefused = /duplicate_posting/.test(String((e && e.message) || e)); }
  check('duplicate posting refused', duplicateRefused);

  const replan = A.arGapCorrectionPlan();
  check('replan reads the posted GL, not the old gap', !!replan && replan.amountMinor === 2620000,
    replan && String(replan.amountMinor));
  check('posting audited', stateAfterPost.auditRows.some(function (r) {
    return r[0] === 'journal_posted' && String(r[2]).indexOf(A.AR_GAP_CORRECTION_KEY) >= 0;
  }), JSON.stringify(stateAfterPost.auditRows));

  check('cogs plan exported', typeof A.arGapCogsCorrectionPlan === 'function'
    && A.AR_GAP_COGS_CORRECTION_KEY === 'installment-ar-gap-cogs-correction|1795972464571|v1');

  const cogsPlan = A.arGapCogsCorrectionPlan();
  check('cogs amount is the contract unit cost', !!cogsPlan && cogsPlan.amountMinor === 2002000,
    cogsPlan && String(cogsPlan.amountMinor));
  check('cogs rows balanced', !!cogsPlan && cogsPlan.rows.length === 2
    && cogsPlan.rows[0].accountCode === '511-COGS' && cogsPlan.rows[0].debit === 2002000
    && cogsPlan.rows[1].accountCode === '114-INV' && cogsPlan.rows[1].credit === 2002000
    && cogsPlan.rows[0].debit === cogsPlan.rows[1].credit, JSON.stringify(cogsPlan && cogsPlan.rows));
  check('cogs fixed source key', !!cogsPlan && cogsPlan.sourceKey === A.AR_GAP_COGS_CORRECTION_KEY,
    cogsPlan && cogsPlan.sourceKey);

  const cogsOpts = {
    sourceType: cogsPlan.sourceType,
    sourceId: cogsPlan.sourceId,
    operationType: cogsPlan.operationType,
    sourceKey: cogsPlan.sourceKey,
    date: cogsPlan.date,
    branch: 'MAIN',
    memo: 'test cost',
    actor: 'system',
    lines: cogsPlan.rows.map(function (r) {
      return { accountCode: r.accountCode, debit: r.debit / 100, credit: r.credit / 100 };
    })
  };
  const cogsEntry = await A.post(cogsOpts);
  const stateAfterCogs = context.__testState();
  check('cogs post awaited the durable save', stateAfterCogs.saveCalls === 2, String(stateAfterCogs.saveCalls));
  check('cogs entry posted', !!cogsEntry && cogsEntry.status === 'posted', cogsEntry && cogsEntry.status);

  const glAfterCogs = stateAfterCogs.gl;
  const cogsDebit = glAfterCogs.filter(function (r) {
    return r.accountCode === '511-COGS' && r.debit === 2002000
      && r.sourceType === 'installment-ar-gap-cogs-correction';
  }).reduce(function (s, r) { return s + r.debit; }, 0);
  const invCredit = glAfterCogs.filter(function (r) {
    return r.accountCode === '114-INV' && r.credit === 2002000
      && r.sourceType === 'installment-ar-gap-cogs-correction';
  }).reduce(function (s, r) { return s + r.credit; }, 0);
  check('GL has the COGS debit and inventory credit', cogsDebit === 2002000 && invCredit === 2002000,
    cogsDebit + '/' + invCredit);

  let cogsDuplicateRefused = false;
  try { await A.post(cogsOpts); } catch (e) { cogsDuplicateRefused = /duplicate_posting/.test(String((e && e.message) || e)); }
  check('cogs duplicate posting refused', cogsDuplicateRefused);

  const cogsReplan = A.arGapCogsCorrectionPlan();
  check('cogs replan reads posted GL, not the old gap', !!cogsReplan && cogsReplan.amountMinor === 2002000,
    cogsReplan && String(cogsReplan.amountMinor));
  check('cogs posting audited', stateAfterCogs.auditRows.some(function (r) {
    return r[0] === 'journal_posted' && String(r[2]).indexOf(A.AR_GAP_COGS_CORRECTION_KEY) >= 0;
  }), JSON.stringify(stateAfterCogs.auditRows));

  console.log('\n' + passed + '/' + (passed + failed) + ' receivable-gap correction checks passed');
  if (failed) process.exitCode = 1;
})().catch(function (e) {
  console.error(e && e.stack || e);
  process.exitCode = 1;
});
