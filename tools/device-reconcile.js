// Read-only Phase 1د reconciliation on the live device WebView.
// Usage: node tools/cdp-eval.js tools/device-reconcile.js
(function () {
  var report = window.__runAccountingReconciliation();
  var A = window.Accounting;
  var s = A.stores();
  var gltb = A.buildGLTrialBalance().totals;
  var legacyTb = BusinessLogic.buildTrialBalance().totals;
  return {
    version: '1d',
    moduleVersion: A.moduleVersion,
    phase: A.phase,
    reconciliation: {
      readOnly: report.readOnly,
      stop: report.stop,
      balanced: report.balanced,
      migrationAllowed: report.migrationAllowed,
      glBalanced: report.glBalanced,
      unexplained: report.unexplained,
      issues: report.issues.map(function (i) {
        return { code: i.code, ref: i.ref, deltaMinor: i.deltaMinor, detail: i.detail };
      }),
      sources: report.sources.map(function (x) {
        return { source: x.source, keys: x.keys };
      }),
      expectedKeys: Object.keys(report.expected).length,
      actualKeys: Object.keys(report.actual).length,
      skipped: report.skipped.map(function (x) { return x.code + (x.informational === false ? '!' : ''); }),
      legacyRegisteredOpenings: report.legacyRegisteredOpenings,
      legacyDiagnostics: report.legacyDiagnostics,
      note: report.note
    },
    stores: {
      coa: s.coa.length, je: s.je.length, jl: s.jl.length,
      gl: s.gl.length, meta: s.meta.length
    },
    glTrialBalance: {
      debit: gltb.debit, credit: gltb.credit,
      difference: gltb.difference, balanced: gltb.balanced
    },
    legacyTrialBalance: {
      debit: legacyTb.debit, credit: legacyTb.credit,
      difference: legacyTb.difference, unexplained: legacyTb.unexplained,
      balanced: legacyTb.balanced
    },
    accounts: accounts.map(function (a) {
      return { id: a.id, type: a.type, balance: BusinessLogic.accountBalance(a.id) };
    }),
    openingCapital: openingCapital
  };
})()
