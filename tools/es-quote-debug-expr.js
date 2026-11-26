(function () {
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmt(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function addMonths(s, n) { var p = String(s).split('-').map(Number); return fmt(new Date(p[0], p[1] - 1 + n, p[2])); }
  function r2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  var months = 12, principal = 12000, upfront = 0, ratePct = 10;
  var total = r2(principal * (1 + ratePct / 100));
  var monthly = r2(total / months);
  var firstDue = '2026-08-15';
  var paidThrough = 3;
  var schedule = [], remaining = 0;
  for (var i = 0; i < months; i++) {
    var due = addMonths(firstDue, i);
    var amount = i === months - 1 ? r2(total - monthly * (months - 1)) : monthly;
    var paid = i < paidThrough;
    schedule.push({ id: 's' + (i + 1), dueDate: due, amountDue: amount, isPaid: paid, paidAmount: paid ? amount : 0, paidDate: paid ? due : null });
    if (!paid) remaining = r2(remaining + amount);
  }
  var c = {
    id: 900011, contractNo: 'TEST-ES-UI-11', merchantId: 1, productId: 'p1', employeeId: 1,
    deviceName: 'هاتف اختبار', date: '2025-12-15', firstDueDate: firstDue,
    purchasePrice: r2(principal + upfront), paidUpfront: upfront, totalAfterInterest: total,
    monthlyAmount: monthly, numInstallments: months, remainingBalance: remaining,
    schedule: schedule, isPaid: false, contractStatus: 'ACTIVE', scheduleVersion: 1,
    settlementBasis: null
  };
  var q = esQuote(c, '2026-11-26');
  return { ok: q.ok, reason: q.reason, date: q.date, principal: q.principal, accrued: q.accrued, futureExcluded: q.futureExcluded, final: q.final, remainingInstallments: q.remainingInstallments, expected: q.expected, unpaidContract: q.unpaidContract };
})()
