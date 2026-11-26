(function () {
  renderInstallments();
  var html = document.getElementById('installmentsList').innerHTML;
  showAdvancedContractReport('reconciliation');
  var report = document.getElementById('rrReportOverlay');
  var reportText = report ? report.innerText : '';
  if (report) report.remove();
  var oldOnes = installments.filter(function (i) {
    return !i.interestMethod && String(i.id) !== '1795564653796' && String(i.id) !== '1795564701926';
  });
  return JSON.stringify({
    renderHasAccelerated: html.indexOf('__openAcceleratedPayment(') >= 0,
    renderHasSettlement: html.indexOf('__openEarlySettlement(') >= 0,
    renderHasStatusArabic: html.indexOf('🔄 مجدول') >= 0 || html.indexOf('🏁 تسوية مبكرة') >= 0,
    reportHasReconciliation: reportText.indexOf('إجمالي القيود') >= 0,
    reportHasBalanced: reportText.indexOf('متوازن') >= 0,
    oldContractsCount: oldOnes.length,
    oldContractsMigrated: oldOnes.some(function (i) { return i.interestMethod === 'reducing'; }),
    realArabonStillArchived: (function () {
      var a = arabonSales.find(function (x) { return x && x.id == 1795107497825; });
      return !!a && !!a.archived && !!a.isPaid;
    })(),
    counts: {
      products: products.length,
      transactions: transactions.length,
      installments: installments.length,
      arabon: arabonSales.length,
      accounts: accounts.length,
      ledger: installmentLedger.length,
      events: installmentEvents.length,
      audit: contractAudit.length
    },
    outbox: JSON.parse(localStorage.getItem('syncOutbox') || '[]').length,
    syncEnabled: localStorage.getItem('syncEnabled'),
    lastPush: localStorage.getItem('__lastSnapshotPushAt'),
    cursor: localStorage.getItem('syncCursor')
  });
})()
