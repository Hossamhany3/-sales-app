// Bundle-only accessibility contract: 44px targets, named controls and RTL.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('android-apk/www/index.html', 'utf8');
const styleMatch = html.match(/<style id="a11yCss">([\s\S]*?)<\/style>/i);
if (!styleMatch) throw new Error('a11yCss block not found in bundle');
const css = styleMatch[1];

const scriptStart = html.indexOf('<script>\n/* accessibility-a11y:');
if (scriptStart < 0) throw new Error('accessibility script not found in bundle');
const bodyStart = html.indexOf('>', scriptStart) + 1;
const scriptEnd = html.indexOf('</script>', bodyStart);
if (scriptEnd < 0) throw new Error('accessibility script closing tag not found');
const script = html.slice(bodyStart, scriptEnd);

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('OK   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail)); }
}

check('document starts RTL', /<html[^>]*lang="ar"[^>]*dir="rtl"/i.test(html)
  || /<html[^>]*dir="rtl"[^>]*lang="ar"/i.test(html));
check('root RTL direction CSS', /html\s*,\s*body\s*\{direction:\s*rtl;\s*text-align:\s*right;\}/i.test(css));
check('button touch targets', /button[^}]*min-height:\s*44px[^}]*min-width:\s*44px/i.test(css));
check('input/link touch targets', /a\[href\],input:not\(\[type="hidden"\]\)[^}]*min-height:\s*44px[^}]*min-width:\s*44px/i.test(css));
check('numeric fields stay LTR', /input\[type="number"\]/i.test(css) && /direction:\s*ltr/i.test(css));
check('visible focus ring', /:focus-visible\{outline:3px solid/i.test(css));
check('scaled modal targets compensated', /\.modal-container button/i.test(css)
  && /min-height:\s*48px!important;\s*min-width:\s*48px!important/i.test(css)
  && /\.emp-modal \.emp-icon-btn/i.test(css));

check('script syntax valid', (() => { try { new Function(script); return true; } catch (e) { return false; } })());
check('forces document lang and dir', script.includes("setAttribute('lang', 'ar')")
  && script.includes("setAttribute('dir', 'rtl')"));
check('labels from label/aria-label/text/title/placeholder', script.includes("getAttribute('aria-label')")
  && script.includes('textContent')
  && script.includes("getAttribute('title')")
  && script.includes("getAttribute('placeholder')")
  && script.includes("querySelectorAll('label')"));
check('observer covers dynamic controls', script.includes('new MutationObserver')
  && script.includes("attributeFilter: ['title', 'placeholder', 'aria-label']")
  && script.includes('childList: true')
  && script.includes('subtree: true'));
check('no unnamed controls remain', script.includes('afterUnnamed += 1')
  && script.includes("setAttribute('aria-label', name)")
  && script.includes('name = defaultLabel(el)'));
check('diagnostics exposed', script.includes('window.__a11yReady = true')
  && script.includes('window.__a11yStats'));
check('toast container announced', html.includes("container.setAttribute('role', 'status')")
  && html.includes("container.setAttribute('aria-live', 'polite')")
  && html.includes("container.setAttribute('aria-relevant', 'additions text')"));
check('error/warning toasts assertive', html.includes("toast.setAttribute('role', attention ? 'alert' : 'status')")
  && html.includes("toast.setAttribute('aria-live', attention ? 'assertive' : 'polite')"));
check('runtime prepares toast container', script.includes("d.getElementById('toast-container')")
  && script.includes("tc.setAttribute('aria-live', 'polite')"));

// Execute the injected script in a small DOM-like context to prove it runs.
const nodes = [
  { tagName: 'BUTTON', id: 'b1', attributes: { title: 'حفظ' }, textContent: '', children: [], setAttribute(k, v) { this.attributes[k] = v; }, getAttribute(k) { return this.attributes[k] || null; }, hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); } },
  { tagName: 'INPUT', id: 'amt', attributes: { placeholder: 'المبلغ' }, textContent: '', children: [], setAttribute(k, v) { this.attributes[k] = v; }, getAttribute(k) { return this.attributes[k] || null; }, hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); } },
  { tagName: 'BUTTON', id: 'icon', attributes: {}, textContent: '', children: [], setAttribute(k, v) { this.attributes[k] = v; }, getAttribute(k) { return this.attributes[k] || null; }, hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); } }
];
const root = {
  nodeType: 1,
  attributes: {},
  setAttribute(k, v) { this.attributes[k] = v; },
  getAttribute(k) { return this.attributes[k] || null; },
  querySelectorAll() { return nodes; }
};
const toastContainer = {
  attributes: {},
  setAttribute(k, v) { this.attributes[k] = v; },
  getAttribute(k) { return this.attributes[k] || null; },
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }
};
const documentStub = {
  documentElement: root,
  body: { style: {} },
  getElementById(id) { return id === 'toast-container' ? toastContainer : null; },
  querySelectorAll() { return nodes; }
};
const ctx = { document: documentStub, window: {}, String, MutationObserver: undefined, console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(script, ctx);
check('runtime marks ready', ctx.window.__a11yReady === true);
check('runtime sets RTL', ctx.window.__a11yStats().dir === 'rtl' && ctx.window.__a11yStats().lang === 'ar');
check('runtime names titled button', nodes[0].attributes['aria-label'] === 'حفظ', JSON.stringify(nodes[0].attributes));
check('runtime names placeholder input', nodes[1].attributes['aria-label'] === 'المبلغ', JSON.stringify(nodes[1].attributes));
check('runtime names icon-only button', nodes[2].attributes['aria-label'] === 'زر', JSON.stringify(nodes[2].attributes));
check('runtime announces toast container', toastContainer.attributes.role === 'status'
  && toastContainer.attributes['aria-live'] === 'polite', JSON.stringify(toastContainer.attributes));

console.log('\n' + passed + '/' + (passed + failed) + ' accessibility checks passed');
if (failed) process.exit(1);
