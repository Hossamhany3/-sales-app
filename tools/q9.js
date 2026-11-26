(function () {
  var BL = BusinessLogic;
  var inc = computeIncomeStatement({ from: null, to: null });
  var perM = merchants.map(function (m) {
    var inst = installments.filter(function (i) { return i.merchantId == m.id; });
    var arb = arabonSales.filter(function (a) { return a.merchantId == m.id; });
    var remInst = inst.reduce(function (s, i) { return s + Math.max(Number(i.remainingBalance) || 0, 0); }, 0);
    var remArb = arb.reduce(function (s, a) {
      var t = BL.getArabonTotals ? BL.getArabonTotals(a) : null;
      return s + Math.max(Number(t ? t.remaining : (a.remainingAmount || 0)) || 0, 0);
    }, 0);
    var comp = buildComprehensiveRows(m.id);
    var compSum = comp.reduce(function (s, r) { return s + (r.debit || 0) - (r.credit || 0); }, 0);
    return { name: m.name, instCount: inst.length, arbCount: arb.length, remInst: +remInst.toFixed(2), remArb: +remArb.toFixed(2),
      expected: +(remInst + remArb).toFixed(2), compSum: +compSum.toFixed(2), diff: +(compSum - remInst - remArb).toFixed(2),
      instDetail: inst.map(function (i) { return { c: i.contractNo || i.id, total: i.totalAfterInterest, up: i.paidUpfront || 0, rem: i.remainingBalance, paid: i.isPaid, arb: !!arabonSales.find(function(a){ return a.instId == i.id; }) }; }) };
  });
  var health = null;
  try { health = (typeof runHealthChecks === 'function') ? runHealthChecks() : (BL.runHealthChecks ? BL.runHealthChecks() : null); } catch (e) { health = String(e); }
  return { inc: inc, perM: perM, health: health };
})()
