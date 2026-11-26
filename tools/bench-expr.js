(function () {
  function t(fn) { var a = performance.now(); try { fn(); } catch (e) { } return Math.round((performance.now() - a) * 10) / 10; }
  var out = {};
  out.nodes = document.getElementsByTagName('*').length;
  out.htmlKB = Math.round(document.documentElement.outerHTML.length / 1024);
  out.scripts = document.scripts.length;
  out.counts = {
    transactions: (window.transactions || []).length,
    auditLog: (window.auditLog || []).length,
    installments: (window.installments || []).length,
    products: (window.products || []).length,
    merchantSales: (window.merchantSales || []).length
  };
  out.lsKB = Math.round((function () { var s = 0; for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); s += (k.length + (localStorage.getItem(k) || '').length) * 2; } return s / 1024; })() * 10) / 10;

  out.serializeMs = t(function () {
    var n = 0;
    ['products', 'merchants', 'transactions', 'installments', 'merchantSales', 'merchantPayments', 'merchantPurchases', 'partners', 'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses', 'auditLog'].forEach(function (k) { n += JSON.stringify(window[k] || []).length; });
    window.__benchBytes = n;
  });
  out.snapshotMs = t(function () { if (typeof snapshotAll === 'function') window.__snap = snapshotAll(); });
  out.saveDataMs = t(function () { if (typeof saveData === 'function') saveData(); });
  out.renderDashboard = t(function () { if (typeof renderDashboard === 'function') renderDashboard(); });
  out.renderTransactions = t(function () { if (typeof renderTransactions === 'function') renderTransactions(); });
  out.renderAllViews = t(function () { if (typeof refreshAllViews === 'function') refreshAllViews(); });
  out.domRows = document.querySelectorAll('#transactionsBody tr, #productsBody tr, #merchantsBody tr').length;
  out.timers = out.saveDataMs;
  out.memMB = (performance.memory && Math.round(performance.memory.usedJSHeapSize / 1048576)) || null;
  return out;
})()
