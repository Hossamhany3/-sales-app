(async () => {
  const res = {};
  const t0 = performance.now();
  await saveData();
  res.saveDataMs = +(performance.now() - t0).toFixed(1);
  const t1 = performance.now();
  JSON.stringify(snapshotAll());
  res.snapStringifyMs = +(performance.now() - t1).toFixed(1);
  res.counts = { products: products.length, merchants: merchants.length, transactions: transactions.length,
    installments: installments.length, accounts: accounts.length, employees: employees.length,
    stockMovements: stockMovements.length, arabonSales: arabonSales.length, merchants_ok: merchants.length };
  let total = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); total += (k.length + (localStorage.getItem(k) || '').length) * 2; }
  res.totalMB = +(total / 1048576).toFixed(2);
  const id = window.createBackup('فحص أداء');
  res.backupsAfterCreate = (backups || []).length;
  res.backupsKeyKB = Math.round(((localStorage.getItem('backups') || '').length * 2) / 1024);
  await window.deleteBackup(id);
  await new Promise(r => setTimeout(r, 300));
  res.backupsAfterDelete = (backups || []).length;
  try { res.errorLog = JSON.parse(localStorage.getItem('errorLog') || '[]').slice(0, 2); } catch (e) {}
  return res;
})()
