(function () {
  var keys = [];
  for (var i = 0; i < localStorage.length; i++) {
    var k = localStorage.key(i);
    keys.push({ k: k, len: (localStorage.getItem(k) || '').length });
  }
  var rawB = localStorage.getItem('backups');
  var parsedB = null; var err = null;
  try { parsedB = JSON.parse(rawB); } catch (e) { err = String(e); }
  var rbRaw = localStorage.getItem('recycleBin');
  var rb = null; try { rb = JSON.parse(rbRaw); } catch (e) {}
  return {
    keys: keys.filter(function (x) { return x.len > 2000; }),
    backupsRawLen: rawB === null ? null : rawB.length,
    backupsParseErr: err,
    backupsParsedIsArray: Array.isArray(parsedB),
    backupsParsedLen: Array.isArray(parsedB) ? parsedB.length : null,
    backupsInMemory: (backups || []).length,
    rbLen: Array.isArray(rb) ? rb.length : null,
    rbEntries: Array.isArray(rb) ? rb.map(function (x) { return { id: x.id, type: x.type, label: x.label, snapKeys: x.snapshot ? Object.keys(x.snapshot).length : 0 }; }) : null,
    idbSnapCount: null
  };
})()
