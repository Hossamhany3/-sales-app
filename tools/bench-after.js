(function () {
  var t0 = performance.now();
  var snap = snapshotAll();
  var t1 = performance.now();
  var s = JSON.stringify(snap);
  var t2 = performance.now();
  var total = 0, items = [];
  for (var i = 0; i < localStorage.length; i++) {
    var k = localStorage.key(i);
    var v = localStorage.getItem(k) || '';
    total += (k.length + v.length) * 2;
    items.push({ k: k, kb: Math.round((v.length * 2) / 1024) });
  }
  items.sort(function (a, b) { return b.kb - a.kb; });
  return {
    totalMB: +(total / 1024 / 1024).toFixed(2),
    snapshotMs: +(t1 - t0).toFixed(1),
    stringifyMs: +(t2 - t1).toFixed(1),
    snapChars: s.length,
    hasBinInSnap: 'recycleBin' in snap,
    hasBackupsInSnap: 'backups' in snap,
    recycleBinCount: (recycleBin || []).length,
    backupsCount: (backups || []).length,
    compactedCount: window.__snapCompactedCount,
    flag: localStorage.getItem('__snapCompactV1__'),
    top: items.slice(0, 8)
  };
})()
