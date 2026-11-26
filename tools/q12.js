(function () {
  var all = buildGeneralStatementRows();
  var td = all.reduce(function (s, r) { return s + (r.debit || 0); }, 0);
  var tc = all.reduce(function (s, r) { return s + (r.credit || 0); }, 0);
  var finalBal = tc - td;
  var pending = statementPendingAmount();
  var liq = getCashLiquidity();
  var bySection = {};
  all.forEach(function (r) {
    var k = (r.desc || '').split(' | ')[0].split(' - ')[0];
    if (!bySection[k]) bySection[k] = { d: 0, c: 0, n: 0 };
    bySection[k].d += r.debit || 0; bySection[k].c += r.credit || 0; bySection[k].n++;
  });
  var instPart = { remaining: installments.reduce(function (s, i) { return s + installmentRemaining(i); }, 0),
    upfront: installments.reduce(function (s, i) { return s + (i.paidUpfront || 0); }, 0),
    paid: installments.reduce(function (s, i) { return s + paidScheduleSlots(getInstSchedule(i)).reduce(function (a, x) { return a + x.paidAmount; }, 0); }, 0) };
  var arb = arabonSales.map(function (a) { return { id: a.id, name: merchants.find(function (m) { return m.id == a.merchantId; })?.name, sell: a.sellPrice, dep: a.depositAmount, rem: a.remainingAmount, paid: a.isPaid }; });
  return { rows: all.length, totalDebit: +td.toFixed(2), totalCredit: +tc.toFixed(2), finalBal: +finalBal.toFixed(2),
    pending: +pending.toFixed(2), liquidity: +liq.toFixed(2), bridgeDiff: +(finalBal + pending - liq).toFixed(2),
    bySection: bySection, instPart: instPart, arabon: arb,
    BL_liqTotal: +BusinessLogic.liquidTotals().total.toFixed(2) };
})()
