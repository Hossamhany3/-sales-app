(function () {
  var rows = [];
  var total = 0;
  for (var i = 0; i < localStorage.length; i++) {
    var k = localStorage.key(i);
    var v = localStorage.getItem(k) || '';
    total += (k.length + v.length) * 2;
    rows.push({ k: k, kb: Math.round(v.length * 2 / 1024) });
  }
  rows.sort(function (a, b) { return b.kb - a.kb; });
  return {
    nodeCount: document.getElementsByTagName('*').length,
    title: document.title,
    locked: !!document.querySelector('.lock-screen') && document.querySelector('.lock-screen').offsetParent !== null,
    totalMB: Math.round(total / 1048576 * 10) / 10,
    keys: rows.slice(0, 15)
  };
})()
