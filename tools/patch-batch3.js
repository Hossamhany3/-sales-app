#!/usr/bin/env node
/* patch-batch3.js — فروع معزولة تماماً: بادئة مفاتيح + قاعدة IndexedDB منفصلة.
   الفرع الرئيسي (الافتراضي) يبقى بمفاتيحه الحالية بلا أي تغيير. */
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(name, find, replace) { patches.push({ name, find, replace }); }

/* 1) اعتراض التخزين قبل أي قراءة بيانات */
patch('branch-namespace',
`    if (!CanvasRenderingContext2D.prototype.roundRect) {`,
`    // ═══ الفروع: عزل كامل (بادئة مفاتيح localStorage + قاعدة IndexedDB مستقلة) ═══
    (function initBranchNamespace() {
        try {
            var rawGet = Storage.prototype.getItem;
            var rawSet = Storage.prototype.setItem;
            var rawRemove = Storage.prototype.removeItem;
            var EXEMPT = {
                'appPassword': 1, 'lockUntil': 1, 'esOwnerUnlocked': 1, 'secureScreen': 1,
                'notifEnabled': 1, 'autoBackup': 1, 'driveClientId': 1,
                'branch.active': 1, 'branches.v1': 1
            };
            var isLocal = function (store) { try { return store === window.localStorage; } catch (e) { return false; } };
            var exempt = function (k) { return !!EXEMPT[String(k)] || String(k).indexOf('branch.') === 0; };
            var active = '';
            try { active = rawGet.call(window.localStorage, 'branch.active') || ''; } catch (e) { active = ''; }
            window.__branchId = active || 'main';
            window.__branchDbSuffix = active ? ('__' + active) : '';
            window.__branchKeyPrefix = active ? ('b:' + active + ':') : '';
            var prefix = window.__branchKeyPrefix;
            if (!prefix) return; // الفرع الرئيسي: لا اعتراض ولا تغيير على بياناتك
            Storage.prototype.getItem = function (k) { return rawGet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
            Storage.prototype.setItem = function (k, v) { return rawSet.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k, v); };
            Storage.prototype.removeItem = function (k) { return rawRemove.call(this, (isLocal(this) && !exempt(k)) ? prefix + k : k); };
        } catch (e) { console.warn('branch namespace', e); }
    })();

    if (!CanvasRenderingContext2D.prototype.roundRect) {`);

/* 2) قاعدة IndexedDB لكل فرع */
patch('branch-idb',
`    const DB_NAME = 'SalesManagementDB';`,
`    const DB_NAME = 'SalesManagementDB' + (window.__branchDbSuffix || '');`);
patch('branch-idb-raw',
`        var open = indexedDB.open('SalesManagementDB');`,
`        var open = indexedDB.open('SalesManagementDB' + (window.__branchDbSuffix || ''));`);

/* 3) خزنة الرموز مرتبطة بالفرع (كل فرع يربط جهازه/حسابه بنفسه) */
patch('branch-secret-keys',
`    window.__secureStoreGet = function (key, def) {
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretGet === 'function') {
                var v = A.secretGet(String(key));`,
`    function __branchSecretKey(key) {
        var b = window.__branchId || 'main';
        return b === 'main' ? String(key) : String(key) + '@' + b;
    }
    window.__secureStoreGet = function (key, def) {
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretGet === 'function') {
                var v = A.secretGet(__branchSecretKey(key));`);
patch('branch-secret-set',
`        var s = val == null ? '' : String(val);
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretSet === 'function') {
                if (s) A.secretSet(String(key), s);
                else if (typeof A.secretRemove === 'function') A.secretRemove(String(key));`,
`        var s = val == null ? '' : String(val);
        try {
            var A = window.AndroidBridge;
            if (A && typeof A.secretSet === 'function') {
                var sk = __branchSecretKey(key);
                if (s) A.secretSet(sk, s);
                else if (typeof A.secretRemove === 'function') A.secretRemove(sk);`);

