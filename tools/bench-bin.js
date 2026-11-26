(function () {
  var arr = window.recycleBin || [];
  var sizes = arr.map(function (x) { return JSON.stringify(x).length; }).sort(function (a, b) { return b - a; });
  var byType = {};
  arr.forEach(function (x) { var t = (x && (x.type || x.store || x.kind)) || 'unknown'; byType[t] = (byType[t] || 0) + 1; });
  return {
    count: arr.length,
    totalChars: sizes.reduce(function (a, b) { return a + b; }, 0),
    top5: sizes.slice(0, 5),
    median: sizes[Math.floor(sizes.length / 2)] || 0,
    byType: byType,
    sampleKeys: arr.length ? Object.keys(arr[0]) : [],
    sample: arr.length ? JSON.stringify(arr[0]).slice(0, 400) : null,
    newest: arr.length ? arr.slice(0, 2).map(function (x) { return { t: x.type || x.store, d: x.deletedAt || x.ts || x.date }; }) : [],
    oldest: arr.length ? arr.slice(-2).map(function (x) { return { t: x.type || x.store, d: x.deletedAt || x.ts || x.date }; }) : [],
    inMemoryBinKB: Math.round(JSON.stringify(arr).length * 2 / 1024),
    backups: (window.backups || []).length,
    backupsChars: JSON.stringify(window.backups || []).length
  };
})()
