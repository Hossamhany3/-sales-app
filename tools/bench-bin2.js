(function () {
  var out = {};
  try {
    out.typeofBin = typeof recycleBin;
    var arr = (typeof recycleBin !== 'undefined' && recycleBin) || [];
    out.count = arr.length;
    var sizes = arr.map(function (x) { try { return JSON.stringify(x).length; } catch (e) { return -1; } });
    out.chars = sizes.reduce(function (a, b) { return a + b; }, 0);
    out.top5 = sizes.slice().sort(function (a, b) { return b - a; }).slice(0, 5);
    out.byType = {};
    arr.forEach(function (x) { var t = (x && (x.type || x.store || x.kind)) || 'unknown'; out.byType[t] = (out.byType[t] || 0) + 1; });
    out.sampleKeys = arr.length ? Object.keys(arr[0]) : [];
    out.sample = arr.length ? JSON.stringify(arr[0]).slice(0, 300) : null;
    out.expired = arr.filter(function (x) { return x && x.expiresAt && new Date(x.expiresAt).getTime() < Date.now(); }).length;
    out.noExpiry = arr.filter(function (x) { return !x || !x.expiresAt; }).length;
    out.backupsCount = (typeof backups !== 'undefined' && backups) ? backups.length : -1;
    out.backupsChars = (typeof backups !== 'undefined' && backups) ? JSON.stringify(backups).length : -1;
    out.bkSample = (typeof backups !== 'undefined' && backups && backups.length) ? Object.keys(backups[0]) : [];
    out.autoLastKB = Math.round(((localStorage.getItem('autoBackup_last') || '').length * 2) / 1024);
  } catch (e) { out.err = String(e && e.message || e); }
  return out;
})()
