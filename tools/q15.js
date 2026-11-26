(function () {
  var inst = installments.find(i => (i.contractNo || i.id) == 5);
  if (!inst) return { error: 'no contract 5' };
  var m = merchants.find(x => x.id == inst.merchantId);
  var p = products.find(x => x.id == inst.productId);
  var sch = getInstSchedule(inst);
  var paidSlots = paidScheduleSlots(sch);
  var payTx = transactions.filter(t => t.instId == inst.id && t.type === 'payment_in')
    .map(t => ({ id: t.id, amount: t.amount, date: t.date, sourceType: t.sourceType, slotIndex: t.slotIndex, notes: t.notes, accountId: t.accountId }));
  var upTx = payTx.filter(t => t.sourceType !== 'installment_payment');
  var instTx = payTx.filter(t => t.sourceType === 'installment_payment');
  var custRows = buildComprehensiveRows(inst.merchantId);
  var cd = custRows.reduce((s, r) => s + (r.debit || 0), 0);
  var cc = custRows.reduce((s, r) => s + (r.credit || 0), 0);
  var genRows = buildGeneralStatementRows().filter(r => (r.desc || '').indexOf((p && p.name) || inst.deviceName || '###') >= 0 || (r.desc || '').indexOf('عقد رقم ' + inst.id) >= 0);
  var all = buildGeneralStatementRows();
  var td = all.reduce((s, r) => s + (r.debit || 0), 0);
  var tc = all.reduce((s, r) => s + (r.credit || 0), 0);
  var liq = getCashLiquidity(), pending = statementPendingAmount();
  return {
    contract: { id: inst.id, no: inst.contractNo, date: inst.date, customer: m && m.name, customerId: inst.merchantId,
      product: p && p.name, purchasePrice: inst.purchasePrice, interestRate: inst.interestRate,
      totalAfterInterest: inst.totalAfterInterest, paidUpfront: inst.paidUpfront, numInstallments: inst.numInstallments,
      monthlyAmount: inst.monthlyAmount, firstDueDate: inst.firstDueDate, remainingBalance: inst.remainingBalance,
      schedSum: +sch.reduce((s, x) => s + (Number(x.amount) || inst.monthlyAmount), 0).toFixed(2),
      paidSum: +paidSlots.reduce((s, x) => s + (Number(x.paidAmount) || 0), 0).toFixed(2),
      check: { financed: +(Number(inst.totalAfterInterest) - Number(inst.paidUpfront)).toFixed(2),
        financedMinusPaid: +(Number(inst.totalAfterInterest) - Number(inst.paidUpfront) - paidSlots.reduce((s, x) => s + (Number(x.paidAmount) || 0), 0)).toFixed(2) },
      paidSlots: paidSlots.map(s => ({ index: s.index, amount: s.paidAmount, isPaid: !!s.isPaid, due: s.dueDate, paidDate: s.paidDate })) },
    upfrontTx: upTx, paymentTx: instTx,
    customerStatement: { customer: m && m.name, rows: custRows.length, totalDebit: +cd.toFixed(2), totalCredit: +cc.toFixed(2), closing: +(cd - cc).toFixed(2) },
    generalStatementRowsForContract: genRows.map(r => ({ date: r.date, desc: r.desc, debit: r.debit, credit: r.credit })),
    bridge: { totalDebit: +td.toFixed(2), totalCredit: +tc.toFixed(2), finalBal: +(tc - td).toFixed(2), pending: +pending.toFixed(2), liquidity: +liq.toFixed(2), bridgeDiff: +((tc - td) + pending - liq).toFixed(2) }
  };
})()
