(function () {
  var BL = BusinessLogic;
  return installments.map(function (i) {
    var sched = getInstSchedule(i);
    var paid = paidScheduleSlots(sched).reduce(function (s, x) { return s + (Number(x.paidAmount) || 0); }, 0);
    var payTx = transactions.filter(function (t) { return t.instId == i.id && t.type === 'payment_in'; }).reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0);
    var rows = buildComprehensiveRows(i.merchantId).filter(function (r) { return (r.desc || '').indexOf('عقد') >= 0 || (r.desc || '').indexOf('مقدم') >= 0; });
    return { no: i.contractNo || i.id, productPrice: i.purchasePrice, discount: i.discount, up: i.paidUpfront || 0,
      total: i.totalAfterInterest, remain: i.remainingBalance, rate: i.interestRate, months: i.numInstallments,
      monthly: i.monthlyAmount, schedSum: sched.reduce(function (s, x) { return s + (Number(x.amount) || 0); }, 0),
      schedPaid: +paid.toFixed(2), payTxSum: +payTx.toFixed(2), date: i.date,
      rows: rows.map(function (r) { return r.desc + ' | D' + r.debit + ' C' + r.credit; }) };
  });
})()
