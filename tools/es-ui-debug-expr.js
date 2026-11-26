(function () {
  var gate = document.getElementById('empStartupGate');
  var app = document.getElementById('appContainer');
  var oldUnlock = window.__empGateUnlocked;
  var oldGate = gate ? gate.style.display : null;
  var oldApp = app ? app.style.display : null;
  window.__empGateUnlocked = true;
  if (gate) gate.style.display = 'none';
  if (app) app.style.display = 'block';
  try {
    renderInstallments();
    var id = 1795106821054;
    var btns = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      return (b.getAttribute('onclick') || '').indexOf('settleInstallmentFull(' + id + ')') >= 0;
    });
    var btn = btns[0];
    var before = JSON.parse(localStorage.getItem('errorLog') || '[]').length;
    if (btn) btn.click();
    var ov = document.getElementById('esOverlay');
    var hit = document.elementFromPoint(3, 3);
    var after = JSON.parse(localStorage.getItem('errorLog') || '[]');
    return {
      btnCount: btns.length,
      btnOnclick: btn && btn.getAttribute('onclick'),
      btnText: btn && (btn.innerText || btn.textContent),
      overlay: !!ov,
      overlayText: ov ? (ov.innerText || ov.textContent || '').slice(0, 220) : '',
      overlayZ: ov ? getComputedStyle(ov).zIndex : null,
      overlayBg: ov ? getComputedStyle(ov).backgroundColor : null,
      hit: hit && { id: hit.id, tag: hit.tagName, cls: hit.className },
      errorBefore: before,
      errorAfter: after.length,
      newErrors: after.slice(0, 3)
    };
  } finally {
    if (typeof oldUnlock !== 'undefined') window.__empGateUnlocked = oldUnlock;
    if (gate && oldGate != null) gate.style.display = oldGate;
    if (app && oldApp != null) app.style.display = oldApp;
  }
})()
