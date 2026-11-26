(function () {
  var ver = null;
  try { ver = window.AndroidBridge && window.AndroidBridge.getVersionName ? window.AndroidBridge.getVersionName() : null; } catch (e) {}
  return {
    now: new Date().toISOString(),
    version: ver,
    nodes: document.querySelectorAll('*').length,
    title: document.title,
    locked: !!document.querySelector('#lockScreen:not([style*="display: none"])'),
    errorsLast: (JSON.parse(localStorage.getItem('errorLog') || '[]') || []).slice(0, 1),
    backKey: localStorage.getItem('backups')
  };
})()
