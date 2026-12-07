const fs = require('fs');
const { spawnSync } = require('child_process');
const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
// شاشة الموظفين انتقلت إلى الجسر: أدوار الموظف تُرسم هناك لا في index.html
const bridgePath = 'android-apk/www/bridge.js';
const bridgeHtml = fs.existsSync(bridgePath) ? fs.readFileSync(bridgePath, 'utf8') : '';
const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let m, i = 0, bad = 0;
while ((m = re.exec(html))) {
  i++;
  const f = `C:/Users/TECH FAZ/AppData/Local/Temp/opencode/es-bundle-${i}.js`;
  fs.writeFileSync(f, m[1], 'utf8');
  const r = spawnSync('node', ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    console.log(`SCRIPT ${i} FAILED`);
    console.log((r.stderr || '').split('\n').slice(0, 12).join('\n'));
  }
}
console.log(`checked ${i} scripts, failed ${bad}`);
console.log('esReady', html.includes('window.__esReady = true'));
console.log('settleFn', html.includes('window.settleInstallmentFull = async function'));
console.log('closedStatus', html.includes("inst.contractStatus = 'CLOSED_EARLY'"));
console.log('retiredModule', html.includes('__reducingReady'));
console.log('editableAmount', html.includes('id="esAmount"'));
console.log('noFeesRow', !html.includes("row('رسوم أخرى'"));
console.log('cardButtons', html.includes('es-settle-card') && html.includes('es-action-cards'));
const markers = {
  auditActor: html.includes("actor: ((typeof currentSession"),
  auditFilters: html.includes('id="auditLogUser"') && html.includes('id="auditLogFrom"') && html.includes('id="auditLogTo"'),
  auditFilteredExport: html.includes('window.__auditFiltered = items') && html.includes('window.__auditFiltered.length'),
  roles: html.includes('window.esRole = esRole')
    && ((html.includes('value="collector"') && html.includes('value="viewer"'))
      || ((bridgeHtml.includes('value="collector"') || bridgeHtml.includes("value: 'collector'"))
        && (bridgeHtml.includes('value="viewer"') || bridgeHtml.includes("value: 'viewer'")))),
  bankReconciliation: html.includes('window.__openBankReconciliation') && html.includes('window.__esBankRun') && html.includes('window.esReadBankFile'),
  trialBalanceReport: html.includes("kind === 'trialbalance'") && html.includes('window.esShowTrialBalanceReport'),
  reportPrintExport: html.includes('window.esPrintReport') && html.includes('window.esExportReportCsv')
    && html.includes('window.esSetCompanyName') && html.includes('esc(esCompany())'),
  autoBackups: html.includes('ES_BACKUP_PREFIX') && html.includes("before_settlement_") && html.includes("before_reversal_"),
  safeCap: html.includes('large_adjustment_confirm_required') && html.includes('الحد الآمن للتعديل'),
  settlementMethods: html.includes('/* settlement-methods-v1: actuarial / rule78 / simple daily */')
    && html.includes('id="esMethod"')
    && html.includes('window.esSettlementMethods = ES_SETTLEMENT_METHODS')
    && html.includes('method_requires_regular_schedule')
    && html.includes('سداد جزئي في القسط المستحق')
    && html.includes('esMethodHint')
    && html.includes("row('طريقة الحساب'"),
  compactCardsCss: html.includes('.es-mini-card{') && html.includes('min-height:32px'),
  payrollStatement: html.includes("var CARD_ID = 'payrollStatementCard';")
    && html.includes("var STATUS_ID = 'payrollStatementStatus';")
    && html.includes('window.esApprovePayrollStatement = async function')
    && html.includes('window.esPrintApprovedPayrollStatement = function')
    && html.includes('commission_statement_approve')
    && html.includes('await saveData();'),
  themeMode: html.includes('<style id="themeLightCss">')
    && html.includes('html[data-theme=""]')
    && html.includes("localStorage.getItem('themeMode') || 'dark'")
    && html.includes('window.__themeModeReady = true'),
  dashboardDirection: html.includes('<style id="dashboardDirectionCss">')
    && html.includes('/* dashboard-direction-v1:')
    && html.includes('#dashboard .cc-kpi-row .stat-card > .value')
    && html.includes('#ccDataSummary > div > div:last-child')
    && html.includes('#ccRecentActivity strong'),
  wholeNumberDisplay: html.includes('<script id="wholeNumberDisplayRuntime">')
    && html.includes('window.__wholeNumberDisplayReady = true')
    && html.includes("new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 })")
    && html.includes("setTxt('ccCash', (fin.liquid != null ? fin.liquid : fin.cash).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج')"),
  treasuryTransactionDisplay: html.includes('/* whole-number-display-v2: grouped display for toFixed(0) labels */')
    && html.includes("dayTotal.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</span>'")
    && html.includes("sign + t.amount.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</strong>'")
    && html.includes("totalBank.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</div></div>'")
    && html.includes("bal.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ج</div>'"),
  reportAccountDisplay: html.includes('window.__esReportAccountCode = reportAccountCode')
    && html.includes("if (type === 'cash') prefix = '111-CASH';")
    && html.includes("rows.push([reportAccountCode(l), l.name || '', money(l.debit || 0), money(l.credit || 0)]);"),
  coaAccountCodes: html.includes('esc(window.__esReportAccountCode(n))')
    && html.includes('esc(window.__esReportAccountCode(l))')
    && html.includes('rows.push([window.__esReportAccountCode(l), l.name, '),
  coaGroupsOnly: html.includes('return tb.tree.filter(n => n.level <= 2).map(n => {')
    && html.includes('const treeRows = tb.tree.filter(n => n.level <= 2).map(n => {')
    && html.includes('🌳 الهيكل (المجموعات فقط)'),
  arGapCorrection: html.includes('installment-ar-gap-correction|1795972464571|v1')
    && html.includes('function arGapCorrectionPlan()')
    && html.includes('window.__installmentArGapCorrection')
    && html.includes('installment_ar_gap_correction_failed'),
  arGapCogsCorrection: html.includes('installment-ar-gap-cogs-correction|1795972464571|v1')
    && html.includes('function arGapCogsCorrectionPlan()')
    && html.includes('window.__installmentArGapCogsCorrection')
    && html.includes('installment_ar_gap_cogs_correction_failed'),
  installmentAutoJournal: html.includes("wrapMethod('createInstallment'")
    && html.includes('function recordInstallmentSale')
    && html.includes("sourceType: 'installment_sale'")
    && html.includes("sourceType: 'installment_cogs'")
    && html.includes("var autoGlByEntry = {};"),
  neonLoanTheme: html.includes('<style id="neonLoanThemeCss">')
    && html.includes('[data-color="neonLoan"]')
    && html.includes('html[data-theme=""][data-color="neonLoan"]')
    && html.includes("onclick=\"setColorTheme('neonLoan')\"")
    && html.includes('Neon Arabic Loan Management Dashboard')
    && html.includes("neonLoan: { light: '#F8FAFC', dark: '#000819' }")
    && html.includes('window.__neonThemeReady = true'),
  modulePermissions: html.includes('<style id="modulePermissionsCss">')
    && html.includes('/* module-permissions-v1: per-employee function use matrix */')
    && html.includes('window.__modulePermissionsReady = true')
    && html.includes("'employeeFunctionUse:' + emp")
    && html.includes('module-permissions-v1: every module is readable')
};
Object.keys(markers).forEach(k => {
  console.log(k, markers[k]);
  if (!markers[k]) bad++;
});
process.exit(bad ? 1 : 0);
