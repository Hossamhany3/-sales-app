// Read-only Phase 2 probe of live storage/sync surfaces.
// Usage: node tools/cdp-eval.js tools/device-storage-probe.js
(function () {
  var ls = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  var parseArr = function (v) { try { var a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
  var parseObj = function (v) { try { var o = JSON.parse(v || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } };
  var outbox = parseArr(ls('syncOutbox'));
  var backups = parseArr(ls('backups'));
  var errors = parseArr(ls('errorLog'));
  var audit = parseArr(ls('auditLog'));
  var A = window.Accounting || {};
  var s = A.stores ? A.stores() : {};
  var bridge = window.AndroidBridge || {};
  return {
    saveData: {
      type: typeof window.saveData,
      returnsPromise: 'not probed (calling saveData would mutate)'
    },
    phase2: {
      gateReady: window.__phase2SaveGateReady === true,
      saveGateInstalled: window.__phase2SaveGateInstalled === true,
      toastGateInstalled: window.__phase2ToastGateInstalled === true,
      allowLegacyRepairs: window.__phase2AllowLegacyRepairs === true,
      dbFailMark: typeof window.__phase2DbFailMark === 'function' ? window.__phase2DbFailMark() : null,
      saveFailures: parseArr(ls('__phase2SaveFailures')).length,
      idempotencyWrapped: window.BusinessLogic && window.BusinessLogic.__phase2IdemWrapped === true,
      idempotencyEntries: Object.keys(parseObj(ls('__phase2IdemLedger'))).length,
      syncFailures: parseArr(ls('syncFailures')).length
    },
    bridge: {
      platform: typeof bridge.getPlatform === 'function' ? bridge.getPlatform() : '',
      dbReady: typeof bridge.dbReady === 'function' ? bridge.dbReady() : null,
      hasDbSetBatch: typeof bridge.dbSetBatch === 'function',
      hasDbCommitBatch: typeof bridge.dbCommitBatch === 'function',
      hasBuildBackup: typeof bridge.__buildBackup === 'function'
    },
    keys: (function () {
      var n = 0, biggest = '';
      try {
        for (var i = 0; i < localStorage.length; i += 1) {
          var k = localStorage.key(i), v = ls(k) || '';
          n += 1;
          if (!biggest || v.length > biggest.size) biggest = { key: k, size: v.length };
        }
      } catch (e) { }
      return { count: n, biggest: biggest };
    })(),
    outbox: {
      length: outbox.length,
      fields: outbox.length ? Object.keys(outbox[0]) : [],
      sampleOpId: outbox.length ? String(outbox[0].opId || '').slice(0, 24) : ''
    },
    backups: {
      count: backups.length,
      withIntegrity: backups.filter(function (b) { return b && b.integrity; }).length,
      versions: Array.from(new Set(backups.map(function (b) { return b && b.version; })))
    },
    logs: {
      errorLog: errors.length,
      auditLog: audit.length,
      syncFailures: parseArr(ls('syncFailures')).length,
      syncConflicts: parseArr(ls('syncConflicts')).length,
      lockedOps: parseArr(ls('esSyncLockedOps')).length
    },
    stores: Object.keys(s).reduce(function (acc, name) {
      acc[name] = Array.isArray(s[name]) ? s[name].length : 0;
      return acc;
    }, {})
  };
})()
