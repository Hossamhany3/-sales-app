(function () {
  renderInstallments();
  var bars = document.querySelectorAll('.inst-actionbar');
  var barHtml = Array.prototype.map.call(bars, function (b) { return b.innerHTML; }).join('');
  var pdfBtns = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
    return (b.getAttribute('onclick') || '').indexOf('printInstallmentMergedPDF(') >= 0;
  });
  var settleBtns = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
    return (b.getAttribute('onclick') || '').indexOf('settleInstallmentFull(') >= 0;
  });
  return {
    ready: window.__esReady === true,
    bars: bars.length,
    pdfButtons: pdfBtns.length,
    barHasPdfCall: barHtml.indexOf('printInstallmentMergedPDF(') >= 0,
    barHasPdfLabel: barHtml.indexOf('📋 PDF') >= 0,
    settleButtons: settleBtns.length
  };
})()
