// Protected Phase 1د backfill on the live device (writes GL only from documented plans).
// Usage: node tools/cdp-eval.js tools/device-backfill.js
(async function () {
  var result = await window.__backfillAccountingGL();
  var A = window.Accounting;
  var s = A.stores();
  var tb = A.buildGLTrialBalance().totals;
  var recon = window.__runAccountingReconciliation();
  return {
    backfill: {
      added: result.added, skipped: result.skipped.length, plans: result.plans,
      before: result.before, after: result.after,
      reconcileOk: result.reconcile.ok, reconcileIssues: result.reconcile.issues
    },
    stores: { coa: s.coa.length, je: s.je.length, jl: s.jl.length,
      gl: s.gl.length, meta: s.meta.length },
    glTrialBalance: { debit: tb.debit, credit: tb.credit, difference: tb.difference,
      balanced: tb.balanced, reconciled: tb.reconciled },
    finalReconciliation: {
      stop: recon.stop, migrationAllowed: recon.migrationAllowed,
      unexplained: recon.unexplained, glBalanced: recon.glBalanced,
      issues: recon.issues.map(function (i) { return i.code + '@' + i.ref; }),
      expectedKeys: Object.keys(recon.expected).length,
      actualKeys: Object.keys(recon.actual).length
    }
  };
})()
