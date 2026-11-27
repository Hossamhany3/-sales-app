// Read-only R9/R13 device verification.
// Usage: node tools/cdp-eval.js tools/device-r13-verify.js
(function () {
  var ls = function (k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  var tag = window.__r13Tag ? window.__r13Tag() : '';
  var sample = window.__r13WithTag ? window.__r13WithTag('R13-PROBE') : '';
  var txns = (typeof transactions !== 'undefined' && Array.isArray(transactions)) ? transactions : [];
  var A = window.Accounting || {};
  var s = A.stores ? A.stores() : { je: [], gl: [], meta: [] };
  return {
    r13: {
      ready: window.__r13Ready === true,
      wrapped: !!(window.BusinessLogic && window.BusinessLogic.__r13PostWrapped),
      tag: tag,
      deviceIdPrefix: String(ls('syncDeviceId')).replace(/[^0-9a-f]/gi, '').slice(0, 8).toLowerCase(),
      sample: sample,
      base: window.__r13Base ? window.__r13Base(sample) : '',
      strip: window.__r13Strip ? window.__r13Strip(sample) : ''
    },
    r9: {
      url: ls('syncUrl'),
      role: ls('syncRole'),
      enabled: ls('syncEnabled')
    },
    records: {
      txns: txns.length,
      taggedTxns: txns.filter(function (t) { return t && /~d[0-9a-f]{8}$/i.test(String(t.sourceId || '')); }).length,
      je: s.je.length, gl: s.gl.length, meta: s.meta.length
    }
  };
})()
