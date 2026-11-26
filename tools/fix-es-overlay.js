// Harden the settlement modal backdrop, hide the app modal completely when
// inactive, and remove the explanatory line from the settlement UI.
// Applies to both prepare.js and its standalone function copy.
const fs = require('fs');

const files = ['android-apk/tools/prepare.js', 'tools/es-patch-function.txt'];

const cssOld = `.modal-overlay {
    position:fixed; inset:0; z-index:9999;
    background:rgba(0,0,0,0.7); backdrop-filter:blur(6px);
    display:flex; align-items:center; justify-content:center;
    padding:20px; opacity:0; pointer-events:none; transition:opacity var(--transition-slow);
    overflow-y:auto;
}`;
const cssNew = `.modal-overlay {
    position:fixed; inset:0; z-index:9999;
    background:rgba(0,0,0,0.7); backdrop-filter:blur(6px);
    display:none; align-items:center; justify-content:center;
    padding:20px; opacity:0; pointer-events:none; transition:opacity var(--transition-slow);
    overflow-y:auto;
}`;

const overlayOld = `  function esOverlay(html) {
    var old = document.getElementById('esOverlay');
    if (old) old.remove();
    var div = document.createElement('div');
    div.id = 'esOverlay';
    div.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;padding:12px;';
    div.innerHTML = '<div style="background:var(--card-bg,#fff);color:var(--text-main,#111);width:min(560px,100%);max-height:88vh;overflow:auto;border-radius:14px;padding:16px;border:1px solid var(--border,#ddd);">' + html + '</div>';
    document.body.appendChild(div);
  }
  window.esCloseOverlay = function () { var el = document.getElementById('esOverlay'); if (el) el.remove(); };`;

const overlayNew = `  function esDetachOverlay(el) {
    if (!el) return;
    if (el.__esBlocker) {
      document.removeEventListener('pointerdown', el.__esBlocker, true);
      document.removeEventListener('click', el.__esBlocker, true);
      el.__esBlocker = null;
    }
    if (el.__esOldOverflow != null) document.body.style.overflow = el.__esOldOverflow;
    el.remove();
    document.body.classList.remove('es-modal-open');
  }
  function esOverlay(html) {
    esDetachOverlay(document.getElementById('esOverlay'));
    var div = document.createElement('div');
    div.id = 'esOverlay';
    div.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#070b14;display:flex;align-items:center;justify-content:center;padding:12px;pointer-events:auto;touch-action:none;';
    div.innerHTML = '<div style="background:var(--card-bg,#111827);color:var(--text-main,#f8fafc);width:min(560px,100%);max-height:88vh;overflow:auto;border-radius:14px;padding:16px;border:1px solid var(--border,#334155);touch-action:auto;" onclick="event.stopPropagation()" onpointerdown="event.stopPropagation()">' + html + '</div>';
    var blocker = function (e) {
      if (e.target !== div && !div.contains(e.target)) { e.stopPropagation(); e.preventDefault(); }
    };
    div.__esBlocker = blocker;
    div.__esOldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('es-modal-open');
    document.addEventListener('pointerdown', blocker, true);
    document.addEventListener('click', blocker, true);
    document.body.appendChild(div);
  }
  window.esCloseOverlay = function () { esDetachOverlay(document.getElementById('esOverlay')); };`;

const noteOld = `        '<div style="margin-top:12px;font-size:.82rem;color:var(--text-muted,#888);line-height:1.7;">تُشطب الفوائد المستقبلية فقط، بدون أي خصم على الأصل.</div>' +\n`;

const cssInsertAnchor = `  // Persistent, append-only settlement history.`;

function apply(file) {
  let s = fs.readFileSync(file, 'utf8');
  const counts = {};

  function once(name, from, to) {
    const i = s.indexOf(from);
    if (i < 0) throw new Error(file + ': missing anchor ' + name);
    s = s.slice(0, i) + to + s.slice(i + from.length);
    counts[name] = 1;
  }

  const cssPatchCode = [
    '  s = repOnce(s,',
    '    ' + JSON.stringify(cssOld) + ',',
    '    ' + JSON.stringify(cssNew) + ',',
    "    'es modal hidden display');",
    "  s = repOnce(s,",
    "    '.modal-overlay.show { opacity:1; pointer-events:auto; }',",
    "    '.modal-overlay.show { display:flex; opacity:1; pointer-events:auto; }',",
    "    'es modal shown display');",
    '',
    ''
  ].join('\n');

  once('css-patch-code', cssInsertAnchor, cssPatchCode + cssInsertAnchor);
  once('overlay', overlayOld, overlayNew);
  if (s.indexOf(noteOld) >= 0) s = s.replace(noteOld, '');
  counts['note-removed'] = s.indexOf('تُشطب الفوائد المستقبلية فقط') < 0 ? 1 : 0;

  fs.writeFileSync(file, s, 'utf8');
  console.log(file, JSON.stringify(counts));
}

files.forEach(apply);
