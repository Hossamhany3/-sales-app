(function () {
  var raw = 'عكس تسوية';
  var good = String.fromCharCode(1593, 1603, 1587, 32, 1578, 1587, 1608, 1610, 1577);
  return { raw: raw, rawCodes: Array.prototype.map.call(raw, function (c) { return c.charCodeAt(0); }), good: good, eq: raw === good };
})()
