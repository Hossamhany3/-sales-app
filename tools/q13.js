(function () {
  var tb = BusinessLogic.buildTrialBalance();
  var all = buildGeneralStatementRows();
  var td = all.reduce(function (s, r) { return s + (r.debit || 0); }, 0);
  var tc = all.reduce(function (s, r) { return s + (r.credit || 0); }, 0);
  var finalBal = tc - td, pending = statementPendingAmount(), liq = getCashLiquidity();
  var commLeaf = tb.leaves.filter(function (l) { return l.code === '213-COMM'; });
  var openLeaf = tb.leaves.filter(function (l) { return l.code === '313-OPEN'; });
  return {
    tb: { debit: +tb.totals.debit.toFixed(2), credit: +tb.totals.credit.toFixed(2), difference: +tb.totals.difference.toFixed(2),
      explained: +tb.totals.explained.toFixed(2), unexplained: +tb.totals.unexplained.toFixed(2), balanced: tb.totals.balanced,
      liabilities: +tb.summary.liabilities.toFixed(2), assets: +tb.summary.assets.toFixed(2), capital: +tb.summary.capital.toFixed(2), netProfit: +tb.summary.netProfit.toFixed(2) },
    comm213: commLeaf.length ? { debit: commLeaf[0].debit, credit: commLeaf[0].credit } : null,
    plug313: openLeaf.length ? { debit: openLeaf[0].debit, credit: openLeaf[0].credit } : 'لا يوجد سطر موازنة (ممتاز)',
    statement: { totalDebit: +td.toFixed(2), totalCredit: +tc.toFixed(2), finalBal: +finalBal.toFixed(2), pending: +pending.toFixed(2),
      liquidity: +liq.toFixed(2), bridgeDiff: +(finalBal + pending - liq).toFixed(2), bridgeOk: Math.abs(finalBal + pending - liq) < 0.01 }
  };
})()
