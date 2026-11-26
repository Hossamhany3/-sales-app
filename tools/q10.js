(function () {
  var BL = BusinessLogic;
  var accrued = getTotalCommissions({ from: null, to: null });
  var payouts = transactions.filter(function (t) { return t.sourceType === 'commission_payout'; });
  var paid = payouts.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0);
  var expensesAll = transactions.filter(function (t) { return t.type === 'expense'; }).reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0);
  var expensesNoComm = transactions.filter(function (t) { return t.type === 'expense' && t.sourceType !== 'commission_payout'; }).reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0);
  return { accruedCommissions: +accrued.toFixed(2), commissionPayoutsSum: +paid.toFixed(2), unpaidCommissions: +(accrued - paid).toFixed(2),
    payouts: payouts.map(function (t) { return { amount: t.amount, notes: t.notes, date: t.date, sourceId: t.sourceId }; }),
    expensesAll: +expensesAll.toFixed(2), expensesNoComm: +expensesNoComm.toFixed(2),
    expenseTypes: (function () { var m = {}; transactions.filter(function (t) { return t.type === 'expense'; }).forEach(function (t) { var k = t.sourceType || '-'; m[k] = (m[k] || 0) + t.amount; }); return m; })()
  };
})()
