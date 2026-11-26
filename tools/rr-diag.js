(function () {
  renderInstallments();
  var bars = Array.prototype.slice.call(document.querySelectorAll('#installmentsList .inst-actionbar')).map(function (bar) {
    var card = bar.closest('.card');
    return {
      buttons: Array.prototype.slice.call(bar.querySelectorAll('button')).map(function (b) { return b.textContent.trim() + '|' + (b.getAttribute('onclick') || ''); }),
      badge: card && card.querySelector('.badge') ? card.querySelector('.badge').textContent.trim() : null,
      text: card ? card.innerText.slice(0, 220) : null
    };
  });
  showAdvancedContractReport('reconciliation');
  var rep = document.getElementById('rrReportOverlay');
  var reportInfo = rep ? { exists: true, text: rep.textContent.slice(0, 400), html: rep.innerHTML.slice(0, 400) } : { exists: false };
  if (rep) rep.remove();
  return JSON.stringify({
    bars: bars,
    report: reportInfo,
    testContracts: installments.filter(function (i) { return [1795564653796, 1795564701926].indexOf(i.id) >= 0; }).map(function (i) {
      return { id: i.id, contractNo: i.contractNo, status: i.contractStatus, isPaid: i.isPaid, method: i.interestMethod };
    }),
    stores: { ledger: installmentLedger.length, events: installmentEvents.length, audit: contractAudit.length }
  });
})()
