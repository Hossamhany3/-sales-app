#!/usr/bin/env node
/* patch-license-client.js — بطاقة الترخيص في الإعدادات (عرض فقط، لا تمنع شيئاً) */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(n, f, r) { patches.push({ name: n, find: f, replace: r }); }

/* 1) بطاقة في الإعدادات */
patch('license-card',
`            <div class="card">
                <h3 style="margin:0 0 10px 0; font-size:1rem;">💾 نسخ احتياطية متعددة (حتى 5)</h3>`,
`            <div class="card" id="licenseCard">
                <h3 style="margin:0 0 8px 0; font-size:1rem;">🔑 الترخيص (اختياري)</h3>
                <p style="color:var(--text-muted);font-size:0.82rem;margin-bottom:8px;">الترخيص اختياري ولا يمنع أي وظيفة: البيع والسداد والتقارير والإقفال تعمل دائماً. القفل — إن فُعّل من مزوّد الخدمة — لا يبدأ قبل تفعيل مفتاح صالح.</p>
                <div id="licenseStatusBox" style="font-size:0.85rem;margin-bottom:8px;">غير مفعّل — لا قيود.</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <input id="licenseKeyInput" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" style="flex:1;min-width:150px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--card-bg);color:var(--text-main);letter-spacing:1px;">
                    <button class="btn-sm btn-outline" style="width:auto;" onclick="window.activateLicenseFromUI()">تفعيل</button>
                    <button class="btn-sm btn-outline" style="width:auto;" onclick="window.refreshLicenseUI()">تحديث</button>
                </div>
            </div>

            <div class="card">
                <h3 style="margin:0 0 10px 0; font-size:1rem;">💾 نسخ احتياطية متعددة (حتى 5)</h3>`);

/* 2) دوال الترخيص داخل وحدة المزامنة */
patch('license-client-fn',
`  function unpair() {`,
`  var __licenseCache = null;
  function licenseCached() { try { return JSON.parse(localStorage.getItem('licenseInfo') || 'null'); } catch (e) { return null; } }
  function licenseSave(info) { try { lsSet('licenseInfo', JSON.stringify(info || null)); } catch (e) { } }
  window.renderLicenseUI = function () {
    var box = document.getElementById('licenseStatusBox');
    if (!box) return;
    var info = __licenseCache || licenseCached() || {};
    var escLocal = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
    var html;
    if (!cfg.token) html = '<span style="color:var(--text-muted);">غير مربوط بالمزامنة — الترخيص غير مطلوب ولا يقيّد أي شيء.</span>';
    else if (!info || !Object.keys(info).length) html = '<span style="color:var(--text-muted);">لم يُفحص بعد.</span>';
    else if (info.error) html = '<span style="color:var(--text-muted);">تعذّر الفحص (' + escLocal(info.error) + ') — لا قيود.</span>';
    else if (info.active) html = '<span style="color:var(--success);font-weight:700;">✅ مفعّل — ' + escLocal(info.plan || '') +
      (info.expiresAt ? ' · ينتهي ' + String(info.expiresAt).slice(0, 10) : '') +
      (info.enforced ? ' · التقييد مفعّل من المزوّد' : ' · التقييد معطّل — لا قيود') + '</span>';
    else html = '<span style="color:var(--text-muted);">غير مفعّل (' + escLocal(info.reason || 'no_license') + ') — لا قيود على أي وظيفة.</span>';
    box.innerHTML = html;
  };
  window.refreshLicenseUI = function () {
    if (!cfg.token) { window.renderLicenseUI(); return Promise.resolve({ error: 'no_sync' }); }
    return api('/api/license/status', 'GET').then(function (info) {
      __licenseCache = info; licenseSave(info); window.renderLicenseUI(); return info;
    }).catch(function (e) {
      var info = { error: (e && e.message) || 'fetch_failed' };
      __licenseCache = info; licenseSave(info); window.renderLicenseUI(); return info;
    });
  };
  window.activateLicenseFromUI = function () {
    var input = document.getElementById('licenseKeyInput');
    var key = input ? String(input.value || '').trim() : '';
    if (!key) { showToast('اكتب مفتاح الترخيص أولاً', 'error'); return; }
    if (!cfg.token) { showToast('اربط المزامنة أولاً ثم فعّل الترخيص', 'error'); return; }
    api('/api/license/activate', 'POST', { key: key }).then(function (res) {
      if (input) input.value = '';
      __licenseCache = res; licenseSave(res); window.renderLicenseUI();
      showToast('🔑 تم تفعيل الترخيص' + (res.enforced ? '' : ' (التقييد معطّل — لا قيود)'));
    }).catch(function (e) {
      var msg = (e && e.message) || 'فشل التفعيل';
      showToast('تعذّر التفعيل: ' + msg, 'error');
    });
  };

  function unpair() {`);

/* 3) استدعاء أولي عند الإقلاع */
patch('license-boot',
`    var finishBoot = function (snap) { snapshot = snap || takeSnapshot(); snapshotReady = true; startSync(); renderStatus(); };`,
`    var finishBoot = function (snap) {
      snapshot = snap || takeSnapshot(); snapshotReady = true; startSync(); renderStatus();
      setTimeout(function () { try { window.renderLicenseUI(); if (cfg.token) window.refreshLicenseUI(); } catch (e) { } }, 2500);
    };`);

let failed = 0;
for (const p of patches) {
    const c = src.split(p.find).length - 1;
    if (c !== 1) { console.error('✗ ' + p.name + ': ' + c); failed++; continue; }
    src = src.replace(p.find, () => p.replace);
    console.log('✓ ' + p.name);
}
if (failed) process.exit(1);
fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم تعديل الواجهة');
