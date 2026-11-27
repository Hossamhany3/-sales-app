// Read-only export of every localStorage key from the running WebView.
// Usage: node tools/cdp-eval.js tools/device-backup-now.js > backup.json
(function () {
  var out = {};
  for (var i = 0; i < localStorage.length; i += 1) {
    var key = localStorage.key(i);
    out[key] = localStorage.getItem(key);
  }
  return out;
})();
