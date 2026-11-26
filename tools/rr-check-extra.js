(function () {
  var extra = transactions.filter(function (t) {
    var s = String(t.sourceId || '') + ' ' + String(t.notes || '') + ' ' + String(t.type || '');
    return /TEST-|sync|DOWNLOAD|RESTORE|snapshot/i.test(s);
  }).map(function (t) {
    return { id: t.id, type: t.type, sourceType: t.sourceType, sourceId: t.sourceId, notes: String(t.notes || '').slice(0, 140), date: t.date, amount: t.amount };
  });
  return JSON.stringify({
    count: transactions.length,
    extra: extra,
    lastFive: transactions.slice(-5).map(function (t) {
      return { id: t.id, type: t.type, sourceType: t.sourceType, sourceId: t.sourceId, notes: String(t.notes || '').slice(0, 140), date: t.date, amount: t.amount };
    })
  });
})()