/* 4) وحدة الفروع: قائمة/إضافة/تبديل/إعادة تسمية */
patch('branch-module',
`    window.checkMonthCloseDue = function () {`,
`    // ═══ إدارة الفروع: كل فرع بياناته ومخزونه ودفاتره مستقلة ═══
    window.getBranches = function () {
        try {
            var list = JSON.parse(localStorage.getItem('branches.v1') || '[]');
            if (!Array.isArray(list) || !list.length) list = [{ id: '', name: 'الفرع الرئيسي', createdAt: null }];
            return list;
        } catch (e) { return [{ id: '', name: 'الفرع الرئيسي', createdAt: null }]; }
    };
    window.saveBranches = function (list) {
        try { localStorage.setItem('branches.v1', JSON.stringify(list)); } catch (e) { }
    };
    window.activeBranch = function () {
        var id = window.__branchId || 'main';
        var key = id === 'main' ? '' : id;
        return window.getBranches().find(function (b) { return b.id === key; }) || { id: key, name: 'فرع' };
    };
    window.addBranch = async function (name) {
        var n = String(name || '').trim();
        if (!n) { showToast('اكتب اسم الفرع', 'error'); return false; }
        var list = window.getBranches();
        if (list.some(function (b) { return b.name === n; })) { showToast('الاسم مستخدم بالفعل', 'error'); return false; }
        list.push({ id: 'br' + Date.now(), name: n, createdAt: new Date().toISOString() });
        window.saveBranches(list);
        try { logAudit('system', 'فرع', n, 'إنشاء فرع جديد (بيانات منفصلة)'); } catch (e) { }
        window.renderBranches();
        showToast('✅ أُنشئ الفرع «' + n + '» — بياناته تبدأ فارغة ومستقلة');
        return true;
    };
    window.renameBranch = async function (id) {
        var list = window.getBranches();
        var b = list.find(function (x) { return x.id === String(id); });
        if (!b) return;
        if (b.id === '') { showToast('لا يمكن تغيير اسم الفرع الرئيسي', 'error'); return; }
        document.getElementById('modalIcon').textContent = '✏️';
        document.getElementById('modalTitle').textContent = 'تعديل اسم الفرع';
        document.getElementById('modalMessage').innerHTML = '<input id="branchRenameInput" value="' + esc(b.name) + '" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.95rem;">';
        document.getElementById('modalInput').style.display = 'none';
        document.getElementById('modalNumberInput').style.display = 'none';
        document.getElementById('modalSelectInput').style.display = 'none';
        document.getElementById('modalAccountRow').style.display = 'none';
        document.getElementById('modalConfirmBtn').textContent = 'حفظ';
        document.getElementById('modalConfirmBtn').style.display = '';
        document.getElementById('modalCancelBtn').style.display = '';
        document.getElementById('modalOverlay').classList.add('show');
        window._confirmModal = async function () {
            var el = document.getElementById('branchRenameInput');
            var v = el ? String(el.value || '').trim() : '';
            if (v) { b.name = v; window.saveBranches(list); try { logAudit('system', 'فرع', v, 'تغيير اسم الفرع'); } catch (e) { } }
            window._closeModal();
            window.renderBranches();
        };
    };
    window.switchBranch = async function (id) {
        var target = String(id || '');
        var current = (window.__branchId || 'main') === 'main' ? '' : window.__branchId;
        if (target === current) { showToast('أنت في هذا الفرع بالفعل'); return; }
        var list = window.getBranches();
        var b = list.find(function (x) { return x.id === target; });
        if (!b) { showToast('الفرع غير موجود', 'error'); return; }
        try { await saveData(); } catch (e) { }
        try { localStorage.setItem('branch.active', target); } catch (e) { }
        try { logAudit('system', 'فرع', b.name, 'التبديل إلى فرع: ' + b.name); } catch (e) { }
        showToast('🔄 تحميل فرع «' + b.name + '»...');
        setTimeout(function () { location.reload(); }, 400);
    };
    window.renderBranches = function () {
        var box = document.getElementById('branchesList');
        if (!box) return;
        var list = window.getBranches();
        var current = window.__branchId || 'main';
        var countOf = function (bid) {
            try {
                var p = bid === '' ? '' : ('b:' + bid + ':');
                var arr = JSON.parse(localStorage.getItem(p + 'transactions') || '[]');
                return Array.isArray(arr) ? arr.length : 0;
            } catch (e) { return 0; }
        };
        box.innerHTML = list.map(function (b) {
            var key = b.id === '' ? 'main' : b.id;
            var isMe = key === current;
            return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid var(--border);">' +
                '<span style="flex:1;font-size:0.85rem;">' + (isMe ? '📍 ' : '🏬 ') + '<strong>' + esc(b.name) + '</strong>' +
                '<br><span style="font-size:0.72rem;color:var(--text-muted);">' + countOf(b.id) + ' حركة' + (isMe ? ' · الفرع الحالي' : '') + '</span></span>' +
                (isMe ? '' : '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.switchBranch(\\'' + esc(key) + '\\')">تبديل</button>') +
                (b.id === '' ? '' : '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.renameBranch(\\'' + esc(b.id) + '\\')">✏️</button>') +
                '</div>';
        }).join('');
    };

    window.checkMonthCloseDue = function () {`);

/* 5) بطاقة الفروع في الإعدادات */
patch('branch-card',
`            <div class="card">
                <h3 style="margin:0 0 10px 0; font-size:1rem;">🔒 قفل فترة</h3>`,
`            <div class="card">
                <h3 style="margin:0 0 10px 0; font-size:1rem;">🏬 الفروع (بيانات منفصلة لكل فرع)</h3>
                <p style="color:var(--text-muted);font-size:0.82rem;margin-bottom:8px;">كل فرع له مخزونه وحركاته ودفاتره وتقاريره. التبديل يعيد تحميل الشاشة على بيانات الفرع المختار — ولا يمسّ بيانات الفرع الآخر.</p>
                <div id="branchesList" style="font-size:0.85rem;margin-bottom:8px;"></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <input id="newBranchName" placeholder="اسم الفرع الجديد" style="flex:1;min-width:150px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--card-bg);color:var(--text-main);">
                    <button class="btn-sm btn-outline" style="width:auto;" onclick="window.addBranch(document.getElementById('newBranchName').value).then(function(ok){ if(ok) document.getElementById('newBranchName').value=''; })">➕ إضافة فرع</button>
                </div>
            </div>

            <div class="card">
                <h3 style="margin:0 0 10px 0; font-size:1rem;">🔒 قفل فترة</h3>`);

/* 6) رسم القائمة عند الإقلاع */
patch('branch-render-call',
`            try { setTimeout(function () { window.checkMonthCloseDue(); }, 6000); } catch (e3) { /* تجاهل */ }`,
`            try { setTimeout(function () { window.checkMonthCloseDue(); }, 6000); } catch (e3) { /* تجاهل */ }
            try { window.renderBranches(); } catch (e4) { /* تجاهل */ }`);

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
