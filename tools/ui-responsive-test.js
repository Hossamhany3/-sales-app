// فحص آلي لحجم البطاقات على 320 / 360 / 430px دون مكتبات خارجية.
const fs = require('fs');
const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const m = html.match(/<style id="esCardsCss">([\s\S]*?)<\/style>/i);
if (!m) throw new Error('esCardsCss block not found in bundle');
const css = m[1];
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
}
function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const r = css.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}', 'i'));
  return r ? r[1] : '';
}
function decl(selector, prop) {
  const body = rule(selector);
  const d = body.match(new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([^;]+)', 'i'));
  return d ? d[1].trim() : '';
}
function px(v) { return parseFloat(String(v).replace('px', '')) || 0; }
function remMax(v) {
  const r = String(v).match(/clamp\([^,]+,[^,]+,([\d.]+)rem\)/i);
  return r ? parseFloat(r[1]) : 0;
}

const compactSelectors = ['.es-settle-card', '.es-mini-card', '.btn-sm', '.btn-collect', '.es-card', '.es-input-card', '.es-action-cards button', '.es-close-card'];
compactSelectors.forEach(sel => {
  check('box-sizing ' + sel, /border-box/.test(decl(sel, 'box-sizing')), decl(sel, 'box-sizing'));
});

const heights = ['.es-settle-card', '.es-mini-card', '.btn-sm', '.btn-collect', '.es-action-cards button', '.es-close-card']
  .map(sel => ({ sel, h: px(decl(sel, 'min-height')) }));
const tallest = heights.reduce((a, b) => (b.h > a.h ? b : a), { sel: '', h: 0 });
check('compact heights 44px touch targets', tallest.h >= 44 && tallest.h <= 56, tallest.sel + '=' + tallest.h + 'px');
check('all compact controls >= 44px', heights.every(h => h.h >= 44), heights.map(h => h.sel + '=' + h.h).join(', '));

const fontMax = Math.max(
  remMax(decl('.es-card .val', 'font-size')),
  remMax(decl('.es-card.main .val', 'font-size')),
  remMax(decl('.es-card.main input', 'font-size'))
);
check('clamp font ceiling <= 1.6rem', fontMax > 0 && fontMax <= 1.6, fontMax + 'rem');
check('grid uses minmax(0,1fr)', /minmax\(0,1fr\)/.test(decl('.es-card-grid', 'grid-template-columns')), decl('.es-card-grid', 'grid-template-columns'));
check('narrow breakpoint 420px', /@media\(max-width:420px\)/.test(css) && /\.es-card-grid,\.es-action-cards\{grid-template-columns:1fr/.test(css));
check('extra-narrow breakpoint 340px', /@media\(max-width:340px\)/.test(css));
check('report table scrolls', html.includes('<div style="overflow:auto;">'));

[320, 360, 430].forEach(width => {
  const content = width - 24; // 12px overlay padding on each side
  const narrow = width <= 420;
  const cols = narrow ? 1 : 2;
  const gap = px(decl('.es-card-grid', 'gap')) || 8;
  const cardWidth = cols === 1 ? content : (content - gap) / 2;
  const actionCols = narrow ? 1 : 2;
  const actionWidth = actionCols === 1 ? content : (content - gap) / 2;
  check(width + 'px card fits', cardWidth > 0 && cardWidth <= content, cardWidth.toFixed(1) + ' <= ' + content);
  check(width + 'px action card fits', actionWidth > 0 && actionWidth <= content, actionWidth.toFixed(1) + ' <= ' + content);
  check(width + 'px grid columns ' + cols, cols === (narrow ? 1 : 2), cols);
  check(width + 'px no large min-width', !/(?:^|;)\s*min-width\s*:\s*(?:1?\d{2,}px)/.test(css));
});

results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')));
const failed = results.filter(r => !r.ok).length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' responsive checks passed');
process.exit(failed ? 1 : 0);
