// Read-only Phase 1هـ verification: UI source, GL/legacy balances, reconciliation.
// Usage: node tools/cdp-eval.js tools/device-phase1e-verify.js
(function () {
  var ui = window.BusinessLogic.buildTrialBalance();
  var legacy = window.__legacyBuildTrialBalance ? window.__legacyBuildTrialBalance() : null;
  var recon = window.__runAccountingReconciliation();
  var A = window.Accounting;
  try { A.reconcile(); } catch (e) { }
  var gl = A.buildGLTrialBalance();
  return {
    adapter: window.__glUiAdapter || null,
    ui: {
      source: ui.source,
      totals: ui.totals,
      summary: ui.summary,
      income: ui.income,
      leaves: ui.leaves.length,
      tree: ui.tree.length,
      sampleLeaves: ui.leaves.slice(0, 4).map(function (l) {
        return { code: l.code, name: l.name, debit: l.debit, credit: l.credit, source: l.source };
      })
    },
    legacy: legacy ? { totals: legacy.totals, summary: legacy.summary } : null,
    gl: gl.totals,
    reconciliation: {
      stop: recon.stop, balanced: recon.balanced, migrationAllowed: recon.migrationAllowed,
      glBalanced: recon.glBalanced, unexplained: recon.unexplained,
      issues: recon.issues.map(function (i) { return i.code + '@' + i.ref; })
    },
    stores: (function () {
      var s = A.stores();
      return { coa: s.coa.length, je: s.je.length, jl: s.jl.length, gl: s.gl.length, meta: s.meta.length };
    })()
  };
})()
