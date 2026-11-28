// يُقيَّم داخل WebView عبر tools/cdp-eval.js — لا يعدّل أي بيانات.
(function () {
  var evs = (typeof settlementEvents !== 'undefined' && settlementEvents) || [];
  var arr = (typeof installments !== 'undefined' && Array.isArray(installments)) ? installments : [];
  var settled = arr.filter(function (i) { return i && (i.contractStatus === 'CLOSED_EARLY' || i.settlement); });
  var settleSrc = typeof window.esSettle === 'function' ? String(window.esSettle) : '';
  return JSON.stringify({
    events: evs.length,
    count: arr.length,
    settledCount: settled.length,
    activeSample: arr.slice(0, 2).map(function (i) {
      return {
        no: i.contractNo, status: i.contractStatus, remaining: i.remainingBalance,
        total: i.totalAfterInterest, purchase: i.purchasePrice, upfront: i.paidUpfront
      };
    }),
    cardCss: !!document.getElementById('esCardsCss'),
    discountAdminOnly: settleSrc.indexOf('discount_admin_only') !== -1,
    reasonRequired: settleSrc.indexOf('adjustment_reason_required') !== -1,
    safeCap: settleSrc.indexOf('large_adjustment_confirm_required') !== -1,
    roles: typeof window.esRole === 'function' && typeof window.esCan === 'function',
    auditFilters: !!document.getElementById('auditLogUser') && !!document.getElementById('auditLogFrom'),
    bankReconciliation: typeof window.__openBankReconciliation === 'function' && typeof window.esReadBankFile === 'function',
    trialBalanceReport: typeof window.esShowTrialBalanceReport === 'function' && typeof window.esCompany === 'function',
    backups: typeof window.esListBackups === 'function' && typeof window.esRestoreBackup === 'function',
    viewport: {
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    },
    tb: window.BusinessLogic.buildTrialBalance().totals,
    legacyTb: (typeof window.__legacyBuildTrialBalance === 'function'
      ? window.__legacyBuildTrialBalance() : window.BusinessLogic.buildTrialBalance()).totals,
    glUiActive: !!(window.__glUiAdapter && window.__glUiAdapter.active === true),
    correction: window.__contractSalesCorrection || null,
    capitalCorrection: window.__openingStockCapitalCorrection || null
  });
})()
