(function(){
  var s = recycleBin[0].snapshot;
  var out = { type: typeof s, topKeys: [], sizes: {} };
  if (s && typeof s === 'object') {
    Object.keys(s).forEach(function(k){
      out.topKeys.push(k);
      try { out.sizes[k] = JSON.stringify(s[k]).length; } catch(e) { out.sizes[k] = -1; }
    });
    out.hasNestedBin = Array.isArray(s.recycleBin) ? s.recycleBin.length : (s.recycleBin ? 'obj' : false);
    if (Array.isArray(s.recycleBin) && s.recycleBin.length) {
      var inner = s.recycleBin[0];
      out.innerKeys = Object.keys(inner || {});
      out.innerSnapChars = inner && inner.snapshot ? (function(){ try { return JSON.stringify(inner.snapshot).length; } catch(e){ return -1; } })() : 0;
    }
  } else if (typeof s === 'string') {
    out.strLen = s.length;
    out.head = s.slice(0, 200);
  }
  return out;
})()
