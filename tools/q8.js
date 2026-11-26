(function () {
  var BL = BusinessLogic;
  var tb = BL.buildTrialBalance();
  var liq = BL.liquidTotals();
  var accs = accounts.map(function (a) { return { name: a.name, type: a.type, bal: +(BL.accountBalance(a.id)).toFixed(2) }; });
  var accSum = accs.reduce(function (s, a) { return s + a.bal; }, 0);
  var merchantsDiag = merchants.map(function (m) {
    var parts = BL.merchantBalanceParts(m.id);
    var comp = buildComprehensiveRows(m.id);
    var compSum = comp.reduce(function (s, r) { return s + (r.debit || 0) - (r.credit || 0); }, 0);
    var simple = merchantSales.filter(function (x) { return x.merchantId == m.id; }).reduce(function (s, x) { return s + (x.sellPrice || 0) * (x.quantity || 1); }, 0)
      - merchantPayments.filter(function (x) { return x.merchantId == m.id; }).reduce(function (s, x) { return s + (x.amount || 0); }, 0)
      - merchantPurchases.filter(function (x) { return x.merchantId == m.id; }).reduce(function (s, x) { return s + (x.costPrice || 0) * (x.quantity || 1); }, 0)
      + merchantPaymentsOut.filter(function (x) { return x.merchantId == m.id; }).reduce(function (s, x) { return s + (x.amount || 0); }, 0);
    return {
      name: m.name,
      partsBalance: +parts.balance.toFixed(2),
      parts: { sales: +parts.totalSales.toFixed(2), purchases: +parts.totalPurchases.toFixed(2), payments: +parts.totalPayments.toFixed(2), paymentsOut: +parts.totalPaymentsOut.toFixed(2) },
      statementRowsSum: +simple.toFixed(2),
      compRows: comp.length,
      compSum: +compSum.toFixed(2),
      diffPartsVsStatement: +(parts.balance - simple).toFixed(2),
      diffCompVsStatement: +(compSum - simple).toFixed(2)
    };
  });
  var instRemain = installments.reduce(function (s, i) { return s + (Number(i.remainingBalance) || 0); }, 0);
  return {
    tb: { debit: +tb.totals.debit.toFixed(2), credit: +tb.totals.credit.toFixed(2), difference: +tb.totals.difference.toFixed(2),
          explained: +tb.explained.toFixed(2), unexplained: +tb.totals.unexplained.toFixed(2), balanced: tb.totals.balanced,
          summary: tb.summary },
    liq: { cash: +liq.cash.toFixed(2), bank: +liq.bank.toFixed(2), vodafone: +liq.vodafone.toFixed(2), total: +liq.total.toFixed(2) },
    accs: accs, accSum: +accSum.toFixed(2), liqVsAccSum: +(liq.total - accSum).toFixed(2),
    capital: { openingLiquid: +BL.openingLiquid().toFixed(2), openingCapital: openingCapital },
    stock: +BL.stockValue().toFixed(2),
    custRecv: +BL.receivablesTotal().toFixed(2), instRemainingSum: +instRemain.toFixed(2),
    merchantsDiag: merchantsDiag
  };
})()
