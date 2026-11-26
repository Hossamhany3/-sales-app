(function(){
  var e = recycleBin[0];
  var info = { keys: Object.keys(e) };
  info.keySizes = {};
  Object.keys(e).forEach(function(k){ try { info.keySizes[k] = JSON.stringify(e[k]).length; } catch(err) { info.keySizes[k] = -1; } });
  info.preview = {};
  Object.keys(e).forEach(function(k){ try { var s = JSON.stringify(e[k]); info.preview[k] = s.length > 160 ? s.slice(0,160) : s; } catch(err) {} });
  return info;
})()
