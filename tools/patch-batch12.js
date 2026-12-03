#!/usr/bin/env node
/* patch-batch12.js — بوابة ترخيص في العميل: معطّلة افتراضيًا، ولا تمسّ البيع/السداد/الاستعادة */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');
function replaceOnce(find, rep, name) {
    const c = src.split(find).length - 1;
    if (c !== 1) { console.error('✗ ' + name + ': ' + c); process.exit(1); }
    src = src.replace(find, () => rep);
    console.log('✓ ' + name);
}

const anchor = `  function unpair() { cfg.enabled = false;`;
replaceOnce(anchor, `  // بوابة الترخيص: لا تقيّد شيئًا إلا إذا فعّلها المالك محليًا (licenseEnforceLocal=1)
  // ومعها enforced من المزوّد. البيع/السداد/الاستعادة لا تمرّ بها أبدًا.
  var LICENSE_GRACE_DAYS = 7;
  window.licenseGate = function () {
    try {
      if (localStorage.getItem('licenseEnforceLocal') !== '1') return { state: 'off' };
      var info = licenseCached() || {};
      if (!info || !Object.keys(info).length || info.error) return { state: 'unknown' };
      if (info.enforced === false) return { state: 'off' };
      if (info.active) return { state: 'ok', expiresAt: info.expiresAt || null };
      var exp = info.expiresAt ? new Date(info.expiresAt).getTime() : 0;
      if (exp && Date.now() < exp) return { state: 'ok' };
      var daysPast = exp ? Math.floor((Date.now() - exp) / 86400000) : 999;
      if (daysPast < LICENSE_GRACE_DAYS) return { state: 'grace', daysPast: daysPast, daysLeft: LICENSE_GRACE_DAYS - daysPast };
      return { state: 'locked', daysPast: daysPast };
    } catch (e) { return { state: 'unknown' }; }
  };
  window.licenseBlocked = function (what) {
    var g = window.licenseGate();
    if (g.state !== 'locked') return false;
    try { logAudit('license', 'تقييد', what || '', 'ترخيص منتهٍ منذ ' + g.daysPast + ' يوم'); } catch (e) { }
    showToast('🔒 الترخيص منتهٍ — «' + (what || 'هذا الإجراء') + '» موقوف. البيع والسداد والنسخ تعمل.', 'error');
    return true;
  };

  function unpair() { cfg.enabled = false;`, 'license-gate');

replaceOnce(`    window.addBranch = async function (name) {
        var n = String(name || '').trim();`, `    window.addBranch = async function (name) {
        if (window.licenseBlocked && window.licenseBlocked('إنشاء فرع')) return false;
        var n = String(name || '').trim();`, 'gate-addBranch');

replaceOnce(`    window.deleteBranch = function (id) {`, `    window.deleteBranch = function (id) {
        if (window.licenseBlocked && window.licenseBlocked('حذف فرع')) return;`, 'gate-deleteBranch');

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم');
