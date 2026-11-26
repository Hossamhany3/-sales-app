(function () {
  var out = installments.map(function (i) {
    var sch = getInstSchedule(i);
    return {
      id: i.id, contractNo: i.contractNo, customer: (typeof getCustomer === 'function' ? (getCustomer(i.customerId) || {}).name : (i.customerName || '')),
      customerId: i.customerId, product: i.productName || i.product, totalPrice: i.totalPrice,
      paidUpfront: i.paidUpfront, monthly: i.monthlyAmount || i.installmentAmount, months: i.months || i.installmentCount,
      startDate: i.startDate || i.firstInstallmentDate,
      remainingBalance: i.remainingBalance,
      remaining: (typeof installmentRemaining === 'function' ? +installmentRemaining(i).toFixed(2) : null),
      schedule: sch.map(function (s) { return { index: s.index, due: s.dueDate, amount: s.amount, paidAmount: s.paidAmount, paidDate: s.paidDate, status: s.status }; })
    };
  });
  return { count: installments.length, list: out };
})()
