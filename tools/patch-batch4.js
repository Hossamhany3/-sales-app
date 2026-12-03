#!/usr/bin/env node
/* patch-batch4.js — حذف فرع (مع تنظيف مفاتيحه) */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const find = `    window.switchBranch = async function (id) {`;
const insert = `    window.deleteBranch = function (id) {
        var key = String(id || '');
        if (!key) { showToast('لا يمكن حذف الفرع الرئيسي', 'error'); return; }
        var list = window.getBranches();
        var b = list.find(function (x) { return x.id === key; });
        if (!b) return;
        if ((window.__branchId || 'main') === key) { showToast('بدّل إلى فرع آخر قبل الحذف', 'error'); return; }
        document.getElementById('modalIcon').textContent = '🗑️';
        document.getElementById('modalTitle').textContent = 'حذف فرع';
        document.getElementById('modalMessage').innerHTML =
            '<div style="line-height:1.8;margin-bottom:10px;">حذف فرع <strong>' + esc(b.name) + '</strong> وكل بياناته المحلية (مخزون، حركات، دفاتر، إقفالات)؟<br>' +
            '<span style="color:var(--danger);font-size:0.82rem;">لا يمكن التراجع — صدّر نسخة احتياطية من داخل الفرع أولاً إن كنت تحتاجها.</span></div>' +
            '<div style="display:flex;gap:8px;">' +
            '<button class="btn-sm btn-danger" style="flex:1;width:auto;" onclick="window.__branchDeleteConfirmed(\\'' + esc(key) + '\\')">🗑️ نعم، احذف</button>' +
            '<button class="btn-sm btn-outline" style="flex:1;width:auto;" onclick="window._closeModal()">إلغاء</button></div>';
        document.getElementById('modalInput').style.display = 'none';
        document.getElementById('modalNumberInput').style.display = 'none';
        document.getElementById('modalSelectInput').style.display = 'none';
        document.getElementById('modalAccountRow').style.display = 'none';
        document.getElementById('modalConfirmBtn').style.display = 'none';
        document.getElementById('modalCancelBtn').style.display = 'none';
        document.getElementById('modalOverlay').classList.add('show');
    };
    window.__branchDeleteConfirmed = function (id) {
        var key = String(id || '');
        var list = window.getBranches().filter(function (x) { return x.id !== key; });
        if (!list.length) list = [{ id: '', name: 'الفرع الرئيسي', createdAt: null }];
        window.saveBranches(list);
        try {
            var prefix = 'b:' + key + ':';
            var toRemove = [];
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && k.indexOf(prefix) === 0) toRemove.push(k);
            }
            toRemove.forEach(function (k) { localStorage.removeItem(k); });
            localStorage.removeItem('branch.removed.' + key);
        } catch (e) { }
        try { indexedDB.deleteDatabase('SalesManagementDB__' + key); } catch (e) { }
        try { logAudit('system', 'فرع', key, 'حذف فرع وكل بياناته'); } catch (e) { }
        window._closeModal();
        window.renderBranches();
        showToast('🗑️ حُذف الفرع وبياناته المحلية');
    };
    window.switchBranch = async function (id) {`;

const count = src.split(find).length - 1;
if (count !== 1) { console.error('مطابقات=' + count); process.exit(1); }
src = src.replace(find, () => insert);

// زر الحذف في الصف
const rowFind = `                (b.id === '' ? '' : '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.renameBranch(\\'' + esc(b.id) + '\\')">✏️</button>') +`;
const rowNew = `                (b.id === '' ? '' : '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.renameBranch(\\'' + esc(b.id) + '\\')">✏️</button>') +
                (b.id === '' || isMe ? '' : '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.deleteBranch(\\'' + esc(b.id) + '\\')">🗑️</button>') +`;
const c2 = src.split(rowFind).length - 1;
if (c2 !== 1) { console.error('row matches=' + c2); process.exit(1); }
src = src.replace(rowFind, () => rowNew);

fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('✓ deleteBranch + زر الحذف');
