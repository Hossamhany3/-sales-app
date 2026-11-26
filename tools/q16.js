(function () {
  var ids = [1795106167761, 1795106193859];
  return {
    accounts: accounts.map(a => ({ id: a.id, name: a.name, type: a.type, balance: a.balance })),
    used: ids.map(id => { var a = accounts.find(x => x.id == id); return { id: id, name: a && a.name, type: a && a.type }; }),
    liquidity: +getCashLiquidity().toFixed(2),
    instRemainSum: +installments.reduce((s, i) => s + installmentRemaining(i), 0).toFixed(2),
    scheduleRemainSum: +installments.reduce((s, i) => {
      var sch = getInstSchedule(i), m = Number(i.monthlyAmount) || 0;
      return s + sch.reduce((a, x) => a + Math.max(m - (Number(x.paidAmount) || 0), 0), 0);
    }, 0).toFixed(2)
  };
})()
