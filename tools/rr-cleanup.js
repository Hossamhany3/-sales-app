// CDP expression: remove all trial data created for the reducing-installment test.
// Pipe this file to tools/cdp-eval.js after the trial verification is complete.
(async function () {
  var contractIds = [1795564653796, 1795564701926];
  var testProductId = 999999001;
  var testMerchantId = 999999002;
  var baseline = {
    syncEnabled: localStorage.getItem('syncEnabled'),
    lastPush: localStorage.getItem('__lastSnapshotPushAt'),
    cursor: localStorage.getItem('syncCursor'),
    products: products.length,
    transactions: transactions.length,
    installments: installments.length,
    arabon: arabonSales.length,
    accounts: accounts.length,
    auditLog: auditLog.length
  };

  function hasTestMark(v) {
    return /TEST-RR|TEST-ACC|TEST-SET|TEST reversal|TEST discount|TEST correction/.test(String(v == null ? '' : v));
  }

  products = products.filter(function (p) {
    return p && p.id != testProductId && !hasTestMark(p.name);
  });
  merchants = merchants.filter(function (m) {
    return m && m.id != testMerchantId && !hasTestMark(m.name);
  });
  installments = installments.filter(function (i) {
    return i && contractIds.indexOf(i.id) < 0 && !hasTestMark(i.contractNo) && !hasTestMark(i.deviceName);
  });
  transactions = transactions.filter(function (t) {
    return t && contractIds.indexOf(t.instId) < 0 && !hasTestMark(t.sourceId) && !hasTestMark(t.notes);
  });
  stockMovements = stockMovements.filter(function (s) {
    return s && s.productId != testProductId && contractIds.indexOf(s.instId) < 0 && !hasTestMark(s.notes) && !hasTestMark(s.imei);
  });
  auditLog = auditLog.filter(function (a) {
    return a && contractIds.indexOf(a.refId) < 0 && !hasTestMark(JSON.stringify(a));
  });

  installmentLedger = [];
  installmentEvents = [];
  contractAudit = [];

  await saveData();
  localStorage.setItem('syncOutbox', '[]');
  // Original device value captured before the trial was disabled locally.
  localStorage.setItem('syncEnabled', '1');

  return JSON.stringify({
    before: baseline,
    after: {
      syncEnabled: localStorage.getItem('syncEnabled'),
      outbox: JSON.parse(localStorage.getItem('syncOutbox') || '[]').length,
      lastPush: localStorage.getItem('__lastSnapshotPushAt'),
      cursor: localStorage.getItem('syncCursor'),
      products: products.length,
      transactions: transactions.length,
      installments: installments.length,
      arabon: arabonSales.length,
      accounts: accounts.length,
      ledger: installmentLedger.length,
      events: installmentEvents.length,
      contractAudit: contractAudit.length,
      auditLog: auditLog.length
    },
    realArabon: (function () {
      var a = arabonSales.find(function (x) { return x && x.id == 1795107497825; });
      return !!a && !!a.isPaid && !!a.archived;
    })(),
    noTestRows: {
      products: !products.some(function (p) { return hasTestMark(p.name); }),
      merchants: !merchants.some(function (m) { return hasTestMark(m.name); }),
      installments: !installments.some(function (i) { return hasTestMark(i.contractNo) || hasTestMark(i.deviceName); }),
      transactions: !transactions.some(function (t) { return hasTestMark(t.sourceId) || hasTestMark(t.notes); }),
      stock: !stockMovements.some(function (s) { return hasTestMark(s.notes) || hasTestMark(s.imei); })
    }
  });
})()
