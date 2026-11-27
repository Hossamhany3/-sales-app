// Read-only dump of GL trial balance + chart of accounts from the device.
// Usage: node tools/cdp-eval.js tools/device-gl-probe.js
(function () {
  var A = window.Accounting;
  A.reconcile();
  var gl = A.buildGLTrialBalance();
  var coa = A.stores().coa;
  var legacy = window.__legacyBuildTrialBalance ? window.__legacyBuildTrialBalance() : BusinessLogic.buildTrialBalance();
  return {
    glTotals: gl.totals,
    glLeaves: gl.leaves,
    coa: coa,
    legacyTotals: legacy.totals,
    legacySummary: legacy.summary,
    legacyTreeCount: legacy.tree ? legacy.tree.length : 0
  };
})()
