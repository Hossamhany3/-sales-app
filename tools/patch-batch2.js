#!/usr/bin/env node
/* patch-batch2.js — تخزين الرموز في خزنة Android Keystore + تذكير الإقفال الشهري */
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(name, find, replace) { patches.push({ name, find, replace }); }

/* 1) خزنة الرموز */
patch('secure-store',
`    let _lsQuotaWarned = false;

    let __storageWriteVersion = 0;`,
`    // ═══ خزنة الرموز: Android Keystore (secretSet/secretGet) بدل localStorage النصي ═══
    // التوكنات كانت تُخزَّن نصاً صريحاً — أي استخراج نسخة WebView يسرّب صلاحية المزامنة.
    var __SECRET_KEYS = ['syncToken', 'driveToken'];
    window.__secureStoreAvailable = false;
    window.__secureStoreGet = function (key, def) {
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretGet === 'function') {
                var v = A.secretGet(String(key));
                if (v != null && v !== '') return v;
            }
        } catch (e) { }
        try { var plain = localStorage.getItem(String(key)); return plain == null ? def : plain; } catch (e) { return def; }
    };
    window.__secureStoreSet = function (key, val) {
        var s = val == null ? '' : String(val);
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretSet === 'function') {
                if (s) A.secretSet(String(key), s);
                else if (typeof A.secretRemove === 'function') A.secretRemove(String(key));
                window.__secureStoreAvailable = true;
                try { localStorage.removeItem(String(key)); } catch (e) { }
                return true;
            }
        } catch (e) { console.warn('secureSet فشل', key, e); }
        try { localStorage.setItem(String(key), s); } catch (e) { }
        return false;
    };
    // ترحيل فوري: انقل أي توكن نصي موجود إلى الخزنة ثم امسحه من localStorage.
    window.__secureTokenReady = (function () {
        try {
            if (!(window.AndroidBridge && typeof window.AndroidBridge.secretGet === 'function')) return Promise.resolve(false);
            window.__secureStoreAvailable = true;
            __SECRET_KEYS.forEach(function (k) {
                try {
                    var plain = localStorage.getItem(k);
                    if (!plain) return;
                    window.AndroidBridge.secretSet(k, plain);
                    localStorage.removeItem(k);
                } catch (e) { }
            });
            return Promise.resolve(true);
        } catch (e) { return Promise.resolve(false); }
    })();

    let __storageWriteVersion = 0;`);

/* 2) المزامنة تقرأ/تكتب التوكن عبر الخزنة */
patch('cfg-token', `    token: ls('syncToken', ''),`, `    token: window.__secureStoreGet('syncToken', ''),`);
patch('pair-token', `lsSet('syncToken', cfg.token); lsSet('syncDeviceId', cfg.deviceId);`, `window.__secureStoreSet('syncToken', cfg.token); lsSet('syncDeviceId', cfg.deviceId);`);
patch('unpair-token', `lsSet('syncEnabled', '0'); lsSet('syncToken', '');`, `lsSet('syncEnabled', '0'); window.__secureStoreSet('syncToken', '');`);
patch('status-token', `!!localStorage.getItem('syncToken')`, `!!window.__secureStoreGet('syncToken', '')`);

/* 3) توكن Drive عبر الخزنة */
patch('drive-read', `    let driveToken = localStorage.getItem('driveToken') || null;`, `    let driveToken = window.__secureStoreGet('driveToken', null) || null;`);
patch('drive-fresh', `                var __driveFresh = localStorage.getItem('driveToken');`, `                var __driveFresh = window.__secureStoreGet('driveToken', '');`);
patch('drive-save', `        localStorage.setItem('driveToken', token);`, `        window.__secureStoreSet('driveToken', token);`);

/* 4) تذكير الإقفال الشهري */
patch('close-reminder-fn',
`    try { window.__schemaMigration = migrateSchema(); } catch (e) { console.warn('migrateSchema', e); }`,
`    // تذكير: الشهر السابق لم يُقفل بعد (أول 10 أيام فقط، ومرة واحدة للشهر).
    window.checkMonthCloseDue = function () {
        try {
            const now = new Date();
            if (now.getDate() > 10) return;
            const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const key = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
            if ((fiscalClosings || []).some(function (c) { return c && c.month === key; })) return;
            if ((localStorage.getItem('closeReminderShown') || '') === key) return;
            localStorage.setItem('closeReminderShown', key);
            showToast('📅 شهر ' + key + ' لم يُقفل بعد — الإعدادات ← الإقفال الشهري لترحيل أرباحه', 'error');
        } catch (e) { }
    };
    try { window.__schemaMigration = migrateSchema(); } catch (e) { console.warn('migrateSchema', e); }`);

patch('close-reminder-call',
`            try { window.renderBackupHealth(); } catch (e2) { /* تجاهل */ }`,
`            try { window.renderBackupHealth(); } catch (e2) { /* تجاهل */ }
            try { setTimeout(function () { window.checkMonthCloseDue(); }, 6000); } catch (e3) { /* تجاهل */ }`);

let failed = 0;
for (const p of patches) {
    const count = src.split(p.find).length - 1;
    if (count !== 1) { console.error('✗ ' + p.name + ': مطابقات=' + count); failed++; continue; }
    src = src.replace(p.find, () => p.replace);
    console.log('✓ ' + p.name);
}
if (failed) { console.error('\nفشل ' + failed + ' — لم يُكتب الملف.'); process.exit(1); }
fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('\nتم حفظ ' + patches.length + ' تعديلاً');
