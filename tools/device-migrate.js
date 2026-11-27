// Runs the dormant migration only after reconciliation allowed it.
// Usage: node tools/cdp-eval.js tools/device-migrate.js
(async function () {
  var recon = window.__runAccountingReconciliation();
  if (!recon.migrationAllowed) {
    return { ran: false, reason: 'reconciliation_not_allowed', stop: recon.stop,
      unexplained: recon.unexplained, issues: recon.issues.map(function (i) { return i.code; }) };
  }
  var added = await window.__runAccountingMigration();
  var s = window.Accounting.stores();
  var after = window.__runAccountingReconciliation();
  return {
    ran: true, coaRowsAdded: added,
    marker: localStorage.getItem('__accounting_migration_snapshot_v1__') ? 'set' : 'missing',
    stores: { coa: s.coa.length, je: s.je.length, jl: s.jl.length,
      gl: s.gl.length, meta: s.meta.length },
    reconciliation: { stop: after.stop, migrationAllowed: after.migrationAllowed,
      unexplained: after.unexplained, glBalanced: after.glBalanced,
      issues: after.issues.map(function (i) { return i.code; }) }
  };
})()
