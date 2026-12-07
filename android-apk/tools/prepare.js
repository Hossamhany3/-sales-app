/*
 * Builds the web bundle (www/index.html) from app_fixed.html without touching the original file.
 * Changes:
 *   1) Cairo font served locally instead of Google Fonts
 *   2) html5-qrcode served locally instead of unpkg
 *   3) bridge.js injected before </head> (Android compatibility layer)
 */
const fs = require('fs');
const path = require('path');

const apkDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(apkDir, '..');
const source = path.join(rootDir, 'app_fixed.html');
const target = path.join(apkDir, 'www', 'index.html');

/* ------------------------------------------------------------------ */
/* Commission rates are versioned by date: a changed rate must apply   */
/* only to sales made after the change. Closed payout orders keep the  */
/* rate that was in force when they were paid.                         */
/* app_fixed.html is never edited — only the generated bundle is.      */
/* ------------------------------------------------------------------ */
function repOnce(str, from, to, label) {
  if (str.indexOf(from) !== -1) return str.replace(from, to);
  const crlfFrom = from.replace(/\n/g, '\r\n');
  const crlfTo = to.replace(/\n/g, '\r\n');
  if (str.indexOf(crlfFrom) !== -1) return str.replace(crlfFrom, crlfTo);
  throw new Error('Commission patch anchor missing: ' + label);
}
function repCount(str, from, to, expected, label) {
  const n = str.split(from).length - 1;
  if (n === expected) return str.split(from).join(to);
  const crlfFrom = from.replace(/\n/g, '\r\n');
  const crlfTo = to.replace(/\n/g, '\r\n');
  const n2 = str.split(crlfFrom).length - 1;
  if (n2 === expected) return str.split(crlfFrom).join(crlfTo);
  throw new Error('Commission patch anchor count ' + n + '/' + n2 + ' != ' + expected + ': ' + label);
}

// حقن مرن: إن تغيّر مرساة تحسين غير جوهري (تواقيع النسخ الاحتياطي بعد إعادة
// هيكلة) لا نُسقط الوحدة كاملة، بل نتخطى الاستبدال ونُعلنه صراحة.
function repSoft(str, from, to, label) {
  if (str.indexOf(from) === -1 && str.indexOf(from.replace(/\n/g, '\r\n')) === -1) {
    console.log('anchor drifted, skipped: ' + label);
    return str;
  }
  return repOnce(str, from, to, label);
}
function repCountSoft(str, from, to, expected, label) {
  const n = str.split(from).length - 1;
  if (!n) { console.log('anchor drifted, skipped: ' + label); return str; }
  if (n !== expected) console.log('anchor count ' + n + ' != ' + expected + ' (soft): ' + label);
  return str.split(from).join(to);
}

// A patch that the release gate depends on must never fail silently: a skipped
// security/sync patch produces a bundle that "builds" but loses data guarantees.
function criticalPatch(label, fn) {
  try {
    return fn();
  } catch (e) {
    throw new Error('critical patch failed: ' + label + ' — ' + e.message);
  }
}
function patchCommissionHistory(input) {
  let s = input;

  const calcOld = `    function calcCommission(emp, profit) {
        if (!emp || emp.commissionType === 'none' || !profit) return 0;
        if (emp.commissionType === 'percent') return profit * ((emp.commissionValue || 0) / 100);
        if (emp.commissionType === 'fixed') return emp.commissionValue || 0;
        return 0;
    }`;
  const calcNew = `    // ===== إصلاح العمولة: النسبة الجديدة تُطبَّق من تاريخ تغييرها فقط =====
    function commissionRateAt(emp, when) {
        try {
            var hist = emp && Array.isArray(emp.commissionHistory) ? emp.commissionHistory : null;
            if (!hist || !hist.length) return emp;
            hist = hist.slice().sort(function (a, b) { return new Date(a.from || 0) - new Date(b.from || 0); });
            var t = new Date(when || Date.now()).getTime();
            var chosen = null;
            for (var i = 0; i < hist.length; i++) {
                var f = new Date(hist[i].from || 0).getTime();
                if (!isNaN(f) && f <= t) chosen = hist[i];
            }
            if (!chosen) chosen = hist[0];
            return { commissionType: chosen.commissionType, commissionValue: chosen.commissionValue };
        } catch (e) { return emp; }
    }
    function calcCommission(emp, profit, when) {
        if (!emp || !profit) return 0;
        var rate = commissionRateAt(emp, when);
        if (!rate || rate.commissionType === 'none') return 0;
        if (rate.commissionType === 'percent') return profit * ((rate.commissionValue || 0) / 100);
        if (rate.commissionType === 'fixed') return rate.commissionValue || 0;
        return 0;
    }`;
  s = repOnce(s, calcOld, calcNew, 'calcCommission');

  s = repCount(s,
    'events.push({ empId: t.employeeId, profit: calcTransactionProfit(t) });',
    'events.push({ empId: t.employeeId, profit: calcTransactionProfit(t), date: t.date });',
    2, 'events date (sales)');
  s = repOnce(s, 'events.push({ empId, profit });', 'events.push({ empId, profit, date: s.date });', 'events date (merchant)');
  s = repOnce(s,
    'events.push({ empId: inst.employeeId, profit: profit });',
    'events.push({ empId: inst.employeeId, profit: profit, date: inst.date });',
    'events date (installment)');

  s = repOnce(s,
    'const due = empEvents.reduce((s, e) => s + calcCommission(emp, e.profit), 0);',
    'const due = empEvents.reduce((s, e) => s + calcCommission(emp, e.profit, e.date), 0);', 'due');
  s = repOnce(s,
    'const cumulativeDue = cumEmpEvents.reduce((s, e) => s + calcCommission(emp, e.profit), 0);',
    'const cumulativeDue = cumEmpEvents.reduce((s, e) => s + calcCommission(emp, e.profit, e.date), 0);', 'cumulativeDue');
  s = repOnce(s, 'total += calcCommission(emp, e.profit);', 'total += calcCommission(emp, e.profit, e.date);', 'getTotalCommissions');
  s = repOnce(s,
    'const commission = empEvents.reduce((s, e) => s + calcCommission(emp, e.profit), 0);',
    'const commission = empEvents.reduce((s, e) => s + calcCommission(emp, e.profit, e.date), 0);', 'voice report');

  s = repOnce(s,
`                const emp = employees.find(x => x.id == id);
                if (emp) {
                    Object.assign(emp, { name, phone, commissionType, commissionValue, role: role || emp.role || 'employee' });`,
`                const emp = employees.find(x => x.id == id);
                if (emp) {
                    // تثبيت النسبة القديمة للعمليات التي سبقت التعديل
                    try {
                        const oldType = emp.commissionType || 'none';
                        const oldValue = parseFloat(emp.commissionValue) || 0;
                        if (oldType !== commissionType || oldValue !== commissionValue) {
                            if (!Array.isArray(emp.commissionHistory) || !emp.commissionHistory.length) {
                                emp.commissionHistory = [{ from: emp.createdAt || new Date(0).toISOString(), commissionType: oldType, commissionValue: oldValue }];
                            }
                            emp.commissionHistory.push({ from: new Date().toISOString(), commissionType: commissionType, commissionValue: commissionValue });
                        }
                    } catch (e) { }
                    Object.assign(emp, { name, phone, commissionType, commissionValue, role: role || emp.role || 'employee' });`,
    'employee edit history');

  s = repOnce(s,
    "                employees.push({ id: Date.now(), name, phone, commissionType, commissionValue, role: role || 'employee', pinHash: pinHash || '', createdAt: new Date().toISOString() });",
    "                const createdAt = new Date().toISOString();\n                employees.push({ id: Date.now(), name, phone, commissionType, commissionValue, role: role || 'employee', pinHash: pinHash || '', createdAt: createdAt, commissionHistory: [{ from: createdAt, commissionType: commissionType, commissionValue: commissionValue }] });",
    'employee create history');

  const anchor = `        return events;
    }

    function renderCommissions() {`;
  const block = `        return events;
    }

    // ====== ترحيل لمرة واحدة: لا يُعاد تسعير العمليات المغلقة ======
    (function migrateCommissionRateHistory() {
        try {
            if (localStorage.getItem('commissionRateHistoryV1') === '1') return;
            var changed = false;
            (employees || []).forEach(function (emp) {
                if (!emp || (Array.isArray(emp.commissionHistory) && emp.commissionHistory.length)) return;
                var payouts = (transactions || []).filter(function (t) {
                    return t && t.sourceType === 'commission_payout' && t.employeeId == emp.id;
                });
                if (!payouts.length) return;
                payouts.sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
                var cutoff = new Date(payouts[payouts.length - 1].date).toISOString();
                var paid = payouts.reduce(function (sum, t) { return sum + (parseFloat(t.amount) || 0); }, 0);
                var prior = (getCommissionEvents({ from: null, to: new Date(cutoff) }) || []).filter(function (e) { return e.empId == emp.id; });
                var profit = prior.reduce(function (sum, e) { return sum + e.profit; }, 0);
                var oldType = emp.commissionType === 'fixed' ? 'fixed' : 'percent';
                var oldValue = oldType === 'fixed'
                    ? (prior.length ? paid / prior.length : (parseFloat(emp.commissionValue) || 0))
                    : (profit > 0 ? (paid / profit) * 100 : (parseFloat(emp.commissionValue) || 0));
                if (!(oldValue > 0) || oldValue > 1000) return;
                emp.commissionHistory = [
                    { from: new Date(0).toISOString(), commissionType: oldType, commissionValue: oldValue },
                    { from: cutoff, commissionType: emp.commissionType || 'none', commissionValue: parseFloat(emp.commissionValue) || 0 }
                ];
                changed = true;
            });
            if (changed && typeof saveData === 'function') { try { saveData(); } catch (e) { } }
            localStorage.setItem('commissionRateHistoryV1', '1');
        } catch (e) { }
    })();

    function renderCommissions() {`;
  s = repOnce(s, anchor, block, 'migration');

  return s;
}

/* ------------------------------------------------------------------ */
/* Remove the global Undo feature completely: header icon, Ctrl+Z,     */
/* toast action links, undo stack/engine and every call site.          */
/* Backup/repair snapshot helpers are kept — they are not Undo.        */
/* ------------------------------------------------------------------ */
function stripUndoFeature(input) {
  let s = input;
  const subCount = (str, re, to, expected, label) => {
    const found = str.match(re) || [];
    if (found.length !== expected) {
      throw new Error('Undo patch count ' + found.length + ' != ' + expected + ': ' + label);
    }
    return str.replace(re, to);
  };

  s = repOnce(s,
`/* التراجع متاح للمدير فقط */
body.employee-mode #undoBtn { display: none !important; }
`, '', 'undo css');

  s = repOnce(s,
`        <button class="menu-icon" id="undoBtn" title="تراجع عن آخر عملية" style="display:none;">↩️</button>
`, '', 'undo button');

  s = repOnce(s,
`        // بداية سليمة لنقاط التراجع بعد تحميل البيانات
        __undoLastSnap = snapshotAll();
        __undoReady = true;
        refreshUndoButton();
`, '', 'undo init');

  s = repOnce(s, 'function showToast(message, type, opts) {', 'function showToast(message, type) {', 'toast signature');
  s = repOnce(s,
`        // allow HTML-free icon; message is plain text (XSS-safe)
        // زر إجراء اختياري داخل التوست (مثل «تراجع»)
        let life = 3000;
        if (opts && opts.actionLabel && typeof opts.onAction === 'function') {
            const btn = document.createElement('button');
            btn.textContent = opts.actionLabel;
            btn.style.cssText = 'margin-right:10px;padding:4px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.35);background:rgba(255,255,255,0.12);color:inherit;font-size:0.8rem;font-family:inherit;cursor:pointer;white-space:nowrap;';
            btn.onclick = (e) => {
                e.stopPropagation();
                try { opts.onAction(); } catch (err) { console.warn('toast action', err); }
                toast.remove();
            };
            toast.appendChild(btn);
            life = opts.duration || 8000;
        }
        container.appendChild(toast);
        setTimeout(() => { toast.style.animation = 'fadeOut 0.3s forwards'; setTimeout(() => toast.remove(), 300); }, life);`,
`        // allow HTML-free icon; message is plain text (XSS-safe)
        container.appendChild(toast);
        setTimeout(() => { toast.style.animation = 'fadeOut 0.3s forwards'; setTimeout(() => toast.remove(), 300); }, 3000);`,
    'toast action block');

  s = repOnce(s, "undo: '↩️ تراجع', ", '', 'audit undo label');
  s = repOnce(s, 'بلا قيود وهمية، وبتراجع واحد.', 'بلا قيود وهمية.', 'repair intro text');
  s = repOnce(s, ' ويمكن التراجع بضغطة واحدة.', '', 'repair all text');

  s = repOnce(s,
`    // ══════════════════════════════════════════════════════════════
    // ♻️ التراجع العام (Undo) — لقطة قبل كل حفظ واسترجاع بضغطة واحدة
    // ══════════════════════════════════════════════════════════════
    let __undoStack = [];
    let __undoSuppress = 0;
    let __undoLastSnap = null;
    let __undoPendingLabel = '';
    let __undoReady = false;
    const UNDO_MAX = 10;

`, '', 'undo variables');

  s = repOnce(s,
`    // تسمية العملية التالية (اختياري) لتظهر في زر التراجع
    window.setUndoLabel = function(label) { __undoPendingLabel = label || ''; };

    function recordUndoPoint(label) {
        if (__undoSuppress > 0 || !__undoReady) return;
        try {
            if (!__undoLastSnap) { __undoLastSnap = snapshotAll(); return; }
            const now = Date.now();
            __undoStack.push({
                ts: now, label: label || 'تعديل', snap: __undoLastSnap,
                auditLen: Array.isArray(auditLog) ? auditLog.length : 0
            });
            if (__undoStack.length > UNDO_MAX) __undoStack.shift();
            __undoPendingLabel = '';
        } catch (e) { console.warn('recordUndoPoint', e); }
        refreshUndoButton();
    }

    function refreshUndoButton() {
        try {
            const btn = document.getElementById('undoBtn');
            if (!btn) return;
            const has = __undoStack.length > 0 && isAdminSession();
            btn.style.display = has ? '' : 'none';
            if (has) btn.title = '↩️ تراجع عن: ' + __undoStack[__undoStack.length - 1].label + ' (Ctrl+Z)';
        } catch (e) { /* تجاهل */ }
    }

`, '', 'undo engine');

  s = repOnce(s,
`    window.undoLastAction = async function() {
        if (!isAdminSession()) { showToast('التراجع متاح للمدير فقط', 'error'); return false; }
        const step = __undoStack.pop();
        if (!step) { showToast('لا يوجد ما يمكن التراجع عنه', 'warning'); return false; }
        __undoSuppress++;
        try {
            if (!restoreAllSnap(step.snap)) throw new Error('snapshot_invalid');
            if (Array.isArray(auditLog) && auditLog.length > step.auditLen) auditLog = auditLog.slice(0, step.auditLen);
            logAudit('undo', 'تراجع', '', 'التراجع عن: ' + step.label);
            await saveData();
            refreshAllViews();
            showToast('↩️ تم التراجع عن: ' + step.label);
            return true;
        } catch (e) {
            showToast('تعذر التراجع: ' + (e.message || e), 'error');
            return false;
        } finally {
            __undoSuppress--;
            __undoLastSnap = snapshotAll();
            refreshUndoButton();
        }
    };

    // تراجع سريع بلوحة المفاتيح
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
        if (String(e.key).toLowerCase() !== 'z') return;
        const t = e.target;
        if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
        if (!__undoStack.length) return;
        e.preventDefault();
        window.undoLastAction();
    });

`, '', 'undo action + shortcut');

  s = repOnce(s,
`        // نقطة تراجع قبل كل حفظ (للمدير)
        recordUndoPoint(__undoPendingLabel);
        __undoLastSnap = snapshotAll();
`, '', 'saveData undo hook');

  s = repOnce(s,
`        // لا نريد أن يعيد زر التراجع البيانات المحذوفة
        __undoStack = [];
        __undoLastSnap = null;
        __undoSuppress++;

        // حفظ الحالة الفارغة في localStorage + IndexedDB (وإرسالها لمزامنة Drive إن كانت مفعّلة)
        try { await saveData(); } finally { __undoSuppress--; }
        __undoStack = [];`,
`        // حفظ الحالة الفارغة في localStorage + IndexedDB (وإرسالها لمزامنة Drive إن كانت مفعّلة)
        await saveData();`,
    'clear-data undo reset');

  s = subCount(s, /^[ \t]*setUndoLabel\([^\r\n]*\);?[ \t]*\r?\n/gm, '', 17, 'setUndoLabel calls');
  s = subCount(s, /,\s*'success',\s*\{ actionLabel: '↩️ تراجع', onAction: \(\) => window\.undoLastAction\(\) \}\);/g, ", 'success');", 14, 'undo toast links');

  return s;
}

/* ------------------------------------------------------------------ */
/* Remove the global search button, its modal, search engine and Ctrl+K */
/* shortcut. This is separate from the per-page filters.                */
/* ------------------------------------------------------------------ */
function stripGlobalSearch(input) {
  let s = input;
  s = repOnce(s,
`        <button class="menu-icon" id="globalSearchBtn" title="بحث عام (Ctrl+K)" onclick="openGlobalSearch()">🔍</button>
`, '', 'global search button');

  s = repOnce(s,
`    window.openGlobalSearch = function () {
        try {
            _modalResolve = function () {};
            document.getElementById('modalIcon').textContent = '🔍';
            document.getElementById('modalTitle').textContent = '🔍 بحث عام';
            document.getElementById('modalMessage').innerHTML =
                '<input type="text" id="gsInput" placeholder="ابحث عن منتج، تاجر، عميل، حركة، عقد…" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--border);font-size:0.95rem;" oninput="runGlobalSearch(this.value)">' +
                '<div id="gsResults" style="margin-top:10px;max-height:60vh;overflow:auto;"></div>';
            document.getElementById('modalInput').style.display = 'none';
            document.getElementById('modalNumberInput').style.display = 'none';
            document.getElementById('modalSelectInput').style.display = 'none';
            document.getElementById('modalAccountRow').style.display = 'none';
            document.getElementById('modalConfirmBtn').textContent = 'إغلاق';
            document.getElementById('modalConfirmBtn').style.display = '';
            document.getElementById('modalCancelBtn').style.display = 'none';
            document.getElementById('modalOverlay').classList.add('show');
            setTimeout(() => { const i = document.getElementById('gsInput'); if (i) i.focus(); }, 50);
            runGlobalSearch('');
        } catch (e) { showError('تعذر فتح البحث', e.message); }
    };

    window.runGlobalSearch = function (q) {
        const box = document.getElementById('gsResults');
        if (!box) return;
        q = String(q || '').trim().toLowerCase();
        const results = [];
        const push = (type, icon, label, sub, action) => results.push({ type, icon, label, sub, action });

        if (!q) {
            box.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-muted);">اكتب للبحث في كل السجلات</div>';
            return;
        }

        // منتجات
        (products || []).forEach(p => {
            const hay = ((p.name || '') + ' ' + (p.deviceName || '')).toLowerCase();
            if (hay.includes(q)) push('product', '📦', p.name || ('صنف #' + p.id), 'مخزون: ' + (p.stock || 0) + ' | تكلفة: ' + (p.costPrice || 0), "switchPage('products')");
        });
        // تجار
        (merchants || []).forEach(m => {
            if (String(m.name || '').toLowerCase().includes(q) || String(m.phone || '').includes(q))
                push('merchant', '🏪', m.name || ('تاجر #' + m.id), m.phone || '', "switchPage('merchantSales')");
        });
        // حركات
        (transactions || []).forEach(t => {
            const hay = ((t.notes || '') + ' ' + (t.type || '')).toLowerCase();
            if (hay.includes(q)) push('transaction', '💰', (t.notes || t.type || 'حركة') + ' — ' + (t.amount || 0) + ' ج', t.date ? String(t.date).slice(0, 10) : '', "switchPage('transactions')");
        });
        // أقساط
        (installments || []).forEach(i => {
            const m = merchants.find(x => x.id == i.merchantId);
            const hay = ((m ? m.name : '') + ' ' + (i.deviceName || '') + ' ' + (i.contractNo || '')).toLowerCase();
            if (hay.includes(q)) push('installment', '📅', 'عقد #' + (i.contractNo || i.id) + ' — ' + (m ? m.name : ''), 'متبقي: ' + installmentRemaining(i).toFixed(2) + ' ج', "switchPage('installments')");
        });
        // عربون
        (arabonSales || []).forEach(a => {
            const m = merchants.find(x => x.id == a.merchantId);
            const p = (products || []).find(x => x.id == a.productId);
            const hay = ((m ? m.name : '') + ' ' + (p ? p.name : '') + ' ' + (a.id || '')).toLowerCase();
            if (hay.includes(q)) push('arabon', '🤝', 'عربون #' + a.id + ' — ' + (m ? m.name : ''), 'متبقي: ' + (a.remainingAmount || 0).toFixed(2) + ' ج', "switchPage('arabonSales')");
        });
        // مبيعات/مشتريات تجار
        (merchantSales || []).forEach(s => {
            const hay = ((s.merchantName || '') + ' ' + (s.deviceName || '')).toLowerCase();
            if (hay.includes(q)) push('merchantSale', '🏪', 'بيع تاجر: ' + (s.deviceName || '') + ' — ' + (s.merchantName || ''), (s.sellPrice || 0) + ' ج', "switchPage('merchantSales')");
        });
        (merchantPurchases || []).forEach(p => {
            const hay = ((p.merchantName || '') + ' ' + (p.productName || '')).toLowerCase();
            if (hay.includes(q)) push('merchantPurchase', '🛒', 'شراء من تاجر: ' + (p.productName || '') + ' — ' + (p.merchantName || ''), (p.costPrice || 0) + ' ج', "switchPage('merchantSales')");
        });

        if (!results.length) {
            box.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-muted);">لا توجد نتائج لـ «' + esc(q) + '»</div>';
            return;
        }
        const groups = {};
        results.forEach(r => { (groups[r.type] = groups[r.type] || []).push(r); });
        const typeLabel = { product: '📦 منتجات', merchant: '🏪 تجار', transaction: '💰 حركات', installment: '📅 أقساط', arabon: '🤝 عربون', merchantSale: '🏪 مبيعات تجار', merchantPurchase: '🛒 مشتريات تجار' };
        let html = '<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:6px;">' + results.length + ' نتيجة</div>';
        Object.keys(groups).forEach(k => {
            html += '<div style="margin-bottom:8px;"><div style="font-weight:700;font-size:0.82rem;color:var(--primary);margin-bottom:4px;">' + (typeLabel[k] || k) + ' (' + groups[k].length + ')</div>';
            groups[k].slice(0, 12).forEach(r => {
                html += '<div onclick="' + r.action + '; window._closeModal(false);" style="padding:6px 8px;border-bottom:1px solid var(--border);cursor:pointer;border-radius:6px;" onmouseover="this.style.background=\\'var(--background)\\'" onmouseout="this.style.background=\\'\\'">' +
                    '<div style="font-size:0.85rem;font-weight:600;">' + esc(r.label) + '</div>' +
                    (r.sub ? '<div style="font-size:0.74rem;color:var(--text-muted);">' + esc(r.sub) + '</div>' : '') +
                    '</div>';
            });
            if (groups[k].length > 12) html += '<div style="font-size:0.72rem;color:var(--text-muted);padding:4px 8px;">… و' + (groups[k].length - 12) + ' أخرى</div>';
            html += '</div>';
        });
        box.innerHTML = html;
    };

    // اختصار Ctrl+K
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
            e.preventDefault();
            openGlobalSearch();
        }
    });
`, '', 'global search code');
  return s;
}

/* ------------------------------------------------------------------ */
/* Rename the app everywhere in the generated bundle to "إدارة المشروع". */
/* ------------------------------------------------------------------ */
function renameApp(input) {
  let s = input;
  s = repCount(s, 'نظام إدارة المبيعات والتقسيط', 'إدارة المشروع', 13, 'name: long footer');
  s = repCount(s, 'نظام الإدارة المحاسبية للموبايلات', 'إدارة المشروع', 2, 'name: accounting');
  s = repCount(s, 'نظام إدارة الموبايلات', 'إدارة المشروع', 2, 'name: mobile');
  s = repCount(s, '<title>نظام إدارة المبيعات</title>', '<title>إدارة المشروع</title>', 1, 'name: title');
  s = repCount(s, 'content="إدارة المبيعات"', 'content="إدارة المشروع"', 1, 'name: meta');
  s = repCount(s, '<div class="app-title">الإدارة المحاسبية للموبايلات</div>', '<div class="app-title">إدارة المشروع</div>', 1, 'name: header');
  s = repCount(s, 'نظام إدارة المبيعات', 'إدارة المشروع', 5, 'name: remaining');
  return s;
}

/* ------------------------------------------------------------------ */
/* Settings screen: add one collapse/expand button that hides all the   */
/* sections to reduce clutter. Each <h2> section becomes its own toggle */
/* too. App-hidden sections are left untouched. Bundle-only patch.      */
/* ------------------------------------------------------------------ */
function patchSettingsCollapse(input) {
  if (input.indexOf('id="settingsCollapseBtn"') !== -1) return input;
  const idx = input.lastIndexOf('</body>');
  if (idx < 0) throw new Error('</body> not found for settings collapse patch');

  const snippet = `
    <!-- Collapsible settings sections — bundle-only patch -->
    <script>
    (function () {
      function init() {
        var page = document.getElementById('settings');
        if (!page || page.__settingsCollapseReady) return;
        page.__settingsCollapseReady = true;

        // إظهار قسم التصنيفات المخفي مع زر عنوان يحمل الاسم والسهم.
        var cat = page.querySelector('details');
        if (cat && (cat.textContent || '').indexOf('التصنيفات والمصروفات المتكررة') !== -1) {
          cat.open = true;
          cat.style.display = '';
          var catSummary = cat.querySelector('summary');
          if (catSummary && !catSummary.querySelector('.settings-section-arrow')) {
            var catArrow = document.createElement('span');
            catArrow.className = 'settings-section-arrow';
            catArrow.textContent = cat.open ? '▼' : '▶';
            catSummary.insertBefore(catArrow, catSummary.firstChild);
            cat.addEventListener('toggle', function () {
              catArrow.textContent = cat.open ? '▼' : '▶';
              if (typeof window.__refreshSettingsMaster === 'function') window.__refreshSettingsMaster();
            });
          }
        }

        var st = document.createElement('style');
        st.textContent = [
          '.settings-collapse-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;margin:0 0 14px;padding:11px 14px;border-radius:10px;border:1px solid var(--border);background:var(--primary-light,rgba(79,70,229,.12));color:var(--primary);font-family:inherit;font-size:.92rem;font-weight:700;cursor:pointer;}',
          '.settings-collapse-btn:active{opacity:.75;}',
          '.settings-section-head{cursor:pointer;user-select:none;display:flex;align-items:center;gap:8px;transition:opacity .15s;}',
          '.settings-section-head:hover{opacity:.75;}',
          '.settings-section-arrow{font-size:.7rem;color:var(--primary);display:inline-block;width:14px;text-align:center;flex-shrink:0;}',
          '.settings-section-head.settings-collapsed{opacity:.7;}'
        ].join('');
        document.head.appendChild(st);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'settingsCollapseBtn';
        btn.className = 'settings-collapse-btn';
        btn.setAttribute('aria-expanded', 'true');
        btn.innerHTML = '<span id="settingsCollapseIcon">▼</span><span id="settingsCollapseLabel">طوي كل الأقسام</span>';
        page.insertBefore(btn, page.firstChild);

        var children = page.children;
        var i, el, card;
        var attached = [];

        // Sections that have an <h2> header: the header itself becomes the toggle.
        for (i = 0; i < children.length; i++) {
          el = children[i];
          if (!el || el.tagName !== 'H2' || el.style.display === 'none') continue;
          card = el.nextElementSibling;
          if (!card || !card.classList || !card.classList.contains('card') || card.style.display === 'none') continue;
          el.__settingsSectionCard = card;
          card.__settingsHasSectionHead = true;
          attached.push(el);
          el.classList.add('settings-section-head');
          el.setAttribute('role', 'button');
          el.setAttribute('tabindex', '0');
          el.setAttribute('aria-expanded', 'true');
          var arrow = document.createElement('span');
          arrow.className = 'settings-section-arrow';
          arrow.textContent = '▼';
          el.insertBefore(arrow, el.firstChild);
          (function (head) {
            var fire = function (e) {
              if (e) { e.preventDefault(); e.stopPropagation(); }
              setSection(head, !head.classList.contains('settings-collapsed'));
              refreshMaster();
            };
            head.addEventListener('click', fire);
            head.addEventListener('keydown', function (e) {
              if (e.key === 'Enter' || e.key === ' ') fire(e);
            });
          })(el);
        }

        // Remember which cards the app itself hides — never touch those.
        for (i = 0; i < children.length; i++) {
          el = children[i];
          if (!el || !el.classList || !el.classList.contains('card')) continue;
          if (el === btn || el.__settingsHasSectionHead) continue;
          if (el.style.display === 'none') el.__settingsAppHidden = true;
        }

        function setSection(head, collapsed) {
          if (head.classList.contains('settings-collapsed') === collapsed) return;
          head.classList.toggle('settings-collapsed', collapsed);
          if (head.__settingsSectionCard) head.__settingsSectionCard.style.display = collapsed ? 'none' : '';
          var a = head.querySelector('.settings-section-arrow');
          if (a) a.textContent = collapsed ? '▶' : '▼';
          head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }

        function items() {
          var out = [];
          attached.forEach(function (h) {
            out.push({
              get: function () { return h.classList.contains('settings-collapsed'); },
              set: function (v) { setSection(h, v); }
            });
          });
          // Cards without an <h2> (including ones injected later) are
          // discovered live so the master button covers all of them.
          var cs = page.children;
          for (var m = 0; m < cs.length; m++) {
            (function (c) {
              if (!c.classList || !c.classList.contains('card')) return;
              if (c.__settingsHasSectionHead || c.__settingsAppHidden) return;
              // بطاقة الملخص: يبقى عنوانها ظاهراً وقابلاً للضغط، ويُطوى جسمها فقط.
              if (c.id === 'dailySummaryCard') {
                var h = document.getElementById('dailySummaryHeader');
                if (h) {
                  out.push({
                    get: function () { return h.getAttribute('aria-expanded') === 'false'; },
                    set: function (v) {
                      var body = document.getElementById('dailySummaryBody');
                      var arrow = document.getElementById('dailySummaryArrow');
                      if (body) body.style.display = v ? 'none' : '';
                      h.classList.toggle('settings-collapsed', v);
                      h.setAttribute('aria-expanded', v ? 'false' : 'true');
                      if (arrow) arrow.textContent = v ? '▶' : '▼';
                    }
                  });
                }
                return;
              }
              // قسم التصنيفات: زر العنوان يفضل ظاهراً باسمه، ويُطوى محتواه فقط.
              if (c.tagName === 'DETAILS' && c.querySelector('summary') && c.querySelector('.settings-section-arrow')) {
                out.push({
                  get: function () { return c.style.display === 'none' || !c.open; },
                  set: function (v) {
                    c.style.display = '';
                    c.open = !v;
                    var a = c.querySelector('.settings-section-arrow');
                    if (a) a.textContent = v ? '▶' : '▼';
                  }
                });
                return;
              }
              out.push({
                get: function () { return c.style.display === 'none'; },
                set: function (v) { c.style.display = v ? 'none' : ''; }
              });
            })(cs[m]);
          }
          return out;
        }

        function refreshMaster() {
          var list = items();
          var all = list.length > 0 && list.every(function (x) { return x.get(); });
          var icon = document.getElementById('settingsCollapseIcon');
          var label = document.getElementById('settingsCollapseLabel');
          if (icon) icon.textContent = all ? '▶' : '▼';
          if (label) label.textContent = all ? 'فتح كل الأقسام' : 'طوي كل الأقسام';
          btn.setAttribute('aria-expanded', all ? 'false' : 'true');
        }

        btn.addEventListener('click', function (e) {
          e.preventDefault();
          var list = items();
          var collapse = !(list.length > 0 && list.every(function (x) { return x.get(); }));
          list.forEach(function (x) { x.set(collapse); });
          refreshMaster();
        });

        // السماح لقسم الملخص بتحديث حالة الزر الرئيسي عند طيه/فتحه من عنوانه.
        window.__refreshSettingsMaster = refreshMaster;
      }

      if (document.readyState === 'complete') setTimeout(init, 0);
      else window.addEventListener('load', function () { setTimeout(init, 0); });
    })();
    </script>
`;
  return input.slice(0, idx) + snippet + input.slice(idx);
}

/* ------------------------------------------------------------------ */
/* Remove the Voice Assistant completely: FAB, panel, command engine,  */
/* speech recognition/synthesis bridges and all related UI strings.    */
/* ------------------------------------------------------------------ */
function stripVoiceAssistant(input) {
  let s = input;
  if (s.indexOf('id="voiceFab"') === -1) return s;

  const start = s.indexOf('<style id="voiceStyles">');
  if (start < 0) throw new Error('voice styles block not found');
  const scriptEnd = s.indexOf('</script>', start);
  if (scriptEnd < 0) throw new Error('voice script end not found');
  // The settings-collapse script is injected after this block, so only
  // remove through the voice script's closing tag — never up to </body>.
  s = s.slice(0, start) + s.slice(scriptEnd + '</script>'.length);

  if (/voiceFab|voicePanel|VoiceAssistant|__voiceResult|__voiceError|__voiceListening|__voicePartial|voiceAssistantMuted|SpeechRecognition|speechSynthesis|SpeechSynthesisUtterance|startVoiceInput|stopVoiceInput|stopSpeaking/.test(s)) {
    throw new Error('voice assistant residue left in bundle');
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Automatic daily summary: adds a settings card and a JS sync layer    */
/* that computes today's summary with the app's own getDailySummaryData */
/* and pushes the ready-made text + schedule into native storage.       */
/* The native alarm posts the notification when the app is closed.      */
/* app_fixed.html is never edited — patch lives only in the bundle.     */
/* ------------------------------------------------------------------ */
function patchDailySummary(input) {
  if (input.indexOf("box.id = 'dailySummaryCard'") !== -1) return input;
  const idx = input.lastIndexOf('</body>');
  if (idx < 0) throw new Error('</body> not found for daily summary patch');

  const snippet = `
    <!-- Automatic daily summary — bundle-only patch -->
    <script>
    (function () {
      var A = window.AndroidBridge || null;
      var KEY_ENABLED = 'dailySummaryEnabled';
      var KEY_HOUR = 'dailySummaryHour';
      var KEY_RECIPIENT = 'dailySummaryRecipient';
      var KEY_FROM = 'dailySummaryFrom';
      var KEY_TO = 'dailySummaryTo';
      var KEY_HIDE = 'hideAmountsInNotification';
      var KEY_LOCK = 'autoLockMinutes';
      var KEY_OBLIGATIONS = 'dailySummaryObligations';

      function isoDate(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      }
      function parseDate(s) {
        var m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(s || '');
        if (!m) return null;
        var d = new Date(+m[1], +m[2] - 1, +m[3]);
        return isNaN(d.getTime()) ? null : d;
      }
      function defaultFrom() {
        var t = new Date();
        return isoDate(new Date(t.getFullYear(), t.getMonth(), 1));
      }
      function defaultTo() { return isoDate(new Date()); }
      function arabicDate(s) {
        var d = parseDate(s);
        return d ? d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' }) : (s || '');
      }

      function cfg() {
        var en = localStorage.getItem(KEY_ENABLED);
        if (en === null) en = 'true';
        var hr = parseInt(localStorage.getItem(KEY_HOUR) || '21', 10);
        if (isNaN(hr) || hr < 0 || hr > 23) hr = 21;
        var from = localStorage.getItem(KEY_FROM) || defaultFrom();
        var to = localStorage.getItem(KEY_TO) || defaultTo();
        if (!parseDate(from)) from = defaultFrom();
        if (!parseDate(to)) to = defaultTo();
        var lock = parseInt(localStorage.getItem(KEY_LOCK) || '0', 10);
        if (isNaN(lock) || lock < 0) lock = 0;
        return {
          enabled: en === 'true', hour: hr, recipient: localStorage.getItem(KEY_RECIPIENT) || '',
          from: from, to: to,
          hideAmounts: localStorage.getItem(KEY_HIDE) === 'true',
          autoLockMinutes: lock
        };
      }

      function num(n) {
        var v = Number(n) || 0;
        return v.toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
      }

      function dayWord(n) {
        return n === 1 ? 'يوم' : (n === 2 ? 'يومين' : 'أيام');
      }

      /* اتفاق على قسط أسبق يمتد ليشمل الأقساط التالية التي يحل موعدها قبل الموعد المتفق عليه */
      function coveredByAgreement(inst, slot, todayKey) {
        if (!inst || !inst.agreements || !slot || !slot.dueDate) return false;
        var hit = false;
        Object.keys(inst.agreements).forEach(function (k) {
          var a = inst.agreements[k];
          var from = parseInt(k, 10);
          if (!a || !a.until || a.until < todayKey) return;
          if (!isFinite(from) || slot.index < from) return;
          if (slot.dueDate > a.until) return;
          hit = true;
        });
        return hit;
      }

      /* نفس منطق تنبيهات الأقساط في التطبيق: متأخر (< 0 يوم) ومستحق خلال 3 أيام. */
      function installmentAlerts() {
        var late = [], soon = [];
        try {
          var today = new Date(); today.setHours(0, 0, 0, 0);
          var todayKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
          var list = (typeof installments !== 'undefined' && installments) ? installments : [];
          var people = (typeof merchants !== 'undefined' && merchants) ? merchants : [];
          list.forEach(function (inst) {
            if (!inst || inst.isPaid || inst.contractStatus === 'CLOSED_EARLY') return;
            var schedule = (typeof getInstSchedule === 'function')
              ? getInstSchedule(inst) : (inst.schedule || []);
            (schedule || []).forEach(function (slot) {
              if (!slot || slot.isPaid || slot.cancelled) return;
              var d = new Date(slot.dueDate);
              if (isNaN(d.getTime())) return;
              var diff = Math.ceil((d - today) / 86400000);
              var ag = (inst.agreements && inst.agreements[String(slot.index)]) || null;
              if (ag && ag.until) {
                // اتفاق تأجيل سداد ساري: لا يُدرج تماماً في إشعار الملخص اليومي
                // (لا يظهر على شاشة الإشعار) — يبقى في التنبيهات الداخلية للتطبيق.
                if (ag.until >= todayKey) return;
              }
              // قسط داخل مدة اتفاق ساري على قسط أسبق: يُستبعد أيضاً
              if (coveredByAgreement(inst, slot, todayKey)) return;
              if (diff >= 4) return;
              var m = people.filter(function (x) { return x && x.id == inst.merchantId; })[0];
              // المبلغ المطلوب فعلياً هو باقي القسط، مش القسط الشهري كامل.
              var monthly = Number(inst.monthlyAmount) || 0;
              var paidSlot = Number(slot.paidAmount) || 0;
              var item = {
                name: (m && m.name) || inst.deviceName || 'عميل',
                index: slot.index,
                days: Math.abs(diff),
                amount: Math.max(0, monthly - paidSlot)
              };
              if (diff < 0) late.push(item); else soon.push(item);
            });
          });
          late.sort(function (a, b) { return b.days - a.days; });
          soon.sort(function (a, b) { return a.days - b.days; });
        } catch (e) { /* تجاهل — لا نمنع الملخص بسبب قسم الأقساط */ }
        return { late: late, soon: soon };
      }

      /* التزامات/جمعيات شهرية مستقلة عن مصروفات recurringExpenses في التطبيق. */
      function monthKey(d) {
        var x = d || new Date();
        return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0');
      }

      function daysInMonth(year, month0) {
        return new Date(year, month0 + 1, 0).getDate();
      }

      function loadObligations() {
        var arr = [];
        try { arr = JSON.parse(localStorage.getItem(KEY_OBLIGATIONS) || '[]'); } catch (e) { arr = []; }
        if (!Array.isArray(arr)) return [];
        return arr.filter(function (o) {
          return o && String(o.name || '').trim() && (Number(o.amount) || 0) > 0;
        }).map(function (o, idx) {
          var day = parseInt(o.day, 10);
          if (isNaN(day) || day < 1) day = 1;
          if (day > 31) day = 31;
          return {
            id: o.id || (Date.now() + idx),
            name: String(o.name).trim(),
            amount: Number(o.amount) || 0,
            day: day,
            paidMonth: String(o.paidMonth || '')
          };
        });
      }

      function saveObligations(list) {
        localStorage.setItem(KEY_OBLIGATIONS, JSON.stringify(list || []));
      }

      function obligationAlerts() {
        var due = [], late = [];
        var today = new Date(); today.setHours(0, 0, 0, 0);
        var mk = monthKey(today);
        var maxDay = daysInMonth(today.getFullYear(), today.getMonth());
        loadObligations().forEach(function (o) {
          if (o.paidMonth === mk) return;
          var day = Math.min(o.day, maxDay);
          var dueDate = new Date(today.getFullYear(), today.getMonth(), day);
          var diff = Math.round((dueDate - today) / 86400000);
          var item = { name: o.name, amount: o.amount, day: day, days: Math.abs(diff), diff: diff };
          if (diff < 0) late.push(item);
          else if (diff <= 3) due.push(item);
        });
        late.sort(function (a, b) { return b.days - a.days; });
        due.sort(function (a, b) { return a.diff - b.diff || a.name.localeCompare(b.name); });
        return { late: late, due: due };
      }

      function obligationPhrase(x) {
        if (x.diff < 0) {
          if (x.days === 1) return 'متأخرة يوماً';
          if (x.days === 2) return 'متأخرة يومين';
          return 'متأخرة ' + x.days + ' ' + dayWord(x.days);
        }
        if (x.days === 0) return 'موعد الدفع اليوم';
        if (x.days === 1) return 'موعد الدفع غداً';
        if (x.days === 2) return 'موعد الدفع بعد يومين';
        return 'موعد الدفع بعد ' + x.days + ' ' + dayWord(x.days);
      }

      function escHtml(s) {
        var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return map[c]; });
      }

      var lastStats = { ms: 0, chars: 0, at: '' };
      window.__dailySummaryStats = function () { return lastStats; };

      function buildPayload() {
        var started = (typeof performance !== 'undefined' && performance.now)
          ? performance.now() : Date.now();
        try {
          if (typeof getDailySummaryData !== 'function') return null;
          var d = getDailySummaryData({ from: null, to: null });
          if (!d) return null;
          var c = cfg();
          var fromD = parseDate(c.from), toD = parseDate(c.to);
          if (toD) toD.setHours(23, 59, 59, 999);
          var al = installmentAlerts();
          var obl = obligationAlerts();
          var fin = null;
          try { fin = (typeof getFinancials === 'function') ? getFinancials() : null; } catch (e) { }

          // المتبقي على عقود العربون من نفس محرّك التطبيق (وديعة + دفعات جزئية).
          var arabonRemaining = 0;
          try {
            var ar = (typeof arabonSales !== 'undefined' && arabonSales) ? arabonSales
              : ((typeof arabon !== 'undefined' && arabon) ? arabon : []);
            ar.forEach(function (a) {
              var t = (typeof BusinessLogic !== 'undefined' && BusinessLogic.getArabonTotals)
                ? BusinessLogic.getArabonTotals(a) : null;
              arabonRemaining += t ? (Number(t.remaining) || 0) : (Number(a.remainingAmount) || 0);
            });
          } catch (e) { }

          var custDebt = 0;
          try {
            var ins = (typeof installments !== 'undefined' && installments) ? installments : [];
            ins.forEach(function (i) {
              custDebt += (typeof installmentRemaining === 'function')
                ? (Number(installmentRemaining(i)) || 0) : 0;
            });
          } catch (e) { }

          // صافي ذمة التجار: موجب = له، سالب = عليه.
          var merchantNet = 0;
          try {
            var ms = (typeof merchants !== 'undefined' && merchants) ? merchants : [];
            ms.forEach(function (m) {
              merchantNet += (typeof BusinessLogic !== 'undefined' && BusinessLogic.merchantBalanceParts)
                ? (Number(BusinessLogic.merchantBalanceParts(m.id).balance) || 0) : 0;
            });
          } catch (e) { }

          // مصروفات الفترة: أربع فئات فقط بلا تكرار، والمجموع من كل التصنيفات.
          var expenses = { solafiyat: 0, personal: 0, associations: 0, total: 0 };
          try {
            var txs = (typeof transactions !== 'undefined' && transactions) ? transactions : [];
            txs.forEach(function (t) {
              if (!t || t.type !== 'expense' || t.sourceType === 'commission_payout') return;
              var td = new Date(t.date);
              if (isNaN(td.getTime()) || (fromD && td < fromD) || (toD && td > toD)) return;
              var cat = String(t.category || 'أخرى').trim() || 'أخرى';
              var amt = Number(t.amount) || 0;
              expenses.total += amt;
              if (cat.indexOf('سلف') !== -1) expenses.solafiyat += amt;
              else if (cat.indexOf('شخص') !== -1) expenses.personal += amt;
              else if (cat.indexOf('جمع') !== -1 || cat.indexOf('التزام') !== -1) expenses.associations += amt;
            });
          } catch (e) { }

          var num0 = function(n){ var v=Math.round(Number(n)||0); return v.toLocaleString('ar-EG-u-nu-latn',{maximumFractionDigits:0}).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,''); };
          var sep = '------------------------------';
          var row = function(label, value){
            var l = '• ' + String(label);
            var v = String(value);
            var pad = 24 - l.length;
            if (pad < 1) pad = 1;
            out.push(l + ' '.repeat(pad) + '| ' + v);
          };
          var out = [];
          out.push('📅 الملخص اليومي — إدارة المشروع');
          out.push('📆 ' + (d.label || ''));
          out.push(sep);
          out.push('📈 الحركة اليومية');
          row('مبيعات نقدية', num0(d.cashSales) + ' ج');
          row('تحصيلات أقساط/عملاء', num0(d.collections) + ' ج');
          row('التجار', num0(Math.abs(merchantNet)) + ' ج ' + (merchantNet >= 0 ? 'له' : 'عليه'));
          out.push('💸 المصروفات');
          row('سلفيات', num0(expenses.solafiyat) + ' ج');
          row('شخصي', num0(expenses.personal) + ' ج');
          row('جمعيات', num0(expenses.associations) + ' ج');
          row('الإجمالي', num0(expenses.total) + ' ج');
          out.push('🏦 الوضع المالي');
          row('إجمالي السيولة', num0(d.cash) + ' ج');
          row('الخزينة النقدية', num0(fin ? fin.cash : 0) + ' ج');
          row('الحسابات البنكية', num0(fin ? fin.bank : 0) + ' ج');
          row('محافظ الدفع', num0(fin ? fin.vodafone : 0) + ' ج');
          row('رصيد المخزن', num0(fin ? fin.stockValue : 0) + ' ج');
          out.push('📋 المديونيات');
          row('أقساط العملاء', num0(custDebt) + ' ج');
          row('عربون العملاء', num0(arabonRemaining) + ' ج');
          row('التجار', num0(fin ? fin.merchantDebtTotal : 0) + ' ج');
          out.push(sep);
          out.push('');
          out.push('🚨 العملاء المتأخرون (' + al.late.length + ')');
          if (!al.late.length) out.push('• لا يوجد');
          else al.late.slice(0, 8).forEach(function (x) {
            out.push('• ' + x.name + ' — قسط ' + (x.index || '?') + '، تأخر ' + x.days + ' ' + dayWord(x.days));
            out.push('  ' + num0(x.amount) + ' ج');
          });
          if (al.late.length > 8) out.push('• ...و' + (al.late.length - 8) + ' حالة أخرى');
          out.push('');
          out.push('⏰ عملاء مستحقون قريباً (' + al.soon.length + ')');
          if (!al.soon.length) out.push('• لا يوجد');
          else al.soon.slice(0, 8).forEach(function (x) {
            out.push('• ' + x.name + ' — قسط ' + (x.index || '?') + '، ' +
              (x.days === 0 ? 'يستحق اليوم' : (x.days === 1 ? 'يستحق غداً' : 'يستحق بعد ' + x.days + ' ' + dayWord(x.days))));
            out.push('  ' + num0(x.amount) + ' ج');
          });
          if (al.soon.length > 8) out.push('• ...و' + (al.soon.length - 8) + ' حالة أخرى');
          out.push('');
          var obCount = obl.late.length + obl.due.length;
          out.push('💳 التزامات وجمعيات مستحقة (' + obCount + ')');
          if (!obCount) out.push('• لا يوجد');
          else {
            obl.late.slice(0, 8).forEach(function (x) {
              out.push('• ' + x.name + ' — تأخر ' + x.days + ' ' + dayWord(x.days));
              out.push('  ' + num0(x.amount) + ' ج');
            });
            if (obl.late.length > 8) out.push('• ...و' + (obl.late.length - 8) + ' التزام متأخر آخر');
            obl.due.slice(0, 8).forEach(function (x) {
              out.push('• ' + x.name + ' — ' +
                (x.days === 0 ? 'يستحق اليوم' : (x.days === 1 ? 'يستحق غداً' : 'يستحق بعد ' + x.days + ' ' + dayWord(x.days))));
              out.push('  ' + num0(x.amount) + ' ج');
            });
            if (obl.due.length > 8) out.push('• ...و' + (obl.due.length - 8) + ' التزام قريب آخر');
          }
          out.push('');
          out.push('🕒 آخر تحديث: ' + new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }));
          out.push('الملخص الاجمالي من ' + arabicDate(c.from) + ' إلى ' + arabicDate(c.to));
          var text = out.join(String.fromCharCode(10));
          var ended = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          lastStats = { ms: Math.round(ended - started), chars: text.length, at: new Date().toISOString() };
          return {
            text: text,
            netFlow: Number(d.netFlow) || 0,
            cash: Number(d.cash) || 0,
            lateCount: al.late.length,
            hideAmounts: !!(c && c.hideAmounts)
          };
        } catch (e) { return null; }
      }

      function buildText() {
        var p = buildPayload();
        return p ? p.text : '';
      }

      function sync() {
        if (!A || !A.setDailySummary) return;
        var p = buildPayload();
        if (!p) return;
        var c = cfg();
        try {
          A.setDailySummary(JSON.stringify({
            enabled: c.enabled,
            hour: c.hour,
            recipient: c.recipient,
            title: '📅 الملخص اليومي — إدارة المشروع',
            text: p.text,
            netFlow: p.netFlow,
            cash: p.cash,
            lateCount: p.lateCount,
            hideAmounts: c.hideAmounts,
            autoLockMinutes: c.autoLockMinutes
          }));
        } catch (e) { }
      }
      window.__syncDailySummary = sync;
      window.__dailySummaryText = buildText;

      window.__sendDailySummaryNow = function () {
        sync();
        try { if (A && A.sendDailySummaryNow) A.sendDailySummaryNow(); } catch (e) { }
      };

      /* الزر اليدوي: يفتح واتساب بالنص جاهزاً — بدون إشعار.
         الإشعار يظل حكراً على المنبه المجدول في الساعة المحددة. */
      window.__openWhatsAppNow = function () {
        sync();
        try { if (A && A.openWhatsAppNow) A.openWhatsAppNow(); } catch (e) { }
      };

      function status(msg, ok) {
        var el = document.getElementById('dailySummaryStatus');
        if (el) {
          el.textContent = msg;
          el.style.color = ok ? 'var(--success)' : 'var(--text-muted)';
        }
      }

      function cardHtml() {
        var opts = '';
        for (var h = 0; h < 24; h++) {
          opts += '<option value="' + h + '">' + (h < 10 ? '0' + h : h) + ':00</option>';
        }
        return '' +
          '<h2 id="dailySummaryHeader" class="settings-section-head" role="button" tabindex="0" aria-expanded="true" style="margin-top:0;display:flex;align-items:center;gap:8px;cursor:pointer;">' +
            '<span class="settings-section-arrow" id="dailySummaryArrow">▼</span> 📅 الملخص اليومي التلقائي' +
          '</h2>' +
          '<div id="dailySummaryBody">' +
          '<p style="color:var(--text-muted);font-size:.82rem;line-height:1.8;margin:0 0 12px;">' +
            'يُرسل ملخص مبيعات وتدفقات اليوم تلقائياً كإشعار على الجهاز كل يوم في الوقت المحدد — بدون أي تدخل منك. ' +
            'ويشمل الملخص العملاء المتأخرين والمستحقين خلال 3 أيام والالتزامات الشهرية المستحقة.' +
          '</p>' +
          '<label style="display:flex;align-items:center;gap:9px;font-weight:700;font-size:.9rem;margin-bottom:12px;cursor:pointer;">' +
            '<input type="checkbox" id="dailySummaryEnabled" style="width:18px;height:18px;accent-color:var(--primary);"> تفعيل الإرسال التلقائي' +
          '</label>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">' +
            '<label for="dailySummaryHour" style="font-size:.85rem;font-weight:700;">وقت الإرسال اليومي:</label>' +
            '<select id="dailySummaryHour" style="background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-family:inherit;">' + opts + '</select>' +
          '</div>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">' +
            '<label for="dailySummaryFrom" style="font-size:.85rem;font-weight:700;">من:</label>' +
            '<input type="date" id="dailySummaryFrom" dir="ltr" style="background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-family:inherit;">' +
            '<label for="dailySummaryTo" style="font-size:.85rem;font-weight:700;">إلى:</label>' +
            '<input type="date" id="dailySummaryTo" dir="ltr" style="background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-family:inherit;">' +
          '</div>' +
          '<label style="display:flex;align-items:center;gap:9px;font-weight:700;font-size:.85rem;margin-bottom:12px;cursor:pointer;">' +
            '<input type="checkbox" id="hideAmountsInNotification" style="width:17px;height:17px;accent-color:var(--primary);"> إخفاء المبالغ في الإشعار' +
          '</label>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">' +
            '<label for="autoLockMinutes" style="font-size:.85rem;font-weight:700;">قفل تلقائي بعد:</label>' +
            '<select id="autoLockMinutes" style="background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-family:inherit;">' +
              '<option value="0">معطل</option><option value="1">دقيقة</option><option value="3">3 دقائق</option><option value="5">5 دقائق</option><option value="10">10 دقائق</option>' +
            '</select>' +
          '</div>' +
          '<div style="border-top:1px solid var(--border);padding-top:12px;margin-bottom:12px;">' +
            '<h3 style="font-size:.9rem;margin:0 0 9px;">💳 الالتزامات والجمعيات الشهرية</h3>' +
            '<div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">' +
              '<input id="obligationName" type="text" placeholder="الاسم" style="flex:2;min-width:110px;box-sizing:border-box;background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:8px 10px;font-family:inherit;">' +
              '<input id="obligationAmount" type="number" min="0" step="0.01" dir="ltr" placeholder="المبلغ" style="flex:1;min-width:90px;box-sizing:border-box;background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:8px 10px;font-family:inherit;text-align:left;">' +
              '<input id="obligationDay" type="number" min="1" max="31" dir="ltr" placeholder="يوم الدفع" style="flex:1;min-width:90px;box-sizing:border-box;background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:8px 10px;font-family:inherit;text-align:left;">' +
              '<button type="button" id="obligationAddBtn" style="background:var(--primary);color:#04141a;border:0;border-radius:8px;padding:8px 11px;font-family:inherit;font-weight:800;cursor:pointer;">➕ إضافة</button>' +
            '</div>' +
            '<div id="obligationList" style="display:flex;flex-direction:column;gap:6px;"></div>' +
            '<div style="font-size:.72rem;color:var(--text-muted);margin-top:6px;">التنبيه يظهر قبل الموعد بـ 3 أيام أو بعد تأخر السداد، ويتوقف بعد تسجيل «سدّدت الشهر».</div>' +
          '</div>' +
          '<div style="margin-bottom:12px;">' +
            '<label for="dailySummaryRecipient" style="display:block;font-size:.85rem;font-weight:700;margin-bottom:5px;">رقم واتساب للمستلم (اختياري):</label>' +
            '<div style="display:flex;gap:7px;flex-wrap:wrap;">' +
              '<input type="tel" id="dailySummaryRecipient" dir="ltr" placeholder="01xxxxxxxxx" style="flex:1;min-width:160px;box-sizing:border-box;background:rgba(255,255,255,.05);color:var(--text-main);border:1px solid var(--border);border-radius:8px;padding:9px 11px;font-family:inherit;text-align:left;">' +
              '<button type="button" id="dailySummaryPickBtn" title="اختيار الرقم من جهات الاتصال" style="background:var(--primary-light,rgba(79,70,229,.12));color:var(--primary);border:1px solid var(--border);border-radius:8px;padding:9px 10px;font-family:inherit;font-weight:700;cursor:pointer;">📇 اختيار رقم</button>' +
              '<button type="button" id="dailySummaryClearBtn" title="مسح رقم المستلم" style="background:rgba(255,255,255,.05);color:var(--text-muted);border:1px solid var(--border);border-radius:8px;padding:9px 10px;font-family:inherit;font-weight:700;cursor:pointer;">🗑️ مسح</button>' +
            '</div>' +
            '<div style="font-size:.72rem;color:var(--text-muted);margin-top:4px;">زر «اختيار رقم» يفتح جهات الاتصال ويحفظ الرقم تلقائياً للإرسال. اتركه فارغاً لفتح قائمة مشاركة واتساب واختيار المحادثة يدوياً.</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" id="dailySummarySaveBtn" style="background:var(--primary);color:#04141a;border:0;border-radius:9px;padding:9px 14px;font-family:inherit;font-weight:800;cursor:pointer;">💾 حفظ الإعدادات</button>' +
            '<button type="button" id="dailySummaryTestBtn" style="background:rgba(255,255,255,.06);color:var(--text-main);border:1px solid var(--border);border-radius:9px;padding:9px 14px;font-family:inherit;font-weight:700;cursor:pointer;">📲 فتح واتساب</button>' +
            '<button type="button" id="dailySummaryCheckBtn" style="background:rgba(255,255,255,.06);color:var(--text-main);border:1px solid var(--border);border-radius:9px;padding:9px 14px;font-family:inherit;font-weight:700;cursor:pointer;">🔍 فحص البيانات</button>' +
          '</div>' +
          '<div id="dailySummaryStatus" style="font-size:.78rem;color:var(--text-muted);margin-top:9px;"></div>' +
          '</div>';
      }

      function renderObligations() {
        var list = document.getElementById('obligationList');
        if (!list) return;
        var obs = loadObligations();
        var mk = monthKey();
        if (!obs.length) {
          list.innerHTML = '<div style="font-size:.78rem;color:var(--text-muted);">لا توجد التزامات مضافة</div>';
          return;
        }
        list.innerHTML = obs.map(function (o) {
          var paid = o.paidMonth === mk;
          return '<div style="display:flex;gap:7px;align-items:center;justify-content:space-between;background:rgba(255,255,255,.04);border:1px solid var(--border);border-radius:8px;padding:7px 9px;">' +
            '<span style="font-size:.8rem;flex:1;">' + escHtml(o.name) + ' — ' + num(o.amount) + ' ج • يوم ' + o.day + '</span>' +
            (paid
              ? '<span style="font-size:.72rem;color:var(--success);white-space:nowrap;">✅ مسدّدة الشهر</span>'
              : '<button type="button" data-ob-pay="' + escHtml(o.id) + '" style="background:rgba(255,255,255,.06);color:var(--success);border:1px solid var(--border);border-radius:7px;padding:5px 8px;font-family:inherit;font-size:.72rem;font-weight:700;cursor:pointer;white-space:nowrap;">✅ سدّدت الشهر</button>') +
            '<button type="button" data-ob-del="' + escHtml(o.id) + '" title="حذف" style="background:rgba(255,255,255,.05);color:var(--danger);border:1px solid var(--border);border-radius:7px;padding:5px 8px;font-family:inherit;font-size:.75rem;cursor:pointer;">🗑️</button>' +
          '</div>';
        }).join('');
        Array.prototype.forEach.call(list.querySelectorAll('[data-ob-pay]'), function (btn) {
          btn.addEventListener('click', function () { markObligationPaid(btn.getAttribute('data-ob-pay')); });
        });
        Array.prototype.forEach.call(list.querySelectorAll('[data-ob-del]'), function (btn) {
          btn.addEventListener('click', function () { deleteObligation(btn.getAttribute('data-ob-del')); });
        });
      }

      function addObligation() {
        var nameEl = document.getElementById('obligationName');
        var amountEl = document.getElementById('obligationAmount');
        var dayEl = document.getElementById('obligationDay');
        var name = nameEl ? (nameEl.value || '').trim() : '';
        var amount = Number(amountEl && amountEl.value);
        var day = parseInt(dayEl && dayEl.value, 10);
        if (!name) { status('⚠️ اكتب اسم الالتزام', false); return; }
        if (!(amount > 0)) { status('⚠️ أدخل مبلغاً صحيحاً', false); return; }
        if (isNaN(day) || day < 1 || day > 31) { status('⚠️ يوم الدفع من 1 إلى 31', false); return; }
        var list = loadObligations();
        list.push({ id: Date.now(), name: name, amount: amount, day: day, paidMonth: '' });
        saveObligations(list);
        if (nameEl) nameEl.value = '';
        if (amountEl) amountEl.value = '';
        renderObligations();
        sync();
        status('✅ تمت إضافة الالتزام', true);
      }

      function markObligationPaid(id) {
        var list = loadObligations();
        var found = false;
        list.forEach(function (o) {
          if (String(o.id) === String(id)) { o.paidMonth = monthKey(); found = true; }
        });
        if (!found) return;
        saveObligations(list);
        renderObligations();
        sync();
        status('✅ تم تسجيل السداد لهذا الشهر', true);
      }

      function deleteObligation(id) {
        var list = loadObligations().filter(function (o) { return String(o.id) !== String(id); });
        saveObligations(list);
        renderObligations();
        sync();
        status('✅ تم حذف الالتزام', true);
      }

      function loadForm() {
        var c = cfg();
        var cb = document.getElementById('dailySummaryEnabled');
        if (cb) cb.checked = c.enabled;
        var sel = document.getElementById('dailySummaryHour');
        if (sel) sel.value = String(c.hour);
        var from = document.getElementById('dailySummaryFrom');
        if (from) from.value = c.from;
        var to = document.getElementById('dailySummaryTo');
        if (to) to.value = c.to;
        var hide = document.getElementById('hideAmountsInNotification');
        if (hide) hide.checked = c.hideAmounts;
        var lock = document.getElementById('autoLockMinutes');
        if (lock) lock.value = String(c.autoLockMinutes);
        var inp = document.getElementById('dailySummaryRecipient');
        if (inp) inp.value = c.recipient;
        renderObligations();
      }

      function saveForm() {
        var cb = document.getElementById('dailySummaryEnabled');
        var sel = document.getElementById('dailySummaryHour');
        var from = document.getElementById('dailySummaryFrom');
        var to = document.getElementById('dailySummaryTo');
        var hide = document.getElementById('hideAmountsInNotification');
        var lock = document.getElementById('autoLockMinutes');
        var inp = document.getElementById('dailySummaryRecipient');
        localStorage.setItem(KEY_ENABLED, cb && cb.checked ? 'true' : 'false');
        localStorage.setItem(KEY_HOUR, sel ? String(parseInt(sel.value, 10) || 21) : '21');
        localStorage.setItem(KEY_FROM, from && parseDate(from.value) ? from.value : defaultFrom());
        localStorage.setItem(KEY_TO, to && parseDate(to.value) ? to.value : defaultTo());
        localStorage.setItem(KEY_HIDE, hide && hide.checked ? 'true' : 'false');
        localStorage.setItem(KEY_LOCK, lock ? String(parseInt(lock.value, 10) || 0) : '0');
        var rv = inp ? (inp.value || '').trim() : '';
        if (rv && typeof window.normWaNumber === 'function') {
          var nn = window.normWaNumber(rv);
          if (nn) rv = '+' + nn;
        }
        localStorage.setItem(KEY_RECIPIENT, rv);
        if (inp && rv) inp.value = rv;
        sync();
        status('✅ تم الحفظ — سيُرسل الملخص تلقائياً كل يوم.', true);
      }

      /* طي/فتح قسم الملخص بضغط عنوانه — مثل باقي أقسام الإعدادات */
      function setCardCollapsed(collapsed) {
        var head = document.getElementById('dailySummaryHeader');
        var body = document.getElementById('dailySummaryBody');
        var arrow = document.getElementById('dailySummaryArrow');
        if (!head || !body) return;
        body.style.display = collapsed ? 'none' : '';
        head.classList.toggle('settings-collapsed', collapsed);
        head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        if (arrow) arrow.textContent = collapsed ? '▶' : '▼';
        if (typeof window.__refreshSettingsMaster === 'function') window.__refreshSettingsMaster();
      }

      function toggleCard() {
        var head = document.getElementById('dailySummaryHeader');
        setCardCollapsed(head && head.getAttribute('aria-expanded') !== 'false');
      }

      /* زر اختيار رقم واتساب من جهات الاتصال — يحفظ الرقم فوراً للإرسال التلقائي */
      function pickRecipient() {
        if (typeof window.__pickContactNative !== 'function') {
          status('⚠️ منتقي جهات الاتصال غير متاح في هذا التطبيق', false);
          return;
        }
        window.__pickContactNative('none').then(function (contacts) {
          if (!contacts || !contacts.length) { status('لم يتم اختيار جهة اتصال', false); return; }
          var c = contacts[0] || {};
          var tels = Array.isArray(c.tel) ? c.tel : [];
          var name = Array.isArray(c.name) ? c.name.join(' ') : (c.name || '');
          function finish() {
            var el = document.getElementById('dailySummaryRecipient');
            var phone = el ? (el.value || '').trim() : '';
            saveForm();
            status(phone
              ? ('✅ تم اختيار ' + (name || 'جهة الاتصال') + ' — حُفظ الرقم ' + phone + ' للإرسال التلقائي')
              : '⚠️ الجهة المختارة ليس لها رقم هاتف', !!phone);
          }
          if (typeof window.__fillContactPhone === 'function' && tels.length > 0) {
            try {
              Promise.resolve(window.__fillContactPhone('dailySummaryRecipient', JSON.stringify(tels)))
                .then(finish).catch(function () { finish(); });
              return;
            } catch (e) { }
          }
          var input = document.getElementById('dailySummaryRecipient');
          if (input) input.value = tels.length ? tels[0] : '';
          finish();
        }).catch(function () { status('تعذّر قراءة جهة الاتصال', false); });
      }

      function wire() {
        var head = document.getElementById('dailySummaryHeader');
        if (head && !head.__dsWired) {
          head.__dsWired = true;
          head.addEventListener('click', toggleCard);
          head.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCard(); }
          });
        }
        var saveBtn = document.getElementById('dailySummarySaveBtn');
        if (saveBtn && !saveBtn.__dsWired) {
          saveBtn.__dsWired = true;
          saveBtn.addEventListener('click', saveForm);
        }
        var testBtn = document.getElementById('dailySummaryTestBtn');
        if (testBtn && !testBtn.__dsWired) {
          testBtn.__dsWired = true;
          testBtn.addEventListener('click', function () {
            window.__openWhatsAppNow();
            status('✅ تُفتح محادثة واتساب والنص جاهز — اضغط إرسال داخل واتساب.', true);
          });
        }
        var checkBtn = document.getElementById('dailySummaryCheckBtn');
        if (checkBtn && !checkBtn.__dsWired) {
          checkBtn.__dsWired = true;
          checkBtn.addEventListener('click', function () {
            try {
              if (typeof BusinessLogic === 'undefined' || typeof BusinessLogic.reconcile !== 'function') {
                status('⚠️ دالة فحص البيانات غير متاحة', false);
                return;
              }
              var issues = BusinessLogic.reconcile() || [];
              var s = window.__dailySummaryStats ? window.__dailySummaryStats() : null;
              var perf = s ? (' · توليد الملخص ' + s.ms + 'ms / ' + s.chars + ' حرف') : '';
              status(issues.length
                ? ('⚠️ الفحص لقى ' + issues.length + ' ملاحظة — راجع مركز الإصلاح في الإعدادات' + perf)
                : ('✅ الفحص تمام — مفيش فروق' + perf), issues.length === 0);
            } catch (e) {
              status('⚠️ تعذّر فحص البيانات', false);
            }
          });
        }
        var pickBtn = document.getElementById('dailySummaryPickBtn');
        if (pickBtn && !pickBtn.__dsWired) {
          pickBtn.__dsWired = true;
          pickBtn.addEventListener('click', pickRecipient);
        }
        var clearBtn = document.getElementById('dailySummaryClearBtn');
        if (clearBtn && !clearBtn.__dsWired) {
          clearBtn.__dsWired = true;
          clearBtn.addEventListener('click', function () {
            var inp = document.getElementById('dailySummaryRecipient');
            if (inp) inp.value = '';
            saveForm();
            status('✅ تم مسح رقم المستلم — سيُفتح واتساب للمشاركة يدوياً', true);
          });
        }
        var addObBtn = document.getElementById('obligationAddBtn');
        if (addObBtn && !addObBtn.__dsWired) {
          addObBtn.__dsWired = true;
          addObBtn.addEventListener('click', addObligation);
          var dayInput = document.getElementById('obligationDay');
          if (dayInput && !dayInput.__dsWired) {
            dayInput.__dsWired = true;
            dayInput.addEventListener('keydown', function (e) {
              if (e.key === 'Enter') addObligation();
            });
          }
        }
      }

      function injectCard() {
        var page = document.getElementById('settings');
        if (document.getElementById('dailySummaryCard')) {
          loadForm(); wire();
          return;
        }
        if (!page) return;
        var box = document.createElement('div');
        box.className = 'card';
        box.id = 'dailySummaryCard';
        box.innerHTML = cardHtml();
        // نضع البطاقة في أعلى الإعدادات (بعد زر الطي) لتكون سهلة الوصول دائماً.
        var anchor = document.getElementById('settingsCollapseBtn');
        if (anchor && anchor.parentNode === page) page.insertBefore(box, anchor.nextSibling);
        else page.insertBefore(box, page.firstChild);
        loadForm();
        wire();
      }

      function boot(attempt) {
        injectCard();
        if ((attempt || 0) < 40 && !document.getElementById('dailySummaryCard')) {
          setTimeout(function () { boot((attempt || 0) + 1); }, 500);
        }
      }
      if (document.readyState === 'complete') setTimeout(function () { boot(0); }, 0);
      else window.addEventListener('load', function () { setTimeout(function () { boot(0); }, 0); });

      var origSwitch = window.switchPage;
      if (typeof origSwitch === 'function') {
        window.switchPage = function () {
          var r = origSwitch.apply(this, arguments);
          if (String(arguments[0]) === 'settings') setTimeout(injectCard, 150);
          return r;
        };
      }

      function hook(attempt) {
        if (typeof window.saveData === 'function' && !window.__dailySummaryHooked) {
          var orig = window.saveData;
          window.saveData = function () {
            var r = orig.apply(this, arguments);
            try { sync(); } catch (e) { }
            return r;
          };
          window.__dailySummaryHooked = true;
          return;
        }
        if ((attempt || 0) < 80) setTimeout(function () { hook((attempt || 0) + 1); }, 500);
      }
      hook(0);

      setTimeout(sync, 12000);
      setInterval(sync, 5 * 60 * 1000);
      try {
        document.addEventListener('visibilitychange', function () { if (document.hidden) sync(); });
        window.addEventListener('pagehide', function () { sync(); });
      } catch (e) { }
    })();
    </script>
`;
  return input.slice(0, idx) + snippet + input.slice(idx);
}

/* ------------------------------------------------------------------ */
/* Split-payment integrity: each leg must post to its own account type. */
/* app_fixed.html is never edited — patches go into generated bundle.   */
/* ------------------------------------------------------------------ */
function patchSplitPayments(input) {
  let s = input;
  const eol = s.indexOf('\r\n') >= 0 ? '\r\n' : '\n';

  // 1) Opening-stock split account selects must be type-filtered.
  const selOld = [
    "        setSel('prodCashAccSelect', '<option value=\"\">اختر حساب كاش</option>' + accountOptionsNoEmpty);",
    "        setSel('prodBankAccSelect', '<option value=\"\">اختر حساب بنك/فودافون</option>' + accountOptionsNoEmpty);"
  ].join(eol);
  const selNew = [
    "        const cashAccountOptions = activeAccs.filter(a => a.type === 'cash').map(a => '<option value=\"' + a.id + '\">' + (a.type === 'bank' ? '🏦' : a.type === 'vodafone' ? '📱' : '💵') + ' ' + a.name + (a.code ? ' [' + a.code + ']' : '') + '</option>').join('');",
    "        const bankAccountOptions = activeAccs.filter(a => (a.type === 'bank' || a.type === 'vodafone')).map(a => '<option value=\"' + a.id + '\">' + (a.type === 'bank' ? '🏦' : a.type === 'vodafone' ? '📱' : '💵') + ' ' + a.name + (a.code ? ' [' + a.code + ']' : '') + '</option>').join('');",
    "        setSel('prodCashAccSelect', '<option value=\"\">اختر حساب كاش</option>' + cashAccountOptions);",
    "        setSel('prodBankAccSelect', '<option value=\"\">اختر حساب بنك/فودافون</option>' + bankAccountOptions);"
  ].join(eol);
  s = repOnce(s, selOld, selNew, 'split account selects');

  // 2) Arabon split bank account list must exclude cash accounts.
  const accOld = "            let accOpts = accounts.filter(ac => !ac.archived).map(ac => '<option value=\"' + ac.id + '\">' + (ac.type === 'bank' ? '🏦' : ac.type === 'vodafone' ? '📱' : '💵') + ' ' + ac.name + '</option>').join('');";
  const accNew = accOld + eol + "            let bankAccOpts = accounts.filter(ac => !ac.archived && (ac.type === 'bank' || ac.type === 'vodafone')).map(ac => '<option value=\"' + ac.id + '\">' + (ac.type === 'bank' ? '🏦' : '📱') + ' ' + ac.name + '</option>').join('');";
  s = repOnce(s, accOld, accNew, 'arabon bank options');
  s = repCount(s,
    "'<select id=\"arabonSplitAccSelect\" style=\"width:100%;padding:8px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;\">' + accOpts + '</select>' +",
    "'<select id=\"arabonSplitAccSelect\" style=\"width:100%;padding:8px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;\">' + bankAccOpts + '</select>' +",
    1, 'arabon split select');

  // 3) BusinessLogic helper: reject split legs posted to the wrong account type.
  const sumOld = [
    '        // التحقق من أن مجموع الكاش + البنك يساوي الإجمالي (عند استخدام التقسيم)',
    '        splitSumValid(total, cash, bank) {',
    '            const c = this.toNum(cash);',
    '            const b = this.toNum(bank);',
    '            if (c < 0 || b < 0) return false;',
    '            if (c === 0 && b === 0) return true; // لم يُستخدم التقسيم',
    '            return Math.abs((c + b) - this.toNum(total)) <= 0.01;',
    '        },'
  ].join(eol);
  const sumNew = sumOld + eol + [
    '',
    '        // كل طرف في الدفع المقسّم يجب أن يُسجَّل في حساب من نوعه الصحيح.',
    '        splitLegAccountsValid(cashAccountId, bankAccountId, cashAmount, bankAmount) {',
    '            const c = this.toNum(cashAmount);',
    '            const b = this.toNum(bankAmount);',
    '            const valid = (id, kind) => {',
    '                if (id == null || id === \'\') {',
    '                    if (kind !== \'cash\') return false;',
    '                    const defId = this.defaultAccountId();',
    '                    const def = accounts.find(a => a.id == defId);',
    '                    return !!def && !def.archived && def.type === \'cash\';',
    '                }',
    '                const a = accounts.find(x => x.id == id);',
    '                if (!a || a.archived) return false;',
    '                return kind === \'cash\' ? a.type === \'cash\' : (a.type === \'bank\' || a.type === \'vodafone\');',
    '            };',
    '            return (!c || valid(cashAccountId, \'cash\')) && (!b || valid(bankAccountId, \'bank\'));',
    '        },'
  ].join(eol);
  s = repOnce(s, sumOld, sumNew, 'split account helper');

  // 4) Enforce the helper in every split-capable BusinessLogic method.
  let enforced = 0;
  s = s.replace(
    /if \(hasSplit && !this\.splitSumValid\(([^)]*)\)\) \{\r?\n(\s*)return \{ success: false, reason: 'split_mismatch', ([^\n]*)\};\r?\n\s*\}/g,
    function (whole, args, indent, rest) {
      enforced += 1;
      return whole + eol + indent +
        "if (hasSplit && !this.splitLegAccountsValid(cashAccountId, bankAccountId, cash, bank)) {" + eol +
        indent + "    return { success: false, reason: 'split_account_mismatch', cashAccountId, bankAccountId, cash, bank };" + eol +
        indent + '}';
    }
  );
  if (enforced !== 7) throw new Error('split account checks expected 7, got ' + enforced);

  // 5) Validate opening-stock split selections before any write.
  const bankAccOld = "                        let bankAcc = document.getElementById('prodBankAccSelect')?.value || undefined;";
  const bankAccNew = bankAccOld + eol + [
    "                        if (openingCash > 0 && cashAcc && !accounts.some(a => a.id == cashAcc && !a.archived && a.type === 'cash')) { showToast('حساب الكاش المختار غير صحيح', 'error'); return; }",
    "                        if (openingBank > 0 && (!bankAcc || !accounts.some(a => a.id == bankAcc && !a.archived && (a.type === 'bank' || a.type === 'vodafone')))) { showToast('اختر حساب بنك/فودافون صحيحاً للمبلغ البنكي', 'error'); return; }"
  ].join(eol);
  s = repOnce(s, bankAccOld, bankAccNew, 'opening stock split validation');

  return s;
}

if (!fs.existsSync(source)) {
  console.error('Source not found: ' + source);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* Split-toggle fix moved out of app_fixed.html into the generated      */
/* bundle: the checkbox fires toggleProdSplit() once, the pill click    */
/* is guarded against double-firing, entered split amounts are honoured */
/* even without the toggle, and the in-app version strings stay 1.12.1. */
/* ------------------------------------------------------------------ */
function patchSplitToggleFix(input) {
  let s = input;
  s = repOnce(s,
    '<input type="checkbox" id="prodSplitToggle" style=',
    '<input type="checkbox" id="prodSplitToggle" onchange="toggleProdSplit()" style=',
    'prodSplitToggle onchange');
  s = repOnce(s,
    '<span id="prodSplitPill" onclick="var cb=',
    '<span id="prodSplitPill" onclick="event.preventDefault(); event.stopPropagation(); var cb=',
    'prodSplitPill click guard');
  s = repOnce(s,
    [
      '            // التحقق من قيمة المخزون الافتتاحي وتقسيم الدفع قبل أي كتابة',
      '            let openingTotal = (cost + expenses) * p.stock;',
      "            let openingSplitOn = document.getElementById('prodSplitToggle')?.checked;",
      '            let openingCash = 0, openingBank = 0;',
      '            if (!id && p.stock > 0 && openingSplitOn) {',
      "                openingCash = parseFloat(document.getElementById('prodCashAmount').value) || 0;",
      "                openingBank = parseFloat(document.getElementById('prodBankAmount').value) || 0;"
    ].join('\n'),
    [
      '            // التحقق من قيمة المخزون الافتتاحي وتقسيم الدفع قبل أي كتابة',
      '            let openingTotal = (cost + expenses) * p.stock;',
      '            let openingCash = 0, openingBank = 0;',
      "            let openingSplitOn = !!document.getElementById('prodSplitToggle')?.checked;",
      '            if (!id && p.stock > 0) {',
      "                const cashEl = document.getElementById('prodCashAmount');",
      "                const bankEl = document.getElementById('prodBankAmount');",
      '                openingCash = parseFloat(cashEl && cashEl.value) || 0;',
      '                openingBank = parseFloat(bankEl && bankEl.value) || 0;',
      '                // حماية: أي مبلغ مقسّم مُدخل يُعامل كتقسيم حتى لو لم تُعلَّم خانة التقسيم',
      '                if (!openingSplitOn && (openingCash > 0 || openingBank > 0)) openingSplitOn = true;',
      '            }',
      '            if (!id && p.stock > 0 && openingSplitOn) {'
    ].join('\n'),
    'opening stock split auto-detect');
  s = repOnce(s, 'v1.12.0', 'v1.12.1', 'ui version label');
  s = repOnce(s, "let version = '1.12.0';", "let version = '1.12.1';", 'backup version label');
  return s;
}

/* ------------------------------------------------------------------ */
/* Account opening balance is recorded as a dated ledger entry on the   */
/* account creation date. The type opening_balance is excluded from     */
/* income/expense totals, so balances are never double counted.         */
/* ------------------------------------------------------------------ */
function patchAccountOpeningBalance(input) {
  let s = input;

  // Creation: keep the exact creation timestamp and post one dated entry.
  s = repOnce(s,
    [
      '                let newCode = BusinessLogic.nextAccountCode();',
      '                accounts.push({',
      '                    id: Date.now(),'
    ].join('\n'),
    [
      '                let newCode = BusinessLogic.nextAccountCode();',
      '                let createdAt = new Date().toISOString();',
      '                let newAccountId = Date.now();',
      '                accounts.push({',
      '                    id: newAccountId,'
    ].join('\n'),
    'account creation id/timestamp');
  s = repOnce(s,
    [
      '                    createdAt: new Date().toISOString()',
      '                });',
      "                logAudit('create', 'حساب', newCode,"
    ].join('\n'),
    [
      '                    createdAt: createdAt',
      '                });',
      "                if (balance > 0) {",
      "                    BusinessLogic.postTransaction({",
      "                        type: 'opening_balance', amount: balance, accountId: newAccountId,",
      "                        notes: 'رصيد افتتاحي — ' + name,",
      "                        sourceType: 'account_opening', sourceId: String(newAccountId),",
      "                        operationType: 'create', date: createdAt",
      '                    });',
      '                }',
      "                logAudit('create', 'حساب', newCode,"
    ].join('\n'),
    'account opening entry');

  // Editing an opening balance keeps the dated entry in sync.
  s = repOnce(s,
    [
      '                old.balance = balance;',
      '                old.notes = notes;'
    ].join('\n'),
    [
      '                old.balance = balance;',
      '                old.notes = notes;',
      "                let obTxn = transactions.find(t => t && t.sourceType === 'account_opening' && String(t.sourceId) === String(old.id));",
      '                if (obTxn) {',
      '                    if (balance > 0) {',
      '                        obTxn.amount = balance;',
      '                        obTxn.date = old.createdAt || obTxn.date;',
      "                        obTxn.notes = 'رصيد افتتاحي — ' + name;",
      '                    } else {',
      '                        transactions.splice(transactions.indexOf(obTxn), 1);',
      '                    }',
      '                } else if (balance > 0) {',
      "                    BusinessLogic.postTransaction({",
      "                        type: 'opening_balance', amount: balance, accountId: old.id,",
      "                        notes: 'رصيد افتتاحي — ' + name,",
      "                        sourceType: 'account_opening', sourceId: String(old.id),",
      "                        operationType: 'create', date: old.createdAt || new Date().toISOString()",
      '                    });',
      '                }'
    ].join('\n'),
    'account opening entry sync on edit');

  // Legacy-only reconcile warning: our new dated entries are intentional.
  s = repOnce(s,
    "if (t.type === 'opening_balance') this.addIssue('transactions','medium'",
    "if (t.type === 'opening_balance' && t.sourceType !== 'account_opening') this.addIssue('transactions','medium'",
    'reconcile skips dated opening entries');

  // Statement (on-screen): show the dated entry in the incoming column
  // without adding it to the running balance (already in a.balance).
  s = repOnce(s,
    [
      "                    let d = new Date(t.date).toLocaleDateString('ar-EG-u-nu-latn');",
      '                    let isIn = INCOME_TRANS_TYPES.includes(t.type);',
      '                    let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '                    if (isIn) runningBalCalc += t.amount;'
    ].join('\n'),
    [
      "                    let d = new Date(t.date).toLocaleDateString('ar-EG-u-nu-latn');",
      "                    let isOpening = t.type === 'opening_balance';",
      '                    let isIn = INCOME_TRANS_TYPES.includes(t.type) || isOpening;',
      '                    let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '                    if (isIn && !isOpening) runningBalCalc += t.amount;'
    ].join('\n'),
    'statement opening row');

  // Printable statement.
  s = repOnce(s,
    [
      "            let d = new Date(t.date).toLocaleDateString('ar-EG-u-nu-latn');",
      '            let isIn = INCOME_TRANS_TYPES.includes(t.type);',
      '            let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '            if (isIn) runningBalCalc += t.amount;'
    ].join('\n'),
    [
      "            let d = new Date(t.date).toLocaleDateString('ar-EG-u-nu-latn');",
      "            let isOpening = t.type === 'opening_balance';",
      '            let isIn = INCOME_TRANS_TYPES.includes(t.type) || isOpening;',
      '            let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '            if (isIn && !isOpening) runningBalCalc += t.amount;'
    ].join('\n'),
    'print statement opening row');

  // CSV export.
  s = repOnce(s,
    [
      "        accTxns.forEach(t => {",
      '            let isIn = INCOME_TRANS_TYPES.includes(t.type);',
      '            let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '            if (isIn) running += t.amount;'
    ].join('\n'),
    [
      '        accTxns.forEach(t => {',
      "            let isOpening = t.type === 'opening_balance';",
      '            let isIn = INCOME_TRANS_TYPES.includes(t.type) || isOpening;',
      '            let isOut = EXPENSE_TRANS_TYPES.includes(t.type);',
      '            if (isIn && !isOpening) running += t.amount;'
    ].join('\n'),
    'csv statement opening row');

  return s;
}

/* ------------------------------------------------------------------ */
/* Paid arabon contracts move to an archive instead of staying in the  */
/* active contracts list. Existing paid contracts are backfilled once.  */
/* ------------------------------------------------------------------ */
function retiredPatchReducingInstallments(input) {
  // Retired: the reducing-balance / early-settlement module now lives in app_fixed.html.
  // Keeping this as a no-op avoids injecting a second, conflicting implementation.
  return input;
  let s = input;

  // 1) Register theappend-only contract stores in IndexedDB and in global scope.
  s = repOnce(s, '    const DB_VERSION = 6;', '    const DB_VERSION = 7;',
    'reducing db version');

  s = repOnce(s,
    "    const STORE_NAMES = ['products', 'merchants', 'transactions', 'installments', 'msgTemplates', 'merchantSales', 'merchantPayments', 'merchantPurchases', 'merchantPaymentsOut', 'partners', 'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses', 'auditLog', 'expenseCategories', 'incomeCategories'];",
    [
      "    const STORE_NAMES = ['products', 'merchants', 'transactions', 'installments', 'msgTemplates', 'merchantSales', 'merchantPayments', 'merchantPurchases', 'merchantPaymentsOut', 'partners', 'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses', 'auditLog', 'expenseCategories', 'incomeCategories', 'installmentLedger', 'installmentEvents', 'contractAudit'];",
      '    let installmentLedger = [];',
      '    let installmentEvents = [];',
      '    let contractAudit = [];'
    ].join('\n'),
    'reducing store names');

  // 2) IDB load/save maps.
  s = repOnce(s,
    "        else if (name === 'incomeCategories') incomeCategories = Array.isArray(data) && data[0] && Array.isArray(data[0].items) ? data[0].items : data;",
    [
      "        else if (name === 'incomeCategories') incomeCategories = Array.isArray(data) && data[0] && Array.isArray(data[0].items) ? data[0].items : data;",
      "        else if (name === 'installmentLedger') installmentLedger = data;",
      "        else if (name === 'installmentEvents') installmentEvents = data;",
      "        else if (name === 'contractAudit') contractAudit = data;"
    ].join('\n'),
    'reducing assignData');

  s = repOnce(s,
    '        const allData = { products, merchants, transactions, installments, msgTemplates, merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, employees, recurringExpenses, auditLog, expenseCategories, incomeCategories };',
    '        const allData = { products, merchants, transactions, installments, msgTemplates, merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, employees, recurringExpenses, auditLog, expenseCategories, incomeCategories, installmentLedger, installmentEvents, contractAudit };',
    'reducing idb allData');

  // 3) LocalStorage save + undo snapshots.
  s = repOnce(s,
    "        lsSet('incomeCategories', JSON.stringify(incomeCategories));",
    [
      "        lsSet('incomeCategories', JSON.stringify(incomeCategories));",
      "        lsSet('installmentLedger', JSON.stringify(installmentLedger));",
      "        lsSet('installmentEvents', JSON.stringify(installmentEvents));",
      "        lsSet('contractAudit', JSON.stringify(contractAudit));"
    ].join('\n'),
    'reducing saveData');

  s = repOnce(s,
    '                expenseCategories: __cloneDeep(expenseCategories), incomeCategories: __cloneDeep(incomeCategories),',
    [
      '                expenseCategories: __cloneDeep(expenseCategories), incomeCategories: __cloneDeep(incomeCategories),',
      '                installmentLedger: __cloneDeep(installmentLedger),',
      '                installmentEvents: __cloneDeep(installmentEvents),',
      '                contractAudit: __cloneDeep(contractAudit),'
    ].join('\n'),
    'reducing snapshotAll');

  s = repOnce(s,
    '        incomeCategories = s.incomeCategories || [];',
    [
      '        incomeCategories = s.incomeCategories || [];',
      '        installmentLedger = s.installmentLedger || [];',
      '        installmentEvents = s.installmentEvents || [];',
      '        contractAudit = s.contractAudit || [];'
    ].join('\n'),
    'reducing restoreAllSnap');

  // 4) Backup export/import (all plain/encrypted/share/drive builders).
  s = repCount(s,
    'merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, openingCapital, employees, recurringExpenses, expenseCategories, incomeCategories',
    'merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, openingCapital, employees, recurringExpenses, expenseCategories, incomeCategories, installmentLedger, installmentEvents, contractAudit',
    6, 'reducing backup exports');

  s = repOnce(s,
    [
      "            'auditLog', 'expenseCategories', 'incomeCategories'];"
    ].join('\n'),
    [
      "            'auditLog', 'expenseCategories', 'incomeCategories',",
      "            'installmentLedger', 'installmentEvents', 'contractAudit'];"
    ].join('\n'),
    'reducing backup optional arrays');

  s = repOnce(s,
    '        auditLog = data.auditLog || [];',
    [
      '        auditLog = data.auditLog || [];',
      '        installmentLedger = data.installmentLedger || [];',
      '        installmentEvents = data.installmentEvents || [];',
      '        contractAudit = data.contractAudit || [];'
    ].join('\n'),
    'reducing backup assignments');

  // 5) Reset must clear the new stores too.
  s = repOnce(s,
    '            auditLog = [];',
    [
      '            auditLog = [];',
      '            installmentLedger = [];',
      '            installmentEvents = [];',
      '            contractAudit = [];'
    ].join('\n'),
    'reducing clearAllData');

  // 6) Cloud sync store registration (json arrays are append-only for audit safety).
  s = repOnce(s,
    [
      '    incomeCategories: function () { return incomeCategories; }',
      '  };',
      '',
      '  var APPEND_ONLY = {',
      '    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,',
      '    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1'
    ].join('\n'),
    [
      '    incomeCategories: function () { return incomeCategories; },',
      '    installmentLedger: function () { return installmentLedger; },',
      '    installmentEvents: function () { return installmentEvents; },',
      '    contractAudit: function () { return contractAudit; }',
      '  };',
      '',
      '  var APPEND_ONLY = {',
      '    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,',
      '    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1,',
      '    installmentLedger: 1, installmentEvents: 1, contractAudit: 1'
    ].join('\n'),
    'reducing sync stores');

  // 7) Runtime module. Kept in the generated bundle only.
  const bodyIdx = s.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('reducing module: body end not found');
  const module = [
    '<script>',
    '(function () {',
    "'use strict';",
    "    var MARK = '__reducing_installments_v1__';",
    '    function rrClone(v) { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; } }',
    '    function rrNum(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }',
    '    function rr2(v) { return Math.round((rrNum(v) + Number.EPSILON) * 100) / 100; }',
    '    function rrDateKey(d) { try { return localDateKey(d); } catch (e) { return String(d || "").slice(0, 10); } }',
    '    function rrToday() { try { return todayLocalKey(); } catch (e) { return new Date().toISOString().slice(0, 10); } }',
    '    function rrUid(p) { return String(p) + "-" + Date.now() + "-" + Math.floor(Math.random() * 100000); }',
    '    function rrActor() { try { return (currentSession && (currentSession.name || currentSession.employeeName)) || "المدير"; } catch (e) { return "المدير"; } }',
    '    function rrIsReducing(inst) { return !!inst && inst.interestMethod === "reducing"; }',
    '    function rrIsClosed(inst) { return !!inst && (!!inst.isPaid || inst.contractStatus === "EARLY_SETTLED" || inst.contractStatus === "PAID_OFF"); }',
    '    function rrRate(inst) {',
    '        if (!inst) return 0;',
    '        if (inst.periodRate != null && inst.periodRate !== "") return rrNum(inst.periodRate);',
    '        if (inst.rateBasis === "period") return rrNum(inst.interestRate) / 100;',
    '        return Math.pow(1 + rrNum(inst.annualRate != null ? inst.annualRate : inst.interestRate) / 100, 1 / 12) - 1;',
    '    }',
    '    function rrAddMonths(dateStr, i) {',
    '        var d = new Date(dateStr + "T00:00:00");',
    '        if (isNaN(d.getTime())) d = new Date();',
    '        d.setMonth(d.getMonth() + i);',
    '        return rrDateKey(d);',
    '    }',
    '    function rrDays(a, b) {',
    '        var da = new Date(String(a).slice(0, 10) + "T00:00:00");',
    '        var db = new Date(String(b).slice(0, 10) + "T00:00:00");',
    '        return Math.max(0, Math.round((db - da) / 86400000));',
    '    }',
    '',
    '    // ─── جدول الرصيد المتناقص ───',
    '    function rrBuildSchedule(principal, monthly, months, firstDue) {',
    '        var r = rrRate({ periodRate: monthly.r, rateBasis: "period" });',
    '        var payment = r > 0 ? principal * r / (1 - Math.pow(1 + r, -months)) : principal / months;',
    '        payment = rr2(payment);',
    '        var bal = rr2(principal), out = [], totalInterest = 0;',
    '        for (var i = 0; i < months; i++) {',
    '            var opening = bal;',
    '            var interest = rr2(opening * r);',
    '            var principalPart = rr2(payment - interest);',
    '            if (i === months - 1 || principalPart > bal) principalPart = bal;',
    '            if (principalPart < 0) principalPart = 0;',
    '            bal = rr2(Math.max(0, bal - principalPart));',
    '            totalInterest = rr2(totalInterest + interest);',
    '            out.push({',
    '                index: i + 1, dueDate: rrAddMonths(firstDue, i),',
    '                principalComponent: principalPart, interestComponent: interest,',
    '                openingPrincipal: opening, closingPrincipal: bal,',
    '                amount: rr2(interest + principalPart),',
    '                paidAmount: 0, isPaid: false',
    '            });',
    '        }',
    '        return { schedule: out, monthly: out.length ? out[0].amount : payment, totalInterest: totalInterest, payment: payment };',
    '    }',
    '    function rrPlan(opts) {',
    '        var price = rrNum(opts.purchasePrice), upfront = rrNum(opts.paidUpfront);',
    '        var principal = rr2(Math.max(0, price - upfront));',
    '        var months = Math.max(1, Math.floor(rrNum(opts.numInstallments) || 1));',
    '        var ratePct = rrNum(opts.interestRate);',
    '        var basis = opts.rateBasis || "annual_effective";',
    '        var rate = basis === "period" ? ratePct / 100 : Math.pow(1 + ratePct / 100, 1 / 12) - 1;',
    '        var built = rrBuildSchedule(principal, { r: rate }, months, opts.firstDueDate || rrToday());',
    '        return { principal: principal, rate: rate, basis: basis, schedule: built.schedule, monthly: built.monthly, totalInterest: built.totalInterest, total: rr2(principal + built.totalInterest) };',
    '    }',
    '    window.rrPlan = rrPlan;',
    '',
    '    // ─── الفائدة المستحقة حتى تاريخ العملية ───',
    '    function rrInterestStatus(inst, when) {',
    '        var sched = Array.isArray(inst.schedule) ? inst.schedule : [];',
    '        var t = String(when || rrToday()).slice(0, 10);',
    '        var due = 0, prorated = 0, prev = null, remainingInterest = 0;',
    '        for (var i = 0; i < sched.length; i++) {',
    '            var sl = sched[i];',
    '            if (sl.isPaid) { prev = sl.dueDate; continue; }',
    '            remainingInterest = rr2(remainingInterest + rrNum(sl.interestComponent));',
    '            if (String(sl.dueDate).slice(0, 10) <= t) {',
    '                due = rr2(due + rrNum(sl.interestComponent));',
    '                prev = sl.dueDate;',
    '            } else {',
    '                if (prev) {',
    '                    var span = rrDays(prev, sl.dueDate);',
    '                    var elapsed = rrDays(prev, t);',
    '                    if (span > 0) prorated = rr2(rrNum(sl.interestComponent) * elapsed / span);',
    '                }',
    '                break;',
    '            }',
    '        }',
    '        var accruedToDate = rr2(due + prorated);',
    '        var seenOnSchedule = rrNum(inst.scheduleInterestRecognized);',
    '        var incremental = rr2(Math.max(0, accruedToDate - seenOnSchedule));',
    '        var unpaidNow = rr2(rrNum(inst.accruedInterest) + incremental);',
    '        return {',
    '            incremental: incremental,',
    '            accruedToDate: accruedToDate,',
    '            unpaidNow: unpaidNow,',
    '            total: rr2(rrNum(inst.recognizedInterest) + incremental),',
    '            future: rr2(Math.max(0, remainingInterest - accruedToDate)),',
    '            due: due, prorated: prorated',
    '        };',
    '    }',
    '',
    '    // ─── القيود المزدوجة ───',
    '    function rrAccountLabel(id) {',
    '        var a = (accounts || []).find(function (x) { return x && x.id == id; });',
    '        if (!a) return "💵 الخزينة";',
    '        return (a.type === "bank" ? "🏦 " : a.type === "vodafone" ? "📱 " : "💵 ") + (a.name || ("#" + a.id));',
    '    }',
    '    function rrMerchantLabel(inst) {',
    '        var m = (merchants || []).find(function (x) { return x && x.id == inst.merchantId; });',
    '        return m ? m.name : "عميل";',
    '    }',
    '    function rrPostJournal(header, lines) {',
    '        var debit = 0, credit = 0;',
    '        lines.forEach(function (l) { debit = rr2(debit + rrNum(l.debit)); credit = rr2(credit + rrNum(l.credit)); });',
    '        if (Math.abs(debit - credit) > 0.01) throw new Error("unbalanced_journal");',
    '        lines.forEach(function (l, i) {',
    '            var opId = String(header.opId) + ":line" + (i + 1);',
    '            if (installmentLedger.some(function (x) { return x && x.opId === opId; })) return;',
    '            installmentLedger.push({',
    '                id: rrUid("jl"), journalId: header.journalId || header.opId, opId: opId,',
    '                sourceOpId: header.opId, kind: header.kind || "", contractId: header.contractId || null,',
    '                receiptNo: header.receiptNo || header.opId, date: header.date || new Date().toISOString(),',
    '                account: l.account, debit: rrNum(l.debit), credit: rrNum(l.credit),',
    '                reversalOf: header.reversalOf || null, actor: rrActor(), createdAt: new Date().toISOString()',
    '            });',
    '        });',
    '        return { debit: debit, credit: credit };',
    '    }',
    '    function rrPostCashLegs(header, amount, opts) {',
    '        var base = String(header.opId);',
    '        var kind = header.kind === "settlement" ? "installment_settlement" : "installment_accelerated";',
    '        var cash = rrNum(opts.cashAmount), bank = rrNum(opts.bankAmount);',
    '        var split = cash > 0 || bank > 0;',
    '        var common = {',
    '            type: "payment_in", merchantId: opts.merchantId || null, productId: opts.productId || null,',
    '            instId: opts.contractId, notes: header.notes || ("سداد معجل — عقد " + (opts.contractNo || opts.contractId)),',
    '            category: "تحصيل", employeeId: opts.employeeId || null, date: header.date,',
    '            sourceType: kind, operationType: header.kind || "accelerated"',
    '        };',
    '        var made = [];',
    '        function add(amt, accId, suffix) {',
    '            if (!(amt > 0)) return;',
    '            var t = BusinessLogic.postTransaction(Object.assign({}, common, {',
    '                amount: rr2(amt), accountId: accId ? parseInt(accId, 10) : undefined, sourceId: base + suffix',
    '            }));',
    '            if (t) made.push(t);',
    '        }',
    '        if (split) {',
    '            add(cash, opts.cashAccountId, "_c");',
    '            add(bank, opts.bankAccountId, "_b");',
    '        } else {',
    '            add(amount, opts.accountId, "");',
    '        }',
    '        return made;',
    '    }',
    '',
    '    // ─── إصدار جديد من الجدول ───',
    '    function rrPushVersion(inst, reason, oldSchedule, meta) {',
    '        if (!Array.isArray(inst.scheduleVersions)) inst.scheduleVersions = [];',
    '        var v = {',
    '            id: rrUid("sv"), version: inst.scheduleVersions.length + 1,',
    '            at: new Date().toISOString(), reason: reason || "", actor: rrActor(),',
    '            schedule: rrClone(oldSchedule || []), principalBalance: rrNum(inst.principalBalance),',
    '            monthlyAmount: rrNum(inst.monthlyAmount), numInstallments: rrNum(inst.numInstallments),',
    '            futureInterest: rrNum(inst.futureInterest), meta: meta || {}',
    '        };',
    '        inst.scheduleVersions.push(v);',
    '        inst.currentScheduleVersion = v.id;',
    '        return v;',
    '    }',
    '    function rrStatus(inst) {',
    '        if (rrIsClosed(inst)) return inst.contractStatus || "PAID_OFF";',
    '        var sched = inst.schedule || [];',
    '        var today = rrToday();',
    '        var late = sched.some(function (s) { return !s.isPaid && String(s.dueDate).slice(0, 10) < today; });',
    '        return late ? "OVERDUE" : (inst.contractStatus || "ACTIVE");',
    '    }',
    '    var STATUS_LABEL = {',
    '        ACTIVE: "🟢 نشط", RESCHEDULED: "🔄 مجدول", OVERDUE: "⚠️ متأخر",',
    '        EARLY_SETTLED: "🏁 تسوية مبكرة", PAID_OFF: "✅ مسدد"',
    '    };',
    '',
    '    // ─── إنشاء عقد تقسيط برصيد متناقص ───',
    '    function rrCreateContract(opts, originalCreate) {',
    '        var plan = rrPlan(opts);',
    '        var clean = Object.assign({}, opts);',
    '        clean.interestRate = 0;',
    '        var made = originalCreate.call(BusinessLogic, clean);',
    '        if (!made || !made.success) return made;',
    '        var inst = installments.find(function (i) { return i.id == made.installmentId; });',
    '        if (!inst) return made;',
    '        try {',
    '            var oldSched = rrClone(inst.schedule || []);',
    '            inst.interestMethod = "reducing";',
    '            inst.rateBasis = plan.basis;',
    '            inst.annualRate = plan.basis === "annual_effective" ? rrNum(opts.interestRate) : null;',
    '            inst.periodRate = rr2(plan.rate * 1000000) / 1000000;',
    '            inst.interestRate = rrNum(opts.interestRate);',
    '            inst.principalBalance = plan.principal;',
    '            inst.accruedInterest = 0;',
    '            inst.recognizedInterest = 0;',
    '            inst.scheduleInterestRecognized = 0;',
    '            inst.interestCollected = 0;',
    '            inst.futureInterest = plan.totalInterest;',
    '            inst.schedule = plan.schedule;',
    '            inst.numInstallments = plan.schedule.length;',
    '            inst.monthlyAmount = plan.monthly;',
    '            inst.totalAfterInterest = plan.total;',
    '            inst.remainingBalance = plan.principal;',
    '            inst.contractStatus = "ACTIVE";',
    '            inst.scheduleVersions = [];',
    '            rrPushVersion(inst, "إنشاء العقد", oldSched, { source: "create" });',
    '            if (rrNum(inst.paidUpfront) > 0) {',
    '                var cashAcc = opts.accountId || BusinessLogic.defaultAccountId();',
    '                rrPostJournal({',
    '                    opId: "UPF-" + inst.id, kind: "upfront", contractId: inst.id,',
    '                    receiptNo: "UPF-" + inst.id, date: inst.date, notes: "مقدم عقد تقسيط"',
    '                }, [',
    '                    { account: rrAccountLabel(cashAcc), debit: rrNum(inst.paidUpfront), credit: 0 },',
    '                    { account: "1200 مقدمات العملاء", debit: 0, credit: rrNum(inst.paidUpfront) }',
    '                ]);',
    '                rrPostJournal({',
    '                    opId: "UPF-APPLY-" + inst.id, kind: "upfront_apply", contractId: inst.id,',
    '                    receiptNo: "UPF-" + inst.id, date: inst.date, notes: "تطبيق المقدم على أصل التمويل"',
    '                }, [',
    '                    { account: "1200 مقدمات العملاء", debit: rrNum(inst.paidUpfront), credit: 0 },',
    '                    { account: "1100 مدينو عقود التقسيط", debit: 0, credit: rrNum(inst.paidUpfront) }',
    '                ]);',
    '            }',
    '            rrContractAudit(inst.id, "create_reducing", "إنشاء عقد برصيد متناقص", {',
    '                principal: plan.principal, totalInterest: plan.totalInterest, monthly: plan.monthly',
    '            });',
    '            saveData();',
    '        } catch (e) {',
    '            console.warn("reducing create transform failed", e);',
    '        }',
    '        return made;',
    '    }',
    '',
    '    function rrContractAudit(contractId, action, detail, data) {',
    '        contractAudit.push({',
    '            id: rrUid("ca"), ts: new Date().toISOString(), action: action,',
    '            contractId: contractId || null, actor: rrActor(), detail: detail || "",',
    '            data: data || null',
    '        });',
    '        try { logAudit(action, "عقد تقسيط متقدم", contractId, detail || ""); } catch (e) {}',
    '    }',
    '    function rrEvent(ev) {',
    '        var e = Object.assign({ id: rrUid("ev"), at: new Date().toISOString(), actor: rrActor() }, ev);',
    '        installmentEvents.push(e);',
    '        return e;',
    '    }',
    '',
    '    // ─── تحصيل معجل / تسوية ───',
    '    function rrSettlementQuote(inst, when, discount, fees) {',
    '        var info = rrInterestStatus(inst, when);',
    '        var principal = rr2(inst.principalBalance);',
    '        discount = rr2(discount); fees = rr2(fees);',
    '        return {',
    '            principal: principal, accruedIncremental: info.incremental, accruedTotal: info.unpaidNow,',
    '            fees: fees, discount: discount, futureExcluded: info.future,',
    '            final: rr2(Math.max(0, principal + info.unpaidNow + fees - discount))',
    '        };',
    '    }',
    '    window.rrSettlementQuote = rrSettlementQuote;',
    '',
    '    function rrCollect(inst, opts) {',
    '        if (!rrIsReducing(inst)) return { success: false, reason: "not_reducing" };',
    '        if (rrIsClosed(inst)) return { success: false, reason: "contract_closed" };',
    '        var amount = rr2(opts.amount);',
    '        if (!(amount > 0)) return { success: false, reason: "invalid_amount" };',
    '        var date = opts.date || new Date().toISOString();',
    '        if (BusinessLogic.isDateLocked(date)) return { success: false, reason: "period_locked" };',
    '        var opId = String(opts.opId || rrUid(opts.kind === "settlement" ? "SET" : "ACC"));',
    '        if (installmentEvents.some(function (e) { return e && (e.opId === opId || e.sourceOpId === opId) && !e.reversalOf; })) {',
    '            return { success: false, reason: "duplicate_collection" };',
    '        }',
    '        var discountReq = rr2(opts.discount || 0);',
    '        var approval = opts.approval || null;',
    '        var reasonText = String(opts.reason || (approval && approval.reason) || "").trim();',
    '        if (discountReq > 0 && (!isAdminSession() || !approval || !approval.approver || !approval.at || !reasonText)) {',
    '            return { success: false, reason: "discount_not_approved" };',
    '        }',
    '        var cash = rrNum(opts.cashAmount), bank = rrNum(opts.bankAmount);',
    '        var split = cash > 0 || bank > 0;',
    '        if (split && !BusinessLogic.splitSumValid(amount, cash, bank)) return { success: false, reason: "split_mismatch" };',
    '        if (split && !BusinessLogic.splitLegAccountsValid(opts.cashAccountId, opts.bankAccountId, cash, bank)) {',
    '            return { success: false, reason: "split_account_mismatch" };',
    '        }',
    '        var snap = BusinessLogic._snapshotState();',
    '        var extra = { ledger: rrClone(installmentLedger), events: rrClone(installmentEvents), audit: rrClone(contractAudit) };',
    '        function rollback() {',
    '            BusinessLogic._restoreState(snap);',
    '            installmentLedger = extra.ledger; installmentEvents = extra.events; contractAudit = extra.audit;',
    '        }',
    '        try {',
    '            var info = rrInterestStatus(inst, date);',
    '            var accruedNew = info.incremental;',
    '            var fees = rr2(opts.fees || 0);',
    '            var discount = rr2(opts.discount || 0);',
    '            var interestDue = info.unpaidNow;',
    '            var interestPart = rr2(Math.min(amount, interestDue));',
    '            var principalPart = rr2(amount - interestPart);',
    '            if (opts.kind === "settlement") {',
    '                var quote = opts.quote || rrSettlementQuote(inst, date, discount, fees);',
    '                if (amount < quote.final - 0.01) throw new Error("short_settlement");',
    '                accruedNew = quote.accruedIncremental;',
    '                interestDue = quote.accruedTotal;',
    '                interestPart = interestDue;',
    '                principalPart = rr2(inst.principalBalance);',
    '                fees = quote.fees; discount = quote.discount;',
    '            }',
    '            if (principalPart > rrNum(inst.principalBalance) + 0.01) throw new Error("overpayment");',
    '            var txns = rrPostCashLegs({ opId: opId, kind: opts.kind, date: date, notes: opts.notes, contractId: inst.id }, amount, {',
    '                cashAmount: cash, bankAmount: bank, cashAccountId: opts.cashAccountId,',
    '                bankAccountId: opts.bankAccountId, accountId: opts.accountId,',
    '                merchantId: inst.merchantId, productId: inst.productId,',
    '                contractId: inst.id, contractNo: inst.contractNo, employeeId: inst.employeeId',
    '            });',
    '            var created = txns.reduce(function (a, t) { return rr2(a + rrNum(t.amount)); }, 0);',
    '            if (!txns.length || Math.abs(created - amount) > 0.01) throw new Error("transaction_failed");',
    '            var receivable = "1100 مدينو عقود التقسيط — " + rrMerchantLabel(inst);',
    '            var lines = [];',
    '            if (split) {',
    '                if (cash > 0) lines.push({ account: rrAccountLabel(opts.cashAccountId), debit: rr2(cash), credit: 0 });',
    '                if (bank > 0) lines.push({ account: rrAccountLabel(opts.bankAccountId), debit: rr2(bank), credit: 0 });',
    '            } else {',
    '                lines.push({ account: rrAccountLabel(opts.accountId || BusinessLogic.defaultAccountId()), debit: amount, credit: 0 });',
    '            }',
    '            lines.push({ account: receivable, debit: 0, credit: amount });',
    '            if (accruedNew > 0) {',
    '                lines.push({ account: receivable, debit: accruedNew, credit: 0 });',
    '                lines.push({ account: "4000 إيراد عائد التقسيط", debit: 0, credit: accruedNew });',
    '            }',
    '            if (fees > 0) {',
    '                lines.push({ account: receivable, debit: fees, credit: 0 });',
    '                lines.push({ account: "4100 إيراد رسوم التسوية", debit: 0, credit: fees });',
    '            }',
    '            if (discount > 0) {',
    '                lines.push({ account: "5200 خصم تسوية تجاري", debit: discount, credit: 0 });',
    '                lines.push({ account: receivable, debit: 0, credit: discount });',
    '            }',
    '            rrPostJournal({ opId: opId, kind: opts.kind, contractId: inst.id, receiptNo: opId, date: date }, lines);',
    '',
    '            var oldSchedule = rrClone(inst.schedule || []);',
    '            var oldPrincipal = rrNum(inst.principalBalance);',
    '            var oldMonthly = rrNum(inst.monthlyAmount);',
    '            var before = {',
    '                principal: oldPrincipal, monthly: oldMonthly, schedule: oldSchedule,',
    '                balance: rr2(oldPrincipal + rrNum(inst.accruedInterest)),',
    '                recognizedInterest: rrNum(inst.recognizedInterest),',
    '                scheduleInterestRecognized: rrNum(inst.scheduleInterestRecognized),',
    '                interestCollected: rrNum(inst.interestCollected),',
    '                accruedInterest: rrNum(inst.accruedInterest),',
    '                futureInterest: rrNum(inst.futureInterest),',
    '                remainingBalance: rrNum(inst.remainingBalance),',
    '                isPaid: !!inst.isPaid, contractStatus: inst.contractStatus || "ACTIVE"',
    '            };',
    '            inst.principalBalance = rr2(Math.max(0, oldPrincipal - principalPart));',
    '            inst.scheduleInterestRecognized = rr2(rrNum(inst.scheduleInterestRecognized) + accruedNew);',
    '            inst.recognizedInterest = rr2(rrNum(inst.recognizedInterest) + accruedNew);',
    '            inst.interestCollected = rr2(rrNum(inst.interestCollected) + interestPart);',
    '            inst.accruedInterest = rr2(Math.max(0, rrNum(inst.recognizedInterest) - rrNum(inst.interestCollected)));',
    '            if (opts.kind === "settlement") {',
    '                inst.accruedInterest = 0;',
    '                inst.principalBalance = 0;',
    '                inst.futureInterest = 0;',
    '                inst.remainingBalance = 0;',
    '                inst.isPaid = true;',
    '                inst.contractStatus = "EARLY_SETTLED";',
    '                rrPushVersion(inst, "تسوية مبكرة", oldSchedule, { receiptNo: opId, final: amount });',
    '            } else {',
    '                var oldRemainingMonths = Math.max(1, (inst.schedule || []).filter(function (s) { return !s.isPaid; }).length);',
    '                var months = opts.strategy === "term"',
    '                    ? Math.max(1, Math.ceil(inst.principalBalance / Math.max(0.01, oldMonthly)))',
    '                    : oldRemainingMonths;',
    '                var first = rrToday();',
    '                var next = (inst.schedule || []).find(function (s) { return !s.isPaid; });',
    '                if (next && String(next.dueDate).slice(0, 10) > first) first = String(next.dueDate).slice(0, 10);',
    '                else { var nd = new Date(first + "T00:00:00"); nd.setMonth(nd.getMonth() + 1); first = rrDateKey(nd); }',
    '                var built = rrBuildSchedule(inst.principalBalance, { r: rrRate(inst) }, months, first);',
    '                rrPushVersion(inst, "سداد معجل — " + (opts.strategy === "term" ? "تقليل المدة" : "تقليل القسط"), oldSchedule, {',
    '                    receiptNo: opId, strategy: opts.strategy || "installment"',
    '                });',
    '                inst.schedule = built.schedule;',
    '                inst.scheduleInterestRecognized = 0;',
    '                inst.numInstallments = built.schedule.length;',
    '                inst.monthlyAmount = built.monthly;',
    '                inst.totalAfterInterest = rr2(rrNum(inst.principalBalance) + built.totalInterest);',
    '                inst.futureInterest = built.totalInterest;',
    '                inst.remainingBalance = rr2(inst.principalBalance + inst.accruedInterest);',
    '                inst.isPaid = inst.remainingBalance <= 0.01;',
    '                inst.contractStatus = inst.isPaid ? "PAID_OFF" : (rrStatus({ schedule: inst.schedule, contractStatus: "RESCHEDULED" }) === "OVERDUE" ? "OVERDUE" : "RESCHEDULED");',
    '                if (inst.isPaid) { inst.remainingBalance = 0; inst.futureInterest = 0; }',
    '            }',
    '            var ev = rrEvent({',
    '                opId: opId, kind: opts.kind, contractId: inst.id, contractNo: inst.contractNo,',
    '                amount: amount, principalPart: principalPart, interestPart: interestPart,',
    '                accruedRecognized: accruedNew, interestDue: interestDue, fees: fees, discount: discount,',
    '                futureExcluded: opts.kind === "settlement" ? (opts.quote ? opts.quote.futureExcluded : info.future) : 0,',
    '                strategy: opts.strategy || null, approval: opts.approval || null, reason: opts.reason || "",',
    '                txnIds: txns.map(function (t) { return t.id; }), receiptNo: opId, date: date,',
    '                before: before,',
    '                after: { principal: inst.principalBalance, balance: inst.remainingBalance, monthly: inst.monthlyAmount, schedule: rrClone(inst.schedule), recognizedInterest: inst.recognizedInterest, scheduleInterestRecognized: inst.scheduleInterestRecognized, interestCollected: inst.interestCollected, accruedInterest: inst.accruedInterest, futureInterest: inst.futureInterest, isPaid: !!inst.isPaid, contractStatus: inst.contractStatus }',
    '            });',
    '            rrContractAudit(inst.id, opts.kind, "تحصيل " + amount.toFixed(2) + " ج — إيصال " + opId, {',
    '                principalPart: principalPart, interestPart: interestPart, discount: discount, eventId: ev.id',
    '            });',
    '            var linked = (arabonSales || []).find(function (a) { return a && a.instId == inst.id; });',
    '            if (linked && inst.isPaid) {',
    '                linked.isPaid = true; linked.remainingAmount = 0; linked.remainingBalance = 0;',
    '                try { syncArabonArchive(linked); } catch (e) {}',
    '            }',
    '            saveData();',
    '            try { renderInstallments(); renderTransactions(); renderDashboard(); renderAccounts(); } catch (e) {}',
    '            return { success: true, transactionIds: txns.map(function (t) { return t.id; }), amount: amount, eventId: ev.id, receiptNo: opId };',
    '        } catch (e) {',
    '            rollback();',
    '            return { success: false, reason: e && e.message ? e.message : "collection_failed" };',
    '        }',
    '    }',
    '    window.rrCollect = rrCollect;',
    '',
    '    // ─── عكس القيد بدل حذف التحصيل ───',
    '    window.rrReverseCollection = function (opId, reason) {',
    '        if (!isAdminSession()) return { success: false, reason: "not_admin" };',
    '        var ev = installmentEvents.find(function (e) { return e && e.opId === opId && !e.reversalOf && !e.reversed; });',
    '        if (!ev) return { success: false, reason: "event_not_found" };',
    '        var inst = installments.find(function (i) { return i.id == ev.contractId; });',
    '        if (!inst || !rrIsReducing(inst)) return { success: false, reason: "contract_not_found" };',
    '        var snap = BusinessLogic._snapshotState();',
    '        var extra = { ledger: rrClone(installmentLedger), events: rrClone(installmentEvents), audit: rrClone(contractAudit) };',
    '        function rollback() { BusinessLogic._restoreState(snap); installmentLedger = extra.ledger; installmentEvents = extra.events; contractAudit = extra.audit; }',
    '        try {',
    '            (ev.txnIds || []).forEach(function (id) {',
    '                var orig = transactions.find(function (t) { return t.id == id; });',
    '                if (!orig) return;',
    '                BusinessLogic.postTransaction({',
    '                    type: "payment_out", amount: rrNum(orig.amount), accountId: orig.accountId,',
    '                    merchantId: orig.merchantId, productId: orig.productId, instId: orig.instId,',
    '                    notes: "عكس تحصيل " + opId + (reason ? " | " + reason : ""),',
    '                    sourceType: "installment_reversal", sourceId: String(orig.sourceId) + "_rev",',
    '                    operationType: "reversal", date: new Date().toISOString()',
    '                });',
    '            });',
    '            var origLines = installmentLedger.filter(function (l) { return l && l.sourceOpId === opId && !l.reversalOf; });',
    '            var revLines = origLines.map(function (l) {',
    '                return { account: l.account, debit: rrNum(l.credit), credit: rrNum(l.debit) };',
    '            });',
    '            rrPostJournal({ opId: "REV-" + opId, kind: "reversal", contractId: inst.id, receiptNo: "REV-" + opId, reversalOf: opId, date: new Date().toISOString() }, revLines);',
    '            var b = ev.before || {};',
    '            inst.principalBalance = rr2(rrNum(b.principal != null ? b.principal : rrNum(inst.principalBalance) + rrNum(ev.principalPart)));',
    '            inst.recognizedInterest = rr2(rrNum(b.recognizedInterest));',
    '            inst.scheduleInterestRecognized = rr2(rrNum(b.scheduleInterestRecognized));',
    '            inst.interestCollected = rr2(rrNum(b.interestCollected));',
    '            inst.accruedInterest = rr2(rrNum(b.accruedInterest));',
    '            inst.futureInterest = rr2(rrNum(b.futureInterest));',
    '            inst.remainingBalance = rr2(rrNum(b.remainingBalance));',
    '            inst.isPaid = !!b.isPaid;',
    '            inst.contractStatus = b.contractStatus || "ACTIVE";',
    '            if (Array.isArray(b.schedule)) {',
    '                rrPushVersion(inst, "عكس تحصيل " + opId, rrClone(inst.schedule), { reversalOf: opId });',
    '                inst.schedule = rrClone(b.schedule);',
    '                inst.monthlyAmount = rrNum(b.monthly);',
    '            }',
    '            ev.reversed = true;',
    '            ev.reversalReason = reason || "";',
    '            rrEvent({ sourceOpId: opId, reversalOf: opId, kind: "reversal", contractId: inst.id, reason: reason || "", restored: rrClone(inst.schedule) });',
    '            rrContractAudit(inst.id, "reversal", "عكس تحصيل " + opId, { reason: reason || "" });',
    '            saveData();',
    '            try { renderInstallments(); renderTransactions(); renderDashboard(); renderAccounts(); } catch (e) {}',
    '            return { success: true };',
    '        } catch (e) { rollback(); return { success: false, reason: e.message || "reversal_failed" }; }',
    '    };',
    '',
    '    // ─── تصحيح معتمد للعقود المغلقة فقط ───',
    '    window.rrApprovedCorrection = function (instId, reason, patch) {',
    '        if (!isAdminSession()) return { success: false, reason: "not_admin" };',
    '        if (!reason || !String(reason).trim()) return { success: false, reason: "reason_required" };',
    '        var inst = installments.find(function (i) { return i.id == instId; });',
    '        if (!inst || !rrIsReducing(inst)) return { success: false, reason: "contract_not_found" };',
    '        var snap = BusinessLogic._snapshotState();',
    '        var extra = { ledger: rrClone(installmentLedger), events: rrClone(installmentEvents), audit: rrClone(contractAudit) };',
    '        function rollback() { BusinessLogic._restoreState(snap); installmentLedger = extra.ledger; installmentEvents = extra.events; contractAudit = extra.audit; }',
    '        try {',
    '            var allowed = ["notes", "deviceName", "contractStatus"];',
    '            var changed = {};',
    '            Object.keys(patch || {}).forEach(function (k) {',
    '                if (allowed.indexOf(k) < 0) return;',
    '                if (k === "contractStatus" && ["ACTIVE", "RESCHEDULED", "OVERDUE", "EARLY_SETTLED", "PAID_OFF"].indexOf(patch[k]) < 0) return;',
    '                inst[k] = patch[k];',
    '                changed[k] = patch[k];',
    '            });',
    '            var approval = { approver: rrActor(), at: new Date().toISOString(), reason: String(reason).trim() };',
    '            rrEvent({ kind: "approved_correction", contractId: inst.id, contractNo: inst.contractNo, reason: approval.reason, approval: approval, changes: changed });',
    '            rrContractAudit(inst.id, "approved_correction", "تصحيح معتمد: " + approval.reason, { changes: changed, approval: approval });',
    '            saveData();',
    '            try { renderInstallments(); renderDashboard(); } catch (e) {}',
    '            return { success: true, changes: changed };',
    '        } catch (e) { rollback(); return { success: false, reason: e.message || "correction_failed" }; }',
    '    };',
    '',
    '    // ─── واجهات المستخدم ───',
    '    window.__openAcceleratedPayment = async function (instId) {',
    '        try {',
    '            var inst = installments.find(function (i) { return i.id == instId; });',
    '            if (!inst || !rrIsReducing(inst) || rrIsClosed(inst)) { showToast("العقد غير متاح للسداد المعجل", "error"); return; }',
    '            var info = rrInterestStatus(inst, rrToday());',
    '            var msg = "العائد المستحق حتى اليوم: " + info.unpaidNow.toFixed(2) + " ج\\n" +',
    '                "الأصل القائم: " + rrNum(inst.principalBalance).toFixed(2) + " ج\\n" +',
    '                "العائد المستقبلي (غير مكتسب): " + info.future.toFixed(2) + " ج\\n\\n" +',
    '                "أدخل مبلغ السداد المعجل (الفائدة أولاً ثم الأصل):";',
    '            var amount = await showNumberPromptModal(msg, info.incremental.toFixed(2), "⚡ سداد معجل");',
    '            if (amount === null || isNaN(amount) || rrNum(amount) <= 0) return;',
    '            var choice = await showSelectModal("كيف تريد تطبيق السداد المعجل؟", [',
    '                { value: "term", label: "تقليل مدة العقد (القسط تقريباً كما هو)" },',
    '                { value: "installment", label: "تقليل قيمة القسط (المدة كما هي)" }',
    '            ], "📅 إعادة الجدولة", "term");',
    '            if (!choice) return;',
    '            var pay = await showPaymentModal("سداد معجل بمبلغ " + rrNum(amount).toFixed(2) + " ج", rrNum(amount).toFixed(2), "⚡ تأكيد السداد المعجل", { showDate: true, defaultDate: rrToday() });',
    '            if (!pay || isNaN(pay.amount) || rrNum(pay.amount) <= 0) return;',
    '            var res = rrCollect(inst, {',
    '                opId: rrUid("ACC"), kind: "accelerated", amount: rrNum(pay.amount), date: pay.date,',
    '                accountId: pay.accountId, cashAmount: pay.cashAmount || 0, bankAmount: pay.bankAmount || 0,',
    '                cashAccountId: pay.cashAccountId, bankAccountId: pay.bankAccountId, strategy: choice',
    '            });',
    '            if (!res.success) { showToast("فشل السداد المعجل: " + res.reason, "error"); return; }',
    '            showToast("✅ تم السداد المعجل وإنشاء إصدار جديد للجدول (" + res.receiptNo + ")");',
    '        } catch (e) { showError("حدث خطأ أثناء السداد المعجل", e.message || String(e)); }',
    '    };',
    '',
    '    window.__openEarlySettlement = async function (instId) {',
    '        try {',
    '            if (!requireAdmin()) return;',
    '            var inst = installments.find(function (i) { return i.id == instId; });',
    '            if (!inst || !rrIsReducing(inst) || rrIsClosed(inst)) { showToast("العقد غير متاح للتسوية المبكرة", "error"); return; }',
    '            var when = rrToday();',
    '            var quote = rrSettlementQuote(inst, when, 0, 0);',
    '            var breakdown = "أصل المديونية: " + quote.principal.toFixed(2) + " ج\\n" +',
    '                "الفوائد المستحقة: " + quote.accruedTotal.toFixed(2) + " ج\\n" +',
    '                "الفوائد المشطوبة: " + quote.futureExcluded.toFixed(2) + " ج\\n" +',
    '                "المبلغ قبل الخصم: " + quote.final.toFixed(2) + " ج";',
    '            var ok = await showConfirmModal(breakdown + "\\n\\nمتابعة شاشة التسوية؟", "🏁 شاشة التسوية النهائية");',
    '            if (!ok) return;',
    '            var discount = 0, reason = "", approval = null;',
    '            var wants = await showConfirmModal("هل تطبيق خصم تجاري إضافي؟", "خصم استثنائي");',
    '            if (wants) {',
    '                var d = await showNumberPromptModal("مبلغ الخصم التجاري الإضافي:", "0", "💸 الخصم");',
    '                if (d === null || isNaN(d) || rrNum(d) < 0) return;',
    '                discount = rrNum(d);',
    '                if (discount > 0) {',
    '                    reason = await showPromptModal("سبب الخصم (إلزامي):", "", "📝 سبب الخصم");',
    '                    if (!reason || !String(reason).trim()) { showToast("سبب الخصم إلزامي", "error"); return; }',
    '                    approval = { approver: rrActor(), at: new Date().toISOString(), reason: String(reason).trim() };',
    '                    var approved = await showConfirmModal("موافقة المدير " + rrActor() + " على خصم " + discount.toFixed(2) + " ج؟\\nالسبب: " + reason, "🔐 اعتماد الخصم");',
    '                    if (!approved) return;',
    '                }',
    '            }',
    '            quote = rrSettlementQuote(inst, when, discount, 0);',
    '            var payMsg = "أصل: " + quote.principal.toFixed(2) + " ج\\n" +',
    '                "عائد مستحق: " + quote.accruedTotal.toFixed(2) + " ج\\n" +',
    '                "خصم معتمد: -" + quote.discount.toFixed(2) + " ج\\n" +',
    '                "العائد المستبعد: " + quote.futureExcluded.toFixed(2) + " ج (غير محسوب)\\n\\n" +',
    '                "المبلغ النهائي الواجب تحصيله: " + quote.final.toFixed(2) + " ج";',
    '            var pay = await showPaymentModal(payMsg, quote.final.toFixed(2), "🏁 تحصيل التسوية النهائية", { showDate: true, defaultDate: when });',
    '            if (!pay || isNaN(pay.amount) || rrNum(pay.amount) <= 0) return;',
    '            var res = rrCollect(inst, {',
    '                opId: rrUid("SET"), kind: "settlement", amount: rrNum(pay.amount), date: pay.date,',
    '                accountId: pay.accountId, cashAmount: pay.cashAmount || 0, bankAmount: pay.bankAmount || 0,',
    '                cashAccountId: pay.cashAccountId, bankAccountId: pay.bankAccountId,',
    '                quote: quote, discount: discount, approval: approval, reason: reason',
    '            });',
    '            if (!res.success) { showToast("فشل التسوية: " + res.reason, "error"); return; }',
    '            showToast("🏁 تمت التسوية المبكرة وإغلاق العقد (" + res.receiptNo + ")");',
    '        } catch (e) { showError("حدث خطأ أثناء التسوية", e.message || String(e)); }',
    '    };',
    '',
    '    // ─── التقارير ───',
    '    function rrEsc(v) { return String(v == null ? "" : v).replace(/[&<>"]/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\\"": "&quot;" })[c]; }); }',
    '    function rrShowTable(title, headers, rows) {',
    '        var html = "<div id=\\"rrReportOverlay\\" style=\\"position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;\\">" +',
    '            "<div style=\\"background:var(--card-bg);color:var(--text-main);max-width:1100px;width:100%;max-height:86vh;overflow:auto;border-radius:14px;padding:18px;border:1px solid var(--border);\\">" +',
    '            "<div style=\\"display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;\\"><h3 style=\\"margin:0;font-size:1.05rem;\\">" + rrEsc(title) + "</h3>" +',
    '            "<button class=\\"btn-sm btn-outline\\" onclick=\\"document.getElementById(\'rrReportOverlay\').remove()\\">إغلاق</button></div>" +',
    '            "<table style=\\"width:100%;border-collapse:collapse;font-size:.85rem;\\"><thead><tr>" +',
    '            headers.map(function (h) { return "<th style=\\"text-align:right;padding:7px;border-bottom:1px solid var(--border);\\">" + rrEsc(h) + "</th>"; }).join("") +',
    '            "</tr></thead><tbody>" +',
    '            (rows.length ? rows.map(function (r) { return "<tr>" + r.map(function (c) { return "<td style=\\"padding:7px;border-bottom:1px solid var(--border);\\">" + rrEsc(c) + "</td>"; }).join("") + "</tr>"; }).join("")',
    '                : "<tr><td colspan=\\"" + headers.length + "\\" style=\\"padding:18px;text-align:center;\\">لا توجد بيانات</td></tr>") +',
    '            "</tbody></table></div></div>";',
    '        document.getElementById("rrReportOverlay")?.remove();',
    '        document.body.insertAdjacentHTML("beforeend", html);',
    '    }',
    '    window.showAdvancedContractReport = function (kind) {',
    '        var rows = [], headers = [];',
    '        var evs = installmentEvents || [];',
    '        if (kind === "accelerations") {',
    '            headers = ["الإيصال", "العقد", "التاريخ", "المبلغ", "أصل", "عائد", "الاستراتيجية"];',
    '            evs.filter(function (e) { return e.kind === "accelerated" && !e.reversalOf; }).forEach(function (e) {',
    '                rows.push([e.receiptNo, e.contractNo || e.contractId, String(e.date || e.at).slice(0, 10), rr2(e.amount).toFixed(2), rr2(e.principalPart).toFixed(2), rr2(e.interestPart).toFixed(2), e.strategy || "—"]);',
    '            });',
    '        } else if (kind === "reschedules") {',
    '            headers = ["الإيصال", "العقد", "التاريخ", "السبب", "قبل", "بعد"];',
    '            evs.filter(function (e) { return e.kind === "accelerated" && e.strategy; }).forEach(function (e) {',
    '                rows.push([e.receiptNo, e.contractNo || e.contractId, String(e.date || e.at).slice(0, 10), e.strategy, (e.before && e.before.monthly || 0).toFixed(2), (e.after && e.after.monthly || 0).toFixed(2)]);',
    '            });',
    '        } else if (kind === "settlements") {',
    '            headers = ["الإيصال", "العقد", "التاريخ", "الأصل", "العائد", "الخصم", "النهائي", "المستبعد"];',
    '            evs.filter(function (e) { return e.kind === "settlement" && !e.reversalOf; }).forEach(function (e) {',
    '                rows.push([e.receiptNo, e.contractNo || e.contractId, String(e.date || e.at).slice(0, 10), rr2(e.principalPart).toFixed(2), rr2(e.interestPart).toFixed(2), rr2(e.discount).toFixed(2), rr2(e.amount).toFixed(2), rr2(e.futureExcluded).toFixed(2)]);',
    '            });',
    '        } else if (kind === "earned") {',
    '            headers = ["الإيصال", "العقد", "التاريخ", "الحساب", "رصيد دائن"];',
    '            (installmentLedger || []).filter(function (l) { return l && l.credit > 0 && /4000/.test(l.account || ""); }).forEach(function (l) {',
    '                rows.push([l.receiptNo, l.contractId, String(l.date).slice(0, 10), l.account, rr2(l.credit).toFixed(2)]);',
    '            });',
    '        } else if (kind === "excluded") {',
    '            headers = ["الإيصال", "العقد", "العائد المستبعد"];',
    '            evs.filter(function (e) { return e.kind === "settlement" && !e.reversalOf; }).forEach(function (e) {',
    '                rows.push([e.receiptNo, e.contractNo || e.contractId, rr2(e.futureExcluded).toFixed(2)]);',
    '            });',
    '        } else if (kind === "discounts") {',
    '            headers = ["الإيصال", "العقد", "الخصم", "الموافق", "السبب"];',
    '            evs.filter(function (e) { return rrNum(e.discount) > 0; }).forEach(function (e) {',
    '                rows.push([e.receiptNo, e.contractNo || e.contractId, rr2(e.discount).toFixed(2), (e.approval && e.approval.approver) || "—", (e.approval && e.approval.reason) || e.reason || "—"]);',
    '            });',
    '        } else if (kind === "balances") {',
    '            headers = ["العقد", "العميل", "الأصل", "العائد المستحق", "المتبقي", "الحالة"];',
    '            (installments || []).filter(rrIsReducing).forEach(function (i) {',
    '                rows.push([i.contractNo || i.id, rrMerchantLabel(i), rr2(i.principalBalance).toFixed(2), rr2(i.accruedInterest).toFixed(2), rr2(i.remainingBalance).toFixed(2), STATUS_LABEL[rrStatus(i)] || rrStatus(i)]);',
    '            });',
    '        } else if (kind === "reconciliation") {',
    '            headers = ["الفحص", "مدين", "دائن", "الفرق", "النتيجة"];',
    '            var groups = {};',
    '            (installmentLedger || []).forEach(function (l) {',
    '                if (!l || !l.journalId) return;',
    '                groups[l.journalId] = groups[l.journalId] || { d: 0, c: 0 };',
    '                groups[l.journalId].d = rr2(groups[l.journalId].d + rrNum(l.debit));',
    '                groups[l.journalId].c = rr2(groups[l.journalId].c + rrNum(l.credit));',
    '            });',
    '            var bad = 0, totalD = 0, totalC = 0;',
    '            Object.keys(groups).forEach(function (k) { totalD = rr2(totalD + groups[k].d); totalC = rr2(totalC + groups[k].c); if (Math.abs(groups[k].d - groups[k].c) > 0.01) bad++; });',
    '            rows.push(["إجمالي القيود", totalD.toFixed(2), totalC.toFixed(2), rr2(totalD - totalC).toFixed(2), Math.abs(totalD - totalC) <= 0.01 ? "متوازن" : "غير متوازن"]);',
    '            rows.push(["مجموعات غير متوازنة", String(bad), "0", String(bad), bad === 0 ? "سليم" : "يحتاج مراجعة"]);',
    '            var reduced = (installments || []).filter(rrIsReducing);',
    '            rows.push(["عقود مفتوحة برصيد سالب", String(reduced.filter(function (i) { return !rrIsClosed(i) && rrNum(i.remainingBalance) < -0.01; }).length), "0", "0", "—"]);',
    '        }',
    '        var titles = { accelerations: "تقرير السداد المعجل", reschedules: "تقرير إعادة الجدولة", settlements: "تقرير تسوية العقود", earned: "تقرير العائد المكتسب", excluded: "تقرير الفوائد المشطوبة", discounts: "تقرير الخصومات الاستثنائية", balances: "تقرير أرصدة العملاء", reconciliation: "مطابقة العقود والقيود" };',
    '        rrShowTable(titles[kind] || "تقرير", headers, rows);',
    '    };',
    '',
    '    function rrInitReports() {',
    '        var page = document.getElementById("reports");',
    '        if (!page || document.getElementById("rrAdvancedReports")) return;',
    '        var box = document.createElement("div");',
    '        box.id = "rrAdvancedReports";',
    '        box.style.cssText = "margin-top:18px;padding:14px;border:1px solid var(--border);border-radius:12px;background:var(--card-bg);";',
    '        var items = [',
    '            ["accelerations", "⚡ السداد المعجل"], ["reschedules", "🔄 إعادة الجدولة"],',
    '            ["settlements", "🏁 التسويات النهائية"], ["earned", "📈 العائد المكتسب"],',
    '            ["excluded", "🚫 العائد المستبعد"], ["discounts", "💸 الخصومات الاستثنائية"],',
    '            ["balances", "👥 أرصدة العملاء"], ["reconciliation", "⚖️ المطابقة"]',
    '        ];',
    '        box.innerHTML = "<h3 style=\\"font-size:1rem;margin:0 0 10px;\\">📑 التقارير التعاقدية المتقدمة</h3><div style=\\"display:flex;gap:8px;flex-wrap:wrap;\\">" +',
    '            items.map(function (x) { return "<button type=\\"button\\" class=\\"btn-sm btn-outline\\" onclick=\\"showAdvancedContractReport(\'" + x[0] + "\')\\">" + x[1] + "</button>"; }).join("") +',
    '            "</div>";',
    '        page.appendChild(box);',
    '    }',
    '',
    '    // ─── ربط الواجهة الحالية ───',
    '    function rrInitForm() {',
    '        var form = document.getElementById("installmentForm");',
    '        if (!form || document.getElementById("instInterestMethod")) return;',
    '        var rateGroup = Array.from(form.querySelectorAll(".form-group")).find(function (g) { return String(g.textContent).indexOf("نسبة الفائدة الإجمالية") >= 0; });',
    '        if (!rateGroup) return;',
    '        rateGroup.insertAdjacentHTML("beforebegin",',
    '            "<div class=\\"form-group\\"><label>طريقة العائد</label><select id=\\"instInterestMethod\\">" +',
    '            "<option value=\\"reducing\\" selected>رصيد متناقص (جديد)</option>" +',
    '            "<option value=\\"flat\\">مسطّح (توافق قديم)</option></select></div>" +',
    '            "<div class=\\"form-group\\"><label>أساس المعدل</label><select id=\\"instRateBasis\\">" +',
    '            "<option value=\\"annual_effective\\" selected>سنوي فعّال → شهري</option>" +',
    '            "<option value=\\"period\\">دوري مباشر</option></select></div>");',
    '        rateGroup.querySelector("label").textContent = "العائد السنوي الفعّال (%)";',
    '        rateGroup.id = "instRateGroup";',
    '        document.getElementById("instInterestMethod").addEventListener("change", function () {',
    '            var flat = this.value === "flat";',
    '            document.getElementById("instRateBasis").disabled = flat;',
    '            rateGroup.querySelector("label").textContent = flat ? "نسبة الفائدة الإجمالية (%)" : (document.getElementById("instRateBasis").value === "period" ? "العائد الدوري (%)" : "العائد السنوي الفعّال (%)");',
    '            updateInstallmentCalc();',
    '        });',
    '        document.getElementById("instRateBasis").addEventListener("change", function () {',
    '            rateGroup.querySelector("label").textContent = this.value === "period" ? "العائد الدوري (%)" : "العائد السنوي الفعّال (%)";',
    '            updateInstallmentCalc();',
    '        });',
    '        form.addEventListener("submit", function () { window.__rrFormSubmit = true; }, true);',
    '        try { updateInstallmentCalc(); } catch (e) {}',
    '    }',
    '',
    '    var rrOldCalc = updateInstallmentCalc;',
    '    updateInstallmentCalc = function () {',
    '        try {',
    '            var methodEl = document.getElementById("instInterestMethod");',
    '            if (!methodEl || methodEl.value !== "reducing") return rrOldCalc.apply(this, arguments);',
    '            var price = rrNum(document.getElementById("purchasePrice")?.value);',
    '            var upfront = rrNum(document.getElementById("paidUpfront")?.value);',
    '            var rate = rrNum(document.getElementById("interestRate")?.value);',
    '            var months = Math.floor(rrNum(document.getElementById("numInstallments")?.value) || 1);',
    '            var basis = document.getElementById("instRateBasis")?.value || "annual_effective";',
    '            var plan = rrPlan({ purchasePrice: price, paidUpfront: upfront, interestRate: rate, numInstallments: months, rateBasis: basis, firstDueDate: rrToday() });',
    '            document.getElementById("totalAfterInterest").value = plan.total.toFixed(2);',
    '            document.getElementById("monthlyInstallment").value = plan.monthly.toFixed(2) + " ج";',
    '        } catch (e) { return rrOldCalc.apply(this, arguments); }',
    '    };',
    '',
    '    var rrOldCreate = BusinessLogic.createInstallment;',
    '    BusinessLogic.createInstallment = function (opts) {',
    '        var fromForm = !!window.__rrFormSubmit;',
    '        window.__rrFormSubmit = false;',
    '        var method = (opts && opts.interestMethod) || "flat";',
    '        var basis = (opts && opts.rateBasis) || "annual_effective";',
    '        if (fromForm) {',
    '            var el = document.getElementById("instInterestMethod");',
    '            method = el ? el.value : "flat";',
    '            var basisEl0 = document.getElementById("instRateBasis");',
    '            basis = basisEl0 ? basisEl0.value : basis;',
    '        }',
    '        if (method === "reducing") {',
    '            opts = Object.assign({}, opts, { interestMethod: "reducing", rateBasis: basis });',
    '            return rrCreateContract(opts, rrOldCreate);',
    '        }',
    '        return rrOldCreate.apply(this, arguments);',
    '    };',
    '',
    '    function rrGuardLegacyMethod(name, allowReducing) {',
    '        var old = BusinessLogic[name];',
    '        if (typeof old !== "function") return;',
    '        BusinessLogic[name] = function () {',
    '            var inst = null;',
    '            var a = arguments[0];',
    '            if (a && typeof a === "object") inst = installments.find(function (i) { return i.id == a.installmentId || i.id == a.installment_id; });',
    '            else inst = installments.find(function (i) { return i.id == a; });',
    '            if (inst && rrIsReducing(inst) && !allowReducing) return { success: false, reason: "use_reducing_workflow" };',
    '            if (inst && rrIsClosed(inst)) return { success: false, reason: "contract_closed" };',
    '            if (inst && rrIsReducing(inst) && allowReducing) {',
    '                var o = (a && typeof a === "object") ? Object.assign({}, a) : {};',
    '                if (!o.opId) o.opId = rrUid("ACC");',
    '                if (!o.date) o.date = new Date().toISOString();',
    '                return rrCollect(inst, Object.assign(o, { kind: "accelerated", strategy: "installment" }));',
    '            }',
    '            return old.apply(this, arguments);',
    '        };',
    '    }',
    '    rrGuardLegacyMethod("recordInstallmentPayment", true);',
    '    rrGuardLegacyMethod("recordSlotPayment", true);',
    '    rrGuardLegacyMethod("editInstallment", false);',
    '    rrGuardLegacyMethod("deleteInstallment", false);',
    '    rrGuardLegacyMethod("deleteInstallmentPayment", false);',
    '    rrGuardLegacyMethod("undoLastInstallmentPayment", false);',
    '',
    '    var rrOldRebuild = BusinessLogic.rebuildInstallmentSchedule;',
    '    BusinessLogic.rebuildInstallmentSchedule = function (inst) {',
    '        if (inst && rrIsReducing(inst)) return rrNum(inst.remainingBalance);',
    '        return rrOldRebuild.apply(this, arguments);',
    '    };',
    '',
    '    var rrOldSettle = window.settleInstallmentFull;',
    '    window.settleInstallmentFull = function (id) {',
    '        var inst = installments.find(function (i) { return i.id == id; });',
    '        if (inst && rrIsReducing(inst)) return window.__openEarlySettlement(id);',
    '        return rrOldSettle.apply(this, arguments);',
    '    };',
    '    var rrOldReschedule = window.rescheduleInstallment;',
    '    window.rescheduleInstallment = function (id) {',
    '        var inst = installments.find(function (i) { return i.id == id; });',
    '        if (inst && rrIsReducing(inst)) { showToast("استخدم «⚡ سداد معجل» لإعادة جدولة العقود الجديدة", "info"); return; }',
    '        return rrOldReschedule.apply(this, arguments);',
    '    };',
    '',
    '    var rrOldRender = renderInstallments;',
    '    renderInstallments = function () {',
    '        var out = rrOldRender.apply(this, arguments);',
    '        try { rrDecorate(); } catch (e) {}',
    '        return out;',
    '    };',
    '    function rrDecorate() {',
    '        var container = document.getElementById("installmentsList");',
    '        if (!container) return;',
    '        Array.prototype.forEach.call(container.querySelectorAll(".inst-actionbar"), function (bar) {',
    '            if (bar.getAttribute("data-rr") === "1") return;',
    '            var card = bar.closest(".card");',
    '            if (!card) return;',
    '            var html = card.innerHTML || "";',
    '            var m = html.match(/(?:settleInstallmentFull|toggleInstDetails|rescheduleInstallment)\\((\\d+)\\)/);',
    '            if (!m) return;',
    '            var inst = installments.find(function (i) { return String(i.id) === m[1]; });',
    '            if (!inst || !rrIsReducing(inst)) return;',
    '            bar.setAttribute("data-rr", "1");',
    '            bar.insertAdjacentHTML("afterbegin",',
    '                (rrIsClosed(inst) ? "" : "<button class=\\"es-mini-card primary\\" onclick=\\"__openAcceleratedPayment(" + inst.id + ")\\">⚡ سداد معجل</button>") +',
    '                (rrIsClosed(inst) ? "" : "<button class=\\"es-mini-card ghost\\" onclick=\\"__openEarlySettlement(" + inst.id + ")\\">🏁 تسوية مبكرة</button>"));',
    '            var badge = card.querySelector(".badge");',
    '            if (badge) badge.outerHTML = "<span class=\\"badge badge-" + (rrIsClosed(inst) ? "success" : (rrStatus(inst) === "OVERDUE" ? "danger" : "success")) + "\\">" + (STATUS_LABEL[rrStatus(inst)] || rrStatus(inst)) + "</span>";',
    '            Array.prototype.forEach.call(bar.querySelectorAll("button"), function (b) {',
    '                var oc = b.getAttribute("onclick") || "";',
    '                if (/deleteInstallment\\(|toggleInstEdit\\(|undoLastInstPayment\\(|rescheduleInstallment\\(/.test(oc)) b.style.display = "none";',
    '            });',
    '        });',
    '    }',
    '',
    '    // Restore arrays from localStorage if IDB did not provide them yet.',
    '    function rrLoadStores() {',
    '        [["installmentLedger", function () { return installmentLedger; }, function (v) { installmentLedger = v; }],',
    '         ["installmentEvents", function () { return installmentEvents; }, function (v) { installmentEvents = v; }],',
    '         ["contractAudit", function () { return contractAudit; }, function (v) { contractAudit = v; }]].forEach(function (pair) {',
    '            try {',
    '                var raw = localStorage.getItem(pair[0]);',
    '                var current = pair[1]();',
    '                if (raw && (!Array.isArray(current) || !current.length)) pair[2](JSON.parse(raw) || []);',
    '            } catch (e) {}',
    '        });',
    '    }',
    '    rrLoadStores();',
    '    window.__reducingStores = function () { return { ledger: installmentLedger, events: installmentEvents, audit: contractAudit }; };',
    '    window.__reducingReady = true;',
    '',
    '    function rrBoot() {',
    '        rrInitForm(); rrInitReports(); rrDecorate();',
    '    }',
    '    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", rrBoot);',
    '    else setTimeout(rrBoot, 0);',
    '})();',
    '</script>'
  ].join('\n');
  s = s.slice(0, bodyIdx) + module + '\n' + s.slice(bodyIdx);
  return s;
}

function patchInstallmentEarlySettlement(input) {
  let s = input;

  // Older source copies had a truncated reschedule confirmation call that made
  // the whole inline script unparsable. Newer copies already carry the fix, so
  // only repair when the broken form is actually present.
  var brokenReschedule = [
    "            let ok = await showConfirmModal('إعادة جدولة العقد #' + (inst.contractNo || inst.id)",
    "                + '\\nإلى ' + months + ' قسطًا بدءًا من ' + firstDateStr",
    "            if (!ok) return;"
  ].join('\n');
  if (s.indexOf(brokenReschedule) !== -1
      || s.indexOf(brokenReschedule.replace(/\n/g, '\r\n')) !== -1) {
    s = repOnce(s, brokenReschedule,
      [
        "            let ok = await showConfirmModal('إعادة جدولة العقد #' + (inst.contractNo || inst.id)",
        "                + '\\nإلى ' + months + ' قسطًا بدءًا من ' + firstDateStr, 'إعادة جدولة');",
        "            if (!ok) return;"
      ].join('\n'),
      'es repair reschedule confirm syntax');
  }

  s = repOnce(s,
    ".modal-overlay {\n    position:fixed; inset:0; z-index:9999;\n    background:rgba(0,0,0,0.7); backdrop-filter:blur(6px);\n    display:flex; align-items:center; justify-content:center;\n    padding:20px; opacity:0; pointer-events:none; transition:opacity var(--transition-slow);\n    overflow-y:auto;\n}",
    ".modal-overlay {\n    position:fixed; inset:0; z-index:9999;\n    background:rgba(0,0,0,0.7); backdrop-filter:blur(6px);\n    display:none; align-items:center; justify-content:center;\n    padding:20px; opacity:0; pointer-events:none; transition:opacity var(--transition-slow);\n    overflow-y:auto;\n}",
    'es modal hidden display');
  s = repOnce(s,
    '.modal-overlay.show { opacity:1; pointer-events:auto; }',
    '.modal-overlay.show { display:flex; opacity:1; pointer-events:auto; }',
    'es modal shown display');

  s = repOnce(s,
    "                    '<button class=\"btn-sm btn-outline\" onclick=\"printInstallmentMergedPDF(' + inst.id + ')\">📋 PDF</button>' +\n",
    '',
    'es remove installment PDF button');

  // Persistent, append-only settlement history. Kept in localStorage because the
  // existing Storage shim makes it authoritative; no app_fixed.html changes.
  s = repOnce(s,
    '    let auditLog = [];',
    [
      '    let auditLog = [];',
      "    let settlementEvents = safeParse(localStorage.getItem('settlementEvents'), []);",
      "    let settlementLedger = safeParse(localStorage.getItem('settlementLedger'), []);"
    ].join('\n'),
    'es store declarations');

  s = repOnce(s,
    "        lsSet('incomeCategories', JSON.stringify(incomeCategories));",
    [
      "        lsSet('incomeCategories', JSON.stringify(incomeCategories));",
      "        lsSet('settlementEvents', JSON.stringify(settlementEvents));",
      "        lsSet('settlementLedger', JSON.stringify(settlementLedger));"
    ].join('\n'),
    'es saveData');

  s = repOnce(s,
    [
      '            recurringExpenses = [];',
      '            auditLog = [];',
      '            openingCapital = 0;'
    ].join('\n'),
    [
      '            recurringExpenses = [];',
      '            auditLog = [];',
      '            settlementEvents = [];',
      '            settlementLedger = [];',
      '            openingCapital = 0;'
    ].join('\n'),
    'es clearAllData');

  s = repOnce(s,
    '                expenseCategories: __cloneDeep(expenseCategories), incomeCategories: __cloneDeep(incomeCategories),',
    [
      '                expenseCategories: __cloneDeep(expenseCategories), incomeCategories: __cloneDeep(incomeCategories),',
      '                settlementEvents: __cloneDeep(settlementEvents),',
      '                settlementLedger: __cloneDeep(settlementLedger),'
    ].join('\n'),
    'es snapshotAll');

  s = repOnce(s,
    '        incomeCategories = s.incomeCategories || [];',
    [
      '        incomeCategories = s.incomeCategories || [];',
      '        settlementEvents = s.settlementEvents || [];',
      '        settlementLedger = s.settlementLedger || [];'
    ].join('\n'),
    'es restoreAllSnap');

  s = repCount(s,
    'expenseCategories, incomeCategories, auditLog',
    'expenseCategories, incomeCategories, auditLog, settlementEvents, settlementLedger',
    5, // app_fixed.html يحوي 5 مواضع فقط بعد إعادة الهيكلة
    'es backup objects');

  s = repOnce(s,
    [
      '            recurringExpenses = data.recurringExpenses || [];',
      '            auditLog = data.auditLog || [];'
    ].join('\n'),
    [
      '            recurringExpenses = data.recurringExpenses || [];',
      '            auditLog = data.auditLog || [];',
      '            settlementEvents = data.settlementEvents || [];',
      '            settlementLedger = data.settlementLedger || [];'
    ].join('\n'),
    'es auto backup restore');

  s = repOnce(s,
    [
      '        recurringExpenses = data.recurringExpenses || [];',
      '        auditLog = data.auditLog || [];'
    ].join('\n'),
    [
      '        recurringExpenses = data.recurringExpenses || [];',
      '        auditLog = data.auditLog || [];',
      '        settlementEvents = data.settlementEvents || [];',
      '        settlementLedger = data.settlementLedger || [];'
    ].join('\n'),
    'es imported backup restore');

  s = repOnce(s,
    [
      '    incomeCategories: function () { return incomeCategories; }',
      '  };',
      '',
      '  var APPEND_ONLY = {',
      '    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,',
      '    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1'
    ].join('\n'),
    [
      '    incomeCategories: function () { return incomeCategories; },',
      '    settlementEvents: function () { return settlementEvents; },',
      '    settlementLedger: function () { return settlementLedger; }',
      '  };',
      '',
      '  var APPEND_ONLY = {',
      '    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,',
      '    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1,',
      '    settlementEvents: 1, settlementLedger: 1'
    ].join('\n'),
    'es sync stores');

  // Render: settlement status, active-due filtering, cancelled slots, and the
  // requested button inside the existing action bar.
  s = repOnce(s,
    "                PAID_OFF: ['✅ مغلق / مسدد', 'badge-success']",
    [
      "                PAID_OFF: ['✅ مغلق / مسدد', 'badge-success'],",
      "                CLOSED_EARLY: ['🏁 مُسوّى', 'badge-info']"
    ].join('\n'),
    'es stateMap');

  s = repOnce(s,
    "            const state = isClosed ? 'PAID_OFF' : (isLate ? 'OVERDUE' : (Number(inst.scheduleVersion) > 1 ? 'RESCHEDULED' : 'ACTIVE'));",
    "            const state = inst.contractStatus === 'CLOSED_EARLY' ? 'CLOSED_EARLY' : (isClosed ? 'PAID_OFF' : (isLate ? 'OVERDUE' : (Number(inst.scheduleVersion) > 1 ? 'RESCHEDULED' : 'ACTIVE')));",
    'es state selection');

  s = repOnce(s,
    '            let nextDue = schedule.find(s => !s.isPaid);',
    '            let nextDue = schedule.find(s => !s.isPaid && !s.cancelled);',
    'es next due');

  s = repOnce(s,
    '                let isOverdue = !slot.isPaid && new Date(slot.dueDate) < today;',
    '                let isOverdue = !slot.isPaid && !slot.cancelled && new Date(slot.dueDate) < today;',
    'es slot overdue');

  // The exact slot button line uses double quotes inside a single-quoted JS string.
  s = repOnce(s,
    '                        \'<button class="btn-collect" \' + (slot.isPaid ? \'disabled\' : \'\') + \' onclick="openSlotPay(\' + inst.id + \', \' + idx + \')\">\' +',
    '                        \'<button class="btn-collect" \' + ((slot.isPaid || slot.cancelled) ? \'disabled\' : \'\') + \' onclick="openSlotPay(\' + inst.id + \', \' + idx + \')\">\' +',
    'es cancelled collect button');

  s = repOnce(s,
    '                    (!isClosed ? \'<button class="btn-sm btn-outline" onclick="toggleInstEdit(\' + inst.id + \')">✏️ تعديل</button>\' : \'\') +',
    [
      '                    (!isClosed ? \'<button class="es-settle-card" onclick="settleInstallmentFull(\' + inst.id + \')">🏁 تسوية العقد<small>عرض المطلوب وتعديله</small></button>\' : \'\') +',
      '                    (!isClosed ? \'<button class="es-mini-card ghost" onclick="toggleInstEdit(\' + inst.id + \')">✏️ تعديل</button>\' : \'\') +'
    ].join('\n'),
    'es action button');

  // ميزان المراجعة: إغلاق العقد مبكرًا يُشطب الفائدة المستبعدة، وتعديل المبلغ
  // يُسجَّل خصمًا أو زيادة عائد — يُعدَّل إيراد الفائدة حتى يبقى الميزان متوازنًا.
  s = repOnce(s, '        const totalCommissions = getTotalCommissions(range);',
    [
      '        // تسوية العقد المبكرة: شطب الفائدة المستبعدة وأثر تعديل المبلغ من إيراد الفائدة',
      '        if (typeof settlementEvents !== \'undefined\' && Array.isArray(settlementEvents)) {',
      '            settlementEvents.forEach(ev => {',
      '                if (!ev || ev.kind !== \'settlement\' || ev.reversalOf || ev.reversed) return;',
      '                if (!inRange(ev.date, range)) return;',
      '                const q = ev.quote || {};',
      '                const writeoff = BusinessLogic.toNum(q.futureExcluded);',
      '                const adjustment = BusinessLogic.toNum(ev.amount) - BusinessLogic.toNum(q.final);',
      '                interestProfit -= writeoff - adjustment;',
      '            });',
      '        }',
      '        const totalCommissions = getTotalCommissions(range);'
    ].join('\n'),
    'es income statement settlement adjustment');

  const bodyIdx = s.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('early settlement: body end not found');

  const module = `<script>
(function () {
  'use strict';

  /* settlement-methods-v1: actuarial / rule78 / simple daily */
  function esNum(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function es2(v) { return Math.round((esNum(v) + Number.EPSILON) * 100) / 100; }
  var ES_SETTLEMENT_METHODS = [
    { id: 'actuarial', label: '١) رصيد متناقص اكتوارية (الحالي)', note: 'إعادة بناء الأصل من الدفعات الفعلية؛ الفائدة المستحقة حتى التاريخ فقط.' },
    { id: 'rule78', label: '٢) قاعدة 78', note: 'الفائدة غير المكتسبة تُحسب من مجموع أرقام الأشهر المتبقية؛ لا فائدة إضافية عند التسوية.' },
    { id: 'simple_daily', label: '٣) فائدة بسيطة يومية (Actual/365)', note: 'فائدة يومية على الرصيد المتناقص بمعدل سنوي معاير لإجمالي الفائدة التعاقدية.' }
  ];
  function esValidMethod(m) { return ES_SETTLEMENT_METHODS.some(function (x) { return x.id === m; }); }
  function esMethod(m) { return esValidMethod(m) ? m : 'actuarial'; }
  function esMethodLabel(m) { var x = ES_SETTLEMENT_METHODS.find(function (v) { return v.id === esMethod(m); }); return x ? x.label : ES_SETTLEMENT_METHODS[0].label; }
  function esMethodNote(m) { var x = ES_SETTLEMENT_METHODS.find(function (v) { return v.id === esMethod(m); }); return x ? x.note : ES_SETTLEMENT_METHODS[0].note; }
  window.esSettlementMethods = ES_SETTLEMENT_METHODS;
  function esClone(v) { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; } }
  function esKey(v) { if (v == null || v === '') return ''; var x = String(v); if (/^\\d{4}-\\d{2}-\\d{2}$/.test(x)) return x; var d = new Date(x); return isNaN(d.getTime()) ? x.slice(0, 10) : localDateKey(d); }
  function esToday() { try { return todayLocalKey(); } catch (e) { return new Date().toISOString().slice(0, 10); } }
  function esUid(p) { return p + '-' + Date.now() + '-' + Math.floor(Math.random() * 100000); }
  function esActor() { try { return (currentSession && (currentSession.name || currentSession.employeeName)) || 'مشاهد'; } catch (e) { return 'مشاهد'; } }
  // أدوار ثلاثية: مدير / محصّل / مشاهد. الجلسة الفارغة-manager كما كانت.
  function esRole() {
    try {
      if (typeof isAdminSession === 'function' && isAdminSession()) return 'admin';
      var r = (typeof currentSession !== 'undefined' && currentSession && currentSession.role) || '';
      if (r === 'collector' || r === 'viewer') return r;
      if (r === 'employee') return 'collector';
      return 'viewer';
    } catch (e) { return 'viewer'; }
  }
  function esCan(perm) {
    var r = esRole();
    if (r === 'admin') return true;
    if (r === 'viewer') return perm === 'view';
    return ['view', 'collect_payment', 'installment_create', 'sell', 'arabon_create'].indexOf(perm) !== -1;
  }
  function esCompany() {
    try { return localStorage.getItem('esCompanyName') || 'إدارة المشروع'; } catch (e) { return 'إدارة المشروع'; }
  }
  window.esCompany = esCompany;
  window.esRole = esRole;
  window.esCan = esCan;
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>\"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' })[c]; }); }
  function money(v) { return es2(v).toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function esClosed(inst) { return !!inst && (!!inst.isPaid || inst.contractStatus === 'CLOSED_EARLY' || inst.contractStatus === 'PAID_OFF'); }
  function esDays(a, b) { var da = new Date(String(a).slice(0, 10) + 'T00:00:00'); var db = new Date(String(b).slice(0, 10) + 'T00:00:00'); return Math.max(0, Math.round((db - da) / 86400000)); }
  function esAddMonths(dateStr, delta) { var d = new Date(String(dateStr).slice(0, 10) + 'T00:00:00'); if (isNaN(d.getTime())) d = new Date(); d.setMonth(d.getMonth() + delta); return localDateKey(d); }

  // Solve the effective monthly rate from principal, payment and term.
  function esRate(principal, monthly, months) {
    var P = esNum(principal), M = esNum(monthly), n = Math.floor(esNum(months));
    if (!(P > 0) || !(M > 0) || !(n > 0)) return 0;
    if (M * n <= P + 0.01) return 0;
    var lo = 0, hi = 1, mid = 0, pv = 0;
    for (var i = 0; i < 120; i++) {
      mid = (lo + hi) / 2;
      pv = Math.abs(mid - 1e-12) < 1e-12 ? M * n : M * (1 - Math.pow(1 + mid, -n)) / mid;
      if (pv > P) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  function esBasis(inst) {
    if (!inst) return null;
    var b = inst.settlementBasis;
    if (b && esNum(b.principal) > 0 && esNum(b.numInstallments) > 0) {
      var rate0 = b.rate != null ? esNum(b.rate) : esRate(b.principal, b.monthlyAmount || inst.monthlyAmount, b.numInstallments);
      return {
        principal: es2(b.principal),
        totalInterest: es2(b.totalInterest),
        monthlyAmount: es2(b.monthlyAmount || inst.monthlyAmount),
        numInstallments: Math.floor(esNum(b.numInstallments)),
        startDate: esKey(b.startDate) || esAddMonths(inst.firstDueDate || esToday(), -1),
        rate: rate0,
        rateBasis: b.rateBasis || 'period',
        annualRate: b.annualRate != null ? esNum(b.annualRate) : undefined
      };
    }
    if (Number(inst.scheduleVersion) > 1 || (inst.rescheduleHistory && inst.rescheduleHistory.length)) return null;
    var principal = es2(esNum(inst.purchasePrice) - esNum(inst.paidUpfront));
    if (!(principal > 0)) return null;
    var totalInterest = es2(esNum(inst.totalAfterInterest) - principal);
    var monthly = es2(inst.monthlyAmount);
    var months = Math.floor(esNum(inst.numInstallments));
    if (!(monthly > 0) || !(months > 0)) return null;
    var rate1 = esRate(principal, monthly, months);
    return {
      principal: principal,
      totalInterest: Math.max(0, totalInterest),
      monthlyAmount: monthly,
      numInstallments: months,
      startDate: esAddMonths(inst.firstDueDate || esToday(), -1),
      rate: rate1,
      rateBasis: 'period',
      annualRate: undefined
    };
  }

  function esSlotAmount(inst, slot) {
    var v = slot && slot.amountDue != null ? slot.amountDue : (slot && slot.amount != null ? slot.amount : inst.monthlyAmount);
    return es2(v);
  }

  function esUnpaid(inst) {
    return (inst.schedule || []).filter(function (sl) { return sl && !sl.isPaid && !sl.cancelled; });
  }

  function esQuoteMeta(method) {
    return { method: method, methodLabel: esMethodLabel(method), methodNote: esMethodNote(method) };
  }

  function esIrregularReason(inst, date) {
    if (!inst) return 'contract_missing';
    if (Number(inst.scheduleVersion) > 1 || (inst.rescheduleHistory && inst.rescheduleHistory.length)) return 'rescheduled';
    var sched = Array.isArray(inst.schedule) ? inst.schedule : [];
    for (var i = 0; i < sched.length; i++) {
      var sl = sched[i];
      if (!sl || sl.cancelled) continue;
      var due = esKey(sl.dueDate) || '';
      if (!sl.isPaid && esNum(sl.paidAmount) > 0) return 'partial_payment';
      var paidAt = esKey(sl.paidDate) || '';
      if (sl.isPaid && due && paidAt && paidAt > due) return 'late_payment';
      if (!sl.isPaid && due && date && due < date) return 'overdue_slot';
    }
    return '';
  }

  // Human-readable cause for blocking methods 2 and 3. Kept in the same
  // module as esIrregularReason so the notice and the guard cannot drift.
  function esIrregularText(inst, date, reason) {
    var sched = Array.isArray(inst.schedule) ? inst.schedule : [];
    if (reason === 'rescheduled') return 'العقد معاد جدولته بلا أساس حساب محفوظ.';
    if (reason === 'contract_missing') return 'بيانات العقد غير متاحة.';
    var i, sl, due, paidAt, amount, paid;
    for (i = 0; i < sched.length; i++) {
      sl = sched[i];
      if (!sl || sl.cancelled) continue;
      due = esKey(sl.dueDate) || '';
      amount = esSlotAmount(inst, sl);
      paid = Math.max(0, esNum(sl.paidAmount));
      paidAt = esKey(sl.paidDate) || '';
      if (reason === 'partial_payment' && !sl.isPaid && paid > 0) {
        return 'سداد جزئي في القسط المستحق ' + due + ': ' + money(paid) + ' ج من ' + money(amount) + ' ج.';
      }
      if (reason === 'late_payment' && sl.isPaid && due && paidAt && paidAt > due) {
        return 'سداد متأخر في القسط المستحق ' + due + ' بتاريخ ' + paidAt + '.';
      }
      if (reason === 'overdue_slot' && !sl.isPaid && due && date && due < date) {
        return 'القسط المستحق ' + due + ' لم يُسدَّد حتى تاريخ التسوية ' + date + '.';
      }
    }
    return 'الجدول غير منتظم.';
  }

  function esMethodHint(inst, date, methodNote) {
    var reason = esIrregularReason(inst, date);
    var hint = methodNote || esMethodNote('actuarial');
    if (!reason) return hint;
    return hint + ' ⚠️ الطريقتان 2 و3 غير متاحتين: ' + esIrregularText(inst, date, reason);
  }

  function esMethodBlockToast(inst, date) {
    return '⚠️ الطريقتان 2 و3 غير متاحتين: ' + esIrregularText(inst, date, esIrregularReason(inst, date));
  }

  function esQuoteBase(inst, when, method) {
    var meta = esQuoteMeta(method);
    if (!inst || esClosed(inst)) return Object.assign({ ok: false, reason: 'contract_closed' }, meta);
    var basis = esBasis(inst);
    if (!basis) return Object.assign({ ok: false, reason: 'basis_missing' }, meta);
    var date = esKey(when) || esToday();
    var sched = Array.isArray(inst.schedule) ? inst.schedule : [];
    var unpaidSlots = esUnpaid(inst);
    var unpaidContract = es2(unpaidSlots.reduce(function (a, sl) {
      return a + Math.max(0, es2(esSlotAmount(inst, sl) - esNum(sl.paidAmount)));
    }, 0));
    if (!(unpaidContract > 0)) return Object.assign({ ok: false, reason: 'already_paid' }, meta);
    return Object.assign({
      ok: true, date: date, basis: basis, sched: sched,
      unpaidSlots: unpaidSlots, unpaidContract: unpaidContract
    }, meta);
  }

  // Method 1 — actuarial reconstruction using actual paid amounts and paid dates.
  function esQuoteActuarial(inst, when) {
    var method = 'actuarial';
    var base = esQuoteBase(inst, when, method);
    if (!base.ok) return base;
    var basis = base.basis;
    var date = base.date;
    var sched = base.sched;
    var bal = basis.principal;
    var accruedTotal = 0;
    var unpaidInterest = 0;
    var boundary = basis.startDate;
    var r = basis.rate;

    for (var i = 0; i < sched.length; i++) {
      var sl = sched[i];
      if (!sl || sl.cancelled) continue;
      var end = esKey(sl.dueDate) || boundary;
      var span = Math.max(1, esDays(boundary, end));
      var paidSlot = !!sl.isPaid;
      var cutoff = date < end ? date : end;
      var cash = Math.max(0, esNum(sl.paidAmount));
      var paidAt = esKey(sl.paidDate) || end;
      if (paidAt < boundary) paidAt = boundary;
      if (paidAt > cutoff) paidAt = cutoff;
      var fracToPaid = Math.min(1, Math.max(0, esDays(boundary, paidAt) / span));
      var interestToPaid = es2(bal * r * fracToPaid);
      accruedTotal = es2(accruedTotal + interestToPaid);
      unpaidInterest = es2(unpaidInterest + interestToPaid);
      if (cash > 0) {
        var interestPaid = Math.min(unpaidInterest, cash);
        unpaidInterest = es2(unpaidInterest - interestPaid);
        var principalPart = Math.min(bal, Math.max(0, es2(cash - interestPaid)));
        bal = es2(bal - principalPart);
        var fracRest = Math.min(1, Math.max(0, esDays(paidAt, cutoff) / span));
        if (fracRest > 0 && bal > 0) {
          var restInterest = es2(bal * r * fracRest);
          accruedTotal = es2(accruedTotal + restInterest);
          unpaidInterest = es2(unpaidInterest + restInterest);
        }
      }
      boundary = end;
      if (!paidSlot && date < end) break;
    }

    var principal = Math.max(0, es2(bal));
    var accrued = Math.max(0, es2(unpaidInterest));
    var future = Math.max(0, es2(basis.totalInterest - accruedTotal));
    var expected = es2(principal + accrued + future);

    // The contractual slot total and the reconstructed total can differ by a
    // few piasters because the source stores flat amounts rounded per slot.
    // Absorb that residual in the excluded future interest so the journal ties
    // exactly to the contractual receivable being written off.
    if (Math.abs(expected - base.unpaidContract) <= 0.05 && Math.abs(expected - base.unpaidContract) > 0.001) {
      future = Math.max(0, es2(base.unpaidContract - principal - accrued));
      expected = es2(principal + accrued + future);
    }
    var deferred = es2(accrued + future);
    var fees = 0;
    var final = es2(principal + accrued + fees);

    if (Math.abs(expected - base.unpaidContract) > 0.05) {
      return Object.assign({
        ok: false, reason: 'quote_mismatch',
        unpaidContract: base.unpaidContract, expected: expected,
        principal: principal, accrued: accrued, future: future, deferred: deferred
      }, esQuoteMeta(method));
    }
    return Object.assign({
      ok: true, date: date,
      remainingInstallments: base.unpaidContract,
      remainingCount: base.unpaidSlots.length,
      principal: principal,
      accrued: accrued,
      futureExcluded: future,
      deferred: deferred,
      fees: fees,
      final: final,
      totalInterest: es2(basis.totalInterest),
      basis: basis
    }, esQuoteMeta(method));
  }

  // Method 2 — Rule of 78 rebate. Valid only for a regular, unpaid schedule.
  function esQuoteRule78(inst, when) {
    var method = 'rule78';
    var base = esQuoteBase(inst, when, method);
    if (!base.ok) return base;
    var n = base.basis.numInstallments;
    var left = base.unpaidSlots.length;
    var totalInterest = es2(base.basis.totalInterest);
    if (!(n > 0) || !(left > 0)) return Object.assign({ ok: false, reason: 'basis_missing' }, esQuoteMeta(method));
    var future = es2(totalInterest * left * (left + 1) / (n * (n + 1)));
    var principal = es2(Math.max(0, base.unpaidContract - future));
    future = es2(Math.max(0, base.unpaidContract - principal));
    var expected = es2(principal + future);
    if (Math.abs(expected - base.unpaidContract) > 0.05) {
      return Object.assign({
        ok: false, reason: 'quote_mismatch',
        unpaidContract: base.unpaidContract, expected: expected,
        principal: principal, future: future
      }, esQuoteMeta(method));
    }
    return Object.assign({
      ok: true, date: base.date,
      remainingInstallments: base.unpaidContract,
      remainingCount: left,
      principal: principal,
      accrued: 0,
      futureExcluded: future,
      deferred: future,
      fees: 0,
      final: principal,
      totalInterest: totalInterest,
      basis: base.basis
    }, esQuoteMeta(method));
  }

  // Simple-daily engine. fullTerm treats every slot as paid on its due date so
  // the annual rate can be calibrated to the contractual finance charge.
  function esDailyState(inst, basis, annualRate, date, fullTerm) {
    var sched = Array.isArray(inst.schedule) ? inst.schedule : [];
    var bal = basis.principal;
    var accruedTotal = 0;
    var unpaidInterest = 0;
    var boundary = basis.startDate;
    for (var i = 0; i < sched.length; i++) {
      var sl = sched[i];
      if (!sl || sl.cancelled) continue;
      var end = esKey(sl.dueDate) || boundary;
      var cutoff = (date && date < end) ? date : end;
      var paidAt = fullTerm ? end : (esKey(sl.paidDate) || end);
      if (paidAt < boundary) paidAt = boundary;
      if (paidAt > cutoff) paidAt = cutoff;
      var d1 = esDays(boundary, paidAt);
      if (d1 > 0 && bal > 0) {
        var interest1 = es2(bal * annualRate * d1 / 365);
        accruedTotal = es2(accruedTotal + interest1);
        unpaidInterest = es2(unpaidInterest + interest1);
      }
      var cash = fullTerm ? esSlotAmount(inst, sl) : Math.max(0, esNum(sl.paidAmount));
      if (cash > 0) {
        var interestPaid = Math.min(unpaidInterest, cash);
        unpaidInterest = es2(unpaidInterest - interestPaid);
        var principalPart = Math.min(bal, Math.max(0, es2(cash - interestPaid)));
        bal = es2(bal - principalPart);
        var d2 = esDays(paidAt, cutoff);
        if (d2 > 0 && bal > 0) {
          var interest2 = es2(bal * annualRate * d2 / 365);
          accruedTotal = es2(accruedTotal + interest2);
          unpaidInterest = es2(unpaidInterest + interest2);
        }
      }
      boundary = end;
      if (!fullTerm && date && date < end) break;
    }
    return { principal: Math.max(0, es2(bal)), accrued: Math.max(0, es2(unpaidInterest)), accruedTotal: es2(accruedTotal) };
  }

  function esDailyAnnualRate(inst, basis) {
    var target = es2(basis.totalInterest);
    if (!(target > 0)) return 0;
    var lo = 0, hi = 1, mid = 0, total = 0;
    for (var i = 0; i < 100; i++) {
      mid = (lo + hi) / 2;
      total = esDailyState(inst, basis, mid, '9999-12-31', true).accruedTotal;
      if (total < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Method 3 — simple daily interest on the declining balance (Actual/365).
  function esQuoteSimpleDaily(inst, when) {
    var method = 'simple_daily';
    var base = esQuoteBase(inst, when, method);
    if (!base.ok) return base;
    var annualRate = base.basis.annualRate != null ? esNum(base.basis.annualRate) : esDailyAnnualRate(inst, base.basis);
    var st = esDailyState(inst, base.basis, annualRate, base.date, false);
    var principal = st.principal;
    var accrued = st.accrued;
    var future = Math.max(0, es2(base.unpaidContract - principal - accrued));
    var expected = es2(principal + accrued + future);
    if (Math.abs(expected - base.unpaidContract) > 0.05) {
      return Object.assign({
        ok: false, reason: 'quote_mismatch',
        unpaidContract: base.unpaidContract, expected: expected,
        principal: principal, accrued: accrued, future: future
      }, esQuoteMeta(method), { annualRate: annualRate });
    }
    return Object.assign({
      ok: true, date: base.date,
      remainingInstallments: base.unpaidContract,
      remainingCount: base.unpaidSlots.length,
      principal: principal,
      accrued: accrued,
      futureExcluded: future,
      deferred: es2(accrued + future),
      fees: 0,
      final: es2(principal + accrued),
      totalInterest: es2(base.basis.totalInterest),
      annualRate: annualRate,
      basis: base.basis
    }, esQuoteMeta(method));
  }

  function esQuote(inst, when, method) {
    var m = esMethod(method);
    if (!inst || esClosed(inst)) return Object.assign({ ok: false, reason: 'contract_closed' }, esQuoteMeta(m));
    if (m !== 'actuarial') {
      var irregular = esIrregularReason(inst, esKey(when) || esToday());
      if (irregular) {
        return Object.assign({
          ok: false, reason: 'method_requires_regular_schedule', irregular: irregular
        }, esQuoteMeta(m));
      }
    }
    if (m === 'rule78') return esQuoteRule78(inst, when);
    if (m === 'simple_daily') return esQuoteSimpleDaily(inst, when);
    return esQuoteActuarial(inst, when);
  }
  window.esQuote = esQuote;

  function esAccountLabel(id) {
    var a = (accounts || []).find(function (x) { return x && x.id == id; });
    if (!a) return '💵 الخزينة';
    return (a.type === 'bank' ? '🏦 ' : a.type === 'vodafone' ? '📱 ' : '💵 ') + (a.name || ('#' + a.id));
  }
  function esCustomer(inst) {
    var m = (merchants || []).find(function (x) { return x && x.id == inst.merchantId; });
    return m ? m.name : 'عميل';
  }

  function esPostLedger(header, lines) {
    var d = 0, c = 0;
    lines.forEach(function (l) { d = es2(d + esNum(l.debit)); c = es2(c + esNum(l.credit)); });
    if (Math.abs(d - c) > 0.01) throw new Error('unbalanced_journal');
    lines.forEach(function (l, i) {
      var opId = String(header.opId) + ':line' + (i + 1);
      if (settlementLedger.some(function (x) { return x && x.opId === opId; })) return;
      settlementLedger.push({
        id: esUid('esl'), opId: opId, sourceOpId: header.opId,
        journalId: header.opId, receiptNo: header.receiptNo,
        contractId: header.contractId, date: header.date,
        account: l.account, debit: esNum(l.debit), credit: esNum(l.credit),
        reversalOf: header.reversalOf || null,
        actor: esActor(), createdAt: new Date().toISOString()
      });
    });
    return { debit: d, credit: c };
  }

  // نسخة احتياطية محلية تلقائية قبل كل عملية خطرة (آخر 5 نسخ).
  var ES_BACKUP_PREFIX = 'esBackup:';
  function esTakeBackup(label) {
    var key = esUid('bak');
    var data = {
      key: key, label: label || '', savedAt: new Date().toISOString(),
      installments: esClone(installments), transactions: esClone(transactions),
      accounts: esClone(accounts), merchants: esClone(merchants),
      arabonSales: esClone(arabonSales),
      settlementEvents: esClone(settlementEvents), settlementLedger: esClone(settlementLedger),
      receiptSeq: receiptSeq
    };
    localStorage.setItem(ES_BACKUP_PREFIX + key, JSON.stringify(data));
    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(ES_BACKUP_PREFIX) === 0) keys.push(k);
    }
    keys.sort(function (a, b) {
      try { return String(JSON.parse(localStorage.getItem(b)).savedAt).localeCompare(JSON.parse(localStorage.getItem(a)).savedAt); }
      catch (e) { return 0; }
    });
    keys.slice(5).forEach(function (k) { localStorage.removeItem(k); });
    return key;
  }
  window.esTakeBackup = function (label) { return esTakeBackup(label || 'manual'); };
  window.esListBackups = function () {
    var out = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf(ES_BACKUP_PREFIX) !== 0) continue;
      try {
        var d = JSON.parse(localStorage.getItem(k));
        out.push({ key: d.key, savedAt: d.savedAt, label: d.label || '' });
      } catch (e) {}
    }
    return out.sort(function (a, b) { return String(b.savedAt).localeCompare(String(a.savedAt)); });
  };
  window.esRestoreBackup = function (key) {
    try { if (!isAdminSession()) return { success: false, reason: 'not_admin' }; } catch (e) { return { success: false, reason: 'not_admin' }; }
    var raw = localStorage.getItem(ES_BACKUP_PREFIX + key);
    if (!raw) return { success: false, reason: 'backup_not_found' };
    var d;
    try { d = JSON.parse(raw); } catch (e) { return { success: false, reason: 'backup_corrupt' }; }
    installments = esClone(d.installments) || [];
    transactions = esClone(d.transactions) || [];
    accounts = esClone(d.accounts) || [];
    merchants = esClone(d.merchants) || [];
    arabonSales = esClone(d.arabonSales) || [];
    settlementEvents = esClone(d.settlementEvents) || [];
    settlementLedger = esClone(d.settlementLedger) || [];
    receiptSeq = Number(d.receiptSeq) || 0;
    saveData();
    try { renderInstallments(); renderTransactions(); renderDashboard(); renderAccounts(); } catch (e) {}
    return { success: true, savedAt: d.savedAt };
  };
  window.esRestoreLatestBackup = function () {
    var list = window.esListBackups();
    return list.length ? window.esRestoreBackup(list[0].key) : { success: false, reason: 'no_backup' };
  };
  // نسخ احتياطي تلقائي قبل الحذف/التعديل في الواجهة الأساسية.
  ['deleteInstallment', 'editInstallment', 'deleteTransaction'].forEach(function (name) {
    try {
      var old = BusinessLogic[name];
      if (typeof old !== 'function') return;
      BusinessLogic[name] = function () {
        try { esTakeBackup('before_' + name); } catch (e) {}
        return old.apply(this, arguments);
      };
    } catch (e) {}
  });

  function esSettle(inst, opts) {
    if (!esCan('collect_payment')) return { success: false, reason: 'permission_denied' };
    if (!inst || esClosed(inst)) return { success: false, reason: 'contract_closed' };
    var date = esKey(opts.date) || esToday();
    try { if (BusinessLogic.isDateLocked(date)) return { success: false, reason: 'period_locked' }; } catch (e) {}
    var method = opts.method == null ? 'actuarial' : String(opts.method);
    if (!esValidMethod(method)) return { success: false, reason: 'invalid_method' };
    var quote = opts.quote || esQuote(inst, date, method);
    if (!quote || !quote.ok) return { success: false, reason: quote ? quote.reason : 'invalid_quote' };
    if (String(quote.method || 'actuarial') !== method) return { success: false, reason: 'quote_method_mismatch' };
    if (!esValidMethod(String(quote.method || 'actuarial'))) return { success: false, reason: 'invalid_method' };
    var methodLabel = esMethodLabel(method);
    // المبلغ المطلوب قابل للتعديل: الفرق يُسجَّل ضبطًا محاسبيًا كاملًا.
    var amount = es2(opts.amount);
    if (!(amount > 0)) return { success: false, reason: 'invalid_amount' };
    var adjustment = es2(amount - quote.final);
    var discount = adjustment < 0 ? -adjustment : 0;
    var extraInterest = adjustment > 0 ? adjustment : 0;
    var reasonText = opts.reason == null ? '' : String(opts.reason).trim();

    // الخصم صلاحية مدير فقط، وأي تعديل يحتاج سببًا مسجلًا.
    if (discount > 0.005) {
      var mayDiscount = false;
      try { mayDiscount = !!isAdminSession(); } catch (e) { mayDiscount = false; }
      if (!mayDiscount) return { success: false, reason: 'discount_admin_only' };
    }
    if (Math.abs(adjustment) >= 0.005 && !reasonText) {
      return { success: false, reason: 'adjustment_reason_required' };
    }
    var safeCap = Math.max(500, es2(quote.final * 0.2));
    if (Math.abs(adjustment) > safeCap && opts.confirmLarge !== true) {
      return { success: false, reason: 'large_adjustment_confirm_required', cap: safeCap };
    }

    var cash = esNum(opts.cashAmount), bank = esNum(opts.bankAmount);
    var split = cash > 0 || bank > 0;
    if (split && !BusinessLogic.splitSumValid(amount, cash, bank)) return { success: false, reason: 'split_mismatch' };
    if (split && !BusinessLogic.splitLegAccountsValid(opts.cashAccountId, opts.bankAccountId, cash, bank)) return { success: false, reason: 'split_account_mismatch' };

    if (settlementEvents.some(function (e) {
      return e && e.kind === 'settlement' && !e.reversalOf && !e.reversed
        && String(e.contractId) === String(inst.id);
    })) {
      return { success: false, reason: 'duplicate_collection' };
    }
    var seq = (settlementEvents.filter(function (e) { return e && String(e.contractId) === String(inst.id); }).length) + 1;
    var opId = 'SET-' + String(inst.contractNo || inst.id) + '-' + String(seq).padStart(3, '0');
    if (settlementEvents.some(function (e) { return e && e.opId === opId && !e.reversalOf && !e.reversed; })) {
      return { success: false, reason: 'duplicate_collection' };
    }

    try { esTakeBackup('before_settlement_' + opId); } catch (e) {}
    var snap = BusinessLogic._snapshotState();
    var oldEvents = esClone(settlementEvents);
    var oldLedger = esClone(settlementLedger);
    function rollback() {
      BusinessLogic._restoreState(snap);
      settlementEvents = oldEvents || [];
      settlementLedger = oldLedger || [];
    }

    try {
      var rSeqNo = BusinessLogic.nextReceiptNo();
      var txnDate = new Date(date + 'T' + new Date().toTimeString().slice(0, 8) + 'Z').toISOString();
      var common = {
        type: 'payment_in', amount: amount,
        merchantId: inst.merchantId, productId: inst.productId, instId: inst.id,
        notes: 'تسوية العقد — عقد ' + (inst.contractNo || inst.id) + ' — إيصال ' + opId,
        category: 'تحصيل', employeeId: inst.employeeId || null,
        sourceType: 'installment_settlement', sourceId: opId,
        operationType: 'settlement', receiptNo: rSeqNo, date: txnDate
      };
      var made = [];
      function add(amt, accId, suffix) {
        if (!(amt > 0)) return;
        var t = BusinessLogic.postTransaction(Object.assign({}, common, {
          amount: es2(amt), accountId: accId ? parseInt(accId, 10) : undefined,
          sourceId: opId + suffix
        }));
        if (t) made.push(t);
      }
      if (split) { add(cash, opts.cashAccountId, '_c'); add(bank, opts.bankAccountId, '_b'); }
      else { add(amount, opts.accountId || BusinessLogic.defaultAccountId(), ''); }
      var created = es2(made.reduce(function (a, t) { return a + esNum(t.amount); }, 0));
      if (!made.length || Math.abs(created - amount) > 0.01) throw new Error('transaction_failed');

      var receivable = '1100 مدينو عقود التقسيط — ' + esCustomer(inst);
      var lines = [];
      if (split) {
        if (cash > 0) lines.push({ account: esAccountLabel(opts.cashAccountId), debit: cash, credit: 0 });
        if (bank > 0) lines.push({ account: esAccountLabel(opts.bankAccountId), debit: bank, credit: 0 });
      } else {
        lines.push({ account: esAccountLabel(opts.accountId || BusinessLogic.defaultAccountId()), debit: amount, credit: 0 });
      }
      lines.push({ account: '2100 عائد تقسيط مؤجل', debit: quote.deferred, credit: 0 });
      lines.push({ account: receivable, debit: 0, credit: quote.remainingInstallments });
      if (quote.accrued > 0) lines.push({ account: '4000 إيراد عائد التقسيط', debit: 0, credit: quote.accrued });
      if (discount > 0) lines.push({ account: '5200 خصم تسوية تجاري', debit: discount, credit: 0 });
      if (extraInterest > 0) lines.push({ account: '4000 إيراد عائد التقسيط — زيادة تسوية', debit: 0, credit: extraInterest });
      esPostLedger({ opId: opId, receiptNo: opId, contractId: inst.id, date: txnDate }, lines);

      var before = {
        remainingBalance: esNum(inst.remainingBalance),
        contractStatus: inst.contractStatus || 'ACTIVE',
        isPaid: !!inst.isPaid,
        schedule: esClone(inst.schedule || []),
        monthlyAmount: esNum(inst.monthlyAmount),
        settlementBasis: esClone(inst.settlementBasis || null)
      };

      (inst.schedule || []).forEach(function (sl) {
        if (!sl || sl.isPaid || sl.cancelled) return;
        sl.cancelled = true;
        sl.cancelledAt = new Date().toISOString();
        sl.cancelledBy = esActor();
        sl.cancelledByOp = opId;
      });

      inst.remainingBalance = 0;
      inst.principalBalance = 0;
      inst.accruedInterest = 0;
      inst.futureInterest = 0;
      inst.isPaid = true;
      inst.contractStatus = 'CLOSED_EARLY';
      inst.closedAt = new Date().toISOString();
      inst.closedBy = esActor();
      inst.interestCollected = es2(esNum(inst.interestCollected) + quote.accrued + extraInterest);
      inst.settlement = {
        opId: opId, receiptNo: opId, cashReceiptNo: rSeqNo, date: txnDate,
        actor: esActor(), final: quote.final, amount: amount, adjustment: adjustment,
        discount: discount, extraInterest: extraInterest, reason: reasonText,
        method: method, methodLabel: methodLabel, quote: quote
      };

      var linked = (arabonSales || []).find(function (a) { return a && a.instId == inst.id; });
      if (linked && typeof syncArabonArchive === 'function') {
        linked.isPaid = true; linked.remainingAmount = 0; linked.remainingBalance = 0;
        syncArabonArchive(linked);
      }

      var ev = Object.assign({
        id: esUid('ese'), opId: opId, kind: 'settlement',
        contractId: inst.id, contractNo: inst.contractNo,
        customer: esCustomer(inst), device: inst.deviceName || '',
        amount: amount, quotedAmount: quote.final, adjustment: adjustment,
        discount: discount, extraInterest: extraInterest, reason: reasonText, quote: quote, date: txnDate,
        method: method, methodLabel: methodLabel,
        actor: esActor(), createdAt: new Date().toISOString(),
        txnIds: made.map(function (t) { return t.id; }),
        cashReceiptNo: rSeqNo, receiptNo: opId, before: before
      }, opts.approval ? { approval: opts.approval } : {});
      settlementEvents.push(ev);

      try { logAudit('settlement', 'تسوية العقد', inst.id, 'إيصال ' + opId + ' — ' + money(amount) + ' ج — ' + methodLabel + (adjustment ? ' (تعديل ' + money(adjustment) + ' ج — ' + reasonText + ')' : '')); } catch (e) {}
      saveData();
      try { renderInstallments(); renderTransactions(); renderDashboard(); renderAccounts(); } catch (e) {}
      return { success: true, opId: opId, receiptNo: opId, cashReceiptNo: rSeqNo, event: ev };
    } catch (e) {
      rollback();
      return { success: false, reason: e && e.message ? e.message : 'settlement_failed' };
    }
  }
  window.esSettle = esSettle;

  window.esReverseSettlement = function (opId, reason) {
    try { if (!isAdminSession()) return { success: false, reason: 'not_admin' }; } catch (e) { return { success: false, reason: 'not_admin' }; }
    var ev = settlementEvents.find(function (e) { return e && e.opId === opId && !e.reversalOf && !e.reversed; });
    if (!ev) return { success: false, reason: 'event_not_found' };
    var inst = installments.find(function (i) { return i.id == ev.contractId; });
    if (!inst) return { success: false, reason: 'contract_not_found' };

    try { esTakeBackup('before_reversal_' + opId); } catch (e) {}
    var snap = BusinessLogic._snapshotState();
    var oldEvents = esClone(settlementEvents);
    var oldLedger = esClone(settlementLedger);
    function rollback() {
      BusinessLogic._restoreState(snap);
      settlementEvents = oldEvents || [];
      settlementLedger = oldLedger || [];
    }

    try {
      (ev.txnIds || []).forEach(function (id) {
        var orig = transactions.find(function (t) { return t.id == id; });
        if (!orig) return;
        BusinessLogic.postTransaction({
          type: 'payment_out', amount: esNum(orig.amount), accountId: orig.accountId,
          merchantId: orig.merchantId, productId: orig.productId, instId: orig.instId,
          notes: 'عكس تسوية العقد ' + opId + (reason ? ' | ' + reason : ''),
          sourceType: 'installment_settlement_reversal', sourceId: String(orig.sourceId) + '_rev',
          operationType: 'settlement_reversal', receiptNo: 'REV-' + opId,
          date: new Date().toISOString()
        });
      });

      var origLines = settlementLedger.filter(function (l) { return l && l.sourceOpId === opId && !l.reversalOf; });
      var revLines = origLines.map(function (l) { return { account: l.account, debit: esNum(l.credit), credit: esNum(l.debit) }; });
      esPostLedger({
        opId: 'REV-' + opId, receiptNo: 'REV-' + opId, contractId: inst.id,
        reversalOf: opId, date: new Date().toISOString()
      }, revLines);

      var b = ev.before || {};
      inst.remainingBalance = es2(b.remainingBalance);
      inst.contractStatus = b.contractStatus || 'ACTIVE';
      inst.isPaid = !!b.isPaid;
      if (Array.isArray(b.schedule)) inst.schedule = esClone(b.schedule);
      if (b.monthlyAmount != null) inst.monthlyAmount = esNum(b.monthlyAmount);
      inst.closedAt = null;
      inst.closedBy = null;
      inst.settlement = null;
      inst.principalBalance = b.settlementBasis ? es2(b.settlementBasis.principal) : esNum(inst.principalBalance);
      inst.accruedInterest = 0;
      inst.futureInterest = 0;

      ev.reversed = true;
      ev.reversalReason = reason || '';
      ev.reversedAt = new Date().toISOString();
      ev.reversedBy = esActor();
      settlementEvents.push({
        id: esUid('ese'), opId: 'REV-' + opId, sourceOpId: opId,
        kind: 'settlement_reversal', reversalOf: opId,
        contractId: inst.id, reason: reason || '', actor: esActor(),
        createdAt: new Date().toISOString()
      });
      try { logAudit('settlement_reversal', 'عكس تسوية العقد', inst.id, opId + (reason ? ' | ' + reason : '')); } catch (e) {}
      saveData();
      try { renderInstallments(); renderTransactions(); renderDashboard(); renderAccounts(); } catch (e) {}
      return { success: true, opId: 'REV-' + opId };
    } catch (e) {
      rollback();
      return { success: false, reason: e && e.message ? e.message : 'reversal_failed' };
    }
  };

  function esDetachOverlay(el) {
    if (!el) return;
    if (el.__esBlocker) {
      document.removeEventListener('pointerdown', el.__esBlocker, true);
      document.removeEventListener('click', el.__esBlocker, true);
      el.__esBlocker = null;
    }
    if (el.__esOldOverflow != null && document.body && document.body.style) document.body.style.overflow = el.__esOldOverflow;
    el.remove();
    if (document.body && document.body.classList) document.body.classList.remove('es-modal-open');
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
    div.__esOldOverflow = document.body && document.body.style ? document.body.style.overflow : null;
    if (document.body && document.body.style) document.body.style.overflow = 'hidden';
    if (document.body && document.body.classList) document.body.classList.add('es-modal-open');
    document.addEventListener('pointerdown', blocker, true);
    document.addEventListener('click', blocker, true);
    document.body.appendChild(div);
  }
  window.esCloseOverlay = function () {
    esDetachOverlay(document.getElementById('esOverlay'));
    window.__esSettleCtx = null;
  };

  // المبلغ المطلوب قابل للتعديل، والفرق يظهر فورًا ويُسجَّل ضبطًا محاسبيًا.
  function esCurrentAmount() {
    var el = document.getElementById('esAmount');
    return el ? es2(el.value) : 0;
  }
  window.esSyncAmount = function () {
    window.__esLargeConfirmed = false;
    var amount = esCurrentAmount();
    var base = esNum(window.__esBaseAmount);
    var diff = es2(amount - base);
    var el = document.getElementById('esAmount');
    var forcedBase = false;
    if (diff < -0.005 && window.__esMayDiscount !== true) {
      amount = base;
      diff = 0;
      forcedBase = true;
      if (el) el.value = base.toFixed(2);
    }
    var note = document.getElementById('esAdjustText');
    if (note) {
      note.textContent = forcedBase
        ? 'الخصم متاح للمدير فقط — أُعيد المبلغ إلى المحسوب'
        : (Math.abs(diff) < 0.005
          ? 'لا يوجد تعديل — المبلغ كما حُسب'
          : (diff < 0
            ? 'خصم إضافي ' + money(-diff) + ' ج — يُسجَّل خصم تسوية (مدير فقط)'
            : 'زيادة ' + money(diff) + ' ج — تُسجَّل عائد تقسيط'));
    }
    var cash = document.getElementById('esCash');
    if (cash && Math.abs(esNum(cash.value) - esNum(window.__esLastAmount)) < 0.01) cash.value = amount.toFixed(2);
    window.__esLastAmount = amount;
  };
  window.esSyncSplit = function (which) {
    var total = esCurrentAmount();
    var cash = document.getElementById('esCash');
    var bank = document.getElementById('esBank');
    if (!cash || !bank) return;
    if (which === 'cash') bank.value = Math.max(0, es2(total - esNum(cash.value))).toFixed(2);
    else cash.value = Math.max(0, es2(total - esNum(bank.value))).toFixed(2);
  };
  window.esRefreshQuote = function () {
    var ctx = window.__esSettleCtx;
    var dateEl = document.getElementById('esDate');
    if (!ctx || !dateEl) return;
    var inst = installments.find(function (i) { return i.id == ctx.id; });
    if (!inst) return;
    var methodEl = document.getElementById('esMethod');
    var method = methodEl ? methodEl.value : 'actuarial';
    var q = esQuote(inst, dateEl.value, method);
    if ((!q || !q.ok) && method !== 'actuarial' && q && q.reason === 'method_requires_regular_schedule') {
      if (methodEl) methodEl.value = 'actuarial';
      method = 'actuarial';
      q = esQuote(inst, dateEl.value, method);
      showToast(esMethodBlockToast(inst, dateEl.value), 'error');
    }
    if (!q || !q.ok) { showToast('تعذر حساب التسوية للتاريخ المختار: ' + (q ? q.reason : 'unknown'), 'error'); return; }
    ctx.quote = q;
    ctx.method = method;
    window.__esBaseAmount = q.final;
    window.__esLastAmount = q.final;
    window.__esLargeConfirmed = false;
    var amountEl = document.getElementById('esAmount');
    if (amountEl) amountEl.value = q.final.toFixed(2);
    var quoted = document.getElementById('esQuotedVal');
    if (quoted) quoted.textContent = money(q.final) + ' ج';
    var note = document.getElementById('esMethodNote');
    if (note) note.textContent = esMethodHint(inst, dateEl.value, q.methodNote);
    var cashEl = document.getElementById('esCash');
    if (cashEl) cashEl.value = q.final.toFixed(2);
    var bankEl = document.getElementById('esBank');
    if (bankEl) bankEl.value = '0';
    esSyncAmount();
  };

  window.settleInstallmentFull = async function (id) {
    try {
      var inst = installments.find(function (i) { return i.id == id; });
      if (!inst) { showToast('العقد غير موجود', 'error'); return; }
      if (esClosed(inst)) { showToast('العقد مغلق أو مسدد بالكامل', 'error'); return; }
      var quote = esQuote(inst, esToday());
      if (!quote.ok) {
        var msg = quote.reason === 'basis_missing'
          ? 'العقد معاد جدولته دون أساس حساب محفوظ — يلزم مراجعة يدوية.'
          : quote.reason === 'quote_mismatch'
            ? ('تعذر مطابقة التسوية: المتبقي التعاقدي ' + money(quote.unpaidContract) + ' ج، المحسوب ' + money(quote.expected) + ' ج.')
            : 'تعذر حساب التسوية: ' + quote.reason;
        showToast(msg, 'error');
        return;
      }
      var mayDiscount = false;
      try { mayDiscount = !!isAdminSession(); } catch (e) { mayDiscount = false; }
      var safeCap = Math.max(500, es2(quote.final * 0.2));
      var accountsHtml = (accounts || []).filter(function (a) { return a && !a.archived; }).map(function (a) {
        return '<option value="' + a.id + '">' + esc((a.type === 'bank' ? '🏦 ' : a.type === 'vodafone' ? '📱 ' : '💵 ') + a.name) + '</option>';
      }).join('');
      var methodOptions = ES_SETTLEMENT_METHODS.map(function (m) {
        return '<option value="' + m.id + '">' + esc(m.label) + '</option>';
      }).join('');
      var card = function (label, value, cls, unit) {
        return '<div class="es-card ' + (cls || '') + '"><div class="lbl">' + label + '</div><div class="val">' + value + (unit === false ? '' : ' ج') + '</div></div>';
      };
      var inputCard = function (label, inner) {
        return '<label class="es-input-card"><span>' + label + '</span>' + inner + '</label>';
      };
      var html =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">' +
          '<h3 style="margin:0;font-size:1.05rem;">تسوية العقد</h3>' +
          '<button class="es-close-card" onclick="esCloseOverlay()">إغلاق</button>' +
        '</div>' +
        '<div style="font-size:.85rem;color:var(--text-muted,#888);margin-bottom:10px;">عقد رقم ' + esc(inst.contractNo || inst.id) + ' — ' + esc(esCustomer(inst)) + '</div>' +
        inputCard('⚙️ طريقة الحساب', '<select id="esMethod" aria-label="طريقة حساب التسوية" onchange="esRefreshQuote()">' + methodOptions + '</select>' +
          '<div class="lbl" id="esMethodNote" aria-live="polite" style="margin-top:6px;font-size:.75rem;">' + esc(esMethodHint(inst, quote.date, quote.methodNote)) + '</div>') +
        '<div class="es-card-grid">' +
          card('📅 تاريخ إنشاء العقد', esc(esKey(inst.date) || '—'), '', false) +
          card('📆 تاريخ التسوية', '<input type="date" id="esDate" value="' + quote.date + '" onchange="esRefreshQuote()">', '', false) +
          card('🧾 المتبقي قبل التسوية', money(quote.remainingInstallments)) +
          card('🔢 الأقساط المتبقية', String(quote.remainingCount), '', false) +
          card('💵 الأصل المتبقي', money(quote.principal)) +
          card('📈 الفوائد المستحقة', money(quote.accrued)) +
          card('🚫 الفوائد المشطوبة', money(quote.futureExcluded)) +
          '<div class="es-card"><div class="lbl">🧮 المبلغ المحسوب</div><div class="val" id="esQuotedVal">' + money(quote.final) + ' ج</div></div>' +
        '</div>' +
        '<div class="es-card main"><div class="lbl">✅ المبلغ المطلوب — ' + (mayDiscount ? 'قابل للتعديل' : 'تعديل الزيادة فقط') + '</div>' +
          '<input type="number" step="0.01" min="' + (mayDiscount ? '0.01' : quote.final.toFixed(2)) + '" id="esAmount" value="' + quote.final.toFixed(2) + '" oninput="esSyncAmount()">' +
          '<div class="lbl" id="esAdjustText" style="margin-top:6px;">لا يوجد تعديل</div>' +
          '<div class="lbl" style="margin-top:4px;font-size:.75rem;">الحد الآمن للتعديل: ' + money(safeCap) + ' ج — ما زاد يحتاج تأكيدًا</div>' +
        '</div>' +
        inputCard('📝 سبب التعديل (إلزامي عند تغيير المبلغ)', '<input type="text" id="esReason" maxlength="120" placeholder="مثال: خصم تفاوضي موافق عليه">') +
        inputCard('🏦 الحساب', '<select id="esAccount"><option value="">💵 الخزينة الافتراضية</option>' + accountsHtml + '</select>') +
        '<details class="es-input-card"><summary>💰💵 تقسيم كاش + بنك (اختياري)</summary>' +
          '<div class="es-card-grid" style="margin-top:8px;">' +
            inputCard('💵 كاش', '<input type="number" step="0.01" id="esCash" value="' + quote.final.toFixed(2) + '" oninput="esSyncSplit(\\'cash\\')">') +
            inputCard('🏦 بنك', '<input type="number" step="0.01" id="esBank" value="0" oninput="esSyncSplit(\\'bank\\')">') +
            inputCard('حساب كاش', '<select id="esCashAccount">' + accountsHtml + '</select>') +
            inputCard('حساب بنك', '<select id="esBankAccount">' + accountsHtml + '</select>') +
          '</div>' +
        '</details>' +
        '<div class="es-action-cards">' +
          '<button class="primary" onclick="esConfirmSettlement(' + inst.id + ')">✅ تحصيل وإغلاق العقد</button>' +
          '<button class="ghost" onclick="esCloseOverlay()">إلغاء</button>' +
        '</div>';
      window.__esSettleCtx = { id: inst.id, quote: quote, method: 'actuarial' };
      window.__esBaseAmount = quote.final;
      window.__esLastAmount = quote.final;
      window.__esMayDiscount = mayDiscount;
      window.__esLargeConfirmed = false;
      esOverlay(html);
    } catch (e) {
      showError('حدث خطأ أثناء فتح التسوية', e.message || String(e));
    }
  };

  window.esConfirmSettlement = function (id) {
    try {
      var inst = installments.find(function (i) { return i.id == id; });
      var date = document.getElementById('esDate') ? document.getElementById('esDate').value : esToday();
      var methodEl = document.getElementById('esMethod');
      var method = methodEl ? methodEl.value : 'actuarial';
      var quote = esQuote(inst, date, method);
      if ((!quote || !quote.ok) && method !== 'actuarial' && quote && quote.reason === 'method_requires_regular_schedule') {
        showToast(esMethodBlockToast(inst, date), 'error');
        var hint = document.getElementById('esMethodNote');
        if (hint) hint.textContent = esMethodHint(inst, date, esMethodNote('actuarial'));
        return;
      }
      if (!quote || !quote.ok) { showToast('تعذر إعادة حساب التسوية: ' + (quote ? quote.reason : 'unknown'), 'error'); return; }
      var amount = esCurrentAmount();
      if (!(amount > 0)) { showToast('المبلغ المطلوب يجب أن يكون أكبر من صفر', 'error'); return; }
      var diffCheck = es2(amount - quote.final);
      if (diffCheck < -0.005 && window.__esMayDiscount !== true) { showToast('الخصم متاح للمدير فقط', 'error'); return; }
      var reason = document.getElementById('esReason') ? String(document.getElementById('esReason').value || '').trim() : '';
      if (Math.abs(diffCheck) >= 0.005 && !reason) { showToast('سبب التعديل إلزامي عند تغيير المبلغ', 'error'); return; }
      var safeCap = Math.max(500, es2(quote.final * 0.2));
      if (Math.abs(diffCheck) > safeCap && window.__esLargeConfirmed !== true) {
        if (!confirm('التعديل أكبر من الحد الآمن (' + money(safeCap) + ' ج). هل تريد المتابعة؟')) return;
        window.__esLargeConfirmed = true;
      }
      var cash = document.getElementById('esCash') ? esNum(document.getElementById('esCash').value) : 0;
      var bank = document.getElementById('esBank') ? esNum(document.getElementById('esBank').value) : 0;
      var split = cash > 0 || bank > 0;
      var res = esSettle(inst, {
        date: date, amount: amount, method: method, quote: quote, reason: reason,
        confirmLarge: window.__esLargeConfirmed === true,
        accountId: document.getElementById('esAccount') ? document.getElementById('esAccount').value : null,
        cashAmount: split ? cash : 0,
        bankAmount: split ? bank : 0,
        cashAccountId: split ? document.getElementById('esCashAccount').value : null,
        bankAccountId: split ? document.getElementById('esBankAccount').value : null
      });
      if (!res.success) { showToast('فشل التسوية: ' + res.reason, 'error'); return; }
      esCloseOverlay();
      esShowReceipt(res.event);
      showToast('✅ تمت تسوية العقد (' + res.receiptNo + ')');
    } catch (e) {
      showError('حدث خطأ أثناء تأكيد التسوية', e.message || String(e));
    }
  };

  window.esShowReceipt = function (ev) {
    if (!ev) return;
    var q = ev.quote || {};
    var row = function (l, v, strong) { return '<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--border,#ddd);' + (strong ? 'font-weight:800;' : '') + '"><span>' + l + '</span><span>' + v + '</span></div>'; };
    var html =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">' +
        '<h3 style="margin:0;font-size:1.05rem;">🧾 إيصال تسوية العقد</h3>' +
        '<button class="es-close-card" onclick="esCloseOverlay()">إغلاق</button>' +
      '</div>' +
      row('رقم الإيصال', esc(ev.receiptNo || ev.opId)) +
      row('رقم العقد', esc(ev.contractNo || ev.contractId)) +
      row('العميل', esc(ev.customer || 'عميل')) +
      row('التاريخ', esc(String(ev.date || '').slice(0, 10))) +
      row('طريقة الحساب', esc(ev.methodLabel || q.methodLabel || esMethodLabel(ev.method || q.method || 'actuarial'))) +
      row('المتبقي قبل التسوية', money(q.remainingInstallments) + ' ج') +
      row('أصل المديونية', money(q.principal) + ' ج') +
      row('العائد المستحق', money(q.accrued) + ' ج') +
      row('العائد المستبعد', money(q.futureExcluded) + ' ج') +
      (Math.abs(esNum(ev.adjustment)) >= 0.005
        ? row('تعديل المبلغ', (esNum(ev.adjustment) < 0 ? 'خصم ' : 'زيادة ') + money(Math.abs(esNum(ev.adjustment))) + ' ج')
        : '') +
      (ev.reason ? row('سبب التعديل', esc(ev.reason)) : '') +
      row('المبلغ المحصل', money(esNum(ev.amount) || q.final) + ' ج', true) +
      row('حالة العقد', '🏁 CLOSED_EARLY') +
      row('المستخدم', esc(ev.actor || 'مشاهد')) +
      '<div class="es-action-cards">' +
        '<button class="primary" data-op="' + ev.opId + '" onclick="esPrintReceipt(this.dataset.op)">🖨️ طباعة</button>' +
        '<button class="ghost" data-op="' + ev.opId + '" onclick="esAskReverse(this.dataset.op)">↩️ عكس تسوية العقد</button>' +
      '</div>';
    esOverlay(html);
  };

  window.esPrintReceipt = function (opId) {
    var ev = settlementEvents.find(function (e) { return e && e.opId === opId; });
    if (!ev) return;
    var q = ev.quote || {};
    var w = window.open('', '', 'width=380,height=620');
    if (!w) { showToast('السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
    w.document.write('<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>إيصال تسوية</title><style>body{font-family:sans-serif;padding:20px;}h2{text-align:center;} .r{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed #bbb;} .t{font-weight:bold;border-top:2px solid #333;margin-top:8px;padding-top:8px;}</style></head><body>' +
      '<h2>إيصال تسوية العقد</h2>' +
      '<div class="r"><span>الإيصال</span><span>' + esc(ev.receiptNo || ev.opId) + '</span></div>' +
      '<div class="r"><span>العقد</span><span>' + esc(ev.contractNo || ev.contractId) + '</span></div>' +
      '<div class="r"><span>العميل</span><span>' + esc(ev.customer || 'عميل') + '</span></div>' +
      '<div class="r"><span>التاريخ</span><span>' + esc(String(ev.date || '').slice(0, 10)) + '</span></div>' +
      '<div class="r"><span>الأصل</span><span>' + money(q.principal) + ' ج</span></div>' +
      '<div class="r"><span>العائد المستحق</span><span>' + money(q.accrued) + ' ج</span></div>' +
      '<div class="r"><span>العائد المستبعد</span><span>' + money(q.futureExcluded) + ' ج</span></div>' +
      (Math.abs(esNum(ev.adjustment)) >= 0.005 ? '<div class="r"><span>تعديل المبلغ</span><span>' + money(esNum(ev.adjustment)) + ' ج</span></div>' : '') +
      (ev.reason ? '<div class="r"><span>سبب التعديل</span><span>' + esc(ev.reason) + '</span></div>' : '') +
      '<div class="r t"><span>المحصل</span><span>' + money(esNum(ev.amount) || q.final) + ' ج</span></div>' +
      '<p style="text-align:center;margin-top:20px;color:#666;">مخالصة نهائية — لا أقساط متبقية على العقد</p>' +
      '<script>window.onafterprint=function(){window.close();};<' + '/script></body></html>');
    w.document.close();
    setTimeout(function () { w.print(); }, 300);
  };

  window.esAskReverse = async function (opId) {
    if (!confirm('عكس تسوية العقد ' + opId + '؟ سيتم إنشاء قيود عكسية دون حذف الأصل.')) return;
    var reason = prompt('سبب العكس (إلزامي):', '');
    if (!reason || !String(reason).trim()) { showToast('سبب العكس إلزامي', 'error'); return; }
    var res = esReverseSettlement(opId, String(reason).trim());
    if (!res.success) { showToast('فشل العكس: ' + res.reason, 'error'); return; }
    esCloseOverlay();
    showToast('↩️ تم عكس تسوية العقد بقيود عكسية');
  };

  // عرض أكواد الحسابات في التقارير فقط: أكواد ACC-<timestamp> تُعرض بأكواد
  // دليل حسابات مرتبة (111 نقدية، 112 بنوك، 113 محافظ) دون تعديل أي قيمة مخزّنة.
  function reportAccountCode(l) {
    var raw = String((l && l.code) || '');
    if (!/^ACC-/.test(raw)) return raw;
    var id = raw.slice(4);
    var accs = (typeof accounts !== 'undefined' && Array.isArray(accounts))
      ? accounts.slice().sort(function (a, b) { return String(a && a.id).localeCompare(String(b && b.id)); }) : [];
    var match = null;
    accs.forEach(function (a) { if (a && String(a.id) === id) match = a; });
    var type = match ? String(match.type || '') : '';
    var prefix = '119-OTHER';
    if (type === 'cash') prefix = '111-CASH';
    else if (type === 'bank') prefix = '112-BANK';
    else if (type === 'vodafone') prefix = '113-VODAFONE';
    var count = 0, index = 0;
    accs.forEach(function (a) {
      if (!a || String(a.type || '') !== type) return;
      count += 1;
      if (String(a.id) === id) index = count;
    });
    return count > 1 ? prefix + '-' + ('0' + index).slice(-2) : prefix;
  }
  function reportAccountSort(l) {
    var code = reportAccountCode(l);
    var m = String(code).match(/^(\d{3})/);
    return (m ? Number(m[1]) : 999) + '|' + code;
  }
  window.__esReportAccountCode = reportAccountCode;

  window.showSettlementReport = function (kind) {
    var rows = [], headers = [];
    var evs = settlementEvents || [];
    if (kind === 'trialbalance') {
      headers = ['الكود', 'الحساب', 'مدين', 'دائن'];
      var tb;
      try { tb = BusinessLogic.buildTrialBalance(); } catch (e) { tb = null; }
      var leaves = (tb && tb.leaves ? tb.leaves : []).filter(Boolean).slice();
      leaves.sort(function (a, b) { return reportAccountSort(a).localeCompare(reportAccountSort(b)); });
      leaves.forEach(function (l) {
        rows.push([reportAccountCode(l), l.name || '', money(l.debit || 0), money(l.credit || 0)]);
      });
      var tt = (tb && tb.totals) || {};
      rows.push(['الإجمالي', '', money(tt.debit || 0), money(tt.credit || 0)]);
      rows.push(['الفرق', tt.balanced ? 'متوازن' : 'غير متوازن', money(tt.difference || 0), '—']);
    } else if (kind === 'settlements') {
      headers = ['الإيصال', 'العقد', 'العميل', 'التاريخ', 'الأصل', 'العائد', 'المستبعد', 'المحصل', 'التعديل', 'السبب', 'الحالة'];
      evs.filter(function (e) { return e && e.kind === 'settlement' && !e.reversalOf; }).forEach(function (e) {
        var q = e.quote || {};
        rows.push([e.receiptNo || e.opId, e.contractNo || e.contractId, e.customer || '—', String(e.date || '').slice(0, 10), money(q.principal), money(q.accrued), money(q.futureExcluded), money(esNum(e.amount) || q.final), Math.abs(esNum(e.adjustment)) >= 0.005 ? money(esNum(e.adjustment)) : '—', e.reason || '—', e.reversed ? 'معكوسة' : 'نشطة']);
      });
    } else if (kind === 'excluded') {
      headers = ['الإيصال', 'العقد', 'العائد المستبعد'];
      evs.filter(function (e) { return e && e.kind === 'settlement' && !e.reversalOf; }).forEach(function (e) { rows.push([e.receiptNo || e.opId, e.contractNo || e.contractId, money((e.quote || {}).futureExcluded)]); });
    } else if (kind === 'reconciliation') {
      headers = ['الفحص', 'مدين', 'دائن', 'الفرق', 'النتيجة'];
      var d = 0, c = 0, bad = 0;
      var groups = {};
      (settlementLedger || []).forEach(function (l) {
        if (!l) return;
        d = es2(d + esNum(l.debit)); c = es2(c + esNum(l.credit));
        groups[l.journalId] = groups[l.journalId] || { d: 0, c: 0 };
        groups[l.journalId].d = es2(groups[l.journalId].d + esNum(l.debit));
        groups[l.journalId].c = es2(groups[l.journalId].c + esNum(l.credit));
      });
      Object.keys(groups).forEach(function (k) { if (Math.abs(groups[k].d - groups[k].c) > 0.01) bad++; });
      rows.push(['إجمالي القيود', money(d), money(c), money(d - c), Math.abs(d - c) <= 0.01 ? 'متوازن' : 'غير متوازن']);
      rows.push(['مجموعات غير متوازنة', String(bad), '0', String(bad), bad === 0 ? 'سليم' : 'يحتاج مراجعة']);
      var openClosed = installments.filter(function (i) { return i && i.contractStatus === 'CLOSED_EARLY' && esNum(i.remainingBalance) > 0.01; }).length;
      rows.push(['عقود مغلقة برصيد متبقٍ', String(openClosed), '0', String(openClosed), openClosed === 0 ? 'سليم' : 'يحتاج مراجعة']);
      var disc = 0, extra = 0;
      (settlementLedger || []).forEach(function (l) {
        if (!l || l.reversalOf) return;
        if (String(l.account).indexOf('5200') !== -1) disc = es2(disc + esNum(l.debit));
        if (String(l.account).indexOf('زيادة تسوية') !== -1) extra = es2(extra + esNum(l.credit));
      });
      rows.push(['خصم تسوية مُقيَّد', money(disc), '—', '—', 'ظاهر في الإيراد']);
      rows.push(['زيادة عائد تسوية مُقيَّدة', '—', money(extra), '—', 'ظاهرة في الإيراد']);
    }
    var title = kind === 'trialbalance' ? 'ميزان المراجعة' : kind === 'settlements' ? 'تقرير تسوية العقود' : kind === 'excluded' ? 'تقرير الفوائد المشطوبة' : 'مطابقة التسويات';
    window.__esLastReport = { title: title, headers: headers, rows: rows, kind: kind };
    esOverlay('<div style="display:flex;justify-content:space-between;gap:10px;margin-bottom:10px;"><h3 style="margin:0;font-size:1.05rem;">' + title + '</h3><button class="es-close-card" onclick="esCloseOverlay()">إغلاق</button></div>' +
      '<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:.82rem;"><thead><tr>' + headers.map(function (h, i) {
        var num = kind === 'trialbalance' && (i === 0 || i >= 2);
        var st = (num ? 'direction:ltr;unicode-bidi:isolate;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;' : 'text-align:right;') + 'padding:6px;border-bottom:1px solid var(--border,#ddd);';
        return '<th style="' + st + '">' + esc(h) + '</th>';
      }).join('') + '</tr></thead><tbody>' +
      (rows.length ? rows.map(function (r) { return '<tr>' + r.map(function (x, i) {
        var num = kind === 'trialbalance' && (i === 0 || i >= 2);
        var st = 'padding:6px;border-bottom:1px solid var(--border,#ddd);' + (num ? 'direction:ltr;unicode-bidi:isolate;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;' : '');
        return '<td style="' + st + '">' + esc(x) + '</td>';
      }).join('') + '</tr>'; }).join('') : '<tr><td colspan="' + headers.length + '" style="padding:14px;text-align:center;">لا توجد بيانات</td></tr>') +
      '</tbody></table></div>' +
      '<div class="es-action-cards">' +
        '<button class="primary" onclick="esPrintReport()">🖨️ طباعة</button>' +
        '<button class="ghost" onclick="esExportReportCsv()">📊 Excel CSV</button>' +
        '<button class="ghost" onclick="esCreateBackupNow()">💾 نسخة احتياطية</button>' +
        '<button class="ghost" onclick="esRestoreLatestBackupUI()">♻️ استعادة آخر نسخة</button>' +
        '<button class="ghost" onclick="esSetCompanyName()">🏢 ترويسة الشركة</button>' +
      '</div>');
  };

  window.esSetCompanyName = function () {
    var v = prompt('اسم الشركة الذي يظهر في ترويسة التقارير', esCompany());
    if (v == null) return;
    v = String(v).trim() || 'إدارة المشروع';
    try { localStorage.setItem('esCompanyName', v); } catch (e) {}
    showToast('✅ تم حفظ ترويسة الشركة');
    return v;
  };
  window.esPrintReport = function () {
    var rep = window.__esLastReport;
    if (!rep) return;
    if (!esCan('export')) { showToast('التصدير والطباعة غير مسموحين لهذا المستخدم', 'error'); return; }
    var w = window.open('', '', 'width=900,height=650');
    if (!w) { showToast('السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
    var table = '<table dir="rtl" style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr>' +
      rep.headers.map(function (h, i) {
        var num = rep.kind === 'trialbalance' && (i === 0 || i >= 2);
        return '<th style="border:1px solid #999;padding:6px;background:#eee;' + (num ? 'direction:ltr;unicode-bidi:isolate;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;' : '') + '">' + esc(h) + '</th>';
      }).join('') +
      '</tr></thead><tbody>' + rep.rows.map(function (r) {
        return '<tr>' + r.map(function (x, i) {
          var num = rep.kind === 'trialbalance' && (i === 0 || i >= 2);
          return '<td style="border:1px solid #999;padding:6px;' + (num ? 'direction:ltr;unicode-bidi:isolate;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;' : '') + '">' + esc(x) + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
    w.document.write('<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>' + esc(rep.title) + '</title><style>body{font-family:sans-serif;padding:18px;}.head{text-align:center;border-bottom:2px solid #222;padding-bottom:8px;margin-bottom:12px;}h2{margin:4px 0;font-size:18px;}.meta{font-size:11px;color:#555;}</style></head><body>' +
      '<div class="head"><h2>' + esc(esCompany()) + '</h2><h3>' + esc(rep.title) + '</h3><div class="meta">' + esc(new Date().toLocaleString('ar-EG-u-nu-latn')) + '</div></div>' + table +
      '<' + 'script>window.onafterprint=function(){window.close();};<' + '/script></body></html>');
    w.document.close();
    setTimeout(function () { w.print(); }, 300);
  };
  window.esExportReportCsv = function () {
    var rep = window.__esLastReport;
    if (!rep) return;
    if (!esCan('export')) { showToast('التصدير والطباعة غير مسموحين لهذا المستخدم', 'error'); return; }
    var cell = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var lines = [rep.headers.map(cell).join(',')].concat(rep.rows.map(function (r) { return r.map(cell).join(','); }));
    var blob = new Blob(['\\uFEFF' + lines.join('\\r\\n')], { type: 'text/csv;charset=utf-8' });
    if (!window.URL || !window.URL.createObjectURL) { showToast('متصفح غير يدعم تنزيل CSV', 'error'); return; }
    var a = document.createElement('a');
    a.href = window.URL.createObjectURL(blob);
    a.download = 'es-report-' + String(rep.kind || 'report') + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    showToast('✅ تم تنزيل التقرير بصيغة Excel CSV');
  };
  window.esCreateBackupNow = function () {
    var key = esTakeBackup('manual');
    showToast('💾 تم إنشاء نسخة احتياطية');
    return key;
  };
  window.esRestoreLatestBackupUI = function () {
    if (!confirm('استعادة آخر نسخة احتياطية؟ سيتم استبدال البيانات الحالية.')) return;
    var r = esRestoreLatestBackup();
    if (!r.success) { showToast('فشل الاستعادة: ' + r.reason, 'error'); return; }
    esCloseOverlay();
    showToast('♻️ تمت الاستعادة');
  };
  window.esShowTrialBalanceReport = function () {
    if (!esCan('view')) { showToast('العرض غير مسموح لهذا المستخدم', 'error'); return; }
    window.showSettlementReport('trialbalance');
  };

  // مطابقة بنكية محلية: لصق CSV (التاريخ، الوصف، المبلغ) ومقارنته بحركات الحساب.
  function esParseCsvLine(line) {
    var out = [], cur = '', quoted = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') {
        if (quoted && line.charAt(i + 1) === '"') { cur += '"'; i++; }
        else quoted = !quoted;
      } else if ((ch === ',' || ch === ';') && !quoted) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }
  function esCsvNum(v) {
    var s = String(v == null ? '' : v).replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); })
      .replace(/[٫,]/g, '').replace(/[^\\d.\\-]/g, '');
    return esNum(s);
  }
  window.__esBankRows = [];
  window.esReadBankFile = function () {
    var f = document.getElementById('esBankFile');
    if (!f || !f.files || !f.files[0]) return;
    var reader = new FileReader();
    reader.onload = function () {
      var ta = document.getElementById('esBankCsv');
      if (ta) ta.value = String(reader.result || '');
      try { window.__esBankRun(); } catch (e) {}
    };
    reader.readAsText(f.files[0], 'UTF-8');
  };
  window.__esBankRun = function () {
    var ta = document.getElementById('esBankCsv');
    var sel = document.getElementById('esBankAccountPick');
    if (!ta || !sel) return;
    var accId = parseInt(sel.value, 10);
    var lines = String(ta.value || '').split(/\\r?\\n/).filter(function (l) { return l.trim(); });
    var start = 0;
    if (lines.length && /date|تاريخ|amount|مبلغ|desc|وصف/i.test(lines[0])) start = 1;
    var parsed = [];
    lines.slice(start).forEach(function (line) {
      var c = esParseCsvLine(line);
      if (c.length < 2) return;
      var amountIndex = c.length >= 3 ? 2 : 1;
      var descIndex = c.length >= 3 ? 1 : 0;
      var date = esKey(c[0]) || String(c[0] || '').slice(0, 10);
      parsed.push({ date: date, desc: String(c[descIndex] || ''), amount: esCsvNum(c[amountIndex]) });
    });
    var txns = (transactions || []).filter(function (t) { return t && parseInt(t.accountId, 10) === accId; });
    var used = {};
    var rows = parsed.map(function (p) {
      var best = null;
      txns.forEach(function (t) {
        if (used[t.id]) return;
        if (Math.abs(Math.abs(esNum(t.amount)) - Math.abs(p.amount)) > 0.01) return;
        var td = esKey(t.date);
        var gap = Math.abs(new Date(td).getTime() - new Date(p.date).getTime()) / 86400000;
        if (!isFinite(gap) || gap > 5) return;
        if (!best || gap < best.gap) best = { t: t, gap: gap };
      });
      if (best) used[best.t.id] = true;
      return [p.date, p.desc, money(p.amount), best ? 'مطابق ✓' : 'غير مطابق', best ? String(best.t.receiptNo || best.t.id) : '—'];
    });
    window.__esBankRows = rows;
    var matched = rows.filter(function (r) { return r[3] === 'مطابق ✓'; }).length;
    var out = document.getElementById('esBankResult');
    if (out) {
      out.innerHTML = '<div class="lbl" style="margin:8px 0;">المطابق ' + matched + ' من ' + rows.length + '</div>' +
        '<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:.8rem;"><thead><tr>' +
        ['التاريخ', 'الوصف', 'المبلغ', 'الحالة', 'المرجع'].map(function (h) { return '<th style="text-align:right;padding:5px;border-bottom:1px solid var(--border,#ddd);">' + h + '</th>'; }).join('') +
        '</tr></thead><tbody>' + (rows.length ? rows.map(function (r) {
          return '<tr>' + r.map(function (x) { return '<td style="padding:5px;border-bottom:1px solid var(--border,#ddd);">' + esc(x) + '</td>'; }).join('') + '</tr>';
        }).join('') : '<tr><td colspan="5" style="padding:10px;text-align:center;">لا توجد صفوف</td></tr>') + '</tbody></table></div>' +
        '<div class="es-action-cards"><button class="ghost" onclick="esExportBankCsv()">📊 تصدير غير المطابق</button></div>';
    }
  };
  window.esExportBankCsv = function () {
    if (!esCan('export')) { showToast('التصدير غير مسموح لهذا المستخدم', 'error'); return; }
    var rows = (window.__esBankRows || []).filter(function (r) { return r[3] !== 'مطابق ✓'; });
    var cell = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var lines = [['التاريخ', 'الوصف', 'المبلغ', 'الحالة', 'المرجع'].map(cell).join(',')]
      .concat(rows.map(function (r) { return r.map(cell).join(','); }));
    var blob = new Blob(['\\uFEFF' + lines.join('\\r\\n')], { type: 'text/csv;charset=utf-8' });
    if (!window.URL || !window.URL.createObjectURL) { showToast('متصفح غير يدعم تنزيل CSV', 'error'); return; }
    var a = document.createElement('a');
    a.href = window.URL.createObjectURL(blob);
    a.download = 'bank-unmatched.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  };
  window.__openBankReconciliation = function () {
    if (!esCan('view')) { showToast('العرض غير مسموح لهذا المستخدم', 'error'); return; }
    var opts = (accounts || []).filter(function (a) { return a && !a.archived; }).map(function (a) {
      return '<option value="' + a.id + '">' + esc(a.name) + '</option>';
    }).join('');
    esOverlay('<div style="display:flex;justify-content:space-between;gap:10px;margin-bottom:10px;"><h3 style="margin:0;font-size:1.05rem;">🏦 مطابقة بنكية</h3><button class="es-close-card" onclick="esCloseOverlay()">إغلاق</button></div>' +
      '<div style="font-size:.8rem;color:var(--text-muted,#888);margin-bottom:8px;">الصق صفوف CSV بالترتيب: التاريخ، الوصف، المبلغ. تتم المطابقة بالمبلغ والتاريخ (±5 أيام) دون تعديل أي بيانات.</div>' +
      '<label class="es-input-card"><span>الحساب</span><select id="esBankAccountPick">' + opts + '</select></label>' +
      '<label class="es-input-card"><span>ملف الكشف (اختياري)</span><input type="file" id="esBankFile" accept=".csv,text/csv" onchange="esReadBankFile()" style="font-size:.8rem;"></label>' +
      '<label class="es-input-card"><span>بيانات الكشف</span><textarea id="esBankCsv" rows="5" style="width:100%;box-sizing:border-box;font-family:monospace;font-size:.8rem;" placeholder="2026-06-15,تحويل عميل,1200.00"></textarea></label>' +
      '<div class="es-action-cards"><button class="primary" onclick="__esBankRun()">🔍 تحليل</button><button class="ghost" onclick="window.showSettlementReport(\\'trialbalance\\')">📒 ميزان المراجعة</button></div>' +
      '<div id="esBankResult"></div>');
  };

  // Preserve settlement basis for newly created contracts without changing their calculation.
  var esOldCreate = BusinessLogic.createInstallment;
  BusinessLogic.createInstallment = function (opts) {
    var made = esOldCreate.apply(this, arguments);
    try {
      if (made && made.success) {
        var inst = installments.find(function (i) { return i.id == made.installmentId; });
        if (inst && !inst.settlementBasis) {
          var principal = es2(esNum(inst.purchasePrice) - esNum(inst.paidUpfront));
          var totalInterest = es2(esNum(inst.totalAfterInterest) - principal);
          var monthly = es2(inst.monthlyAmount);
          var months = Math.floor(esNum(inst.numInstallments));
          inst.settlementBasis = {
            principal: principal, totalInterest: Math.max(0, totalInterest),
            monthlyAmount: monthly, numInstallments: months,
            startDate: esAddMonths(inst.firstDueDate || esToday(), -1),
            rate: esRate(principal, monthly, months),
            createdAt: new Date().toISOString(), actor: esActor()
          };
        }
      }
    } catch (e) {}
    return made;
  };

  // Block any further collection/edit on a settled contract.
  function esGuard(name) {
    var old = BusinessLogic[name];
    if (typeof old !== 'function') return;
    BusinessLogic[name] = function () {
      var a = arguments[0];
      var id = a && typeof a === 'object' ? (a.installmentId != null ? a.installmentId : a.instId) : a;
      var inst = installments.find(function (i) { return i.id == id; });
      if (inst && esClosed(inst)) return { success: false, reason: 'contract_closed' };
      return old.apply(this, arguments);
    };
  }
  ['recordInstallmentPayment', 'recordSlotPayment', 'deleteInstallmentPayment', 'editInstallment', 'deleteInstallment'].forEach(esGuard);

  var esOldUndo = window.undoLastInstPayment;
  window.undoLastInstPayment = async function (id) {
    var inst = installments.find(function (i) { return i.id == id; });
    if (inst && esClosed(inst)) { showToast('لا يمكن عكس دفعة على عقد مغلق', 'error'); return; }
    return esOldUndo ? await esOldUndo.apply(this, arguments) : undefined;
  };

  var esOldReschedule = window.rescheduleInstallment;
  window.rescheduleInstallment = async function (instId) {
    var inst = installments.find(function (i) { return i.id == instId; });
    if (!inst || esClosed(inst)) { showToast('لا يمكن إعادة جدولة عقد مغلق', 'error'); return; }
    var oldQuote = esQuote(inst, esToday());
    var result = await esOldReschedule.apply(this, arguments);
    try {
      inst = installments.find(function (i) { return i.id == instId; });
      if (inst && oldQuote && oldQuote.ok) {
        var totalNew = es2(unpaidSlotsTotal(inst));
        var principal = es2(oldQuote.principal);
        inst.settlementBasis = {
          principal: principal,
          totalInterest: Math.max(0, es2(totalNew - principal)),
          monthlyAmount: es2(inst.monthlyAmount),
          numInstallments: Math.floor(esNum(inst.numInstallments)),
          startDate: esKey(inst.firstDueDate) || esToday(),
          rate: esRate(principal, inst.monthlyAmount, inst.numInstallments),
          createdAt: new Date().toISOString(), actor: esActor(),
          rescheduled: true
        };
        inst.scheduleVersion = esNum(inst.scheduleVersion) + 1;
      }
    } catch (e) {}
    return result;
  };
  function unpaidSlotsTotal(inst) {
    return esUnpaid(inst).reduce(function (a, sl) { return a + esSlotAmount(inst, sl); }, 0);
  }

  // قسم التسوية يظهر كبند مثل باقي التقارير، وبداخله الثلاثة أزرار
  function esInitReports() {
    var page = document.getElementById('reports');
    if (!page || document.getElementById('tabEarlySettle')) return;

    var list = page.querySelector('.report-list');
    var tile = document.createElement('div');
    tile.className = 'rs-item';
    tile.setAttribute('data-tab', 'tabEarlySettle');
    tile.innerHTML = '<span>📑</span> تقارير التسوية المبكرة';
    tile.addEventListener('click', function () {
      try { openReportDetail('tabEarlySettle'); } catch (e) { }
      var t = document.getElementById('reportDetailTitle');
      if (t) t.textContent = '📑 تقارير التسوية المبكرة';
      document.querySelectorAll('#reports .rs-item').forEach(function (el) {
        el.classList.toggle('active', el.getAttribute('data-tab') === 'tabEarlySettle');
      });
    });
    if (list) list.appendChild(tile); else page.appendChild(tile);

    var tab = document.createElement('div');
    tab.id = 'tabEarlySettle';
    tab.className = 'report-tab';
    tab.style.display = 'none';
    tab.innerHTML = '<h3 style="font-size:1rem;margin-bottom:12px;">📑 تقارير التسوية المبكرة</h3>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '<button class="btn-outline" style="flex:1;min-width:140px;padding:10px 12px;" data-report="settlements" onclick="showSettlementReport(this.dataset.report)">🏁 التسويات</button>' +
      '<button class="btn-outline" style="flex:1;min-width:140px;padding:10px 12px;" data-report="excluded" onclick="showSettlementReport(this.dataset.report)">🚫 العائد المستبعد</button>' +
      '<button class="btn-outline" style="flex:1;min-width:140px;padding:10px 12px;" data-report="reconciliation" onclick="showSettlementReport(this.dataset.report)">⚖️ المطابقة</button>' +
      '</div>';
    page.appendChild(tab);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', esInitReports);
  else setTimeout(esInitReports, 0);

  window.__esReady = true;
  window.__esStores = function () { return { events: settlementEvents, ledger: settlementLedger }; };
})();
</script>`;

  s = s.slice(0, bodyIdx) + module + '\n' + s.slice(bodyIdx);

  // واجهة تسوية العقد: بطاقات كبيرة بدل الأزرار الصغيرة والمفاتيح
  s = repOnce(s, '</head>',
    [
      '<style id="esCardsCss">',
      '.es-settle-card{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;box-sizing:border-box;min-height:44px;margin:4px 0;padding:7px 10px;border:none;border-radius:11px;font-size:.92rem;font-weight:800;color:#fff;background:linear-gradient(135deg,#16a34a,#0ea5e9);box-shadow:0 3px 10px rgba(0,0,0,.14);}',
      '.es-settle-card small{display:block;font-size:.68rem;font-weight:500;line-height:1.2;opacity:.85;}',
      '.es-mini-card{display:inline-flex;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;min-height:44px;padding:5px 8px;border:1px solid var(--border,#334155);border-radius:9px;background:rgba(14,165,233,.14);color:var(--text-main,#f8fafc);font-size:.78rem;font-weight:700;white-space:nowrap;}',
      '.es-mini-card.primary{border-color:transparent;color:#fff;background:linear-gradient(135deg,#16a34a,#0ea5e9);}',
      '.es-mini-card.ghost{background:rgba(127,127,127,.1);}',
      '.btn-sm{box-sizing:border-box;min-height:44px;padding:5px 9px;border-radius:9px;font-size:.78rem;font-weight:700;}',
      '.btn-collect{box-sizing:border-box;min-height:44px;padding:6px 10px;border-radius:10px;font-size:.8rem;font-weight:800;}',
      '.es-card-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;}',
      '.es-card{border:1px solid var(--border,#334155);border-radius:11px;padding:8px 9px;background:rgba(127,127,127,.08);min-width:0;box-sizing:border-box;}',
      '.es-card .lbl{font-size:.72rem;color:var(--text-muted,#94a3b8);margin-bottom:4px;}',
      '.es-card .val{font-size:clamp(1.05rem,4.4vw,1.25rem);font-weight:800;direction:ltr;text-align:right;line-height:1.2;}',
      '.es-card.main{grid-column:1/-1;background:linear-gradient(135deg,#0ea5e9,#2563eb);color:#fff;border-color:transparent;}',
      '.es-card.main .lbl{color:rgba(255,255,255,.9);}',
      '.es-card.main .val{font-size:clamp(1.35rem,6vw,1.6rem);}',
      '.es-card.discount{border-color:#f59e0b;}',
      '.es-card.discount .val{color:#f59e0b;}',
      '.es-input-card{display:flex;flex-direction:column;gap:4px;padding:8px 10px;margin-top:8px;border:1px solid var(--border,#334155);border-radius:11px;background:rgba(127,127,127,.08);box-sizing:border-box;}',
      '.es-input-card>span,.es-input-card>summary{font-size:.75rem;color:var(--text-muted,#94a3b8);cursor:pointer;}',
      '.es-input-card input,.es-input-card select{width:100%;box-sizing:border-box;padding:8px;border-radius:9px;border:1px solid var(--border-strong,#64748b);background:var(--card-bg,#111827);color:var(--text-main,#f8fafc);font-size:1rem;}',
      '.es-card.main input{font-size:clamp(1.3rem,6vw,1.6rem);font-weight:800;text-align:center;}',
      '.es-action-cards{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;}',
      '.es-action-cards button{box-sizing:border-box;min-height:44px;padding:6px 8px;border:none;border-radius:12px;font-size:.85rem;font-weight:800;}',
      '.es-action-cards .primary{color:#fff;background:linear-gradient(135deg,#16a34a,#0ea5e9);}',
      '.es-action-cards .ghost{color:var(--text-main,#f8fafc);border:1px solid var(--border,#334155);background:rgba(127,127,127,.12);}',
      '.es-close-card{box-sizing:border-box;min-height:44px;padding:5px 10px;border:1px solid var(--border,#334155);border-radius:9px;background:rgba(127,127,127,.12);color:var(--text-main,#f8fafc);font-size:.85rem;font-weight:700;}',
      '@media(max-width:420px){.es-card-grid,.es-action-cards{grid-template-columns:1fr;}.es-card,.es-input-card{padding:7px 8px;}}',
      '@media(max-width:340px){.es-action-cards{grid-template-columns:1fr;}.es-settle-card{font-size:.85rem;}}',
      '</style>',
      '</head>'
    ].join('\n'),
    'es cards css');
  return s;
}


function patchArabonArchive(input) {
  let s = input;

  // Same script scope as BusinessLogic, so all payment paths can call it.
  s = repOnce(s,
    '    function repairAccountOpeningBalances() {',
    [
      '    function syncArabonArchive(a) {',
      '        if (!a) return false;',
      '        if (a.isPaid && !a.archived) {',
      '            a.archived = true;',
      '            a.archivedAt = new Date().toISOString();',
      '            return true;',
      '        }',
      '        if (!a.isPaid && a.archived) {',
      '            a.archived = false;',
      '            a.archivedAt = null;',
      '            return true;',
      '        }',
      '        return false;',
      '    }',
      '    function repairArabonArchives() {',
      "        var KEY = '__arabon_archive_v1__';",
      '        try { if (localStorage.getItem(KEY)) return 0; } catch (e) { }',
      '        var changed = 0;',
      '        try {',
      '            arabonSales.forEach(function (a) { if (syncArabonArchive(a)) changed += 1; });',
      '            if (changed) saveData();',
      "        } catch (e) { console.warn('arabon archive repair failed', e); }",
      "        try { localStorage.setItem(KEY, '1'); } catch (e) { }",
      '        window.__arabonArchiveRepairCount = changed;',
      '        return changed;',
      '    }',
      '',
      '    function repairAccountOpeningBalances() {'
    ].join('\n'),
    'arabon archive helpers');

  s = repOnce(s,
    "        try { repairAccountOpeningBalances(); } catch (e) { console.warn('account opening repair failed', e); }",
    [
      "        try { repairAccountOpeningBalances(); } catch (e) { console.warn('account opening repair failed', e); }",
      "        try { repairArabonArchives(); } catch (e) { console.warn('arabon archive repair failed', e); }"
    ].join('\n'),
    'arabon archive startup repair');

  // All places that mark an arabon contract paid.
  s = repOnce(s,
    [
      '            if (a.remainingAmount <= 0.01) { a.isPaid = true; a.remainingAmount = 0; a.remainingBalance = 0; }',
      '            else { a.isPaid = false; }'
    ].join('\n'),
    [
      '            if (a.remainingAmount <= 0.01) { a.isPaid = true; a.remainingAmount = 0; a.remainingBalance = 0; }',
      '            else { a.isPaid = false; }',
      '            syncArabonArchive(a);'
    ].join('\n'),
    'arabon archive on direct payment');

  s = repOnce(s,
    "            logAudit('create', 'عربون', arabonId + ' | ' + (deviceName || p.name),",
    "            syncArabonArchive(newArabon);\n            logAudit('create', 'عربون', arabonId + ' | ' + (deviceName || p.name),",
    'arabon archive on create');

  s = repOnce(s,
    "                logAudit('update', 'عربون', arabonId,\n                    'تعديل عقد عربون",
    "                syncArabonArchive(a);\n                logAudit('update', 'عربون', arabonId,\n                    'تعديل عقد عربون",
    'arabon archive on edit');

  s = repOnce(s,
    "            a.isPaid = totalFinanced <= 0;\n\n            logAudit('update', 'تحويل عربون', arabonId,",
    "            a.isPaid = totalFinanced <= 0;\n            syncArabonArchive(a);\n\n            logAudit('update', 'تحويل عربون', arabonId,",
    'arabon archive on conversion');

  s = repCount(s,
    'if (inst.isPaid) linkedArabon.remainingAmount = 0;',
    'if (inst.isPaid) linkedArabon.remainingAmount = 0;\n                syncArabonArchive(linkedArabon);',
    4,
    'arabon archive on installment payment');

  // Archive filter + stats + badges + restore control.
  s = repOnce(s,
    [
      '                    <option value="paid">✅ مسدّد</option>',
      '                </select>'
    ].join('\n'),
    [
      '                    <option value="paid">✅ مسدّد</option>',
      '                    <option value="archived">📦 الأرشيف</option>',
      '                </select>'
    ].join('\n'),
    'arabon archive filter option');

  s = repOnce(s,
    [
      '        let filtered = [...arabonSales];',
      '',
      "        if (filterVal === 'paid') filtered = filtered.filter(a => a.isPaid);",
      "        else if (filterVal === 'unpaid') filtered = filtered.filter(a => !a.isPaid && a.remainingPaymentMethod !== 'installments');",
      "        else if (filterVal === 'installments') filtered = filtered.filter(a => a.remainingPaymentMethod === 'installments' && !a.isPaid);"
    ].join('\n'),
    [
      "        let filtered = filterVal === 'archived' ? arabonSales.filter(a => a.archived)",
      "            : filterVal === 'paid' ? arabonSales.filter(a => a.isPaid)",
      '            : arabonSales.filter(a => !a.archived);',
      '',
      "        if (filterVal === 'unpaid') filtered = filtered.filter(a => !a.isPaid && a.remainingPaymentMethod !== 'installments');",
      "        else if (filterVal === 'installments') filtered = filtered.filter(a => a.remainingPaymentMethod === 'installments' && !a.isPaid);"
    ].join('\n'),
    'arabon archive filtering');

  s = repOnce(s,
    '            \'<div class="stat-card-modern" style="flex:1;"><div class="stat-label">🤝 العقود</div><div class="stat-value text-primary">\' + arabonSales.length + \'</div></div>\' +',
    [
      '            \'<div class="stat-card-modern" style="flex:1;"><div class="stat-label">🤝 العقود النشطة</div><div class="stat-value text-primary">\' + arabonSales.filter(a => !a.archived).length + \'</div></div>\' +',
      '            \'<div class="stat-card-modern" style="flex:1;"><div class="stat-label">📦 الأرشيف</div><div class="stat-value text-primary">\' + arabonSales.filter(a => a.archived).length + \'</div></div>\' +'
    ].join('\n'),
    'arabon archive stats');

  s = repOnce(s,
    "            let statusBadge = a.isPaid ? '<span class=\"badge\" style=\"background:#059669;color:#fff;\">✅ مسدّد</span>'",
    [
      "            let statusBadge = a.archived ? '<span class=\"badge\" style=\"background:#64748b;color:#fff;\">📦 مؤرشف</span>'",
      "                : a.isPaid ? '<span class=\"badge\" style=\"background:#059669;color:#fff;\">✅ مسدّد</span>'"
    ].join('\n'),
    'arabon archive badge');

  s = repOnce(s,
    '                    \'<button class="btn-sm flex-1" style="background:#ede9fe;color:#4f46e5;border:1px solid var(--border);" onclick="showArabonStatement(\' + a.id + \')">📋 كشف حساب</button>\' +',
    [
      '                    \'<button class="es-mini-card ghost" onclick="showArabonStatement(\' + a.id + \')">📋 كشف حساب</button>\' +',
      "                    (a.archived ? '<button class=\"es-mini-card primary\" onclick=\"unarchiveArabonSale(' + a.id + ')\">📂 إظهار</button>' : '') +"
    ].join('\n'),
    'arabon restore button');

  s = repOnce(s,
    '    window.renderArabonSales = function() {',
    [
      '    window.unarchiveArabonSale = (id) => {',
      '        const a = arabonSales.find(x => x.id == id);',
      '        if (!a) return;',
      "        if (!a.archived) { showToast('العقد غير مؤرشف', 'error'); return; }",
      '        a.archived = false;',
      '        a.archivedAt = null;',
      '        saveData(); renderArabonSales();',
      "        showToast('📂 تم إظهار عقد العربون ' + (a.deviceName || ('#' + a.id)));",
      '    };',
      '',
      '    window.renderArabonSales = function() {'
    ].join('\n'),
    'arabon unarchive control');

  return s;
}

// سجل تدقيق أغنى: المستخدم + تاريخ/بحث + تصدير للأحداث المفلترة.
function patchAuditExtras(input) {
  let s = input;
  s = repOnce(s, [
    '                id: Date.now() + Math.floor(Math.random() * 1000),',
    '                ts: new Date().toISOString(),',
    "                action: action || '',"
  ].join('\n'), [
    '                id: Date.now() + Math.floor(Math.random() * 1000),',
    '                ts: new Date().toISOString(),',
    "                actor: ((typeof currentSession !== 'undefined' && currentSession && (currentSession.name || currentSession.employeeName)) || 'مشاهد'),",
    "                action: action || '',"
  ].join('\n'), 'audit actor field');

  s = repOnce(s, [
    '                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">',
    '                        <input type="text" id="auditLogSearch" placeholder="🔍 بحث..." style="flex:1;min-width:140px;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;" oninput="renderAuditLog()">',
    '                        <select id="auditLogFilter" style="padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;" onchange="renderAuditLog()">',
    '                            <option value="all">الكل</option>',
    '                            <option value="create">إضافة</option>',
    '                            <option value="update">تعديل</option>',
    '                            <option value="delete">حذف</option>',
    '                            <option value="payment">سداد/تحصيل</option>',
    '                            <option value="login">دخول/خروج</option>',
    '                            <option value="security">أمان</option>',
    '                            <option value="backup">نسخ/استرجاع</option>',
    '                        </select>',
    '                        <button class="btn-sm btn-outline" style="width:auto;" onclick="exportAuditLogCSV()">📎 CSV</button>',
    '                    </div>'
  ].join('\n'), [
    '                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">',
    '                        <input type="text" id="auditLogSearch" placeholder="🔍 بحث..." style="flex:1;min-width:140px;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;" oninput="renderAuditLog()">',
    '                        <input type="text" id="auditLogUser" placeholder="👤 المستخدم..." style="flex:1;min-width:130px;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;" oninput="renderAuditLog()">',
    '                        <input type="date" id="auditLogFrom" style="padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;" onchange="renderAuditLog()">',
    '                        <input type="date" id="auditLogTo" style="padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;" onchange="renderAuditLog()">',
    '                        <select id="auditLogFilter" style="padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;" onchange="renderAuditLog()">',
    '                            <option value="all">الكل</option>',
    '                            <option value="create">إضافة</option>',
    '                            <option value="update">تعديل</option>',
    '                            <option value="delete">حذف</option>',
    '                            <option value="payment">سداد/تحصيل</option>',
    '                            <option value="settlement">تسوية</option>',
    '                            <option value="login">دخول/خروج</option>',
    '                            <option value="security">أمان</option>',
    '                            <option value="backup">نسخ/استرجاع</option>',
    '                        </select>',
    '                        <button class="es-mini-card primary" style="width:auto;" onclick="exportAuditLogCSV()">📎 CSV</button>',
    '                    </div>'
  ].join('\n'), 'audit filter toolbar');

  s = repOnce(s, [
    "        if (filter !== 'all') items = items.filter(x => (x.action || '').startsWith(filter));",
    '        if (term) {',
    "            items = items.filter(x => ((x.entity || '') + ' ' + (x.ref || '') + ' ' + (x.detail || '')).toLowerCase().includes(term));",
    '        }'
  ].join('\n'), [
    "        const fromDate = document.getElementById('auditLogFrom')?.value || '';",
    "        const toDate = document.getElementById('auditLogTo')?.value || '';",
    "        const userTerm = (document.getElementById('auditLogUser')?.value || '').trim().toLowerCase();",
    "        if (filter !== 'all') items = items.filter(x => (x.action || '').startsWith(filter));",
    "        if (fromDate) items = items.filter(x => String(x.ts || '').slice(0, 10) >= fromDate);",
    "        if (toDate) items = items.filter(x => String(x.ts || '').slice(0, 10) <= toDate);",
    "        if (userTerm) items = items.filter(x => ((x.actor || '') + ' ' + (x.user || '')).toLowerCase().includes(userTerm));",
    "        if (term) items = items.filter(x => ((x.entity || '') + ' ' + (x.ref || '') + ' ' + (x.detail || '') + ' ' + (x.actor || '')).toLowerCase().includes(term));",
    '        window.__auditFiltered = items;'
  ].join('\n'), 'audit filter logic');

  s = repOnce(s,
    "            '<span style=\"color:var(--text-muted);font-size:0.75rem;\">' + formatAuditTime(x.ts) + '</span>' +",
    "            '<span style=\"color:var(--text-muted);font-size:0.75rem;\">' + formatAuditTime(x.ts) + ' • 👤 ' + esc(x.actor || '—') + '</span>' +",
    'audit actor display');

  s = repOnce(s, [
    '    window.exportAuditLogCSV = function() {',
    "        if (!auditLog.length) { showToast('لا توجد أحداث', 'error'); return; }",
    "        const BOM = '\\uFEFF';",
    "        const esc = v => '\"' + String(v == null ? '' : v).replace(/\"/g, '\"\"') + '\"';",
    "        const rows = [['التاريخ', 'الإجراء', 'الكيان', 'المرجع', 'التفاصيل']];",
    "        auditLog.slice().filter(x => x && typeof x === 'object').sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || ''))).forEach(x => {",
    '            rows.push([formatAuditTime(x.ts), auditActionLabel(x.action), x.entity, x.ref, x.detail]);',
    '        });',
    "        const blob = new Blob([BOM + rows.map(r => r.map(esc).join(',')).join('\\r\\n')], { type: 'text/csv;charset=utf-8' });",
    '        const url = URL.createObjectURL(blob);',
    "        const a = document.createElement('a');",
    '        a.href = url;',
    "        a.download = 'سجل_التدقيق_' + new Date().toISOString().split('T')[0] + '.csv';",
    '        a.click();',
    '        URL.revokeObjectURL(url);',
    "        showToast('✅ تم تصدير سجل التدقيق');",
    '    };'
  ].join('\n'), [
    '    window.exportAuditLogCSV = function() {',
    "        const all = (Array.isArray(auditLog) ? auditLog : []).filter(x => x && typeof x === 'object');",
    "        if (!all.length) { showToast('لا توجد أحداث', 'error'); return; }",
    "        const BOM = '\\uFEFF';",
    "        const esc = v => '\"' + String(v == null ? '' : v).replace(/\"/g, '\"\"') + '\"';",
    "        const rows = [['التاريخ', 'المستخدم', 'الإجراء', 'الكيان', 'المرجع', 'التفاصيل']];",
    '        const items = (window.__auditFiltered && window.__auditFiltered.length) ? window.__auditFiltered : all;',
    "        items.slice().sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || ''))).forEach(x => {",
    '            rows.push([formatAuditTime(x.ts), x.actor || \'—\', auditActionLabel(x.action), x.entity, x.ref, x.detail]);',
    '        });',
    "        const blob = new Blob([BOM + rows.map(r => r.map(esc).join(',')).join('\\r\\n')], { type: 'text/csv;charset=utf-8' });",
    '        const url = URL.createObjectURL(blob);',
    "        const a = document.createElement('a');",
    '        a.href = url;',
    "        a.download = 'سجل_التدقيق_' + new Date().toISOString().split('T')[0] + '.csv';",
    '        a.click();',
    '        URL.revokeObjectURL(url);',
    "        showToast('✅ تم تصدير سجل التدقيق المفلتر');",
    '    };'
  ].join('\n'), 'audit export filtered');
  return s;
}

// أدوار ثلاثية في واجهة الموظفين: مدير / محصّل / مشاهد.
function patchRoles(input) {
  let s = input;
  s = repOnce(s, [
    '                            <option value="employee">🧑‍💼 موظف عادي</option>',
    '                            <option value="admin">👑 مدير (صلاحيات كاملة)</option>'
  ].join('\n'), [
    '                            <option value="collector">💰 محصّل (تحصيل وعقود)</option>',
    '                            <option value="viewer">👁️ مشاهد (قراءة فقط)</option>',
    '                            <option value="employee">🧑‍💼 موظف قديم (كالمحصّل)</option>',
    '                            <option value="admin">👑 مدير (صلاحيات كاملة)</option>'
  ].join('\n'), 'role options');

  s = repOnce(s,
    "if (!['admin','employee'].includes(e.role)) this.addIssue('employees','low','Employee '+e.name+' has invalid role','Role: '+e.role, String(e.id),'role','admin|employee',e.role,'EMP_INVALID_ROLE');",
    "if (!['admin','employee','collector','viewer'].includes(e.role)) this.addIssue('employees','low','Employee '+e.name+' has invalid role','Role: '+e.role, String(e.id),'role','admin|employee|collector|viewer',e.role,'EMP_INVALID_ROLE');",
    'role integrity values');

  s = repOnce(s,
    "            const roleLabel = (emp.role === 'admin') ? '<span class=\"badge\" style=\"background:var(--accent);color:#fff;font-size:0.68rem;\">👑 مدير</span>' : '<span class=\"badge\" style=\"background:var(--primary-light);color:var(--primary);font-size:0.68rem;\">🧑‍💼 موظف</span>';",
    "            const roleText = emp.role === 'admin' ? '👑 مدير' : emp.role === 'viewer' ? '👁️ مشاهد' : emp.role === 'collector' ? '💰 محصّل' : '🧑‍💼 موظف قديم';",
    'role label text');
  s = repOnce(s,
    "                    '<div><strong>' + esc(emp.name) + '</strong> ' + roleLabel + ' ' + pinBadge + '</div>' +",
    "                    '<div><strong>' + esc(emp.name) + '</strong> ' + roleText + ' ' + pinBadge + '</div>' +",
    'role label display');

  s = repOnce(s, [
    '            statusEl.innerHTML = isAdminSession()',
    "                ? '👑 الوضع الحالي: <strong>مدير كامل</strong> — كل الصلاحيات متاحة.'",
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc(currentSession.name) + '</strong> (موظف) — بيانات الحذف والنسخ والإعدادات الحساسة مخفية.';"
  ].join('\n'), [
    "            const roleNow = (typeof window.esRole === 'function') ? window.esRole() : (isAdminSession() ? 'admin' : 'collector');",
    "            const roleName = roleNow === 'admin' ? 'مدير كامل' : roleNow === 'viewer' ? 'مشاهد (قراءة فقط)' : 'محصّل';",
    '            statusEl.innerHTML = isAdminSession()',
    "                ? '👑 الوضع الحالي: <strong>مدير كامل</strong> — كل الصلاحيات متاحة.'",
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc(currentSession.name) + '</strong> (' + roleName + ') — الصلاحيات محددة حسب الدور.';"
  ].join('\n'), 'session role status');
  return s;
}

// أزرار المطابقة البنكية وميزان المراجعة داخل صفحة الحسابات.
function patchAccountsToolbar(input) {
  // Idempotent: do not inject the toolbar buttons twice when the cached
  // bundle already contains them (that produced duplicate buttons).
  if (input.indexOf('مطابقة بنكية CSV') !== -1) return input;
  return repOnce(input,
    '        let totalHtml = \'<div class="flex gap-2 mb-4 flex-wrap">\' +',
    [
      '        let totalHtml = \'<div class="flex gap-2 mb-4 flex-wrap">\' +',
      '            \'<button class="es-mini-card primary" onclick="__openBankReconciliation()">🏦 مطابقة بنكية CSV</button>\' +',
      '            \'<button class="es-mini-card ghost" onclick="showSettlementReport(\\\'reconciliation\\\')">🔎 مطابقة التسويات</button>\' +'
    ].join('\n'),
    'accounts toolbar buttons');
}

// المرحلة الأولى: جلسة مدير صريحة، حفظ ذري أولاً، طابور مزامنة للفترة المقفلة،
// منع تكرار IMEI، وحماية بيانات الأساس من الكتابة فوقها بالمزامنة.
// app_fixed.html لا يُعدَّل — كل التغييرات تُحقن هنا في الحزمة المولّدة فقط.
function patchPhaseOneSecurity(input) {
  let s = input;

  // 1) لا جلسة ≠ مدير. المدير يحتاج جلسة صريحة أو فتحاً برمز الدخول.
  s = repOnce(s, `    function isAdminSession() {
        return !currentSession || currentSession.role === 'admin';
    }`, `    function isAdminSession() {
        try { if (localStorage.getItem('esOwnerUnlocked') === '1') return true; } catch (e) { }
        return !!(currentSession && currentSession.role === 'admin');
    }`, 'phase1 isAdminSession');

  s = repOnce(s, `    window.logoutEmployee = function() {
        currentSession = null;
        localStorage.removeItem('employeeSession');
        applyPermissions();
        logAudit('login:logout', 'موظف', '', 'تسجيل خروج');
        showToast('🚪 تم تسجيل الخروج — أنت الآن في وضع المدير الكامل');
    };`, `    window.logoutEmployee = function() {
        currentSession = null;
        localStorage.removeItem('employeeSession');
        try { localStorage.removeItem('esOwnerUnlocked'); } catch (e) { }
        applyPermissions();
        try { logAudit('login:logout', 'موظف', '', 'تسجيل خروج — وضع المشاهد'); } catch (e) { }
        try { if (window.esSyncOwnerButton) window.esSyncOwnerButton(); } catch (e) { }
        // الرجوع لشاشة الدخول الحديثة بدل زر عائم أو شاشة قفل قديمة.
        // العلم يمنع تكرار الاستدعاء لأن __lockNow يستدعي logoutEmployee داخلياً.
        try {
          if (!window.__esLoggingOut && typeof window.__lockNow === 'function') {
            window.__esLoggingOut = true;
            try { window.__lockNow(); } finally { window.__esLoggingOut = false; }
          }
        } catch (e) { }
        showToast('🚪 تم تسجيل الخروج — أنت الآن في وضع المشاهد (قراءة فقط)');
    };`, 'phase1 logoutEmployee');

  // فتح التطبيق برمز الدخول يمنح جلسة مدير صريحة.
  s = repOnce(s, `        if (pinCheck.ok) {
            document.getElementById('lockScreen').classList.add('hidden');
            document.getElementById('appContainer').style.display = 'block';
            lockInputAttempts = 0;
            localStorage.removeItem('lockUntil');
            applyAutoLock();
            return;
        }`, `        if (pinCheck.ok) {
            document.getElementById('lockScreen').classList.add('hidden');
            document.getElementById('appContainer').style.display = 'block';
            lockInputAttempts = 0;
            localStorage.removeItem('lockUntil');
            try { localStorage.setItem('esOwnerUnlocked', '1'); } catch (e) { }
            currentSession = { name: 'المدير', role: 'admin', isOwner: true, ts: new Date().toISOString() };
            applyAutoLock();
            return;
        }`, 'phase1 unlockApp');

  // شاشة الدخول الحديثة (empStartupGate) هي المدخل الوحيد: شاشة القفل القديمة لا تظهر أبداً،
  // والقفل التلقائي يعيد فتح شاشة الدخول بدلاً من حقل الرمز القديم.
  s = repOnce(s, `    function checkAppLock() {
        const lockScreen = document.getElementById('lockScreen');
        const appContainer = document.getElementById('appContainer');
        if (!lockScreen || !appContainer) return;
        if (!appPassword) {
            lockScreen.classList.add('hidden');
            appContainer.style.display = 'block';
            return;
        }
        lockScreen.classList.remove('hidden');
        appContainer.style.display = 'none';
        document.getElementById('lockInput').value = '';
        document.getElementById('lockError').textContent = '';
        document.getElementById('lockInput').focus();
    }`, `    function checkAppLock() {
        const lockScreen = document.getElementById('lockScreen');
        const appContainer = document.getElementById('appContainer');
        // لا شاشة قفل قديمة: القفل يفتح شاشة الدخول الموحّدة.
        if (lockScreen) { lockScreen.classList.add('hidden'); lockScreen.style.display = 'none'; }
        if (appContainer) appContainer.style.display = 'none';
        try { if (typeof window.__lockNow === 'function') window.__lockNow(); } catch (e) { }
    }`, 'phase1 unified checkAppLock');

  // 2) الحفظ: IndexedDB أولاً داخل معاملة ذرية؛ localStorage مرآة تُكتب بعد نجاحه فقط.
  s = repOnce(s, `    async function saveData() {
        lsSet('products', JSON.stringify(products));`, `    async function saveData() {
        // IDB أولاً: أي فشل يعني عدم تحديث مرآة localStorage (لا تعارض مصادر البيانات)
        // phase2: القيمة false تعني فشل الالتزام؛ لا تُكتب المرآة ولا يُبلغ عن نجاح.
        try {
            const __phase2IdbOk = await saveAllToIDB();
            if (__phase2IdbOk !== true) throw new Error('idb_save_failed');
        } catch (e) {
            showToast('❌ فشل حفظ قاعدة البيانات — لم تُحفظ العملية', 'error');
            throw e;
        }
        lsSet('products', JSON.stringify(products));`, 'phase1 saveData idb first');

  s = repOnce(s, `        try { await saveAllToIDB(); } catch (e) { console.warn('saveAllToIDB فشل', e); }
        checkStorageBudget(updateStorageInfo());`, `        checkStorageBudget(updateStorageInfo());`, 'phase1 saveData remove warn');

  // 3) المزامنة لا تُطبّق قيود الفترة المقفلة: طابور مراجعة بدل تطبيق مباشر.
  s = repOnce(s, `  async function pullAll() {
    var guard = 0, anyChanged = false;`, `  async function pullAll() {
    var guard = 0, anyChanged = false, deferredLogged = false;`, 'phase1 pullAll guard var');

  s = repOnce(s, `      if (applyRemote(ops)) anyChanged = true;
      cfg.cursor = page.cursor || cfg.cursor; persistCursor();`, `      var lockedUntil = (typeof periodLockDate !== 'undefined') ? String(periodLockDate || '') : '';
      var pendingOps = lockedUntil ? (ops || []).filter(function (o) {
        var d = String((o && o.ts) || '').slice(0, 10);
        return !!d && d <= lockedUntil;
      }) : [];
      var applicable = pendingOps.length ? (ops || []).filter(function (o) { return pendingOps.indexOf(o) === -1; }) : ops;
      if (pendingOps.length) {
        if (typeof window.esQueueLockedOps === 'function') window.esQueueLockedOps(pendingOps);
        if (!deferredLogged) {
          try { if (typeof logAudit === 'function') logAudit('security', 'مزامنة مؤجلة', 'مزامنة',
            'عمليات واردة في الفترة المقفلة حتى ' + lockedUntil + ' وُضعت في طابور المراجعة'); } catch (e) { }
          deferredLogged = true;
        }
        anyChanged = true;
        break; // لا نُقدّم المؤشر فوق عمليات لم تُطبَّق
      }
      if (applyRemote(applicable)) anyChanged = true;
      cfg.cursor = page.cursor || cfg.cursor;
      persistCursor();`, 'phase1 pullAll lock queue');

  s = repOnce(s,
    '"تم تطبيق عمليات واردة من أجهزة أخرى أثناء قفل الفترة حتى " + periodLockDate);',
    '"عمليات واردة أثناء قفل الفترة حتى " + periodLockDate + " — المسموح منها طُبّق والمحظور وُضع في طابور المراجعة");',
    'phase1 pullAll audit text');

  // 4) بيانات الأساس لا تُكتب فوقها بمزامنة أقدم.
  s = repOnce(s, `  var APPEND_ONLY = {
    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,
    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1,
    settlementEvents: 1, settlementLedger: 1
  };`, `  var APPEND_ONLY = {
    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,
    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1,
    settlementEvents: 1, settlementLedger: 1
  };
  // بيانات الأساس: لا تُستبدل بسجل أقدم قادماً من جهاز آخر.
  var MASTER_PROTECTED = { products: 1, merchants: 1, installments: 1, accounts: 1, employees: 1 };`, 'phase1 master protected');

  s = repOnce(s,
    `        if (!admin && cur.__ts && op.ts && String(cur.__ts) > String(op.ts)) return;
        arr[idx] = incoming;`,
    `        if (!admin && cur.__ts && op.ts && String(cur.__ts) > String(op.ts)) return;
        if (MASTER_PROTECTED[op.store] && !admin) {
          var curStamp = String(cur.updatedAt || cur.__ts || cur.createdAt || '');
          var inStamp = String(incoming.updatedAt || incoming.__ts || incoming.createdAt || '');
          if (curStamp && (!inStamp || inStamp < curStamp)) return;
        }
        arr[idx] = incoming;`,
    'phase1 applyRemote master guard');

  // 5) منع حفظ صنف بـ IMEI مكرر.
  s = repOnce(s, `            if (id) {
                let idx = products.findIndex(x => x.id == id);
                let existing = products[idx];`, `            var imeiValue = String(p.imei || '').trim();
            if (imeiValue) {
                let dup = products.find(x => x && x.id != id && String(x.imei || '').trim() === imeiValue);
                if (dup) { showToast('❌ IMEI مكرر للصنف: ' + (dup.name || dup.id), 'error'); return; }
            }
            if (id) {
                let idx = products.findIndex(x => x.id == id);
                let existing = products[idx];`, 'phase1 imei unique');

  // 6) تحويل العربون إلى أقساط: أثر تدقيقي صريح (لا قيد مالي جديد).
  s = repOnce(s,
    '            // لا قيد مالي جديد: التحويل إعادة هيكلة لدين قائم',
    `            // لا قيد مالي جديد: التحويل إعادة هيكلة لدين قائم
            try { logAudit('arabon_to_installment', 'عقود', String(newInst.id), 'تحويل عربون إلى تقسيط بدون قيد مالي جديد — إعادة هيكلة دين'); } catch (e) { }`,
    'phase1 arabon conversion audit');

  // 7) وضع المشاهد ليس بالضرورة لديه currentSession.
  s = repOnce(s,
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc(currentSession.name) + '</strong> (' + roleName + ') — الصلاحيات محددة حسب الدور.';",
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc((currentSession && currentSession.name) || 'مشاهد') + '</strong> (' + roleName + ') — الصلاحيات محددة حسب الدور.';",
    'phase1 safe session name');

  return s;
}

// سكربت مستقل بعد وحدة es حتى لا تتأثر اختبارات es-trial/es-tb التي تستخرج تلك الوحدة وحدها.
function injectPhaseOneRuntime(input) {
  if (input.indexOf('window.esUnlockOwner') !== -1) return input;
  const idx = input.lastIndexOf('</body>');
  if (idx < 0) throw new Error('phase one runtime: body end not found');
  const code = [
    '<script>',
    '(function () {',
    "  'use strict';",
    "  var ES_OWNER_KEY = 'esOwnerUnlocked';",
    "  var ES_LOCKED_OPS_KEY = 'esSyncLockedOps';",
    '',
    '  function esSyncOwnerButton() {',
    '    try {',
    "      var btn = document.getElementById('esOwnerUnlockBtn');",
    "      if (btn) btn.style.display = 'none';",
    '    } catch (e) { /* لا يوقف التطبيق */ }',
    '  }',
    '  window.esSyncOwnerButton = esSyncOwnerButton;',
    '',
    '  function esCloseGate() {',
    '    try {',
    "      var gate = document.getElementById('empStartupGate');",
    "      if (gate) gate.style.display = 'none';",
    "      var err = document.getElementById('empStartupErr');",
    "      if (err) { err.textContent = ''; err.style.display = 'none'; }",
    "      var app = document.getElementById('appContainer');",
    "      if (app) app.style.display = 'block';",
    '    } catch (e) { }',
    '  }',
    '  window.esCloseGate = esCloseGate;',
    '',
    '  function esRemoveOwnerButton() {',
    '    try {',
    "      var adminBtn = document.getElementById('empStartupAdmin');",
    '      if (!adminBtn || adminBtn.__esRemovedOwnerButton) return;',
    "      if (adminBtn.tagName !== 'BUTTON') return;",
    "      var placeholder = document.createElement('span');",
    "      placeholder.id = 'empStartupAdmin';",
    "      placeholder.setAttribute('hidden', '');",
    "      placeholder.setAttribute('aria-hidden', 'true');",
    "      placeholder.style.display = 'none';",
    '      placeholder.__esRemovedOwnerButton = true;',
    '      adminBtn.parentNode.replaceChild(placeholder, adminBtn);',
    '    } catch (e) { }',
    '  }',
    '',
    '  function esUnifyLogin() {',
    '    try {',
    "      var gate = document.getElementById('empStartupGate');",
    '      if (!gate) return false;',
    "      var lock = document.getElementById('lockScreen');",
    "      if (lock) { lock.classList.add('hidden'); lock.style.display = 'none'; }",
    '      esRemoveOwnerButton();',
    "      var hint = document.getElementById('empStartupHint');",
    "      if (hint && hint.textContent !== 'كل افتتاح للتطبيق يتطلب PIN أو بصمة موظف صالح.') {",
    "        hint.textContent = 'كل افتتاح للتطبيق يتطلب PIN أو بصمة موظف صالح.';",
    '      }',
    '      esSyncOwnerButton();',
    '      return true;',
    '    } catch (e) { return false; }',
    '  }',
    '  window.esUnifyLogin = esUnifyLogin;',
    '',
    '  // bridge.js may rebuild the gate after this script (boot waits for app globals).',
    '  // Remove the owner-mode button for good, including after auto-lock.',
    '  function esWatchStartupGate() {',
    '    try {',
    "      var gate = document.getElementById('empStartupGate');",
    '      if (!gate || gate.__esGateWatched || typeof MutationObserver !== "function") return;',
    '      gate.__esGateWatched = true;',
    '      new MutationObserver(function () { esUnifyLogin(); }).observe(gate, {',
    "        attributes: true, attributeFilter: ['style'], childList: true, subtree: true",
    '      });',
    '    } catch (e) { }',
    '  }',
    '  function esWrapLockNow() {',
    '    var orig = window.__lockNow;',
    '    if (!orig || orig.__esUnifiedLock) return;',
    '    var wrapped = function () {',
    '      var r = orig.apply(this, arguments);',
    '      esUnifyLogin();',
    '      return r;',
    '    };',
    '    wrapped.__esUnifiedLock = true;',
    '    window.__lockNow = wrapped;',
    '  }',
    '',
    '  var ES_OWNER_ATTEMPTS_KEY = \'esOwnerAttempts\';',
    '  var ES_OWNER_LOCK_KEY = \'esOwnerLockUntil\';',
    '  function esOwnerLockRemaining() {',
    '    try {',
    "      var until = parseInt(localStorage.getItem(ES_OWNER_LOCK_KEY) || '0', 10) || 0;",
    '      return Math.max(0, until - Date.now());',
    '    } catch (e) { return 0; }',
    '  }',
    '  function esOwnerRegisterFailure() {',
    '    try {',
    "      var n = (parseInt(localStorage.getItem(ES_OWNER_ATTEMPTS_KEY) || '0', 10) || 0) + 1;",
    '      if (n >= 5) {',
    "        localStorage.setItem(ES_OWNER_LOCK_KEY, String(Date.now() + 15 * 60 * 1000));",
    '        localStorage.removeItem(ES_OWNER_ATTEMPTS_KEY);',
    '        return 5;',
    '      }',
    "      localStorage.setItem(ES_OWNER_ATTEMPTS_KEY, String(n));",
    '      return n;',
    '    } catch (e) { return 1; }',
    '  }',
    '  function esOwnerClearFailures() {',
    '    try { localStorage.removeItem(ES_OWNER_ATTEMPTS_KEY); localStorage.removeItem(ES_OWNER_LOCK_KEY); } catch (e) { }',
    '  }',
    '  window.esOwnerLockRemaining = esOwnerLockRemaining;',
    '',
    '  window.esUnlockOwner = async function () {',
    '    try {',
    '      var left = esOwnerLockRemaining();',
    '      if (left > 0) {',
    '        showToast(\'⏳ محاولات كثيرة — حاول بعد \' + Math.ceil(left / 60000) + \' دقيقة\', \'error\');',
    '        return false;',
    '      }',
    "      var stored = '';",
    "      try { stored = localStorage.getItem('appPassword') || ''; } catch (e) { }",
    '      if (!stored) {',
    "        var pin1 = window.prompt('عيّن رمز الدخول لوضع المدير (4 أحرف على الأقل):');",
    '        if (pin1 === null) return false;',
    '        if (String(pin1).length < 4) { showToast(\'الرمز يجب أن يكون 4 أحرف على الأقل\', \'error\'); return false; }',
    "        var pin2 = window.prompt('أعد إدخال الرمز للتأكيد:');",
    '        if (pin2 === null || pin2 !== pin1) { showToast(\'تأكيد الرمز غير مطابق\', \'error\'); return false; }',
    '        stored = await hashPassword(String(pin1));',
    "        try { localStorage.setItem('appPassword', stored); } catch (e) { }",
    '        appPassword = stored;',
    '      } else {',
    "        var pin = window.prompt('أدخل رمز الدخول لوضع المدير:');",
    '        if (pin === null) return false;',
    '        var r = await verifyPin(pin, stored);',
    '        if (!r.ok) {',
    '          var failures = esOwnerRegisterFailure();',
    '          if (failures >= 5) showToast(\'⛔ تم قفل وضع المدير 15 دقيقة بعد 5 محاولات فاشلة\', \'error\');',
    '          else showToast(\'❌ رمز الدخول غير صحيح — تبقّى \' + (5 - failures) + \' محاولات\', \'error\');',
    '          return false;',
    '        }',
    '        if (r.upgraded) { appPassword = r.upgraded; try { localStorage.setItem(\'appPassword\', appPassword); } catch (e) { } }',
    '      }',
    '      esOwnerClearFailures();',
    "      try { localStorage.setItem(ES_OWNER_KEY, '1'); } catch (e) { }",
    "      currentSession = { name: 'المدير', role: 'admin', isOwner: true, ts: new Date().toISOString() };",
    "      try { if (typeof applyPermissions === 'function') applyPermissions(); } catch (e) { }",
    "      try { logAudit('admin_unlock', 'صلاحيات', 'وضع المدير', 'فتح وضع المدير برمز الدخول'); } catch (e) { }",
    '      esSyncOwnerButton();',
    '      showToast(\'✅ وضع المدير مفعّل\');',
    '      return true;',
    '    } catch (e) {',
    "      showToast('تعذّر فتح وضع المدير', 'error');",
    '      return false;',
    '    }',
    '  };',
    '',
    '  window.esLockedOps = function () {',
    "    try { return JSON.parse(localStorage.getItem(ES_LOCKED_OPS_KEY) || '[]'); } catch (e) { return []; }",
    '  };',
    '  window.esQueueLockedOps = function (ops) {',
    '    try {',
    '      var q = window.esLockedOps();',
    '      var seen = {};',
    '      q.forEach(function (o) { if (o && o.opId) seen[String(o.opId)] = true; });',
    '      (ops || []).forEach(function (o) {',
    '        if (!o || !o.opId || seen[String(o.opId)]) return;',
    '        q.push({ opId: String(o.opId), store: String(o.store || \'\'), entityId: String(o.entityId || \'\'), kind: String(o.kind || \'\'), ts: String(o.ts || \'\'), queuedAt: new Date().toISOString() });',
    '        seen[String(o.opId)] = true;',
    '      });',
    '      localStorage.setItem(ES_LOCKED_OPS_KEY, JSON.stringify(q.slice(-5000)));',
    '      return q.length;',
    '    } catch (e) { return 0; }',
    '  };',
    '',
    '  // أي فشل صامت في إنشاء قيد يصبح أثراً تدقيقياً مرئياً.',
    '  (function wrapPostTransaction() {',
    '    try {',
    "      if (!window.BusinessLogic || typeof window.BusinessLogic.postTransaction !== 'function') return;",
    '      var orig = window.BusinessLogic.postTransaction.bind(window.BusinessLogic);',
    '      window.BusinessLogic.postTransaction = function (o) {',
    '        var r = orig(o);',
    '        if (!r) {',
    '          try {',
    "            if (typeof logAudit === 'function') logAudit('post_failed', 'محاسبة', (o && o.sourceType) || '', 'فشل إنشاء قيد: ' + ((o && o.notes) || (o && o.sourceType) || 'عملية غير محددة'));",
    '          } catch (e) { }',
    '        }',
    '        return r;',
    '      };',
    '    } catch (e) { }',
    '  })();',
    '',
    '',
    '  try {',
    "    var css = document.createElement('style');",
    "    css.id = 'esUnifiedLoginCss';",
    "    css.textContent = '#lockScreen{display:none!important}#esOwnerUnlockBtn{display:none!important}';",
    '    (document.head || document.documentElement).appendChild(css);',
    '  } catch (e) { }',
    '',
    '  function esBootUnify() {',
    '    esWrapLockNow();',
    '    if (esUnifyLogin()) { esWatchStartupGate(); return; }',
    '    var tries = 0;',
    '    var timer = setInterval(function () {',
    "      if (esUnifyLogin()) { esWatchStartupGate(); clearInterval(timer); }",
    '      else if (++tries >= 60) clearInterval(timer);',
    '    }, 200);',
    '  }',
    "  if (document.readyState === 'complete') setTimeout(esBootUnify, 0);",
    "  else window.addEventListener('load', function () { setTimeout(esBootUnify, 0); });",
    '})();',
    '</script>',
    ''
  ].join('\n');
  return input.slice(0, idx) + code + input.slice(idx);
}

// Work internally in CRLF: the historic patches were written against a
// Windows checkout. The exact Git source stays LF and the final bundle is
// normalised back to LF before writing.
let html = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
const before = html;

html = html.replace(
  /<link href="https:\/\/fonts\.googleapis\.com\/css2\?family=Cairo[^"]*" rel="stylesheet">/,
  '<link href="fonts/cairo.css" rel="stylesheet">'
);

html = html.replace(
  /<script src="https:\/\/unpkg\.com\/html5-qrcode@2\.3\.8\/html5-qrcode\.min\.js"[^>]*><\/script>/,
  '<script src="vendor/html5-qrcode.min.js"></script>'
);

try { html = patchCommissionHistory(html); } catch (e) { console.log('patchCommissionHistory skipped (already applied): ' + e.message); }
try { html = stripUndoFeature(html); } catch (e) { console.log('stripUndoFeature skipped: ' + e.message); }
try { html = stripGlobalSearch(html); } catch (e) { console.log('stripGlobalSearch skipped: ' + e.message); }
try { html = renameApp(html); } catch (e) { console.log('renameApp skipped: ' + e.message); }
try { html = patchSettingsCollapse(html); } catch (e) { console.log('patchSettingsCollapse skipped: ' + e.message); }
try { html = stripVoiceAssistant(html); } catch (e) { console.log('stripVoiceAssistant skipped: ' + e.message); }
try { html = patchDailySummary(html); } catch (e) { console.log('patchDailySummary skipped: ' + e.message); }
try { html = patchSplitPayments(html); } catch (e) { console.log('patchSplitPayments skipped: ' + e.message); }
try { html = patchSplitToggleFix(html); } catch (e) { console.log('patchSplitToggleFix skipped: ' + e.message); }
try { html = patchAccountOpeningBalance(html); } catch (e) { console.log('patchAccountOpeningBalance skipped: ' + e.message); }

if (html.indexOf('bridge.js') === -1) {
  const idx = html.indexOf('</head>');
  if (idx < 0) throw new Error('</head> not found');
  html = html.slice(0, idx) + '    <script src="bridge.js"></script>\r\n' + html.slice(idx);
}

if (html === before) console.warn('WARNING: no change applied');


/* ------------------------------------------------------------------ */
/* Cloud sync v2: admin-wins, snapshots, dashboard hooks, faster sync. */
/* Replaces the sync IIFE in generated bundle only (app_fixed.html untouched). */
/* ------------------------------------------------------------------ */
(function () {
  const syncStart = '/* ==================== المزامنة بين الأجهزة (سجل عمليات) ==================== */';
  const si = html.indexOf(syncStart);
  const bootEnd = 'else setTimeout(boot, 300);';
  const bi = html.indexOf(bootEnd, si);
  const se = bi >= 0 ? html.indexOf('})();', bi) : -1;
  if (si < 0 || se < 0) throw new Error('prepare.js: sync IIFE anchors not found');
  const syncReplacement = '/* ==================== المزامنة بين الأجهزة (سجل عمليات) ==================== */\n(function () {\n  \'use strict\';\n  var DEFAULT_URL = \'https://sales-manager-sync-yssc74-preview.freebuff.site\';\n  var OUTBOX_KEY = \'syncOutbox\';\n  var MAX_OUTBOX = 8000;\n  var SNAPSHOT_KEY = \'__lastSnapshotPushAt\';\n\n  function ls(key, def) { try { var v = localStorage.getItem(key); return v == null ? def : v; } catch (e) { return def; } }\n  function lsSet(key, val) { try { localStorage.setItem(key, String(val)); } catch (e) {} }\n  function nowIso() { return new Date().toISOString(); }\n\n  function defaultDeviceName() {\n    try { if (window.AndroidBridge && window.AndroidBridge.getPlatform && window.AndroidBridge.getPlatform() === \'android\') return \'هاتف أندرويد\'; } catch (e) {}\n    return \'جهاز\';\n  }\n\n  var cfg = {\n    enabled: ls(\'syncEnabled\', \'0\') === \'1\',\n    url: String(ls(\'syncUrl\', DEFAULT_URL)).replace(/\\/+$/, \'\'),\n    token: ls(\'syncToken\', \'\'),\n    deviceId: ls(\'syncDeviceId\', \'\'),\n    workspaceId: ls(\'syncWorkspaceId\', \'\'),\n    deviceName: ls(\'syncDeviceName\', \'\') || defaultDeviceName(),\n    cursor: parseInt(ls(\'syncCursor\', \'0\'), 10) || 0,\n    role: ls(\'syncRole\', \'member\')\n  };\n\n  var STORES = {\n    products: function () { return products; },\n    merchants: function () { return merchants; },\n    transactions: function () { return transactions; },\n    installments: function () { return installments; },\n    msgTemplates: function () { return msgTemplates; },\n    merchantSales: function () { return merchantSales; },\n    merchantPayments: function () { return merchantPayments; },\n    merchantPurchases: function () { return merchantPurchases; },\n    merchantPaymentsOut: function () { return merchantPaymentsOut; },\n    partners: function () { return partners; },\n    accounts: function () { return accounts; },\n    stockMovements: function () { return stockMovements; },\n    arabonSales: function () { return arabonSales; },\n    employees: function () { return employees; },\n    recurringExpenses: function () { return recurringExpenses; },\n    auditLog: function () { return auditLog; },\n    expenseCategories: function () { return expenseCategories; },\n    incomeCategories: function () { return incomeCategories; }\n  };\n\n  var APPEND_ONLY = {\n    transactions: 1, merchantSales: 1, merchantPayments: 1, merchantPurchases: 1,\n    merchantPaymentsOut: 1, stockMovements: 1, arabonSales: 1\n  };\n\n  var snapshot = null, snapshotReady = false, applying = false, syncing = false, syncTimer = null;\n\n  function idOf(item) { return item && item.id != null ? String(item.id) : null; }\n  function isAdminOp(op) { return !!(op && (op.deviceRole === \'admin\' || op.isAdmin)); }\n\n  function takeSnapshot() {\n    var snap = {};\n    for (var name in STORES) {\n      if (!Object.prototype.hasOwnProperty.call(STORES, name)) continue;\n      var arr = STORES[name]();\n      var map = {};\n      if (Array.isArray(arr)) { for (var i = 0; i < arr.length; i++) { var key = idOf(arr[i]); if (key) map[key] = JSON.stringify(arr[i]); } }\n      else if (arr && typeof arr === \'object\') { map[\'__object__\'] = JSON.stringify(arr); }\n      snap[name] = map;\n    }\n    return snap;\n  }\n\n  function takeSnapshotAsync() {\n    var names = [];\n    for (var n in STORES) { if (Object.prototype.hasOwnProperty.call(STORES, n)) names.push(n); }\n    var snap = {};\n    var i = 0;\n    return new Promise(function (resolve) {\n      function step() {\n        var start = Date.now();\n        while (i < names.length && (Date.now() - start) < 12) {\n          var name = names[i++];\n          var arr = STORES[name]();\n          var map = {};\n          if (Array.isArray(arr)) { for (var j = 0; j < arr.length; j++) { var key = idOf(arr[j]); if (key) map[key] = JSON.stringify(arr[j]); } }\n          else if (arr && typeof arr === \'object\') { map[\'__object__\'] = JSON.stringify(arr); }\n          snap[name] = map;\n        }\n        if (i < names.length) { setTimeout(step, 0); }\n        else resolve(snap);\n      }\n      step();\n    });\n  }\n\n  function outbox() { try { var v = JSON.parse(ls(OUTBOX_KEY, \'[]\')); return Array.isArray(v) ? v : []; } catch (e) { return []; } }\n  function saveOutbox(list) { try { lsSet(OUTBOX_KEY, JSON.stringify(list.slice(-MAX_OUTBOX))); } catch (e) {} }\n  function outboxCount() { return outbox().length; }\n  function newOpId() { return (cfg.deviceId ? cfg.deviceId.slice(0, 8) : \'dev\') + \'-\' + Date.now().toString(36) + \'-\' + Math.random().toString(36).slice(2, 10); }\n\n  function collectChanges() {\n    var ts = nowIso(), ops = [];\n    for (var name in STORES) {\n      if (!Object.prototype.hasOwnProperty.call(STORES, name)) continue;\n      var arr = STORES[name]();\n      var before = (snapshot && snapshot[name]) || {};\n      var seen = {};\n      if (Array.isArray(arr)) {\n        for (var i = 0; i < arr.length; i++) {\n          var rec = arr[i]; if (!rec || rec.id == null) continue;\n          var key = String(rec.id); seen[key] = 1;\n          var jsonStr = JSON.stringify(rec);\n          if (before[key] === jsonStr) continue;\n          rec.__ts = ts; rec.__dev = cfg.deviceId; rec.__role = cfg.role || \'member\';\n          ops.push({ store: name, entityId: key, kind: \'upsert\', ts: ts, payload: JSON.parse(JSON.stringify(rec)) });\n        }\n        for (var oldId in before) { if (!Object.prototype.hasOwnProperty.call(before, oldId)) continue; if (!seen[oldId]) ops.push({ store: name, entityId: oldId, kind: \'delete\', ts: ts, payload: null }); }\n      } else if (arr && typeof arr === \'object\') {\n        var j = JSON.stringify(arr);\n        if (before[\'__object__\'] !== j) { arr.__role = cfg.role || \'member\'; ops.push({ store: name, entityId: \'__object__\', kind: \'upsert\', ts: ts, payload: JSON.parse(JSON.stringify(arr)) }); }\n      }\n    }\n    snapshot = takeSnapshot();\n    if (!ops.length) return 0;\n    var list = outbox();\n    ops.forEach(function (op) { op.opId = newOpId(); op.deviceRole = cfg.role || \'member\'; list.push(op); });\n    saveOutbox(list);\n    return ops.length;\n  }\n\n  function applyRemote(ops) {\n    var changed = false;\n    (ops || []).forEach(function (op) {\n      if (!op || !op.store || op.deviceId === cfg.deviceId) return;\n      var getter = STORES[op.store]; if (!getter) return;\n      var arr = getter(); var admin = isAdminOp(op);\n      if (op.entityId === \'__object__\' && arr && typeof arr === \'object\' && !Array.isArray(arr) && op.kind === \'upsert\' && op.payload) {\n        var incomingObj = JSON.parse(JSON.stringify(op.payload));\n        var curTs = arr.__ts || \'\';\n        if (!admin && arr.__role === \'admin\') return;\n        if (!admin && curTs && op.ts && String(curTs) > String(op.ts)) return;\n        for (var k in incomingObj) { if (Object.prototype.hasOwnProperty.call(incomingObj, k)) arr[k] = incomingObj[k]; }\n        arr.__ts = op.ts || nowIso(); arr.__dev = op.deviceId; arr.__role = admin ? \'admin\' : \'member\'; changed = true; return;\n      }\n      if (!Array.isArray(arr)) return;\n      var idx = -1; for (var i = 0; i < arr.length; i++) { if (arr[i] && String(arr[i].id) === String(op.entityId)) { idx = i; break; } }\n      if (op.kind === \'delete\') {\n        if (idx < 0) return;\n        if (APPEND_ONLY[op.store] && !admin) return;\n        var cur0 = arr[idx];\n        if (!admin && cur0.__role === \'admin\') return;\n        if (!admin && cur0.__ts && op.ts && String(cur0.__ts) > String(op.ts)) return;\n        arr.splice(idx, 1); changed = true; return;\n      }\n      var incoming = op.payload ? JSON.parse(JSON.stringify(op.payload)) : null; if (!incoming) return;\n      incoming.__ts = op.ts || nowIso(); incoming.__dev = op.deviceId; incoming.__role = admin ? \'admin\' : \'member\';\n      if (idx >= 0) {\n        var cur = arr[idx];\n        if (APPEND_ONLY[op.store] && !admin) return;\n        if (!admin && cur.__role === \'admin\') return;\n        if (!admin && cur.__ts && op.ts && String(cur.__ts) > String(op.ts)) return;\n        arr[idx] = incoming;\n      } else { arr.push(incoming); }\n      changed = true;\n    });\n    return changed;\n  }\n\n  function refreshCurrentPage() { var page = document.querySelector(\'.page.active-page\'); if (!page) return; if (typeof window.renderPageById === \'function\') { try { window.renderPageById(page.id); } catch (e) {} } }\n\n  function api(path, method, body, anonymous) {\n    var headers = { \'content-type\': \'application/json\' };\n    if (!anonymous && cfg.token) headers.authorization = \'Bearer \' + cfg.token;\n    return fetch(cfg.url + path, { method: method || \'GET\', headers: headers, body: body ? JSON.stringify(body) : undefined }).then(function (res) {\n      return res.json().catch(function () { return {}; }).then(function (data) {\n        if (!res.ok) { var err = new Error(data && data.error ? data.error : (\'HTTP \' + res.status)); err.status = res.status; err.data = data; throw err; }\n        return data;\n      });\n    });\n  }\n\n  function persistCursor() { lsSet(\'syncCursor\', cfg.cursor); }\n\n  async function pullAll() {\n    var guard = 0, anyChanged = false;\n    while (guard++ < 80) {\n      var page = await api(\'/api/ops?since=\' + cfg.cursor + \'&limit=500\', \'GET\');\n      var ops = (page && page.ops) || [];\n      if (!ops.length) { if (page && page.cursor) { cfg.cursor = page.cursor; persistCursor(); } break; }\n      if (applyRemote(ops)) anyChanged = true;\n      cfg.cursor = page.cursor || cfg.cursor; persistCursor();\n      if (ops.length < 500) break;\n    }\n    if (anyChanged) { try { if (typeof periodLockDate !== "undefined" && periodLockDate && typeof logAudit === "function") { logAudit("security", "تجاوز قفل الفترة", "مزامنة", "تم تطبيق عمليات واردة من أجهزة أخرى أثناء قفل الفترة حتى " + periodLockDate); } } catch (e) {} applying = true; try { await window.saveData(); } catch (e) {} applying = false; snapshot = takeSnapshot(); refreshCurrentPage(); }\n    return anyChanged;\n  }\n\n  async function pushOutbox() {\n    var pending = outbox(), guard = 0;\n    while (pending.length && guard++ < 80) {\n      var batch = pending.slice(0, 100).map(function (op) { return { opId: op.opId, store: op.store, entityId: op.entityId, kind: op.kind, ts: op.ts, payload: op.payload }; });\n      await api(\'/api/ops\', \'POST\', { ops: batch });\n      pending = outbox().slice(batch.length); saveOutbox(pending); renderStatus();\n    }\n  }\n\n  function buildFullSnapshotPayload() {\n    var p = {};\n    for (var name in STORES) { if (!Object.prototype.hasOwnProperty.call(STORES, name)) continue; p[name] = JSON.parse(JSON.stringify(STORES[name]())); }\n    p.openingCapital = typeof openingCapital !== \'undefined\' ? openingCapital : 0;\n    p.periodLockDate = ls(\'periodLockDate\', null);\n    p.__meta = { at: nowIso(), deviceId: cfg.deviceId, role: cfg.role };\n    return p;\n  }\n\n  async function pushSnapshot(force) {\n    if (!cfg.enabled || !cfg.token) return;\n    var last = Number(ls(SNAPSHOT_KEY, \'0\') || 0);\n    if (!force && Date.now() - last < 5 * 60 * 1000) return;\n    try { await api(\'/api/snapshot\', \'POST\', { ts: nowIso(), kind: \'full\', payload: buildFullSnapshotPayload() }); lsSet(SNAPSHOT_KEY, String(Date.now())); } catch (e) {}\n  }\n\n  async function syncNow(opts) {\n    opts = opts || {};\n    if (!cfg.enabled || !cfg.token) { if (!opts.silent) showToast(\'اربط هذا الجهاز أولاً: الإعدادات ← المزامنة بين الأجهزة\', \'error\'); return; }\n    if (syncing) return;\n    syncing = true; renderStatus(\'جارٍ المزامنة...\');\n    try {\n      await pushOutbox(); await pullAll(); lsSet(\'syncLastAt\', nowIso());\n      if (opts.snapshot || Date.now() - Number(ls(SNAPSHOT_KEY, \'0\') || 0) > 10 * 60 * 1000) await pushSnapshot(!!opts.snapshot);\n      renderStatus();\n    } catch (e) { renderStatus(\'تعذّرت: \' + (e.message || e), true); if (!opts.silent) console.warn(\'syncNow\', e); }\n    finally { syncing = false; }\n  }\n\n  function scheduleSync(delay) { if (!cfg.enabled || !cfg.token) return; clearTimeout(syncTimer); syncTimer = setTimeout(function () { syncNow({ silent: true }).catch(function () {}); }, delay == null ? 1500 : delay); }\n\n  async function seedAll() {\n    var ts = nowIso(), list = outbox();\n    for (var name in STORES) {\n      if (!Object.prototype.hasOwnProperty.call(STORES, name)) continue;\n      var arr = STORES[name]();\n      if (Array.isArray(arr)) { for (var i = 0; i < arr.length; i++) { var rec = arr[i]; if (!rec || rec.id == null) continue; var payload = JSON.parse(JSON.stringify(rec)); payload.__ts = ts; payload.__dev = cfg.deviceId; payload.__role = cfg.role || \'member\'; list.push({ opId: newOpId(), store: name, entityId: String(rec.id), kind: \'upsert\', ts: ts, payload: payload, deviceRole: cfg.role || \'member\' }); } }\n      else if (arr && typeof arr === \'object\') { list.push({ opId: newOpId(), store: name, entityId: \'__object__\', kind: \'upsert\', ts: ts, payload: JSON.parse(JSON.stringify(arr)), deviceRole: cfg.role || \'member\' }); }\n    }\n    saveOutbox(list); snapshot = takeSnapshot();\n  }\n\n  async function pair() {\n    var nameEl = document.getElementById(\'syncDeviceNameInput\'); var codeEl = document.getElementById(\'syncCodeInput\');\n    var name = (nameEl && nameEl.value.trim()) || cfg.deviceName; var code = (codeEl && codeEl.value.replace(/\\D/g, \'\')) || \'\';\n    if (code && code.length !== 6) { showToast(\'كود الاقتران يجب أن يكون 6 أرقام\', \'error\'); return; }\n    renderStatus(\'جارٍ الربط...\');\n    try {\n      var platform = \'web\'; try { if (window.AndroidBridge && window.AndroidBridge.getPlatform && window.AndroidBridge.getPlatform() === \'android\') platform = \'android\'; } catch (e) {}\n      var res = await api(\'/api/pair\', \'POST\', { deviceName: name, platform: platform, code: code }, true);\n      cfg.token = res.token || \'\'; cfg.deviceId = res.deviceId || \'\'; cfg.workspaceId = res.workspaceId || \'\'; cfg.deviceName = name; cfg.cursor = 0; cfg.enabled = true; cfg.role = res.role || \'member\';\n      lsSet(\'syncToken\', cfg.token); lsSet(\'syncDeviceId\', cfg.deviceId); lsSet(\'syncWorkspaceId\', cfg.workspaceId); lsSet(\'syncDeviceName\', name); lsSet(\'syncCursor\', \'0\'); lsSet(\'syncEnabled\', \'1\'); lsSet(\'syncRole\', cfg.role);\n      snapshot = takeSnapshot();\n      if (res.pairCode) { await seedAll(); await syncNow({ snapshot: true }); showToast(\'✅ تم إنشاء مساحة مزامنة — كود إضافة جهاز آخر: \' + res.pairCode, \'success\'); }\n      else { await syncNow({ snapshot: true }); showToast(\'✅ تم ربط هذا الجهاز بالمزامنة\', \'success\'); }\n      renderCard();\n    } catch (e) {\n      var msg = e.status === 404 ? \'كود غير صحيح\' : e.status === 410 ? \'الكود منتهي — اطلب كوداً جديداً\' : e.status === 429 ? (\'محاولات كثيرة — حاول بعد \' + Math.max(1, Math.ceil(((e.data && e.data.retryAfter) || 60) / 60)) + \' دقيقة\') : (e.message || e);\n      renderStatus(\'فشل الربط: \' + msg, true); showToast(\'تعذّر الربط: \' + msg, \'error\');\n    }\n  }\n\n  async function newCode() { if (!cfg.token) return; try { var res = await api(\'/api/pair/code\', \'POST\', {}); showToast(\'🔑 كود إضافة جهاز آخر: \' + res.pairCode + \' (صالح 24 ساعة)\', \'success\'); var info = document.getElementById(\'syncInfo\'); if (info) info.textContent = \'كود الجهاز الجديد: \' + res.pairCode; } catch (e) { showToast(\'تعذّر إنشاء الكود: \' + (e.message || e), \'error\'); } }\n  function unpair() { cfg.enabled = false; cfg.token = \'\'; cfg.deviceId = \'\'; cfg.workspaceId = \'\'; cfg.cursor = 0; cfg.role = \'member\'; lsSet(\'syncEnabled\', \'0\'); lsSet(\'syncToken\', \'\'); lsSet(\'syncDeviceId\', \'\'); lsSet(\'syncWorkspaceId\', \'\'); lsSet(\'syncCursor\', \'0\'); lsSet(\'syncRole\', \'member\'); saveOutbox([]); snapshot = takeSnapshot(); renderCard(); showToast(\'تم فصل الجهاز عن المزامنة (بياناتك المحلية لم تُمسّ)\'); }\n  function openDashboard() { if (!cfg.enabled || !cfg.token) { showToast(\'اربط الجهاز أولاً\', \'error\'); return; } var base = cfg.url.replace(/\\/+$/, \'\'); var url = base + \'/dashboard?token=\' + encodeURIComponent(cfg.token) + \'&base=\' + encodeURIComponent(base); try { if (window.AndroidBridge && window.AndroidBridge.openExternal) { window.AndroidBridge.openExternal(url); return; } } catch (e) {} window.open(url, \'_blank\'); }\n\n  function cardHtml() {\n    return \'\' +\n      \'<div class="card" id="syncCard">\' +\n      \'  <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;"><span style="font-size:1.3rem;">☁️</span><strong style="flex:1;">المزامنة والنسخ السحابي</strong><span id="syncStatusBadge" style="font-size:0.75rem;font-weight:700;padding:3px 8px;border-radius:20px;background:var(--background);color:var(--text-muted);">غير مربوطة</span></div>\' +\n      \'  <p style="color:var(--text-muted);font-size:0.8rem;margin:0 0 10px;">يرفع أي تغيير تلقائيًا للسحابة ويزامن الأجهزة الأخرى. يعمل أيضًا بشكل دوري في الخلفية عند إغلاق التطبيق (Android).</p>\' +\n      \'  <div id="syncPairBox">\' +\n      \'    <input type="text" id="syncDeviceNameInput" placeholder="اسم هذا الجهاز (مثال: كاشير 1)" maxlength="40" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.88rem;box-sizing:border-box;background:var(--card-bg);color:var(--text-main);margin-bottom:8px;">\' +\n      \'    <input type="text" id="syncCodeInput" inputmode="numeric" maxlength="6" placeholder="كود الاقتران (اتركه فارغاً لإنشاء مساحة جديدة)" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.88rem;box-sizing:border-box;background:var(--card-bg);color:var(--text-main);text-align:center;letter-spacing:3px;margin-bottom:8px;">\' +\n      \'    <button type="button" class="btn btn-success" style="width:100%;" onclick="window.__syncPair()">🔗 ربط / إنشاء مساحة مزامنة</button>\' +\n      \'  </div>\' +\n      \'  <div id="syncPairedBox" style="display:none;">\' +\n      \'    <div style="font-size:0.82rem;">الجهاز مربوط: <strong id="syncWho"></strong></div>\' +\n      \'    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">\' +\n      \'      <button type="button" class="btn-sm btn-outline" style="width:auto;" onclick="window.__syncNow()">🔄 مزامنة الآن</button>\' +\n      \'      <button type="button" class="btn-sm btn-outline" style="width:auto;" onclick="window.__syncNewCode()">🔑 كود جهاز جديد</button>\' +\n      \'      <button type="button" class="btn-sm btn-outline" style="width:auto;" onclick="window.__syncOpenDashboard()">🖥️ لوحة التحكم</button>\' +\n      \'      <button type="button" class="btn-sm" style="width:auto;background:var(--danger);color:#fff;" onclick="window.__syncUnpair()">⏏️ فصل الجهاز</button>\' +\n      \'    </div>\' +\n      \'    <div id="syncInfo" style="font-size:0.78rem;color:var(--text-muted);margin-top:8px;"></div>\' +\n      \'  </div></div>\';\n  }\n\n  function renderStatus(extra, isError) {\n    var badge = document.getElementById(\'syncStatusBadge\'); var info = document.getElementById(\'syncInfo\'); if (!badge) return;\n    var pending = outboxCount();\n    if (!cfg.token) { badge.textContent = \'غير مربوطة\'; badge.style.background = \'var(--background)\'; badge.style.color = \'var(--text-muted)\'; return; }\n    if (extra) { badge.textContent = extra; badge.style.background = isError ? \'var(--danger-light, #fee2e2)\' : \'var(--background)\'; badge.style.color = isError ? \'var(--danger)\' : \'var(--text-muted)\'; }\n    else { badge.textContent = pending ? (\'معلّق: \' + pending) : \'متصلة\'; badge.style.background = pending ? \'rgba(245,158,11,0.15)\' : \'var(--success-light, #dcfce7)\'; badge.style.color = pending ? \'#b45309\' : \'var(--success)\'; }\n    if (info) { var last = ls(\'syncLastAt\', \'\'); info.textContent = (last ? \'آخر مزامنة: \' + new Date(last).toLocaleString(\'ar-EG-u-nu-latn\') : \'لم تتم مزامنة بعد\') + (pending ? \' • \' + pending + \' تغيير بانتظار الرفع\' : \'\') + (cfg.role === \'admin\' ? \' • مدير\' : \'\'); }\n  }\n\n  function renderCard() {\n    var pairBox = document.getElementById(\'syncPairBox\'); var pairedBox = document.getElementById(\'syncPairedBox\'); var who = document.getElementById(\'syncWho\'); var nameInput = document.getElementById(\'syncDeviceNameInput\');\n    if (!pairBox || !pairedBox) return;\n    var paired = !!cfg.token; pairBox.style.display = paired ? \'none\' : \'\'; pairedBox.style.display = paired ? \'\' : \'none\';\n    if (nameInput && !nameInput.value) nameInput.value = cfg.deviceName;\n    if (who) who.textContent = cfg.deviceName + (cfg.workspaceId ? \' • مساحة \' + cfg.workspaceId.slice(0, 8) : \'\') + (cfg.role === \'admin\' ? \' • مدير\' : \'\');\n    renderStatus();\n  }\n\n  function mountCard() {\n    var settings = document.getElementById(\'settings\'); if (!settings || document.getElementById(\'syncCard\')) return !!document.getElementById(\'syncCard\');\n    var heads = settings.querySelectorAll(\'h2\'); var target = null; for (var i = 0; i < heads.length; i++) { if ((heads[i].textContent || \'\').indexOf(\'النسخ الاحتياطي\') !== -1) { target = heads[i]; break; } }\n    var holder = document.createElement(\'div\'); holder.innerHTML = cardHtml(); var card = holder.firstElementChild; if (!card) return false;\n    if (target && target.parentNode === settings) settings.insertBefore(card, target); else settings.insertBefore(card, settings.firstChild);\n    renderCard(); return true;\n  }\n\n  function patchSaveData() {\n    if (typeof window.saveData !== \'function\' || window.__syncSavePatched) return !!window.__syncSavePatched;\n    window.__syncSavePatched = true; var original = window.saveData;\n    window.saveData = function () {\n      var result = original.apply(this, arguments);\n      var after = function (value) { if (cfg.enabled && cfg.token) { try { if (applying) { snapshot = takeSnapshot(); snapshotReady = true; } else if (snapshotReady) { collectChanges(); renderStatus(); } } catch (e) { console.warn(\'sync diff:\', e); } if (snapshotReady) scheduleSync(); } return value; };\n      if (result && typeof result.then === \'function\') return result.then(after); return after(result);\n    }; return true;\n  }\n\n  window.__syncPair = pair; window.__syncNow = function () { syncNow({ snapshot: true }); }; window.__syncNewCode = newCode; window.__syncUnpair = unpair; window.__syncOpenDashboard = openDashboard;\n  window.__syncBackgroundTick = function () { if (cfg.enabled && cfg.token) return syncNow({ silent: true, snapshot: false }); };\n  window.__syncPushSnapshot = function () { return pushSnapshot(true); };\n  window.__syncGetConfig = function () { return { enabled: cfg.enabled, url: cfg.url, token: cfg.token, deviceId: cfg.deviceId, workspaceId: cfg.workspaceId, role: cfg.role, cursor: cfg.cursor, outbox: outboxCount() }; };\n\n  function boot() {\n    if (!patchSaveData()) { setTimeout(boot, 500); return; }\n    mountCard();\n    var startSync = function () {\n      if (!cfg.enabled || !cfg.token) return;\n      setTimeout(function () { if (snapshotReady) syncNow({ silent: true }).catch(function () {}); }, 3000);\n      setInterval(function () { if (cfg.enabled && cfg.token && snapshotReady) syncNow({ silent: true }).catch(function () {}); }, 45000);\n      setInterval(function () { if (cfg.enabled && cfg.token && snapshotReady) pushSnapshot(false).catch(function () {}); }, 10 * 60 * 1000);\n    };\n    var finishBoot = function (snap) { snapshot = snap || takeSnapshot(); snapshotReady = true; startSync(); renderStatus(); };\n    if (typeof takeSnapshotAsync === \'function\') {\n      setTimeout(function () { takeSnapshotAsync().then(finishBoot).catch(function () { finishBoot(null); }); }, 1200);\n    } else {\n      setTimeout(function () { finishBoot(takeSnapshot()); }, 1200);\n    }\n    window.addEventListener(\'online\', function () { if (cfg.enabled && cfg.token && snapshotReady) syncNow({ silent: true }).catch(function () {}); });\n    document.addEventListener(\'visibilitychange\', function () { if (!document.hidden && cfg.enabled && cfg.token && snapshotReady) syncNow({ silent: true }).catch(function () {}); });\n  }\n  if (document.readyState === \'loading\') document.addEventListener(\'DOMContentLoaded\', function () { setTimeout(boot, 300); }); else setTimeout(boot, 300);\n})();';
  html = html.slice(0, si) + syncReplacement + html.slice(se + 5);
})();

/* ------------------------------------------------------------------ */
/* Phase 2هـ: acknowledge-based outbox retention. The deployed worker  */
/* deduplicates by op_id; a partial accept is retried, never discarded. */
/* ------------------------------------------------------------------ */
function patchPhaseTwoOutboxAck(input) {
  let out = input;
  const helperAnchor = "  function lsSet(key, val) { try { localStorage.setItem(key, String(val)); } catch (e) {} }\n";
  if (out.indexOf(helperAnchor) < 0) throw new Error('phase2 outbox helper anchor missing');
  out = out.replace(helperAnchor, helperAnchor + [
    "  var SYNC_FAIL_KEY = 'syncFailures';",
    '  function recordSyncFailure(reason, sent, accepted) {',
    '    try {',
    "      var list = JSON.parse(ls(SYNC_FAIL_KEY, '[]'));",
    '      if (!Array.isArray(list)) list = [];',
    '      list.push({ at: nowIso(), reason: String(reason), sent: sent, accepted: accepted });',
    '      if (list.length > 100) list = list.slice(-100);',
    '      lsSet(SYNC_FAIL_KEY, JSON.stringify(list));',
    '    } catch (e) { /* logging must never lose the outbox */ }',
    '  }',
    ''
  ].join('\n'));

  const pushFrom = [
    "      await api('/api/ops', 'POST', { ops: batch });",
    '      pending = outbox().slice(batch.length); saveOutbox(pending); renderStatus();'
  ].join('\n');
  const pushTo = [
    "      var res = await api('/api/ops', 'POST', { ops: batch });",
    "      var accepted = res && typeof res.accepted === 'number' ? res.accepted : -1;",
    '      if (accepted !== batch.length) {',
    "        recordSyncFailure('partial_accept', batch.length, accepted);",
    '        var all = outbox();',
    '        var bumped = all.slice(0, batch.length).map(function (o) {',
    "          o.__phase2Attempts = (Number(o.__phase2Attempts) || 0) + 1; return o;",
    '        });',
    '        saveOutbox(bumped.concat(all.slice(batch.length)));',
    '        renderStatus("إرسال جزئي — سيُعاد المحاولة", true);',
    '        break;',
    '      }',
    '      pending = outbox().slice(batch.length); saveOutbox(pending); renderStatus();'
  ].join('\n');
  if (out.indexOf(pushFrom) < 0) throw new Error('phase2 outbox push anchor missing');
  out = out.replace(pushFrom, pushTo);

  const catchFrom = "    } catch (e) { renderStatus('تعذّرت: ' + (e.message || e), true); if (!opts.silent) console.warn('syncNow', e); }";
  const catchTo = "    } catch (e) { recordSyncFailure('sync_error', 0, -1); renderStatus('تعذّرت: ' + (e.message || e), true); if (!opts.silent) console.warn('syncNow', e); }";
  if (out.indexOf(catchFrom) < 0) throw new Error('phase2 sync catch anchor missing');
  out = out.replace(catchFrom, catchTo);
  return out;
}
try { html = patchPhaseTwoOutboxAck(html); } catch (e) { throw new Error('critical patch failed: patchPhaseTwoOutboxAck — ' + e.message); }

/* ------------------------------------------------------------------ */
/* الخزنة المشفّرة: رموز المزامنة وGoogle Drive لم تعد نصاً صريحاً.     */
/* يجب انتظار جهوزية الخزنة قبل قراءة الرمز وإقلاع المزامنة.            */
/* ------------------------------------------------------------------ */
function patchSecureTokenBoot(input) {
  let out = input;
  const bootFrom = [
    '  function boot() {',
    '    if (!patchSaveData()) { setTimeout(boot, 500); return; }'
  ].join('\n');
  const bootTo = [
    '  function boot() {',
    '    // الرموز مشفّرة في الخزنة: ننتظر جهوزيتها قبل قراءة الرمز.',
    '    var __tokenReady = window.__secureTokenReady;',
    "    if (__tokenReady && typeof __tokenReady.then === 'function' && !window.__syncTokenHydrated) {",
    '      window.__syncTokenHydrated = true;',
    '      __tokenReady.then(function () {',
    "        cfg.token = ls('syncToken', '');",
    '        boot();',
    '      }).catch(function () { boot(); });',
    '      return;',
    '    }',
    '    if (!patchSaveData()) { setTimeout(boot, 500); return; }'
  ].join('\n');
  if (out.indexOf(bootFrom) < 0) throw new Error('secure token boot anchor missing');
  out = out.replace(bootFrom, bootTo);
  return out;
}
try { html = patchSecureTokenBoot(html); } catch (e) { throw new Error('critical patch failed: patchSecureTokenBoot — ' + e.message); }

/* ------------------------------------------------------------------ */
/* تقليم الخادم: عندها يعيد pullAll طلب resyncRequired، فنستعيد أحدث    */
/* نسخة كاملة ثم نتابع من prunedThrough بدل مؤشر قديم.                  */
/* ------------------------------------------------------------------ */
function patchSyncResync(input) {
  let out = input;
  const cursorAnchor = '  function persistCursor() { lsSet(\'syncCursor\', cfg.cursor); }';
  if (out.indexOf(cursorAnchor) < 0) throw new Error('sync cursor anchor missing');
  const helpers = cursorAnchor + [
    '',
    '  function applyFullSnapshotPayload(payload) {',
    "    if (!payload || typeof payload !== 'object') return false;",
    '    for (var name in STORES) {',
    '      if (!Object.prototype.hasOwnProperty.call(STORES, name)) continue;',
    '      if (!Object.prototype.hasOwnProperty.call(payload, name)) continue;',
    '      var target = STORES[name]();',
    '      var incoming = payload[name];',
    '      if (Array.isArray(target) && Array.isArray(incoming)) {',
    '        target.length = 0;',
    '        for (var i = 0; i < incoming.length; i++) target.push(incoming[i]);',
    '      } else if (target && typeof target === \'object\' && !Array.isArray(target)',
    "          && incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {",
    '        Object.keys(target).forEach(function (k) { delete target[k]; });',
    '        for (var k2 in incoming) { if (Object.prototype.hasOwnProperty.call(incoming, k2)) target[k2] = incoming[k2]; }',
    '      }',
    '    }',
    '    try {',
    "      if (Object.prototype.hasOwnProperty.call(payload, 'openingCapital') && typeof openingCapital !== 'undefined') openingCapital = Number(payload.openingCapital) || 0;",
    '    } catch (e) { }',
    '    try {',
    "      if (payload.periodLockDate != null) lsSet('periodLockDate', String(payload.periodLockDate));",
    '    } catch (e) { }',
    '    return true;',
    '  }',
    '',
    '  async function resyncFromSnapshot(page) {',
    "    if (outboxCount() > 0) throw new Error('توجد تغييرات غير مرفوعة — تعذّرت إعادة المزامنة الآمنة');",
    "    var res = await api('/api/snapshot/latest', 'GET');",
    '    var snap = res && res.snapshot;',
    "    if (!snap || !snap.payload) throw new Error('لا توجد نسخة كاملة على الخادم — تعذّرت إعادة المزامنة');",
    '    applying = true;',
    '    try {',
    '      applyFullSnapshotPayload(snap.payload);',
    "      try { if (typeof window.saveData === 'function') await window.saveData(); } catch (e) { }",
    '    } finally { applying = false; }',
    '    cfg.cursor = Number(page && page.prunedThrough) || 0;',
    '    persistCursor();',
    '    snapshot = takeSnapshot();',
    '    refreshCurrentPage();',
    "    showToast('🔄 استُعيدت أحدث نسخة كاملة بعد تقليم الخادم', 'success');",
    '    return true;',
    '  }'
  ].join('\n');
  out = out.replace(cursorAnchor, helpers);

  const pullFrom = "      var page = await api('/api/ops?since=' + cfg.cursor + '&limit=500', 'GET');\n      var ops = (page && page.ops) || [];";
  const pullTo = [
    "      var page = await api('/api/ops?since=' + cfg.cursor + '&limit=500', 'GET');",
    '      if (page && page.resyncRequired) {',
    '        await resyncFromSnapshot(page);',
    '        anyChanged = true;',
    '        continue;',
    '      }',
    '      var ops = (page && page.ops) || [];'
  ].join('\n');
  if (out.indexOf(pullFrom) < 0) throw new Error('sync pull resync anchor missing');
  out = out.replace(pullFrom, pullTo);
  return out;
}
try { html = patchSyncResync(html); } catch (e) { throw new Error('critical patch failed: patchSyncResync — ' + e.message); }

function patchDriveTokenHydration(input) {
  let out = input;
  const from = [
    "    let driveToken = localStorage.getItem('driveToken') || null;",
    "    let driveFileId = localStorage.getItem('driveFileId') || null;",
    "    let driveTokenExpiry = parseInt(localStorage.getItem('driveTokenExpiry') || '0', 10) || 0;"
  ].join('\n');
  const to = from + [
    '',
    '    // على الويب تُهيّأ الخزنة بعد تحميل السكربت: حدّث الرمز عند جهوزيتها.',
    '    try {',
    "        if (window.__secureTokenReady && typeof window.__secureTokenReady.then === 'function') {",
    '            window.__secureTokenReady.then(function () {',
    "                var __driveFresh = localStorage.getItem('driveToken');",
    '                if (__driveFresh && __driveFresh !== driveToken) {',
    '                    driveToken = __driveFresh;',
    '                    try { updateDriveUI(); } catch (e) { }',
    '                }',
    '            }).catch(function () { });',
    '        }',
    '    } catch (e) { }'
  ].join('\n');
  if (out.indexOf(from) < 0) {
    const crlfFrom = from.replace(/\n/g, '\r\n');
    const crlfTo = to.replace(/\n/g, '\r\n');
    if (out.indexOf(crlfFrom) >= 0) return out.replace(crlfFrom, crlfTo);
    const at = out.indexOf('let driveToken = localStorage.getItem');
    throw new Error('drive token hydration anchor missing at=' + at);
  }
  out = out.replace(from, to);
  return out;
}
try { html = patchDriveTokenHydration(html); } catch (e) { throw new Error('critical patch failed: patchDriveTokenHydration — ' + e.message); }

// Accelerated partial repayment and early final settlement (generated bundle only).
try { html = patchInstallmentEarlySettlement(html); } catch (e) { console.log('patchInstallmentEarlySettlement skipped: ' + e.message); }

// Startup fix: render active page after data loads (prevents blank dashboard on launch)
html = html.replace(
  "initializeData().then(() => {\r\n        try { purgeExpiredRecycleBin(); } catch (e) { /* تجاهل */ }\r\n        try { renderRecycleBinCount(); } catch (e) { /* تجاهل */ }\r\n    });",
  "function repairAccountOpeningBalances() {\r\n        var KEY = '__account_opening_balance_v1__';\r\n        try { if (localStorage.getItem(KEY)) return 0; } catch (e) { }\r\n        var changed = 0;\r\n        try {\r\n            var post = BusinessLogic.postTransaction.bind(BusinessLogic);\r\n            accounts.forEach(function (a) {\r\n                if (!a || !(Number(a.balance) > 0)) return;\r\n                var exists = transactions.some(function (t) { return t && t.sourceType === 'account_opening' && String(t.sourceId) === String(a.id); });\r\n                if (exists) return;\r\n                var t = post({ type: 'opening_balance', amount: Number(a.balance), accountId: a.id, notes: 'رصيد افتتاحي — ' + (a.name || ''), sourceType: 'account_opening', sourceId: String(a.id), operationType: 'create', date: a.createdAt || new Date().toISOString() });\r\n                if (t) changed += 1;\r\n            });\r\n            if (changed) saveData();\r\n        } catch (e) { console.warn('account opening backfill failed', e); }\r\n        try { localStorage.setItem(KEY, '1'); } catch (e) { }\r\n        window.__accountOpeningRepairCount = changed;\r\n        return changed;\r\n    }\r\n\r\n    initializeData().then(() => {\r\n        try { purgeExpiredRecycleBin(); } catch (e) { /* تجاهل */ }\r\n        try { renderRecycleBinCount(); } catch (e) { /* تجاهل */ }\r\n        try { if (typeof repairSplitLegAccounts === 'function') repairSplitLegAccounts(); } catch (e) { console.warn('split leg repair failed', e); }\r\n        try { repairAccountOpeningBalances(); } catch (e) { console.warn('account opening repair failed', e); }\r\n        try { var __ap = document.querySelector('.page.active-page'); if (__ap && typeof renderPageById === 'function') renderPageById(__ap.id); } catch (e) { console.warn('initial render failed', e); }\r\n    });"
);

if (html.indexOf('function repairAccountOpeningBalances() {') === -1) {
  html = repOnce(html, '    function getNextContractNo() {',
`    function repairAccountOpeningBalances() {
        var KEY = '__account_opening_balance_v1__';
        try { if (localStorage.getItem(KEY)) return 0; } catch (e) { }
        try { localStorage.setItem(KEY, '1'); } catch (e) { }
        return 0;
    }

    function getNextContractNo() {`,
    'account opening repair insert');
  html = repOnce(html, '    initializeData().then(() => {',
`    initializeData().then(() => {
        try { repairAccountOpeningBalances(); } catch (e) { console.warn('account opening repair failed', e); }
        try { var __ap = document.querySelector('.page.active-page'); if (__ap && typeof renderPageById === 'function') renderPageById(__ap.id); } catch (e) { console.warn('initial render failed', e); }`,
    'account opening repair call');
}

/* ------------------------------------------------------------------ */
/* Accounting Phase 1a: double-entry stores + engine. Generated bundle  */
/* only — app_fixed.html is never modified. Kept after phase1 patches so */
/* their exact anchors (saveData / APPEND_ONLY) stay intact.             */
/* ------------------------------------------------------------------ */
function patchAccountingStores(input) {
  let s = input;
  const ADD = 'chartOfAccounts, journalEntries, journalLines, generalLedger, glMeta';

  // 1) in-memory declarations (localStorage first, same pattern as settlement stores)
  s = repOnce(s,
    "    let settlementLedger = safeParse(localStorage.getItem('settlementLedger'), []);",
    "    let settlementLedger = safeParse(localStorage.getItem('settlementLedger'), []);\n" +
    "    // ===== المحاسبة المزدوجة (1أ): مخازن جديدة — البيانات القديمة لا تُمسّ =====\n" +
    "    let chartOfAccounts = safeParse(localStorage.getItem('chartOfAccounts'), []);\n" +
    "    let journalEntries = safeParse(localStorage.getItem('journalEntries'), []);\n" +
    "    let journalLines = safeParse(localStorage.getItem('journalLines'), []);\n" +
    "    let generalLedger = safeParse(localStorage.getItem('generalLedger'), []);\n" +
    "    let glMeta = safeParse(localStorage.getItem('glMeta'), []);\n" +
    "    if (!Array.isArray(chartOfAccounts)) chartOfAccounts = [];\n" +
    "    if (!Array.isArray(journalEntries)) journalEntries = [];\n" +
    "    if (!Array.isArray(journalLines)) journalLines = [];\n" +
    "    if (!Array.isArray(generalLedger)) generalLedger = [];\n" +
    "    if (!Array.isArray(glMeta)) glMeta = [];",
    'gl1a declarations');

  // 2) IndexedDB version + store list
  s = repOnce(s, '    const DB_VERSION = 7;', '    const DB_VERSION = 8;', 'gl1a db version');
  s = repOnce(s,
    "    const STORE_NAMES = ['products', 'merchants', 'transactions', 'installments', 'msgTemplates', 'merchantSales', 'merchantPayments', 'merchantPurchases', 'merchantPaymentsOut', 'partners', 'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses', 'auditLog', 'expenseCategories', 'incomeCategories'];",
    "    const STORE_NAMES = ['products', 'merchants', 'transactions', 'installments', 'msgTemplates', 'merchantSales', 'merchantPayments', 'merchantPurchases', 'merchantPaymentsOut', 'partners', 'accounts', 'stockMovements', 'arabonSales', 'employees', 'recurringExpenses', 'auditLog', 'expenseCategories', 'incomeCategories', 'chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta'];",
    'gl1a store names');

  // 3) IDB name -> global mapping
  s = repOnce(s,
    "        else if (name === 'incomeCategories') incomeCategories = Array.isArray(data) && data[0] && Array.isArray(data[0].items) ? data[0].items : data;\n    }",
    "        else if (name === 'incomeCategories') incomeCategories = Array.isArray(data) && data[0] && Array.isArray(data[0].items) ? data[0].items : data;\n" +
    "        else if (name === 'chartOfAccounts') chartOfAccounts = data;\n" +
    "        else if (name === 'journalEntries') journalEntries = data;\n" +
    "        else if (name === 'journalLines') journalLines = data;\n" +
    "        else if (name === 'generalLedger') generalLedger = data;\n" +
    "        else if (name === 'glMeta') glMeta = data;\n    }",
    'gl1a assignData');

  // 4) atomic IDB payload
  s = repOnce(s,
    '        const allData = { products, merchants, transactions, installments, msgTemplates, merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, employees, recurringExpenses, auditLog, expenseCategories, incomeCategories };',
    '        const allData = { products, merchants, transactions, installments, msgTemplates, merchantSales, merchantPayments, merchantPurchases, merchantPaymentsOut, partners, accounts, stockMovements, arabonSales, employees, recurringExpenses, auditLog, expenseCategories, incomeCategories, ' + ADD + ' };',
    'gl1a allData');

  // 5) startup load (IDB fallback loop already iterates STORE_NAMES)
  s = repOnce(s,
    "        incomeCategories = safeParse(localStorage.getItem('incomeCategories'), []);",
    "        incomeCategories = safeParse(localStorage.getItem('incomeCategories'), []);\n" +
    "        chartOfAccounts = safeParse(localStorage.getItem('chartOfAccounts'), []);\n" +
    "        journalEntries = safeParse(localStorage.getItem('journalEntries'), []);\n" +
    "        journalLines = safeParse(localStorage.getItem('journalLines'), []);\n" +
    "        generalLedger = safeParse(localStorage.getItem('generalLedger'), []);\n" +
    "        glMeta = safeParse(localStorage.getItem('glMeta'), []);",
    'gl1a initializeData');

  // 6) localStorage mirrors — after IDB-first await (phase1 invariant preserved)
  s = repOnce(s,
    "        lsSet('settlementLedger', JSON.stringify(settlementLedger));",
    "        lsSet('settlementLedger', JSON.stringify(settlementLedger));\n" +
    "        lsSet('chartOfAccounts', JSON.stringify(chartOfAccounts));\n" +
    "        lsSet('journalEntries', JSON.stringify(journalEntries));\n" +
    "        lsSet('journalLines', JSON.stringify(journalLines));\n" +
    "        lsSet('generalLedger', JSON.stringify(generalLedger));\n" +
    "        lsSet('glMeta', JSON.stringify(glMeta));",
    'gl1a save mirrors');

  // 7) snapshots (undo/auto backup / recycle bin)
  s = repOnce(s,
    '                settlementLedger: __cloneDeep(settlementLedger),',
    '                settlementLedger: __cloneDeep(settlementLedger),\n' +
    '                chartOfAccounts: __cloneDeep(chartOfAccounts),\n' +
    '                journalEntries: __cloneDeep(journalEntries),\n' +
    '                journalLines: __cloneDeep(journalLines),\n' +
    '                generalLedger: __cloneDeep(generalLedger),\n' +
    '                glMeta: __cloneDeep(glMeta),',
    'gl1a snapshotAll');
  s = repOnce(s,
    '        settlementLedger = s.settlementLedger || [];',
    '        settlementLedger = s.settlementLedger || [];\n' +
    '        chartOfAccounts = Array.isArray(s.chartOfAccounts) ? s.chartOfAccounts : [];\n' +
    '        journalEntries = Array.isArray(s.journalEntries) ? s.journalEntries : [];\n' +
    '        journalLines = Array.isArray(s.journalLines) ? s.journalLines : [];\n' +
    '        generalLedger = Array.isArray(s.generalLedger) ? s.generalLedger : [];\n' +
    '        glMeta = Array.isArray(s.glMeta) ? s.glMeta : [];',
    'gl1a restoreAllSnap');

  // 8) مسارات النسخ الاحتياطي في app_fixed.html — الصيغ الفعلية بعد حقنة التسويات.
  //    كلها تحمل البادئة: expenseCategories, incomeCategories, auditLog,
  //    settlementEvents, settlementLedger ... ثم تختلف النهاية:
  //      ×3  buildBackupPayload / نافذة الرفع اليدوي / preRestoreBackup -> stocktakeSessions, voidLog
  //      ×1  نسخة autoBackup_last (كل 5 دقائق)                          -> };
  //      ×1  buildDriveBackup                                           -> سطر جديد ثم };
  //    المرساة القديمة «plain backup» (بلا auditLog) لم تعد لها صيغة في المصدر،
  //    فكانت تتخطّى بصمت وتترك مسارًا بلا حقول GL. استُبدلت بثلاث مطابقات
  //    صارمة (تفشل البناء عند انزياح أي صيغة) + بوابة عدّ في نهاية القسم.
  const backupHead = 'expenseCategories, incomeCategories, auditLog, settlementEvents, settlementLedger';
  s = repCount(s,
    backupHead + ', stocktakeSessions, voidLog',
    backupHead + ', ' + ADD + ', stocktakeSessions, voidLog',
    3, 'gl1a backup tails x3');
  s = repCount(s,
    backupHead + ' };',
    backupHead + ', ' + ADD + ' };',
    1, 'gl1a auto backup');
  s = repCount(s,
    backupHead + '\n        };',
    backupHead + ', ' + ADD + '\n        };',
    1, 'gl1a drive backup');

  // بوابة: عدد مسارات النسخ الاحتياطي في المصدر = عدد ما وصلت إليه حقول GL.
  const backupHeadGl = backupHead + ', chartOfAccounts, journalEntries, journalLines, generalLedger, glMeta';
  const nBackupTails = s.split(backupHead).length - 1;
  const nBackupTailsGl = s.split(backupHeadGl).length - 1;
  if (nBackupTails !== 5 || nBackupTailsGl !== 5) {
    throw new Error('gl1a backup coverage ' + nBackupTailsGl + '/' + nBackupTails + ' != 5 — مسار نسخ احتياطي بلا حقول GL');
  }

  // 9) import validation + assignment
  s = repOnce(s,
    "            'auditLog', 'expenseCategories', 'incomeCategories', 'stocktakeSessions', 'voidLog'];",
    "            'auditLog', 'expenseCategories', 'incomeCategories', 'chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta', 'stocktakeSessions', 'voidLog'];",
    'gl1a optional arrays');
  s = repOnce(s,
    '        voidLog = Array.isArray(data.voidLog) ? data.voidLog : [];',
    '        voidLog = Array.isArray(data.voidLog) ? data.voidLog : [];\n' +
    '        chartOfAccounts = Array.isArray(data.chartOfAccounts) ? data.chartOfAccounts : [];\n' +
    '        journalEntries = Array.isArray(data.journalEntries) ? data.journalEntries : [];\n' +
    '        journalLines = Array.isArray(data.journalLines) ? data.journalLines : [];\n' +
    '        generalLedger = Array.isArray(data.generalLedger) ? data.generalLedger : [];\n' +
    '        glMeta = Array.isArray(data.glMeta) ? data.glMeta : [];',
    'gl1a import assignment');

  // 10) clearAllData (voidLog intentionally untouched)
  s = repOnce(s,
    '            settlementLedger = [];\n            openingCapital = 0;',
    '            settlementLedger = [];\n' +
    '            chartOfAccounts = [];\n' +
    '            journalEntries = [];\n' +
    '            journalLines = [];\n' +
    '            generalLedger = [];\n' +
    '            glMeta = [];\n' +
    '            openingCapital = 0;',
    'gl1a clearAllData');

  // 11) cloud sync: new stores travel with the same outbox
  s = repOnce(s,
    "    settlementLedger: function () { return settlementLedger; }\n  };",
    "    settlementLedger: function () { return settlementLedger; },\n" +
    "    chartOfAccounts: function () { return chartOfAccounts; },\n" +
    "    journalEntries: function () { return journalEntries; },\n" +
    "    journalLines: function () { return journalLines; },\n" +
    "    generalLedger: function () { return generalLedger; },\n" +
    "    glMeta: function () { return glMeta; }\n  };",
    'gl1a sync stores');
  s = repOnce(s,
    "    settlementEvents: 1, settlementLedger: 1\n  };",
    "    settlementEvents: 1, settlementLedger: 1,\n" +
    "    journalEntries: 1, journalLines: 1, generalLedger: 1, glMeta: 1\n  };",
    'gl1a sync append-only');
  s = repOnce(s,
    '  var MASTER_PROTECTED = { products: 1, merchants: 1, installments: 1, accounts: 1, employees: 1 };',
    '  var MASTER_PROTECTED = { products: 1, merchants: 1, installments: 1, accounts: 1, employees: 1, chartOfAccounts: 1, glMeta: 1 };',
    'gl1a sync master protected');

  // 12) Phase 1ب: pass sale quantity to the journal bridge so COGS can be posted.
  const qtyAnchor = /(unitCost: this\.stockUnitCost\(p\),)(\r?\n)(\s*)(date: txnDate)/;
  if (!qtyAnchor.test(s)) throw new Error('gl1b sale qty anchor missing');
  s = s.replace(qtyAnchor, function (all, costLine, nl, indent, dateLine) {
    return costLine + nl + indent + 'qty: q,' + nl + indent + dateLine;
  });

  // 13) injected engine module (own <script>; not the ES settlement module marker)
  const glModule = `<script>
/* accounting-engine-1a: injected by prepare.js; app_fixed.html untouched */
(function () {
  'use strict';

  var GL_KEYS = ['chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta'];
  var seq = 0;

  function stores() {
    return {
      coa: (typeof chartOfAccounts !== 'undefined' && Array.isArray(chartOfAccounts)) ? chartOfAccounts : [],
      je: (typeof journalEntries !== 'undefined' && Array.isArray(journalEntries)) ? journalEntries : [],
      jl: (typeof journalLines !== 'undefined' && Array.isArray(journalLines)) ? journalLines : [],
      gl: (typeof generalLedger !== 'undefined' && Array.isArray(generalLedger)) ? generalLedger : [],
      meta: (typeof glMeta !== 'undefined' && Array.isArray(glMeta)) ? glMeta : []
    };
  }

  function pad(n, len) {
    var v = String(n);
    while (v.length < len) v = '0' + v;
    return v;
  }

  function uid(prefix) {
    seq += 1;
    return prefix + '-' + Date.now().toString(36) + '-' + seq.toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  // Decimal input -> integer minor units. String parsing avoids binary float drift.
  function decimalToMinor(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number' && !isFinite(value)) throw new Error('invalid_amount');
    var text = String(value).trim();
    if (!/^-?\\d+(\\.\\d+)?$/.test(text)) throw new Error('invalid_amount');
    var negative = text.charAt(0) === '-';
    if (negative) text = text.slice(1);
    var bits = text.split('.');
    var whole = bits[0];
    var frac = bits[1] || '';
    var extra = frac.slice(2);
    if (extra && /[^0]/.test(extra)) throw new Error('amount_precision');
    var cents = Number(whole) * 100 + Number((frac.slice(0, 2) + '00').slice(0, 2));
    if (!isFinite(cents)) throw new Error('invalid_amount');
    return negative ? -cents : cents;
  }

  function minorToAmount(minor) {
    return Number(minor || 0) / 100;
  }

  function entryNoFor(date) {
    var d = new Date(date);
    if (isNaN(d.getTime())) d = new Date();
    return 'JE-' + d.getUTCFullYear() + pad(d.getUTCMonth() + 1, 2) + pad(d.getUTCDate(), 2) + '-' + pad(seq + 1, 4);
  }

  function sourceKeyOf(opts) {
    if (opts.sourceKey) return String(opts.sourceKey);
    return String(opts.sourceType) + '|' + String(opts.sourceId) + '|' + String(opts.operationType || 'post');
  }

  function isOpening(row) {
    var st = String(row && row.sourceType || '');
    return st === 'opening' || st.indexOf('opening:') === 0;
  }

  function natureOf(code) {
    var wanted = String(code || '');
    var found = null;
    stores().coa.some(function (a) {
      if (a && String(a.code) === wanted) { found = a.nature; return true; }
      return false;
    });
    if (found === 'debit' || found === 'credit') return found;
    return /^(2|3|4)/.test(wanted) ? 'credit' : 'debit';
  }

  function signedMinor(row) {
    return natureOf(row.accountCode) === 'credit' ? (row.credit - row.debit) : (row.debit - row.credit);
  }

  // Legacy contract sales were posted only as cash receipts (cash dr / AR cr).
  // The missing sale and cost legs are posted once as an adjusting entry; old
  // entries are never rewritten. The same plan feeds reconciliation so the
  // adjustment is a documented GL source rather than an unexplained extra.
  var CONTRACT_CORRECTION_KEY = 'contract-sales-correction|legacy-credit-sales|v1';

  function contractReceivableSource(row) {
    var st = String((row && row.sourceType) || '');
    return st === 'installment' || st === 'installment_payment'
      || st === 'arabon' || st === 'arabon_payment'
      || /^legacy-transaction:(installment|installment_payment|arabon|arabon_payment)$/.test(st);
  }

  function isPostedCorrectionRow(row) {
    return !!row && String(row.sourceType || '') === 'contract-sales-correction'
      && String(row.sourceId || '') === 'legacy-credit-sales';
  }

  function contractSalesCorrectionPlan() {
    var s = stores();
    // Once posted, derive the expected amount from the adjustment itself. New
    // contract activity added later must not change this one-time correction.
    var postedRevenueMinor = 0;
    var postedCogsMinor = 0;
    var postedRows = 0;
    s.gl.forEach(function (row) {
      if (!isPostedCorrectionRow(row)) return;
      postedRows += 1;
      if (String(row.accountCode) === '115-AR') postedRevenueMinor += Number(row.debit) || 0;
      if (String(row.accountCode) === '511-COGS') postedCogsMinor += Number(row.debit) || 0;
    });
    if (postedRows > 0) {
      return {
        sourceType: 'contract-sales-correction',
        sourceId: 'legacy-credit-sales',
        operationType: 'v1',
        sourceKey: CONTRACT_CORRECTION_KEY,
        revenueMinor: postedRevenueMinor,
        cogsMinor: postedCogsMinor,
        rows: [
          { accountCode: '115-AR', debit: postedRevenueMinor, credit: 0 },
          { accountCode: '411-SAL', debit: 0, credit: postedRevenueMinor },
          { accountCode: '511-COGS', debit: postedCogsMinor, credit: 0 },
          { accountCode: '114-INV', debit: 0, credit: postedCogsMinor }
        ],
        date: new Date().toISOString()
      };
    }
    var arCreditMinor = 0;
    s.gl.forEach(function (row) {
      if (!row || String(row.accountCode) !== '115-AR' || !contractReceivableSource(row)) return;
      arCreditMinor += (Number(row.credit) || 0) - (Number(row.debit) || 0);
    });
    var outstandingMinor = 0;
    var cogsMinor = 0;
    try {
      (typeof installments !== 'undefined' && Array.isArray(installments) ? installments : []).forEach(function (i) {
        if (!i) return;
        outstandingMinor += decimalToMinor(i.remainingBalance);
        cogsMinor += decimalToMinor(i.unitCost);
      });
      (typeof arabonSales !== 'undefined' && Array.isArray(arabonSales) ? arabonSales : []).forEach(function (a) {
        if (!a) return;
        var remain = a.remainingAmount != null ? a.remainingAmount : a.remainingBalance;
        outstandingMinor += decimalToMinor(remain);
        cogsMinor += decimalToMinor(a.unitCost);
      });
    } catch (e) {
      return null;
    }
    var revenueMinor = arCreditMinor + outstandingMinor;
    if (revenueMinor <= 0 || cogsMinor <= 0) return null;
    return {
      sourceType: 'contract-sales-correction',
      sourceId: 'legacy-credit-sales',
      operationType: 'v1',
      sourceKey: CONTRACT_CORRECTION_KEY,
      revenueMinor: revenueMinor,
      cogsMinor: cogsMinor,
      rows: [
        { accountCode: '115-AR', debit: revenueMinor, credit: 0 },
        { accountCode: '411-SAL', debit: 0, credit: revenueMinor },
        { accountCode: '511-COGS', debit: cogsMinor, credit: 0 },
        { accountCode: '114-INV', debit: 0, credit: cogsMinor }
      ],
      date: new Date().toISOString()
    };
  }

  // العقد 6 أُنشئ بعد التصحيح التاريخي لمرة واحدة، فسُجّل مقدمه فقط دون قيد
  // البيع. القيد التصحيحي يعيد الذمة إلى أرصدة العقود ويُسجَّل بمصدر ثابت.
  var AR_GAP_CORRECTION_KEY = 'installment-ar-gap-correction|1795972464571|v1';
  var AR_GAP_CONTRACT_ID = '1795972464571';

  function isPostedArGapRow(row) {
    return !!row
      && String(row.sourceType || '') === 'installment-ar-gap-correction'
      && String(row.sourceId || '') === AR_GAP_CONTRACT_ID;
  }

  function arGapCorrectionPlan() {
    var s = stores();
    var postedDebit = 0, postedRows = 0;
    s.gl.forEach(function (row) {
      if (!isPostedArGapRow(row)) return;
      postedRows += 1;
      if (String(row.accountCode) === '115-AR') postedDebit += Number(row.debit) || 0;
    });
    if (postedRows > 0) {
      return {
        sourceType: 'installment-ar-gap-correction',
        sourceId: AR_GAP_CONTRACT_ID,
        operationType: 'v1',
        sourceKey: AR_GAP_CORRECTION_KEY,
        amountMinor: postedDebit,
        rows: [
          { accountCode: '115-AR', debit: postedDebit, credit: 0 },
          { accountCode: '411-SAL', debit: 0, credit: postedDebit }
        ],
        date: new Date().toISOString()
      };
    }
    var inst = null;
    try {
      (typeof installments !== 'undefined' && Array.isArray(installments) ? installments : []).forEach(function (i) {
        if (i && String(i.id) === AR_GAP_CONTRACT_ID) inst = i;
      });
    } catch (e) { return null; }
    if (!inst) return null;
    var remaining = 0;
    try { remaining = decimalToMinor(inst.remainingBalance); } catch (e) { return null; }
    var upfrontCredit = 0;
    s.gl.forEach(function (row) {
      if (!row || String(row.accountCode) !== '115-AR') return;
      if (String(row.sourceType || '') !== 'installment') return;
      if (String(row.sourceId || '').indexOf(AR_GAP_CONTRACT_ID) !== 0) return;
      if (String(row.operationType || '') !== 'upfront') return;
      upfrontCredit += Number(row.credit) || 0;
    });
    var amount = remaining + upfrontCredit;
    if (amount <= 0) return null;
    return {
      sourceType: 'installment-ar-gap-correction',
      sourceId: AR_GAP_CONTRACT_ID,
      operationType: 'v1',
      sourceKey: AR_GAP_CORRECTION_KEY,
      amountMinor: amount,
      rows: [
        { accountCode: '115-AR', debit: amount, credit: 0 },
        { accountCode: '411-SAL', debit: 0, credit: amount }
      ],
      date: new Date().toISOString()
    };
  }

  // المخزون اخصم وقت إنشاء العقد 6 بلا قيد تكلفة، تماماً كما في التصحيح
  // التاريخي. نضيف الزوج الناقص بسند مستقل حتى لا نعدّل القيد المنشور.
  var AR_GAP_COGS_CORRECTION_KEY = 'installment-ar-gap-cogs-correction|1795972464571|v1';

  function isPostedArGapCogsRow(row) {
    return !!row
      && String(row.sourceType || '') === 'installment-ar-gap-cogs-correction'
      && String(row.sourceId || '') === AR_GAP_CONTRACT_ID;
  }

  function arGapCogsCorrectionPlan() {
    var s = stores();
    var postedCogs = 0, postedRows = 0;
    s.gl.forEach(function (row) {
      if (!isPostedArGapCogsRow(row)) return;
      postedRows += 1;
      if (String(row.accountCode) === '511-COGS') postedCogs += Number(row.debit) || 0;
    });
    if (postedRows > 0) {
      return {
        sourceType: 'installment-ar-gap-cogs-correction',
        sourceId: AR_GAP_CONTRACT_ID,
        operationType: 'v1',
        sourceKey: AR_GAP_COGS_CORRECTION_KEY,
        amountMinor: postedCogs,
        rows: [
          { accountCode: '511-COGS', debit: postedCogs, credit: 0 },
          { accountCode: '114-INV', debit: 0, credit: postedCogs }
        ],
        date: new Date().toISOString()
      };
    }
    var inst = null;
    try {
      (typeof installments !== 'undefined' && Array.isArray(installments) ? installments : []).forEach(function (i) {
        if (i && String(i.id) === AR_GAP_CONTRACT_ID) inst = i;
      });
    } catch (e) { return null; }
    if (!inst) return null;
    var amount = 0;
    try { amount = decimalToMinor(inst.unitCost); } catch (e) { return null; }
    if (amount <= 0) return null;
    return {
      sourceType: 'installment-ar-gap-cogs-correction',
      sourceId: AR_GAP_CONTRACT_ID,
      operationType: 'v1',
      sourceKey: AR_GAP_COGS_CORRECTION_KEY,
      amountMinor: amount,
      rows: [
        { accountCode: '511-COGS', debit: amount, credit: 0 },
        { accountCode: '114-INV', debit: 0, credit: amount }
      ],
      date: new Date().toISOString()
    };
  }

  // Legacy opening-stock purchases carry the cash/bank account that paid for
  // them, but old GL credited capital instead of that account. The adjustment
  // below moves the wrong credit back to cash without rewriting old rows.
  var OPENING_STOCK_CAPITAL_CORRECTION_KEY = 'opening-stock-capital-correction|legacy-cash-funded|v1';

  function isPostedOpeningStockCapitalCorrectionRow(row) {
    return !!row && String(row.sourceType || '') === 'opening-stock-capital-correction'
      && String(row.sourceId || '') === 'legacy-cash-funded';
  }

  function openingStockCapitalCorrectionPlan() {
    var s = stores();
    var postedByAccount = {};
    var postedRows = 0;
    s.gl.forEach(function (row) {
      if (!isPostedOpeningStockCapitalCorrectionRow(row)) return;
      postedRows += 1;
      var code = String(row.accountCode || '');
      if (code.indexOf('ACC-') === 0) {
        postedByAccount[code] = (postedByAccount[code] || 0) + (Number(row.credit) || 0);
      }
    });
    if (postedRows > 0) {
      var postedCodes = Object.keys(postedByAccount).sort();
      var postedTotal = 0;
      postedCodes.forEach(function (code) { postedTotal += postedByAccount[code]; });
      var postedRowsOut = [{ accountCode: '311-CAP', debit: postedTotal, credit: 0 }];
      postedCodes.forEach(function (code) {
        postedRowsOut.push({ accountCode: code, debit: 0, credit: postedByAccount[code] });
      });
      return {
        sourceType: 'opening-stock-capital-correction',
        sourceId: 'legacy-cash-funded',
        operationType: 'v1',
        sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY,
        totalMinor: postedTotal,
        rows: postedRowsOut,
        date: new Date().toISOString()
      };
    }

    var txnBySourceId = {};
    try {
      (typeof transactions !== 'undefined' && Array.isArray(transactions) ? transactions : []).forEach(function (t) {
        if (t && t.sourceType === 'opening_stock' && t.sourceId != null) {
          txnBySourceId[String(t.sourceId)] = t;
        }
      });
    } catch (e) {
      return null;
    }
    var lineById = {};
    s.jl.forEach(function (l) { if (l) lineById[String(l.id)] = l; });
    var byAccount = {};
    s.je.forEach(function (e) {
      if (!e || String(e.sourceType || '') !== 'legacy-transaction:opening_stock') return;
      var capCredit = 0;
      (e.lineIds || []).forEach(function (id) {
        var l = lineById[String(id)];
        if (l && String(l.accountCode) === '311-CAP') capCredit += Number(l.credit) || 0;
      });
      if (!capCredit) return;
      var t = txnBySourceId[String(e.sourceId || '')];
      var accountId = t ? t.accountId : null;
      if (accountId == null && t && t.productId != null) {
        (typeof products !== 'undefined' && Array.isArray(products) ? products : []).some(function (p) {
          if (p && String(p.id) === String(t.productId) && p.accountId != null) {
            accountId = p.accountId;
            return true;
          }
          return false;
        });
      }
      if (accountId == null) {
        var fallback = (typeof accounts !== 'undefined' && Array.isArray(accounts) ? accounts : []).filter(function (a) {
          return a && !a.archived && String(a.type || 'cash') === 'cash';
        })[0];
        if (fallback) accountId = fallback.id;
      }
      var code = legacyAccountCode(accountId);
      if (!code) return;
      byAccount[code] = (byAccount[code] || 0) + capCredit;
    });
    var codes = Object.keys(byAccount).sort();
    var totalMinor = 0;
    codes.forEach(function (code) { totalMinor += byAccount[code]; });
    if (!totalMinor) return null;
    var rows = [{ accountCode: '311-CAP', debit: totalMinor, credit: 0 }];
    codes.forEach(function (code) {
      rows.push({ accountCode: code, debit: 0, credit: byAccount[code] });
    });
    return {
      sourceType: 'opening-stock-capital-correction',
      sourceId: 'legacy-cash-funded',
      operationType: 'v1',
      sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY,
      totalMinor: totalMinor,
      rows: rows,
      date: new Date().toISOString()
    };
  }

  function audit(action, ref, detail) {
    try {
      if (typeof logAudit === 'function') logAudit(action, 'محاسبة', String(ref || ''), String(detail || ''));
    } catch (e) { }
  }

  function commitEntry(opts) {
    var s = stores();
    if (!opts || !Array.isArray(opts.lines) || !opts.lines.length) throw new Error('journal_empty');
    var sourceType = String(opts.sourceType || '');
    var sourceId = String(opts.sourceId || '');
    if (!sourceType || !sourceId) throw new Error('missing_source');
    var sourceKey = sourceKeyOf(opts);
    if (s.meta.some(function (m) { return m && String(m.id) === sourceKey; })) throw new Error('duplicate_posting');

    var date = opts.date || new Date().toISOString();
    try {
      if (typeof periodLockDate !== 'undefined' && periodLockDate && typeof isDateLocked === 'function' && isDateLocked(date)) {
        throw new Error('period_locked');
      }
    } catch (e) {
      if (e && e.message === 'period_locked') throw e;
    }

    var entryId = uid('je');
    var lines = [];
    var totalDebit = 0, totalCredit = 0;
    opts.lines.forEach(function (line, index) {
      var debit = decimalToMinor(line && line.debit);
      var credit = decimalToMinor(line && line.credit);
      var account = String((line && line.accountCode) || '');
      if (!account) throw new Error('missing_account');
      if ((debit > 0 && credit > 0) || (debit <= 0 && credit <= 0)) throw new Error('invalid_journal_line');
      totalDebit += debit;
      totalCredit += credit;
      lines.push({
        id: uid('jl'), entryId: entryId, lineNo: index + 1, accountCode: account,
        debit: debit, credit: credit, currency: 'EGP',
        sourceType: sourceType, sourceId: sourceId
      });
    });
    if (totalDebit === 0 || totalDebit !== totalCredit) throw new Error('unbalanced_journal');

    var entry = {
      id: entryId, entryNo: entryNoFor(date), date: date,
      branch: String(opts.branch || 'MAIN'), memo: String(opts.memo || ''),
      sourceType: sourceType, sourceId: sourceId,
      operationType: String(opts.operationType || 'post'), sourceKey: sourceKey,
      status: 'posted', reversalOf: opts.reversalOf || null,
      createdBy: String(opts.actor || (typeof window.__esActor === 'function' ? window.__esActor() : 'system')),
      createdAt: new Date().toISOString(),
      lineIds: lines.map(function (l) { return l.id; })
    };
    var glRows = lines.map(function (l) {
      return {
        id: uid('gl'), lineId: l.id, entryId: entry.id, entryNo: entry.entryNo,
        date: entry.date, branch: entry.branch, accountCode: l.accountCode,
        debit: l.debit, credit: l.credit,
        sourceType: sourceType, sourceId: sourceId,
        operationType: entry.operationType, reversalOf: entry.reversalOf
      };
    });
    var meta = { id: sourceKey, entryId: entry.id, kind: 'entry', createdAt: entry.createdAt };

    var marks = { je: s.je.length, jl: s.jl.length, gl: s.gl.length, meta: s.meta.length };
    s.je.push(entry);
    lines.forEach(function (l) { s.jl.push(l); });
    glRows.forEach(function (r) { s.gl.push(r); });
    s.meta.push(meta);
    return {
      entry: entry, stores: s, marks: marks, sourceKey: sourceKey,
      lineIds: lines.map(function (l) { return l.id; }),
      glIds: glRows.map(function (r) { return r.id; })
    };
  }

  function removeById(array, key, id) {
    if (!Array.isArray(array)) return;
    for (var i = array.length - 1; i >= 0; i -= 1) {
      if (array[i] && String(array[i][key]) === String(id)) array.splice(i, 1);
    }
  }

  function rollbackEntry(result) {
    if (!result) return;
    var s = result.stores;
    if (!s) return;
    removeById(s.je, 'id', result.entry.id);
    (result.lineIds || []).forEach(function (id) { removeById(s.jl, 'id', id); });
    (result.glIds || []).forEach(function (id) { removeById(s.gl, 'id', id); });
    removeById(s.meta, 'id', result.sourceKey);
  }

  function rollbackPosted(entry) {
    if (!entry) return;
    var s = stores();
    rollbackEntry({
      entry: entry, stores: s, sourceKey: entry.sourceKey,
      lineIds: entry.lineIds || [],
      glIds: s.gl.filter(function (r) {
        return r && String(r.entryId) === String(entry.id);
      }).map(function (r) { return r.id; })
    });
  }

  function auditCommitFailure(opts, error) {
    audit('journal_failed', sourceKeyOf(opts || {}), String((error && error.message) || error));
  }

  async function postUnsafe(opts) {
    var result;
    try {
      result = commitEntry(opts);
    } catch (e) {
      auditCommitFailure(opts, e);
      throw e;
    }
    try {
      if (typeof saveData === 'function') await saveData();
      audit('journal_posted', result.entry.id, result.entry.sourceKey + ' | ' + result.entry.entryNo);
      return result.entry;
    } catch (e) {
      rollbackEntry(result);
      audit('journal_failed', result.entry.sourceKey, String((e && e.message) || e));
      throw e;
    }
  }

  // Serialize postings: a failing/interrupted save must never roll back another entry.
  var postingTail = Promise.resolve();
  function post(opts) {
    var run = postingTail.then(function () { return postUnsafe(opts); });
    postingTail = run.catch(function () { });
    return run;
  }

  /* ── المرحلة 1ب: ربط postTransaction المتزامن بالدفتر ────────────── */
  var pendingSync = [];

  function legacyAccountCode(id) {
    if (id === null || id === undefined || id === '') return '';
    return 'ACC-' + String(id);
  }

  function txnExists(txnId) {
    if (!txnId) return true;
    try {
      if (typeof transactions === 'undefined' || !Array.isArray(transactions)) return true;
      return transactions.some(function (t) { return t && String(t.id) === txnId; });
    } catch (e) { return true; }
  }

  function removeTransaction(txnId) {
    try {
      if (typeof transactions === 'undefined' || !Array.isArray(transactions) || !txnId) return;
      var i = transactions.findIndex(function (t) { return t && String(t.id) === txnId; });
      if (i >= 0) transactions.splice(i, 1);
    } catch (e) { }
  }

  function discardPending(item, removeTxn) {
    rollbackEntry(item.result);
    if (removeTxn) removeTransaction(item.txnId);
    audit('journal_discarded', item.sourceKey, 'save failed or source transaction removed');
  }

  function scrubPending() {
    var keep = [];
    pendingSync.forEach(function (item) {
      if (txnExists(item.txnId)) keep.push(item);
      else discardPending(item, false);
    });
    pendingSync = keep;
  }

  function clearPending() {
    pendingSync.length = 0;
  }

  function rollbackAllPending() {
    var list = pendingSync.slice();
    pendingSync.length = 0;
    var txnIds = {};
    list.forEach(function (item) {
      if (item.txnId) txnIds[item.txnId] = true;
      discardPending(item, false);
    });
    Object.keys(txnIds).forEach(removeTransaction);
  }

  function rollbackPendingForTxn(txnId) {
    var keep = [];
    pendingSync.forEach(function (item) {
      if (item.txnId === String(txnId)) discardPending(item, false);
      else keep.push(item);
    });
    pendingSync = keep;
  }

  function postSync(opts) {
    var result;
    try {
      result = commitEntry(opts);
    } catch (e) {
      auditCommitFailure(opts, e);
      throw e;
    }
    pendingSync.push({
      entryId: result.entry.id,
      txnId: String((opts && opts.transactionId) || ''),
      result: result,
      sourceKey: result.entry.sourceKey,
      entryNo: result.entry.entryNo
    });
    audit('journal_posted_sync', result.entry.id, result.entry.sourceKey + ' | ' + result.entry.entryNo);
    return result.entry;
  }

  // saveData writes every store in one IDB transaction. Wrapping it lets the
  // synchronous bridge share that atomic save and roll back if it fails.
  (function hookSaveData() {
    try {
      var original = window.saveData;
      if (typeof original !== 'function' || original.__gl1aSyncWrapped) return;
      var wrapped = async function () {
        scrubPending();
        try {
          var out = await original.apply(this, arguments);
          clearPending();
          return out;
        } catch (e) {
          rollbackAllPending();
          audit('journal_failed', 'sync-save', String((e && e.message) || e));
          throw e;
        }
      };
      wrapped.__gl1aSyncWrapped = true;
      window.saveData = wrapped;
    } catch (e) { }
  })();

  function journalPlansFor(o, txn, silent) {
    o = o || {};
    txn = txn || {};
    var type = String(o.type || txn.type || '');
    var sourceType = String(txn.sourceType || o.sourceType || '');
    var sourceId = String(txn.sourceId || o.sourceId || '');
    var operationType = String(txn.operationType || o.operationType || 'create');
    if (!sourceType || !sourceId) {
      if (!silent) audit('journal_skipped', txn.id || sourceId, 'missing_source');
      return [];
    }
    var amount = txn.amount;
    var cash = legacyAccountCode(txn.accountId !== undefined ? txn.accountId : o.accountId);
    // Older device records sometimes omit accountId on product purchases.
    // Resolve it from the product's own account instead of dropping the entry.
    if (!cash && txn.productId != null) {
      try {
        if (typeof products !== 'undefined' && Array.isArray(products)) {
          products.some(function (p) {
            if (p && String(p.id) === String(txn.productId) && p.accountId != null) {
              cash = legacyAccountCode(p.accountId);
              return !!cash;
            }
            return false;
          });
        }
      } catch (e) { }
    }
    if (!cash) {
      try {
        var blAccount = window.BusinessLogic;
        if (blAccount && typeof blAccount.defaultAccountId === 'function') {
          cash = legacyAccountCode(blAccount.defaultAccountId());
        }
      } catch (e) { }
    }
    if (!cash) {
      try {
        if (typeof accounts !== 'undefined' && Array.isArray(accounts) && accounts.length) {
          var fallback = accounts.filter(function (a) {
            return a && !a.archived && String(a.type || 'cash') === 'cash';
          })[0] || accounts[0];
          if (fallback) cash = legacyAccountCode(fallback.id);
        }
      } catch (e) { }
    }
    var baseKey = sourceType + '|' + sourceId + '|' + operationType;
    var plans = [];

    function add(tag, lines) {
      plans.push({
        sourceType: sourceType, sourceId: sourceId, operationType: operationType,
        sourceKey: baseKey + '|' + tag, lines: lines, tag: tag
      });
    }
    function line(accountCode, debit, credit) {
      return { accountCode: accountCode, debit: debit, credit: credit };
    }

    if (type === 'transfer_in') {
      // The matching transfer_out already carries both balanced legs.
      if (!silent) audit('journal_skipped',
        sourceKeyOf({ sourceType: sourceType, sourceId: sourceId, operationType: operationType }),
        'transfer_in is the mirror leg of transfer_out');
      return [];
    }

    if (!cash) {
      if (!silent) audit('journal_skipped', baseKey, 'missing_legacy_account');
      return [];
    }

    switch (type) {
      // sellCash() stores type='sell_cash' while sourceType='sale_cash'.
      // Both are the same economic event; without this alias cash sales were
      // recorded in transactions but silently skipped in the journal.
      case 'sell_cash':
      case 'sale_cash':
        add('revenue', [line(cash, amount, 0), line('411-SAL', 0, amount)]);
        // qty is supplied by the generated sellCash call; unitCost may carry
        // more than two decimals, in which case COGS is left for Phase 1ج.
        var qty = parseInt(o.qty, 10);
        var unitMinor = null;
        try { unitMinor = decimalToMinor(o.unitCost); } catch (e) { unitMinor = null; }
        if (qty > 0 && unitMinor !== null && unitMinor > 0) {
          add('cogs', [
            line('511-COGS', minorToAmount(unitMinor * qty), 0),
            line('114-INV', 0, minorToAmount(unitMinor * qty))
          ]);
        }
        break;
      case 'purchase':
        // Opening stock was paid from the account recorded on the legacy
        // transaction. Crediting capital here double-counted it: capital must
        // stay at the cash/bank opening balances, and the cash account must be
        // credited for the purchase. Historical rows are preserved and moved
        // by a one-time adjusting entry instead of being rewritten.
        add(sourceType === 'opening_stock' ? 'opening' : 'purchase', [
          line('114-INV', amount, 0), line(cash, 0, amount)
        ]);
        break;
      case 'income':
        add('income', [line(cash, amount, 0), line('412-OTH', 0, amount)]);
        break;
      case 'expense':
        add('expense', [line('521-EXP', amount, 0), line(cash, 0, amount)]);
        break;
      case 'payment_in':
        var customerDebt = txn.instId || o.instId || txn.arabonId || o.arabonId;
        var receivable = customerDebt ? '115-AR'
          : (txn.merchantId || o.merchantId ? '116-MAR' : '115-AR');
        add('receipt', [line(cash, amount, 0), line(receivable, 0, amount)]);
        break;
      case 'payment_out':
        var settled = txn.merchantId || o.merchantId ? '211-AP' : '521-EXP';
        add('payment', [line(settled, amount, 0), line(cash, 0, amount)]);
        break;
      case 'transfer_out':
        var to = legacyAccountCode(txn.toAccountId !== undefined ? txn.toAccountId : o.toAccountId);
        var from = legacyAccountCode(txn.fromAccountId !== undefined ? txn.fromAccountId : o.fromAccountId) || cash;
        if (!to) {
          if (!silent) audit('journal_skipped', baseKey, 'missing_transfer_destination');
          return [];
        }
        add('transfer', [line(to, amount, 0), line(from, 0, amount)]);
        break;
      case 'sale_return':
        add('return', [line('411-SAL', amount, 0), line(cash, 0, amount)]);
        break;
      case 'purchase_return':
        add('return', [line(cash, amount, 0), line('114-INV', 0, amount)]);
        break;
      case 'stocktake_shortage':
        add('shortage', [line('521-EXP', amount, 0), line('114-INV', 0, amount)]);
        break;
      case 'stocktake_surplus':
        add('surplus', [line('114-INV', amount, 0), line('412-OTH', 0, amount)]);
        break;
      case 'partner_deposit':
        add('deposit', [line(cash, amount, 0), line('212-PTR', 0, amount)]);
        break;
      case 'partner_withdrawal':
        add('withdrawal', [line('212-PTR', amount, 0), line(cash, 0, amount)]);
        break;
      case 'partner_profit':
        add('profit', [line('311-CAP', amount, 0), line('212-PTR', 0, amount)]);
        break;
      case 'partner_loss':
        add('loss', [line('212-PTR', amount, 0), line('311-CAP', 0, amount)]);
        break;
      default:
        if (!silent) audit('journal_skipped', baseKey, 'unmapped_operation:' + type);
        return [];
    }
    return plans;
  }

  function findEntry(entryId) {
    var found = null;
    stores().je.some(function (e) {
      if (e && String(e.id) === String(entryId)) { found = e; return true; }
      return false;
    });
    return found;
  }

  function reversalOptsFor(original, reason) {
    if (!original) throw new Error('entry_not_found');
    var s = stores();
    var lines = (original.lineIds || []).map(function (id) {
      var line = null;
      s.jl.some(function (l) { if (l && l.id === id) { line = l; return true; } return false; });
      return line;
    }).filter(Boolean).map(function (l) {
      return { accountCode: l.accountCode, debit: minorToAmount(l.credit), credit: minorToAmount(l.debit) };
    });
    if (!lines.length) throw new Error('entry_lines_missing');
    return {
      date: new Date().toISOString(), branch: original.branch,
      memo: 'عكس قيد: ' + (original.entryNo || original.id) + (reason ? ' — ' + reason : ''),
      sourceType: 'reversal', sourceId: String(original.id), operationType: 'reverse',
      sourceKey: 'reversal:' + original.sourceKey, reversalOf: String(original.id), lines: lines
    };
  }

  function reverseSync(entryId, reason) {
    return postSync(reversalOptsFor(findEntry(entryId), reason));
  }

  function entriesForSource(sourceType, sourceId, operationType) {
    var base = String(sourceType || '') + '|' + String(sourceId || '') + '|' + String(operationType || 'create');
    return stores().je.filter(function (e) {
      return e && e.status === 'posted' && e.sourceType !== 'reversal'
        && (String(e.sourceKey) === base || String(e.sourceKey).indexOf(base + '|') === 0);
    });
  }

  function reverseBySource(sourceType, sourceId, operationType, reason) {
    var reversed = [];
    entriesForSource(sourceType, sourceId, operationType).forEach(function (entry) {
      try {
        reversed.push(reverseSync(entry.id, reason));
      } catch (e) {
        if (!e || e.message !== 'duplicate_posting') {
          audit('journal_reverse_failed', entry.id, String((e && e.message) || e));
        }
      }
    });
    return reversed;
  }

  function postCorrectionForTxn(txn, reason) {
    if (!txn) return [];
    var plans = journalPlansFor({}, txn);
    var stamp = Date.now().toString(36) + '-' + (seq + 1).toString(36);
    var created = [];
    plans.forEach(function (plan) {
      try {
        created.push(postSync({
          sourceType: plan.sourceType, sourceId: plan.sourceId,
          operationType: plan.operationType,
          sourceKey: plan.sourceKey + '|correct-' + stamp,
          date: txn.date || new Date().toISOString(), branch: 'MAIN',
          memo: 'قيد تصحيحي' + (reason ? ' — ' + reason : '') + ' [' + plan.tag + ']',
          lines: plan.lines,
          actor: txn.employeeId || (typeof window.__esActor === 'function' ? window.__esActor() : 'system')
        }));
      } catch (e) {
        audit('journal_correction_failed', plan.sourceKey, String((e && e.message) || e));
      }
    });
    return created;
  }

  async function reverse(entryId, reason) {
    return post(reversalOptsFor(findEntry(entryId), reason));
  }

  function reconcile() {
    var s = stores();
    var issues = [];
    var byId = {};
    s.je.forEach(function (e) { if (e && e.id) byId[e.id] = e; });
    var glDebit = 0, glCredit = 0, jlDebit = 0, jlCredit = 0;
    s.jl.forEach(function (l) {
      if (!byId[l.entryId]) issues.push('orphan_line:' + l.id);
      jlDebit += Number(l.debit) || 0;
      jlCredit += Number(l.credit) || 0;
    });
    s.gl.forEach(function (r) {
      if (!byId[r.entryId]) issues.push('orphan_gl:' + r.id);
      var line = null;
      s.jl.some(function (l) { if (l && l.id === r.lineId) { line = l; return true; } return false; });
      if (!line || Number(line.debit) !== Number(r.debit) || Number(line.credit) !== Number(r.credit)) {
        issues.push('gl_line_mismatch:' + r.id);
      }
      glDebit += Number(r.debit) || 0;
      glCredit += Number(r.credit) || 0;
    });
    s.je.forEach(function (e) {
      var d = 0, c = 0;
      s.jl.forEach(function (l) { if (l && l.entryId === e.id) { d += Number(l.debit) || 0; c += Number(l.credit) || 0; } });
      if (d !== c || d === 0) issues.push('unbalanced_entry:' + e.id);
    });
    var seen = {};
    s.meta.forEach(function (m) {
      if (!m || !m.id) return;
      if (seen[m.id]) issues.push('duplicate_source:' + m.id);
      seen[m.id] = true;
    });
    var ok = issues.length === 0 && glDebit === jlDebit && glCredit === jlCredit && glDebit === glCredit;
    window.__glReconciled = ok;
    return {
      ok: ok, issues: issues,
      glDebitMinor: glDebit, glCreditMinor: glCredit,
      journalDebitMinor: jlDebit, journalCreditMinor: jlCredit
    };
  }

  function statement(options) {
    var o = options || {};
    var s = stores();
    var match = function (r) {
      if (!r) return false;
      if (o.accountCode && r.accountCode !== o.accountCode) return false;
      if (o.branch && r.branch !== o.branch) return false;
      if (o.from && String(r.date) < String(o.from)) return false;
      if (o.to && String(r.date) > String(o.to)) return false;
      return true;
    };
    var rows = s.gl.filter(match).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    var openingMinor = 0;
    if (o.accountCode && o.from) {
      s.gl.forEach(function (r) {
        if (r && r.accountCode === o.accountCode && (!o.branch || r.branch === o.branch) && String(r.date) < String(o.from)) {
          openingMinor += signedMinor(r);
        }
      });
    }
    var debitMinor = 0, creditMinor = 0;
    rows.forEach(function (r) { debitMinor += Number(r.debit) || 0; creditMinor += Number(r.credit) || 0; });
    var nature = natureOf(o.accountCode);
    var closingMinor = openingMinor + (nature === 'credit' ? (creditMinor - debitMinor) : (debitMinor - creditMinor));
    return {
      accountCode: o.accountCode || null, branch: o.branch || null,
      from: o.from || null, to: o.to || null, nature: nature,
      openingMinor: openingMinor, debitMinor: debitMinor, creditMinor: creditMinor, closingMinor: closingMinor,
      opening: minorToAmount(openingMinor), debit: minorToAmount(debitMinor),
      credit: minorToAmount(creditMinor), closing: minorToAmount(closingMinor),
      lines: rows.map(function (r) {
        return {
          date: r.date, entryNo: r.entryNo, entryId: r.entryId, lineId: r.lineId,
          debit: minorToAmount(r.debit), credit: minorToAmount(r.credit),
          sourceType: r.sourceType, sourceId: r.sourceId, operationType: r.operationType
        };
      })
    };
  }

  function buildGLTrialBalance() {
    var s = stores();
    var byAccount = {};
    s.gl.forEach(function (r) {
      if (!r) return;
      var code = String(r.accountCode || '');
      var bucket = byAccount[code] || { openingMinor: 0, debitMinor: 0, creditMinor: 0, count: 0 };
      if (isOpening(r)) bucket.openingMinor += signedMinor(r);
      else { bucket.debitMinor += Number(r.debit) || 0; bucket.creditMinor += Number(r.credit) || 0; }
      bucket.count += 1;
      byAccount[code] = bucket;
    });
    var leaves = Object.keys(byAccount).sort().map(function (code) {
      var b = byAccount[code];
      var nature = natureOf(code);
      var closingMinor = b.openingMinor + (nature === 'credit' ? (b.creditMinor - b.debitMinor) : (b.debitMinor - b.creditMinor));
      return {
        code: code, name: code, nature: nature, source: 'GL', lines: b.count,
        opening: minorToAmount(b.openingMinor),
        debitMovement: minorToAmount(b.debitMinor),
        creditMovement: minorToAmount(b.creditMinor),
        closing: minorToAmount(closingMinor),
        debit: (nature === 'credit') ? (closingMinor < 0 ? minorToAmount(-closingMinor) : 0)
          : (closingMinor > 0 ? minorToAmount(closingMinor) : 0),
        credit: (nature === 'credit') ? (closingMinor > 0 ? minorToAmount(closingMinor) : 0)
          : (closingMinor < 0 ? minorToAmount(-closingMinor) : 0)
      };
    });
    var totalDebitMinor = 0, totalCreditMinor = 0;
    leaves.forEach(function (l) {
      totalDebitMinor += decimalToMinor(l.debit);
      totalCreditMinor += decimalToMinor(l.credit);
    });
    var reconciled = window.__glReconciled === true;
    var difference = minorToAmount(totalDebitMinor - totalCreditMinor);
    return {
      source: 'GL', leaves: leaves,
      totals: {
        debit: minorToAmount(totalDebitMinor), credit: minorToAmount(totalCreditMinor),
        difference: difference, explained: 0, unexplained: 0,
        reconciled: reconciled,
        balanced: reconciled && totalDebitMinor === totalCreditMinor,
        note: reconciled ? '' : 'GL غير مطابق للقيود — لا يُعد متوازنًا'
      }
    };
  }

  async function migrate() {
    var MARK = '__accounting_migration_snapshot_v1__';
    try { if (localStorage.getItem(MARK)) throw new Error('migration_already_run'); } catch (e) {
      if (e && e.message === 'migration_already_run') throw e;
    }
    var legacyKeys = ['accounts', 'transactions', 'stockMovements', 'openingCapital', 'receiptSeq',
      'periodLockDate', 'voidLog', 'stocktakeSessions', 'settlementEvents', 'settlementLedger'];
    var snapshot = {};
    legacyKeys.forEach(function (k) { try { snapshot[k] = localStorage.getItem(k); } catch (e) { snapshot[k] = null; } });
    try { localStorage.setItem(MARK, JSON.stringify(snapshot)); } catch (e) { throw new Error('migration_backup_failed'); }

    var s = stores();
    var seen = {};
    s.coa.forEach(function (a) { if (a && a.code) seen[String(a.code)] = true; });
    var added = 0;
    function add(code, name, type, nature, source, sourceId) {
      if (seen[code]) return;
      s.coa.push({
        id: 'coa-' + code.replace(/[^A-Za-z0-9_-]/g, '_'),
        code: code, name: name, type: type, nature: nature,
        parentCode: null, group: type, isControl: true, active: true,
        source: source, sourceId: String(sourceId || ''),
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      });
      seen[code] = true;
      added += 1;
    }
    try {
      (typeof accounts !== 'undefined' && Array.isArray(accounts) ? accounts : []).forEach(function (a) {
        if (!a) return;
        add('ACC-' + a.id, String(a.name || ('حساب ' + a.id)), String(a.type || 'cash'), 'debit', 'legacy-account', a.id);
      });
      [
        ['114-INV', 'المخزون', 'asset', 'debit'],
        ['115-AR', 'العملاء', 'asset', 'debit'],
        ['116-MAR', 'التجار', 'asset', 'debit'],
        ['211-AP', 'الدائنون', 'liability', 'credit'],
        ['212-PTR', 'الشركاء', 'liability', 'credit'],
        ['311-CAP', 'رأس المال', 'equity', 'credit'],
        ['411-SAL', 'المبيعات', 'revenue', 'credit'],
        ['412-OTH', 'إيرادات أخرى', 'revenue', 'credit'],
        ['511-COGS', 'تكلفة المبيعات', 'expense', 'debit'],
        ['521-EXP', 'المصروفات', 'expense', 'debit']
      ].forEach(function (row) { add(row[0], row[1], row[2], row[3], 'legacy-report', ''); });
    } catch (e) {
      throw e;
    }
    if (typeof saveData === 'function') await saveData();
    window.__accountingMigrationCount = added;
    audit('accounting_migration', MARK, 'coa rows added: ' + added);
    return added;
  }

  // ── المرحلة 1د: تقرير مطابقة للقراءة فقط — لا يكتب مخازن ولا يرحّل ──
  function buildReconciliationReport(input) {
    // Recompute the GL consistency flag on every run: after an app restart the
    // flag starts false even when the persisted stores are perfectly balanced.
    try { reconcile(); } catch (e) { }
    var inp = input || {};
    var issues = [];
    var expected = {};
    var actual = {};
    var sources = {};
    var skipped = [];
    var postingPlans = [];
    var planByKey = {};
    var unexplainedMinor = 0;

    function issue(code, detail, ref, deltaMinor) {
      var delta = Number(deltaMinor) || 0;
      unexplainedMinor += delta;
      issues.push({ code: code, detail: String(detail || ''), ref: String(ref || ''), deltaMinor: delta });
    }
    function minorOf(value) {
      try { return decimalToMinor(value); }
      catch (e) { issue('AMOUNT_PRECISION', String(value), '', 0); return 0; }
    }
    function legacyArray(name, provided) {
      if (Array.isArray(provided)) return provided;
      try {
        if (name === 'accounts' && typeof accounts !== 'undefined' && Array.isArray(accounts)) return accounts;
        if (name === 'transactions' && typeof transactions !== 'undefined' && Array.isArray(transactions)) return transactions;
        if (name === 'stockMovements' && typeof stockMovements !== 'undefined' && Array.isArray(stockMovements)) return stockMovements;
        if (name === 'merchantSales' && typeof merchantSales !== 'undefined' && Array.isArray(merchantSales)) return merchantSales;
        if (name === 'merchantPurchases' && typeof merchantPurchases !== 'undefined' && Array.isArray(merchantPurchases)) return merchantPurchases;
        if (name === 'products' && typeof products !== 'undefined' && Array.isArray(products)) return products;
        if (name === 'partners' && typeof partners !== 'undefined' && Array.isArray(partners)) return partners;
      } catch (e) { }
      return [];
    }
    function addExpected(key, source, sourceId, rows, rowsInMinor, date) {
      if (!key || !Array.isArray(rows) || !rows.length) return;
      var row = expected[key] || {
        key: key, source: source, sourceId: String(sourceId || ''),
        debitMinor: 0, creditMinor: 0, lineCount: 0
      };
      rows.forEach(function (l) {
        var d = rowsInMinor ? (Number(l && l.debit) || 0) : minorOf(l && l.debit);
        var c = rowsInMinor ? (Number(l && l.credit) || 0) : minorOf(l && l.credit);
        row.debitMinor += d; row.creditMinor += c; row.lineCount += 1;
      });
      expected[key] = row;
      if (!planByKey[key]) {
        planByKey[key] = true;
        postingPlans.push({
          key: key, source: source, sourceId: String(sourceId || ''),
          rows: rows, rowsInMinor: !!rowsInMinor,
          date: date || new Date().toISOString()
        });
      }
    }

    var capital = 0;
    if (Object.prototype.hasOwnProperty.call(inp, 'openingCapital')) capital = Number(inp.openingCapital) || 0;
    else {
      try { if (typeof openingCapital !== 'undefined') capital = Number(openingCapital) || 0; } catch (e) { }
    }

    var accountList = legacyArray('accounts', inp.accounts);
    var txnList = legacyArray('transactions', inp.transactions);
    var seedMinor = 0;
    accountList.forEach(function (a) { seedMinor += Math.max(0, minorOf(a && a.balance)); });
    if (capital > 0 && seedMinor > 0) {
      issue('ACC_DOUBLE_OPENING', 'رأس المال مسجل في الإعدادات وفي أرصدة الحسابات معاً',
        'openingCapital', minorOf(capital) + seedMinor);
    }

    // Opening records can appear twice: once on the master record and once as
    // a synthetic legacy transaction. The master record is authoritative; the
    // transaction is documented as a read-only mirror (NO_JOURNAL) below.
    var openingTxnSourceIds = {};
    var openingTxnProductIds = {};
    txnList.forEach(function (t) {
      if (!t || String(t.sourceType || '') !== 'opening_stock') return;
      if (t.sourceId != null) openingTxnSourceIds[String(t.sourceId)] = true;
      if (t.productId != null) openingTxnProductIds[String(t.productId)] = true;
    });

    if (capital > 0) {
      var cash = accountList.filter(function (a) {
        return a && String(a.type || 'cash') === 'cash';
      })[0] || accountList[0];
      if (!cash) issue('OPENING_ACCOUNT_MISSING', 'لا يوجد حساب نقدي لترحيل رأس المال الافتتاحي',
        'openingCapital', minorOf(capital));
      else addExpected('opening|openingCapital|settings|capital', 'opening:openingCapital', 'openingCapital', [
        { accountCode: legacyAccountCode(cash.id), debit: capital, credit: 0 },
        { accountCode: '311-CAP', debit: 0, credit: capital }
      ], false, cash.createdAt);
    } else if (seedMinor > 0) {
      accountList.forEach(function (a) {
        var bal = minorOf(a && a.balance);
        if (!bal) return;
        var debit = Math.max(0, bal), credit = Math.max(0, -bal);
        addExpected('opening|legacy-account|' + String(a.id) + '|seed',
          'opening:legacy-account', a.id, [
            { accountCode: legacyAccountCode(a.id), debit: debit, credit: credit },
            { accountCode: '311-CAP', debit: credit, credit: debit }
          ], true, a.createdAt);
      });
    }

    var productList = legacyArray('products', inp.products);
    function openingUnitCost(m) {
      if (m && m.unitCost != null) return minorOf(m.unitCost);
      var pid = m && m.productId != null ? String(m.productId) : '';
      var product = null;
      productList.some(function (p) { if (p && String(p.id) === pid) { product = p; return true; } return false; });
      if (product) return minorOf((Number(product.costPrice) || 0) + (Number(product.expenses) || 0));
      try {
        var bl = window.BusinessLogic;
        if (bl && typeof bl.findProductForRecord === 'function' && typeof bl.stockUnitCost === 'function') {
          return minorOf(bl.stockUnitCost(bl.findProductForRecord(m)));
        }
      } catch (e) { }
      return 0;
    }

    legacyArray('stockMovements', inp.stockMovements).forEach(function (m) {
      if (!m) return;
      var isOpening = m.sourceType === 'opening_stock' || m.type === 'opening_stock'
        || m.ref === 'مخزون افتتاحي';
      if (!isOpening) return;
      var sid = String(m.sourceId || m.productId || m.id || '');
      var pid = m.productId != null ? String(m.productId) : '';
      if (openingTxnSourceIds[sid] || openingTxnProductIds[pid]) {
        skipped.push({ code: 'MIRROR_OPENING_STOCK', ref: String(m.id || ''),
          sourceId: sid, informational: true });
        return;
      }
      var qty = Math.abs(Number(m.qty) || 0);
      var value = Math.round(qty * openingUnitCost(m));
      if (!value) {
        skipped.push({ code: 'ZERO_COST_OPENING', ref: String(m.id || ''), informational: true });
        return;
      }
      addExpected('opening|opening_stock|' + sid + '|stock', 'opening:opening_stock', sid, [
        { accountCode: '114-INV', debit: value, credit: 0 },
        { accountCode: '311-CAP', debit: 0, credit: value }
      ], true, m.date);
    });

    // Old devices already have opening-stock rows credited to capital. Keep
    // those source keys expected as-is; the one-time adjustment below moves the
    // amount to cash. A fresh backfill uses the corrected cash-funded template.
    var legacyOpeningCapitalKeys = {};
    (function () {
      var s0 = stores();
      var lineById0 = {};
      s0.jl.forEach(function (l) { if (l) lineById0[String(l.id)] = l; });
      s0.je.forEach(function (e) {
        if (!e || String(e.sourceType || '') !== 'legacy-transaction:opening_stock') return;
        var hasCapitalCredit = (e.lineIds || []).some(function (id) {
          var l = lineById0[String(id)];
          return !!l && String(l.accountCode) === '311-CAP' && (Number(l.credit) || 0) > 0;
        });
        if (hasCapitalCredit) legacyOpeningCapitalKeys[String(e.sourceKey || '')] = true;
      });
    })();

    txnList.forEach(function (t) {
      if (!t) return;
      if (String(t.sourceType || '') === 'account_opening' && String(t.type || '') === 'opening_balance') {
        skipped.push({ code: 'MIRROR_ACCOUNT_OPENING', ref: String(t.id || ''),
          sourceId: String(t.sourceId || ''), informational: true });
        return;
      }
      var opts = {};
      if (t.accountId == null) {
        if (t.productId != null) {
          productList.some(function (p) {
            if (p && String(p.id) === String(t.productId) && p.accountId != null) {
              opts.accountId = p.accountId;
              return true;
            }
            return false;
          });
        }
        if (opts.accountId == null) {
          var defaultAccount = accountList.filter(function (a) {
            return a && !a.archived && String(a.type || 'cash') === 'cash';
          })[0] || accountList[0];
          if (defaultAccount) opts.accountId = defaultAccount.id;
        }
      }
      var plans = journalPlansFor(opts, t, true);
      if (!plans.length) {
        if (Number(t.amount) > 0 && String(t.type || '') !== 'transfer_in') {
          skipped.push({ code: 'UNMAPPED_OPERATION', ref: String(t.id || ''),
            type: String(t.type || ''), informational: false });
        }
        return;
      }
      plans.forEach(function (p) {
        var lines = p.lines;
        if (legacyOpeningCapitalKeys[p.sourceKey]) {
          var oldAmount = Number(t.amount) || 0;
          lines = [
            { accountCode: '114-INV', debit: oldAmount, credit: 0 },
            { accountCode: '311-CAP', debit: 0, credit: oldAmount }
          ];
        }
        addExpected(p.sourceKey, 'legacy-transaction:' + String(t.sourceType || t.type || ''),
          t.sourceId || t.id, lines, false, t.date);
      });
    });
    var unmappedCount = skipped.filter(function (s) { return s.informational === false; }).length;
    if (unmappedCount) {
      issue('UNMAPPED_LEGACY_OPERATION', unmappedCount + ' سجل قديم بلا قالب قيد موثق', '', 0);
    }

    legacyArray('partners', inp.partners).forEach(function (p) {
      if (!p) return;
      var bal = minorOf(p.balance);
      if (!bal) return;
      var debit = Math.max(0, bal), credit = Math.max(0, -bal);
      addExpected('opening|partner|' + String(p.id || '') + '|balance', 'opening:partner', p.id, [
        { accountCode: '311-CAP', debit: debit, credit: credit },
        { accountCode: '212-PTR', debit: credit, credit: debit }
      ], true, p.createdAt);
    });

    legacyArray('merchantSales', inp.merchantSales).forEach(function (sale) {
      if (!sale) return;
      var sid = String(sale.transactionId || sale.sourceId || sale.id || '');
      var qty = Math.abs(Number(sale.quantity) || 0);
      var total = Math.round(qty * minorOf(sale.sellPrice));
      var cost = Math.round(qty * minorOf(sale.unitCost));
      if (total) addExpected('merchant_sale|' + sid + '|create|receivable', 'legacy-merchant-sale', sid, [
        { accountCode: '116-MAR', debit: total, credit: 0 },
        { accountCode: '411-SAL', debit: 0, credit: total }
      ], true, sale.date);
      if (cost) addExpected('merchant_sale|' + sid + '|create|cogs', 'legacy-merchant-sale', sid, [
        { accountCode: '511-COGS', debit: cost, credit: 0 },
        { accountCode: '114-INV', debit: 0, credit: cost }
      ], true, sale.date);
    });
    legacyArray('merchantPurchases', inp.merchantPurchases).forEach(function (purchase) {
      if (!purchase) return;
      var sid = String(purchase.transactionId || purchase.sourceId || purchase.id || '');
      var qty = Math.abs(Number(purchase.quantity) || 0);
      var total = Math.round(qty * minorOf(purchase.costPrice != null ? purchase.costPrice : purchase.unitCost));
      if (!total) return;
      addExpected('merchant_purchase|' + sid + '|create|payable', 'legacy-merchant-purchase', sid, [
        { accountCode: '114-INV', debit: total, credit: 0 },
        { accountCode: '211-AP', debit: 0, credit: total }
      ], true, purchase.date);
    });

    // The one-time contract-sales adjustment is a documented GL source. Adding
    // it to expected keeps 1د reconciliation balanced after the correction is
    // posted, and lets backfill recreate it if it is ever missing.
    var contractPlan = null;
    try { contractPlan = contractSalesCorrectionPlan(); } catch (e) { }
    if (contractPlan) {
      addExpected(contractPlan.sourceKey, 'legacy-contract-sales-correction', 'legacy-credit-sales',
        contractPlan.rows, true, contractPlan.date);
    }

    // Post-correction contract receivable gap is a documented adjustment too;
    // without this entry the reconciler would flag its own correcting GL rows.
    var arGapPlan = null;
    try { arGapPlan = arGapCorrectionPlan(); } catch (e) { }
    if (arGapPlan) {
      addExpected(arGapPlan.sourceKey, 'installment-ar-gap-correction', AR_GAP_CONTRACT_ID,
        arGapPlan.rows, true, arGapPlan.date);
    }

    // The matching cost leg is posted under its own durable source key.
    var arGapCogsPlan = null;
    try { arGapCogsPlan = arGapCogsCorrectionPlan(); } catch (e) { }
    if (arGapCogsPlan) {
      addExpected(arGapCogsPlan.sourceKey, 'installment-ar-gap-cogs-correction', AR_GAP_CONTRACT_ID,
        arGapCogsPlan.rows, true, arGapCogsPlan.date);
    }

    // Contracts created after the frozen correction post their own revenue and
    // cost legs; group those GL rows by sourceKey so reconciliation documents
    // them instead of flagging them as unexpected sources.
    var autoGlByEntry = {};
    stores().gl.forEach(function (row) {
      var eid = String((row && row.entryId) || '');
      if (!eid) return;
      (autoGlByEntry[eid] = autoGlByEntry[eid] || []).push({
        accountCode: String((row && row.accountCode) || ''),
        debit: Number((row && row.debit) || 0),
        credit: Number((row && row.credit) || 0)
      });
    });
    stores().je.forEach(function (e) {
      if (!e) return;
      var st = String(e.sourceType || '');
      if (st !== 'installment_sale' && st !== 'installment_cogs') return;
      var key = String(e.sourceKey || '');
      var rows = autoGlByEntry[String(e.id)] || [];
      if (!key || !rows.length) return;
      addExpected(key, st, String(e.sourceId || ''), rows, true,
        e.date || new Date().toISOString());
    });

    // Old opening-stock credits to capital are preserved but neutralised by a
    // documented adjustment, so reconciliation expects both the historic rows
    // and the single cash-funding correction.
    var capitalPlan = null;
    try { capitalPlan = openingStockCapitalCorrectionPlan(); } catch (e) { }
    if (capitalPlan) {
      addExpected(capitalPlan.sourceKey, 'legacy-opening-stock-capital-correction',
        'legacy-cash-funded', capitalPlan.rows, true, capitalPlan.date);
    }

    var s = stores();
    var entryById = {};
    s.je.forEach(function (e) { if (e) entryById[String(e.id)] = e; });
    s.gl.forEach(function (r) {
      if (!r) return;
      var e = entryById[String(r.entryId)];
      if (!e) { issue('ORPHAN_GL', 'سطر GL بلا قيد مصدر', String(r.id), 0); return; }
      var key = String(e.sourceKey || '');
      var row = actual[key] || { key: key, debitMinor: 0, creditMinor: 0, count: 0 };
      row.debitMinor += Number(r.debit) || 0;
      row.creditMinor += Number(r.credit) || 0;
      row.count += 1;
      actual[key] = row;
    });

    var jlTotal = 0, glTotal = 0;
    s.jl.forEach(function (l) { jlTotal += (Number(l && l.debit) || 0) + (Number(l && l.credit) || 0); });
    s.gl.forEach(function (r) { glTotal += (Number(r && r.debit) || 0) + (Number(r && r.credit) || 0); });
    if (jlTotal !== glTotal) issue('GL_JOURNAL_MISMATCH', 'مجموع GL لا يساوي مجموع سطور القيود',
      '', Math.abs(jlTotal - glTotal));

    Object.keys(expected).sort().forEach(function (key) {
      var exp = expected[key], act = actual[key];
      if (!act) {
        if (exp.debitMinor || exp.creditMinor) {
          issue('MISSING_GL', 'مصدر قديم بلا قيد في GL', key,
            Math.abs(exp.debitMinor) + Math.abs(exp.creditMinor));
        }
        return;
      }
      var delta = Math.abs(act.debitMinor - exp.debitMinor) + Math.abs(act.creditMinor - exp.creditMinor);
      if (delta) issue('AMOUNT_MISMATCH', 'فرق بين السجل القديم وGL', key, delta);
    });
    Object.keys(actual).sort().forEach(function (key) {
      if (expected[key]) return;
      var base = key;
      if (base.indexOf('reversal:') === 0) base = base.slice('reversal:'.length);
      var cut = base.indexOf('|correct-');
      if (cut >= 0) base = base.slice(0, cut);
      if (expected[base]) return;
      var act = actual[key];
      issue('UNEXPECTED_GL_SOURCE', 'قيد GL بمصدر غير موثق في السجلات القديمة', key,
        Math.abs(act.debitMinor) + Math.abs(act.creditMinor));
    });

    Object.keys(expected).sort().forEach(function (key) {
      var e = expected[key];
      var bucket = sources[e.source] || { source: e.source, keys: 0, debitMinor: 0, creditMinor: 0 };
      bucket.keys += 1;
      bucket.debitMinor += e.debitMinor;
      bucket.creditMinor += e.creditMinor;
      sources[e.source] = bucket;
    });

    var legacyOpenings = null, legacyDiagnostics = null;
    try {
      var bl = window.BusinessLogic;
      if (bl && typeof bl.registeredOpenings === 'function') legacyOpenings = bl.registeredOpenings();
      if (bl && typeof bl.unexplainedDiagnostics === 'function') legacyDiagnostics = bl.unexplainedDiagnostics();
    } catch (e) { }

    var glBalanced = buildGLTrialBalance().totals.balanced === true;
    var unexplained = minorToAmount(unexplainedMinor);
    var stop = issues.length > 0 || unexplainedMinor !== 0 || !glBalanced;
    return {
      source: 'reconciliation', readOnly: true,
      sources: Object.keys(sources).sort().map(function (k) { return sources[k]; }),
      expected: expected, actual: actual, skipped: skipped, issues: issues,
      postingPlans: postingPlans,
      unexplained: unexplained, glBalanced: glBalanced,
      balanced: !stop, stop: stop, migrationAllowed: !stop,
      legacyRegisteredOpenings: legacyOpenings, legacyDiagnostics: legacyDiagnostics,
      note: stop ? 'فرق غير مفسَّر أو قيد ناقص — يُوقف الترحيل'
        : 'مطابقة كاملة بين GL والقيود والسجلات القديمة'
    };
  }

  // ── المرحلة 1د: ترحيل محمي للمصادر الموثقة فقط بعد فحص القراءة فقط ──
  // يُنشئ قيود GL من خطة المطابقة نفسها؛ لا يلمس السجلات القديمة ولا يحذفها.
  async function backfillLegacyGL(input) {
    var before = buildReconciliationReport(input);
    var blocking = before.issues.filter(function (i) { return i.code !== 'MISSING_GL'; });
    if (blocking.length) {
      throw new Error('backfill_blocked:' + blocking.slice(0, 5).map(function (i) {
        return i.code + '@' + i.ref;
      }).join(','));
    }
    var s = stores();
    var existing = {};
    s.meta.forEach(function (m) { if (m && m.id) existing[String(m.id)] = true; });

    var added = 0, skipped = [], failed = [];
    before.postingPlans.forEach(function (plan) {
      if (existing[plan.key]) { skipped.push(plan.key); return; }
      var lines = plan.rows.map(function (l) {
        return {
          accountCode: String((l && l.accountCode) || ''),
          debit: plan.rowsInMinor ? minorToAmount(l.debit) : l.debit,
          credit: plan.rowsInMinor ? minorToAmount(l.credit) : l.credit
        };
      });
      try {
        postSync({
          sourceType: plan.source, sourceId: plan.sourceId,
          operationType: 'legacy', sourceKey: plan.key,
          date: plan.date, branch: 'MAIN', lines: lines
        });
        existing[plan.key] = true;
        added += 1;
      } catch (e) {
        failed.push({ key: plan.key, error: String((e && e.message) || e) });
      }
    });
    if (failed.length) {
      throw new Error('backfill_failed:' + JSON.stringify(failed.slice(0, 3)));
    }
    if (typeof saveData === 'function') await saveData();

    var check = reconcile();
    var after = buildReconciliationReport(input);
    var result = {
      source: 'backfill', readOnly: false,
      added: added, skipped: skipped, plans: before.postingPlans.length,
      before: { stop: before.stop, unexplained: before.unexplained, issues: before.issues.length },
      after: { stop: after.stop, unexplained: after.unexplained, migrationAllowed: after.migrationAllowed,
        issues: after.issues.map(function (i) { return i.code + '@' + i.ref; }) },
      reconcile: check
    };
    window.__accountingBackfillReport = result;
    audit('accounting_backfill', added, 'plans=' + before.postingPlans.length
      + ' | stopped=' + after.stop + ' | unexplained=' + after.unexplained);
    if (after.stop || !check.ok) {
      throw new Error('backfill_reconciliation_failed:' + JSON.stringify(result.after));
    }
    return result;
  }

  window.Accounting = {
    moduleVersion: '1a',
    phase: '1d',
    decimalToMinor: decimalToMinor,
    minorToAmount: minorToAmount,
    post: post,
    postSync: postSync,
    reverse: reverse,
    reverseSync: reverseSync,
    reverseBySource: reverseBySource,
    journalPlansFor: journalPlansFor,
    postCorrectionForTxn: postCorrectionForTxn,
    auditSkip: audit,
    reconcile: reconcile,
    reconcileLegacy: buildReconciliationReport,
    backfillLegacyGL: backfillLegacyGL,
    statement: statement,
    buildGLTrialBalance: buildGLTrialBalance,
    contractSalesCorrectionPlan: contractSalesCorrectionPlan,
    CONTRACT_CORRECTION_KEY: CONTRACT_CORRECTION_KEY,
    arGapCorrectionPlan: arGapCorrectionPlan,
    AR_GAP_CORRECTION_KEY: AR_GAP_CORRECTION_KEY,
    arGapCogsCorrectionPlan: arGapCogsCorrectionPlan,
    AR_GAP_COGS_CORRECTION_KEY: AR_GAP_COGS_CORRECTION_KEY,
    openingStockCapitalCorrectionPlan: openingStockCapitalCorrectionPlan,
    OPENING_STOCK_CAPITAL_CORRECTION_KEY: OPENING_STOCK_CAPITAL_CORRECTION_KEY,
    migrate: migrate,
    stores: stores
  };
  window.__runAccountingMigration = migrate;
  window.__backfillAccountingGL = backfillLegacyGL;
  window.__runAccountingReconciliation = function (input) {
    var report = buildReconciliationReport(input);
    window.__accountingReconciliation = report;
    return report;
  };
  window.__glReconciled = false;
  window.__accountingReady = true;

  // One-time adjusting entry for legacy credit sales. It waits for real data
  // init and the Phase 2 save gate, posts through the async path (so success is
  // only returned after IDB commits), and is idempotent by its fixed sourceKey.
  (function postContractSalesCorrection() {
    var attempts = 0;
    var MAX_ATTEMPTS = 60;

    function alreadyPosted() {
      return stores().meta.some(function (m) {
        return m && String(m.id) === CONTRACT_CORRECTION_KEY;
      });
    }

    function ready() {
      return window.__contractCorrectionDataReady === true
        && window.__phase2SaveGateReady === true
        && typeof window.saveData === 'function';
    }

    async function apply() {
      try {
        if (alreadyPosted() || stores().gl.some(isPostedCorrectionRow)) {
          window.__contractSalesCorrection = {
            status: 'already-applied', sourceKey: CONTRACT_CORRECTION_KEY
          };
          return;
        }
        var plan = contractSalesCorrectionPlan();
        if (!plan) {
          // If the adjustment is already visible in GL but its meta marker was
          // lost, treat it as applied rather than posting it a second time.
          var hasCorrectionGL = stores().gl.some(isPostedCorrectionRow);
          window.__contractSalesCorrection = {
            status: hasCorrectionGL ? 'already-applied' : 'not-applicable',
            sourceKey: CONTRACT_CORRECTION_KEY
          };
          return;
        }
        var entry = await post({
          sourceType: plan.sourceType,
          sourceId: plan.sourceId,
          operationType: plan.operationType,
          sourceKey: plan.sourceKey,
          date: plan.date,
          branch: 'MAIN',
          memo: 'تسوية مبيعات التقسيط والعربون — إثبات الإيراد والتكلفة',
          actor: 'system',
          lines: plan.rows.map(function (row) {
            return {
              accountCode: row.accountCode,
              debit: minorToAmount(row.debit),
              credit: minorToAmount(row.credit)
            };
          })
        });
        window.__contractSalesCorrection = {
          status: 'applied', sourceKey: CONTRACT_CORRECTION_KEY, entryId: entry.id,
          revenue: minorToAmount(plan.revenueMinor), cogs: minorToAmount(plan.cogsMinor)
        };
        audit('contract_sales_correction', CONTRACT_CORRECTION_KEY,
          'revenue=' + minorToAmount(plan.revenueMinor) + ' cogs=' + minorToAmount(plan.cogsMinor));
      } catch (e) {
        window.__contractSalesCorrection = {
          status: 'error', reason: String((e && e.message) || e), sourceKey: CONTRACT_CORRECTION_KEY
        };
        audit('contract_sales_correction_failed', CONTRACT_CORRECTION_KEY,
          String((e && e.message) || e));
      }
    }

    function tick() {
      if (ready()) { apply(); return; }
      if (attempts >= MAX_ATTEMPTS) {
        window.__contractSalesCorrection = {
          status: 'not-ready', sourceKey: CONTRACT_CORRECTION_KEY
        };
        return;
      }
      attempts += 1;
      setTimeout(tick, 500);
    }
    // Node-based static harnesses evaluate the engine without a timer API.
    if (typeof setTimeout === 'function') setTimeout(tick, 500);
  })();

  // One-time correcting entry for the receivable posted after the frozen
  // historical adjustment. Uses the same durable post path (IDB save awaited,
  // rollback on failure) and a fixed sourceKey so it can never post twice.
  (function postInstallmentArGapCorrection() {
    var attempts = 0;
    var MAX_ATTEMPTS = 60;

    function postedExists() {
      return stores().meta.some(function (m) {
        return m && String(m.id) === AR_GAP_CORRECTION_KEY;
      }) || stores().gl.some(isPostedArGapRow);
    }

    function ready() {
      return window.__contractCorrectionDataReady === true
        && window.__phase2SaveGateReady === true
        && typeof window.saveData === 'function';
    }

    async function apply() {
      try {
        if (postedExists()) {
          var appliedPlan = arGapCorrectionPlan();
          window.__installmentArGapCorrection = {
            status: 'already-applied', sourceKey: AR_GAP_CORRECTION_KEY,
            total: appliedPlan ? minorToAmount(appliedPlan.amountMinor) : undefined
          };
          return;
        }
        var plan = arGapCorrectionPlan();
        if (!plan) {
          window.__installmentArGapCorrection = {
            status: 'not-applicable', sourceKey: AR_GAP_CORRECTION_KEY
          };
          return;
        }
        var entry = await post({
          sourceType: plan.sourceType,
          sourceId: plan.sourceId,
          operationType: plan.operationType,
          sourceKey: plan.sourceKey,
          date: plan.date,
          branch: 'MAIN',
          memo: 'تصحيح ذمم العملاء — إثبات بيع العقد 6',
          actor: 'system',
          lines: plan.rows.map(function (row) {
            return {
              accountCode: row.accountCode,
              debit: minorToAmount(row.debit),
              credit: minorToAmount(row.credit)
            };
          })
        });
        window.__installmentArGapCorrection = {
          status: 'applied', sourceKey: AR_GAP_CORRECTION_KEY,
          entryId: entry.id, total: minorToAmount(plan.amountMinor)
        };
        audit('installment_ar_gap_correction', AR_GAP_CORRECTION_KEY,
          'total=' + minorToAmount(plan.amountMinor));
        // logAudit only appends in memory; persist the audit row before success.
        await saveData();
      } catch (e) {
        window.__installmentArGapCorrection = {
          status: 'error', reason: String((e && e.message) || e),
          sourceKey: AR_GAP_CORRECTION_KEY
        };
        audit('installment_ar_gap_correction_failed', AR_GAP_CORRECTION_KEY,
          String((e && e.message) || e));
      }
    }

    function tick() {
      if (ready()) { apply(); return; }
      if (attempts >= MAX_ATTEMPTS) {
        window.__installmentArGapCorrection = {
          status: 'not-ready', sourceKey: AR_GAP_CORRECTION_KEY
        };
        return;
      }
      attempts += 1;
      setTimeout(tick, 500);
    }
    if (typeof setTimeout === 'function') setTimeout(tick, 500);
  })();

  // Matching cost leg of the contract-6 correction. Stock was reduced at
  // creation without a GL entry; this mirrors legacy-contract-sales-correction
  // without editing the already posted receivable entry.
  (function postInstallmentArGapCogsCorrection() {
    var attempts = 0;
    var MAX_ATTEMPTS = 60;

    function postedExists() {
      return stores().meta.some(function (m) {
        return m && String(m.id) === AR_GAP_COGS_CORRECTION_KEY;
      }) || stores().gl.some(isPostedArGapCogsRow);
    }

    function ready() {
      return window.__contractCorrectionDataReady === true
        && window.__phase2SaveGateReady === true
        && typeof window.saveData === 'function';
    }

    async function apply() {
      try {
        if (postedExists()) {
          var appliedPlan = arGapCogsCorrectionPlan();
          window.__installmentArGapCogsCorrection = {
            status: 'already-applied', sourceKey: AR_GAP_COGS_CORRECTION_KEY,
            total: appliedPlan ? minorToAmount(appliedPlan.amountMinor) : undefined
          };
          return;
        }
        var plan = arGapCogsCorrectionPlan();
        if (!plan) {
          window.__installmentArGapCogsCorrection = {
            status: 'not-applicable', sourceKey: AR_GAP_COGS_CORRECTION_KEY
          };
          return;
        }
        var entry = await post({
          sourceType: plan.sourceType,
          sourceId: plan.sourceId,
          operationType: plan.operationType,
          sourceKey: plan.sourceKey,
          date: plan.date,
          branch: 'MAIN',
          memo: 'تصحيح ذمم العملاء — تكلفة بيع العقد 6',
          actor: 'system',
          lines: plan.rows.map(function (row) {
            return {
              accountCode: row.accountCode,
              debit: minorToAmount(row.debit),
              credit: minorToAmount(row.credit)
            };
          })
        });
        window.__installmentArGapCogsCorrection = {
          status: 'applied', sourceKey: AR_GAP_COGS_CORRECTION_KEY,
          entryId: entry.id, total: minorToAmount(plan.amountMinor)
        };
        audit('installment_ar_gap_cogs_correction', AR_GAP_COGS_CORRECTION_KEY,
          'total=' + minorToAmount(plan.amountMinor));
        // logAudit only appends in memory; persist the audit row before success.
        await saveData();
      } catch (e) {
        window.__installmentArGapCogsCorrection = {
          status: 'error', reason: String((e && e.message) || e),
          sourceKey: AR_GAP_COGS_CORRECTION_KEY
        };
        audit('installment_ar_gap_cogs_correction_failed', AR_GAP_COGS_CORRECTION_KEY,
          String((e && e.message) || e));
      }
    }

    function tick() {
      if (ready()) { apply(); return; }
      if (attempts >= MAX_ATTEMPTS) {
        window.__installmentArGapCogsCorrection = {
          status: 'not-ready', sourceKey: AR_GAP_COGS_CORRECTION_KEY
        };
        return;
      }
      attempts += 1;
      setTimeout(tick, 500);
    }
    if (typeof setTimeout === 'function') setTimeout(tick, 500);
  })();

  // Move legacy opening-stock capital credits back to the accounts that paid.
  // Additive only: the original entries stay untouched and the fixed sourceKey
  // makes this safe to re-run after a reinstall.
  (function postOpeningStockCapitalCorrection() {
    var attempts = 0;
    var MAX_ATTEMPTS = 60;

    function postedExists() {
      return stores().meta.some(function (m) {
        return m && String(m.id) === OPENING_STOCK_CAPITAL_CORRECTION_KEY;
      }) || stores().gl.some(isPostedOpeningStockCapitalCorrectionRow);
    }

    function ready() {
      return window.__contractCorrectionDataReady === true
        && window.__phase2SaveGateReady === true
        && typeof window.saveData === 'function';
    }

    async function apply() {
      try {
        if (postedExists()) {
          window.__openingStockCapitalCorrection = {
            status: 'already-applied', sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY
          };
          return;
        }
        var plan = openingStockCapitalCorrectionPlan();
        if (!plan) {
          window.__openingStockCapitalCorrection = {
            status: 'not-applicable', sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY
          };
          return;
        }
        var entry = await post({
          sourceType: plan.sourceType,
          sourceId: plan.sourceId,
          operationType: plan.operationType,
          sourceKey: plan.sourceKey,
          date: plan.date,
          branch: 'MAIN',
          memo: 'تسوية تمويل المخزون الافتتاحي — تحويل رأس المال إلى الحسابات الدافعة',
          actor: 'system',
          lines: plan.rows.map(function (row) {
            return {
              accountCode: row.accountCode,
              debit: minorToAmount(row.debit),
              credit: minorToAmount(row.credit)
            };
          })
        });
        window.__openingStockCapitalCorrection = {
          status: 'applied', sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY,
          entryId: entry.id, total: minorToAmount(plan.totalMinor)
        };
        audit('opening_stock_capital_correction', OPENING_STOCK_CAPITAL_CORRECTION_KEY,
          'total=' + minorToAmount(plan.totalMinor));
      } catch (e) {
        window.__openingStockCapitalCorrection = {
          status: 'error', reason: String((e && e.message) || e),
          sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY
        };
        audit('opening_stock_capital_correction_failed', OPENING_STOCK_CAPITAL_CORRECTION_KEY,
          String((e && e.message) || e));
      }
    }

    function tick() {
      if (ready()) { apply(); return; }
      if (attempts >= MAX_ATTEMPTS) {
        window.__openingStockCapitalCorrection = {
          status: 'not-ready', sourceKey: OPENING_STOCK_CAPITAL_CORRECTION_KEY
        };
        return;
      }
      attempts += 1;
      setTimeout(tick, 500);
    }
    if (typeof setTimeout === 'function') setTimeout(tick, 500);
  })();

  // Native backups: merge the new stores into the Android JSON payloads.
  (function hookNativeBackup() {
    try {
      var bridge = window.AndroidBridge;
      function withStores(json) {
        try {
          var parsed = JSON.parse(json);
          GL_KEYS.forEach(function (key) {
            var raw = null;
            try { raw = localStorage.getItem(key); } catch (e) { }
            var value = [];
            if (raw) { try { value = JSON.parse(raw); } catch (e) { } }
            parsed[key] = Array.isArray(value) ? value : [];
          });
          return JSON.stringify(parsed);
        } catch (e) { return json; }
      }
      if (bridge && bridge.saveAutoBackup && !bridge.__gl1aAutoWrapped) {
        var originalAuto = bridge.saveAutoBackup.bind(bridge);
        bridge.saveAutoBackup = function (json) { return originalAuto(withStores(json)); };
        bridge.__gl1aAutoWrapped = true;
      }
      if (bridge && bridge.saveToDriveFolder && !bridge.__gl1aDriveWrapped) {
        var originalDrive = bridge.saveToDriveFolder.bind(bridge);
        bridge.saveToDriveFolder = function (json, name) { return originalDrive(withStores(json), name); };
        bridge.__gl1aDriveWrapped = true;
      }
      if (window.__buildBackup && !window.__gl1aBuildWrapped) {
        var originalBuild = window.__buildBackup;
        window.__buildBackup = function () {
          var built = originalBuild();
          GL_KEYS.forEach(function (key) {
            var raw = null;
            try { raw = localStorage.getItem(key); } catch (e) { }
            var value = [];
            if (raw) { try { value = JSON.parse(raw); } catch (e) { } }
            built[key] = Array.isArray(value) ? value : [];
          });
          return built;
        };
        window.__gl1aBuildWrapped = true;
      }
    } catch (e) { }
  })();

  // المرحلة 1ب: كل قيد يُنشأ عبر postTransaction يحصل على قيد مزدوج فورًا.
  // نُغلّف الدالة بعد وجود غلاف التدقيق القديم، فلا نفقد أثر post_failed.
  (function wrapBusinessPostTransaction() {
    try {
      if (!window.BusinessLogic || typeof window.BusinessLogic.postTransaction !== 'function') return;
      if (window.BusinessLogic.__gl1aPostWrapped) return;
      var bl = window.BusinessLogic;
      var orig = bl.postTransaction.bind(bl);
      bl.postTransaction = function (o) {
        var txn = orig(o);
        if (!txn) return txn;
        var ids = [];
        try {
          var plans = journalPlansFor(o, txn);
          for (var i = 0; i < plans.length; i += 1) {
            var plan = plans[i];
            var entry = postSync({
              sourceType: plan.sourceType,
              sourceId: plan.sourceId,
              operationType: plan.operationType,
              sourceKey: plan.sourceKey,
              date: txn.date || (o && o.date) || new Date().toISOString(),
              branch: (o && o.branch) || 'MAIN',
              memo: (txn.notes || '') + (plan.tag ? ' [' + plan.tag + ']' : ''),
              actor: txn.employeeId || (typeof window.__esActor === 'function' ? window.__esActor() : 'system'),
              lines: plan.lines,
              transactionId: txn.id
            });
            ids.push(entry.id);
          }
        } catch (e) {
          rollbackPendingForTxn(txn.id);
          removeTransaction(txn.id);
          audit('journal_failed', (o && o.sourceId) || txn.id, String((e && e.message) || e));
          try {
            if (typeof logAudit === 'function') {
              logAudit('post_failed', 'محاسبة', (o && o.sourceType) || '', 'فشل القيد: ' + String((e && e.message) || e));
            }
          } catch (x) { }
          return null;
        }
        try {
          Object.defineProperty(txn, 'journalEntryIds', { value: ids, enumerable: false, configurable: true });
        } catch (e) { }
        return txn;
      };
      bl.__gl1aPostWrapped = true;
    } catch (e) { }
  })();

  /* ── المرحلة 1ج: المسارات التي تتجاوز postTransaction ─────────────── */
  (function wrapDirectMutationPaths() {
    try {
      var bl = window.BusinessLogic;
      if (!bl) return;

      function rollbackNewEntries(knownIds) {
        stores().je.filter(function (e) {
          return e && knownIds.indexOf(String(e.id)) < 0;
        }).slice().forEach(rollbackPosted);
      }

      function wrapMethod(name, handler, before) {
        var flag = '__gl1c_' + name;
        if (typeof bl[name] !== 'function' || bl[flag]) return;
        var orig = bl[name].bind(bl);
        bl[name] = function () {
          var args = Array.prototype.slice.call(arguments);
          var self = this;
          var snap = typeof before === 'function' ? before.apply(self, args) : null;
          var knownIds = stores().je.map(function (e) { return String(e.id); });
          var out = orig.apply(self, args);
          function done(res) {
            var ok = !res || res.success !== false;
            try {
              if (ok) handler(res, args, snap, self);
            } catch (e) {
              audit('journal_hook_failed', name, String((e && e.message) || e));
              ok = false;
            }
            if (!ok) rollbackNewEntries(knownIds);
            // The wrapped methods save internally; this extra save guarantees
            // the journal rows are persisted even for paths that do not.
            try {
              if (typeof saveData === 'function') saveData();
            } catch (e) {
              audit('journal_flush_failed', name, String((e && e.message) || e));
            }
            return res;
          }
          if (out && typeof out.then === 'function') return out.then(done);
          return done(out);
        };
        bl[flag] = true;
      }

      function moneyMinor(value) {
        try { return decimalToMinor(value); } catch (e) { return 0; }
      }
      function productMinor(unit, qty) {
        var m = moneyMinor(unit);
        var n = parseInt(qty, 10);
        return (m > 0 && n > 0) ? m * n : 0;
      }
      function amt(minor) { return minorToAmount(minor); }
      function findById(list, id) {
        var found = null;
        (Array.isArray(list) ? list : []).some(function (row) {
          if (row && String(row.id) === String(id)) { found = row; return true; }
          return false;
        });
        return found;
      }
      function txnSnapshot() {
        try {
          if (typeof transactions === 'undefined' || !Array.isArray(transactions)) return [];
          return transactions.map(function (t) {
            return {
              id: t.id, amount: t.amount, type: t.type, accountId: t.accountId,
              merchantId: t.merchantId, instId: t.instId, arabonId: t.arabonId,
              partnerId: t.partnerId, toAccountId: t.toAccountId, fromAccountId: t.fromAccountId,
              sourceType: t.sourceType, sourceId: t.sourceId, operationType: t.operationType,
              date: t.date, notes: t.notes
            };
          });
        } catch (e) { return []; }
      }
      function correctChangedTransactions(before, reason) {
        var after = txnSnapshot();
        after.forEach(function (txn) {
          var old = findById(before, txn.id);
          if (!old) return;
          var changed = moneyMinor(old.amount) !== moneyMinor(txn.amount)
            || String(old.accountId) !== String(txn.accountId);
          if (!changed) return;
          reverseBySource(txn.sourceType, txn.sourceId, txn.operationType, reason);
          postCorrectionForTxn(txn, reason);
        });
      }

      function ensurePartnerCode(partnerId) {
        var code = '212-PTR-' + String(partnerId);
        var s = stores();
        var exists = s.coa.some(function (a) { return a && String(a.code) === code; });
        if (!exists) {
          s.coa.push({
            id: 'coa-' + code.replace(/[^A-Za-z0-9_-]/g, '_'), code: code,
            name: 'رأس مال شريك ' + partnerId, type: 'liability', nature: 'credit',
            parentCode: '212-PTR', group: 'liability', isControl: false, active: true,
            source: 'partner', sourceId: String(partnerId),
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
          });
        }
        return code;
      }

      function recordMerchantSale(sourceId, totalMinor, cogsMinor, date, memo, keySuffix) {
        if (totalMinor <= 0) return;
        var base = 'merchant_sale|' + String(sourceId) + '|create';
        var suffix = keySuffix ? '|' + keySuffix : '';
        var total = amt(totalMinor);
        postSync({
          sourceType: 'merchant_sale', sourceId: String(sourceId), operationType: 'create',
          sourceKey: base + '|receivable' + suffix, date: date, branch: 'MAIN', memo: memo + ' [ذمة]',
          lines: [
            { accountCode: '116-MAR', debit: total, credit: 0 },
            { accountCode: '411-SAL', debit: 0, credit: total }
          ]
        });
        if (cogsMinor > 0) {
          var cost = amt(cogsMinor);
          postSync({
            sourceType: 'merchant_sale', sourceId: String(sourceId), operationType: 'create',
            sourceKey: base + '|cogs' + suffix, date: date, branch: 'MAIN', memo: memo + ' [تكلفة]',
            lines: [
              { accountCode: '511-COGS', debit: cost, credit: 0 },
              { accountCode: '114-INV', debit: 0, credit: cost }
            ]
          });
        }
      }

      function recordMerchantPurchase(sourceId, totalMinor, date, memo, keySuffix) {
        if (totalMinor <= 0) return;
        var total = amt(totalMinor);
        var suffix = keySuffix ? '|' + keySuffix : '';
        postSync({
          sourceType: 'merchant_purchase', sourceId: String(sourceId), operationType: 'create',
          sourceKey: 'merchant_purchase|' + String(sourceId) + '|create|payable' + suffix,
          date: date, branch: 'MAIN', memo: memo + ' [ذمة]',
          lines: [
            { accountCode: '114-INV', debit: total, credit: 0 },
            { accountCode: '211-AP', debit: 0, credit: total }
          ]
        });
      }

      // Every new installment contract carries its own revenue and cost legs.
      // The frozen legacy correction must never be relied on for new contracts.
      function recordInstallmentSale(res) {
        if (!res || res.success === false || !res.installmentId) return;
        var inst = null;
        try {
          inst = findById(typeof installments !== 'undefined' ? installments : [], res.installmentId);
        } catch (e) { return; }
        if (!inst) return;
        var sourceId = String(inst.id);
        var revenueMinor = moneyMinor(inst.paidUpfront) + moneyMinor(inst.remainingBalance);
        var costMinor = moneyMinor(inst.unitCost);
        if (revenueMinor <= 0 || costMinor <= 0) return;
        var date = inst.date || new Date().toISOString();
        var label = 'بيع عقد تقسيط | ' + (inst.deviceName || sourceId);
        postSync({
          sourceType: 'installment_sale', sourceId: sourceId, operationType: 'create',
          sourceKey: 'installment_sale|' + sourceId + '|create|revenue',
          date: date, branch: 'MAIN', memo: label + ' [ذمة]',
          lines: [
            { accountCode: '115-AR', debit: amt(revenueMinor), credit: 0 },
            { accountCode: '411-SAL', debit: 0, credit: amt(revenueMinor) }
          ]
        });
        postSync({
          sourceType: 'installment_cogs', sourceId: sourceId, operationType: 'create',
          sourceKey: 'installment_cogs|' + sourceId + '|create|cost',
          date: date, branch: 'MAIN', memo: label + ' [تكلفة]',
          lines: [
            { accountCode: '511-COGS', debit: amt(costMinor), credit: 0 },
            { accountCode: '114-INV', debit: 0, credit: amt(costMinor) }
          ]
        });
      }

      function merchantUnitCost(self, opts) {
        if (opts && opts.unitCost) return opts.unitCost;
        try {
          var prod = findById(typeof products !== 'undefined' ? products : [], opts && opts.productId);
          return prod ? self.stockUnitCost(prod) : 0;
        } catch (e) { return 0; }
      }

      wrapMethod('createInstallment', function (res) {
        recordInstallmentSale(res);
      });

      wrapMethod('sellToMerchant', function (res, args) {
        var o = args[0] || {};
        var sid = res.sourceId || o.sourceId || '';
        recordMerchantSale(sid, moneyMinor(o.actualTotal),
          productMinor(merchantUnitCost(this, o), o.qty), o.date || new Date().toISOString(),
          'بيع تاجر آجل ' + sid);
      });

      wrapMethod('purchaseFromMerchant', function (res, args) {
        var o = args[0] || {};
        recordMerchantPurchase(res.sourceId || o.sourceId || o.transactionId || '',
          productMinor(o.costPrice, o.qty), o.date || new Date().toISOString(),
          'شراء من تاجر آجل ' + (res.sourceId || ''));
      });

      wrapMethod('editMerchantSaleAtomic', function (res, args, snap, self) {
        var o = args[0] || {};
        var sale = findById(typeof merchantSales !== 'undefined' ? merchantSales : [], o.saleId);
        if (!sale || !sale.transactionId) return;
        var reason = 'تعديل بيع تاجر #' + o.saleId;
        reverseBySource('merchant_sale', sale.transactionId, 'create', reason);
        var cost = (sale.unitCost != null ? sale.unitCost : merchantUnitCost(self, o));
        recordMerchantSale(sale.transactionId, moneyMinor(res.total), productMinor(cost, res.qty),
          sale.date || new Date().toISOString(), reason, 'correct-' + self.genId());
      }, function () {
        return findById(typeof merchantSales !== 'undefined' ? merchantSales : [], (arguments[0] || {}).saleId);
      });

      wrapMethod('editMerchantPurchaseAtomic', function (res, args, snap, self) {
        var o = args[0] || {};
        var purchase = findById(typeof merchantPurchases !== 'undefined' ? merchantPurchases : [], o.purchaseId);
        if (!purchase || !purchase.transactionId) return;
        var reason = 'تعديل شراء تاجر #' + o.purchaseId;
        reverseBySource('merchant_purchase', purchase.transactionId, 'create', reason);
        recordMerchantPurchase(purchase.transactionId, moneyMinor(res.total),
          purchase.date || new Date().toISOString(), reason, 'correct-' + self.genId());
      }, function () {
        return findById(typeof merchantPurchases !== 'undefined' ? merchantPurchases : [], (arguments[0] || {}).purchaseId);
      });

      wrapMethod('deleteMerchantSaleAtomic', function (res, args, snap) {
        if (!snap || !snap.transactionId) return;
        reverseBySource('merchant_sale', snap.transactionId, 'create',
          'حذف بيع تاجر #' + (args[0] || '') + (args[1] ? ' — ' + args[1] : ''));
      }, function () {
        return findById(typeof merchantSales !== 'undefined' ? merchantSales : [], arguments[0]);
      });

      wrapMethod('deleteMerchantPurchaseAtomic', function (res, args, snap) {
        if (!snap || !snap.transactionId) return;
        reverseBySource('merchant_purchase', snap.transactionId, 'create',
          'حذف شراء تاجر #' + (args[0] || '') + (args[1] ? ' — ' + args[1] : ''));
      }, function () {
        return findById(typeof merchantPurchases !== 'undefined' ? merchantPurchases : [], arguments[0]);
      });

      wrapMethod('convertArabonToInstallment', function (res) {
        audit('journal_skipped', 'arabon:' + (res.installmentId || ''),
          'arabon_to_installment: إعادة هيكلة دين قائم بلا قيد مالي جديد');
      });

      wrapMethod('voidOperation', function (res, args) {
        var reason = String(args[2] || 'إلغاء');
        var txns = Array.isArray(args[3]) ? args[3] : (args[3] ? [args[3]] : []);
        txns.forEach(function (t) {
          if (!t) return;
          reverseBySource(t.sourceType, t.sourceId, t.operationType, reason);
        });
      });

      wrapMethod('admitPartner', function (res, args, snap) {
        var rec = res.record || {};
        var sid = String(res.admissionId || rec.id || '');
        if (!sid) return;
        var date = (snap && snap.date) || rec.date || new Date().toISOString();
        var method = String((snap && snap.method) || 'cash_injection');
        var entrant = ensurePartnerCode(res.newPartnerId || rec.newPartnerId);
        var total = moneyMinor(res.amount != null ? res.amount : rec.amountPaid);
        var transferred = moneyMinor(res.capitalTransferred != null ? res.capitalTransferred : rec.capitalTransferred);
        if (method === 'cash_injection' && total > 0 && rec.accountId) {
          postSync({
            sourceType: 'partner_admission', sourceId: sid, operationType: 'direct',
            sourceKey: 'partner_admission|' + sid + '|direct|cash', date: date, branch: 'MAIN',
            memo: 'إيداع شريك جديد',
            lines: [
              { accountCode: 'ACC-' + String(rec.accountId), debit: amt(total), credit: 0 },
              { accountCode: entrant, debit: 0, credit: amt(total) }
            ]
          });
        } else if (method === 'stake_purchase' && transferred > 0 && rec.sellerId) {
          var seller = ensurePartnerCode(rec.sellerId);
          postSync({
            sourceType: 'partner_admission', sourceId: sid, operationType: 'direct',
            sourceKey: 'partner_admission|' + sid + '|direct|capital', date: date, branch: 'MAIN',
            memo: 'نقل حصة رأس مال بين الشركاء',
            lines: [
              { accountCode: seller, debit: amt(transferred), credit: 0 },
              { accountCode: entrant, debit: 0, credit: amt(transferred) }
            ]
          });
        } else {
          audit('journal_skipped', 'partner_admission|' + sid,
            'admission_method_unmapped:' + method);
        }
      }, function () {
        var o = arguments[0] || {};
        return { method: o.method, date: o.date };
      });

      wrapMethod('reversePartnerAdmission', function (res, args) {
        reverseBySource('partner_admission', args[0], 'direct', 'عكس دخول شريك');
      });

      wrapMethod('reversePartnerDistribution', function (res, args, snap) {
        (Array.isArray(snap) ? snap : []).forEach(function (t) {
          reverseBySource(t.sourceType, t.sourceId, t.operationType, 'عكس توزيع أرباح');
        });
      }, function () {
        var id = String(arguments[0] || '');
        try {
          if (typeof transactions === 'undefined' || !Array.isArray(transactions)) return [];
          return transactions.filter(function (t) {
            return t && (String(t.distributionId || '') === id
              || (t.sourceType === 'partner_profit_distribution' && String(t.sourceId) === id));
          }).map(function (t) {
            return { sourceType: t.sourceType, sourceId: t.sourceId, operationType: t.operationType };
          });
        } catch (e) { return []; }
      });

      wrapMethod('amortizeGoodwill', function () {
        audit('journal_skipped', 'goodwill', 'amortize_goodwill: لا رمز أصل مؤقت — يُترك لمرحلة لاحقة');
      });

      // Direct in-place amount edits: reverse the posted leg, then post a
      // documented correcting leg with a fresh source key.
      ['editTransaction', 'editManualTransaction', 'editInstallment', 'editArabon',
        'editMerchantPayment', 'editMerchantPaymentOut'].forEach(function (name) {
        wrapMethod(name, function (res, args, snap) {
          correctChangedTransactions(snap, 'تعديل مباشر: ' + name);
        }, txnSnapshot);
      });
    } catch (e) { }
  })();
})();
</script>
`;
  const bodyAt = s.lastIndexOf('</body>');
  if (bodyAt < 0) throw new Error('gl1a body anchor missing');
  s = s.slice(0, bodyAt) + glModule + s.slice(bodyAt);
  return s;
}

// عرض أكواد شجرة الحسابات: نفس خريطة الأكواد المستخدمة في التقرير تُطبَّق
// على الشجرة والطباعة وCSV. أكواد GL المخزّنة وأكواد القيود لا تُلمس.
function patchCoaAccountCodes(input) {
  let s = input;
  s = repCount(s,
    "' + esc(n.code) + '</td>'",
    "' + esc(window.__esReportAccountCode(n)) + '</td>'",
    2, 'coa tree code cells');
  s = repCount(s,
    "' + esc(l.code) + '</td>'",
    "' + esc(window.__esReportAccountCode(l)) + '</td>'",
    2, 'coa trial code cells');
  s = repOnce(s,
    'rows.push([l.code, l.name, ',
    'rows.push([window.__esReportAccountCode(l), l.name, ',
    'coa csv code column');
  return s;
}

// شجرة الحسابات تعرض المجموعات فقط؛ أوراق الحسابات تظهر مرة واحدة في
// ميزان المراجعة (والطباعة/CSV). مكوّنات الميزان وأكواد GL لا تُلمس.
function patchCoaGroupsOnly(input) {
  let s = input;
  s = repOnce(s,
    'return tb.tree.map(n => {',
    'return tb.tree.filter(n => n.level <= 2).map(n => {',
    'coa screen tree groups only');
  s = repOnce(s,
    'const treeRows = tb.tree.map(n => {',
    'const treeRows = tb.tree.filter(n => n.level <= 2).map(n => {',
    'coa print tree groups only');
  s = repCount(s,
    '🌳 الهيكل (5 مجموعات / 3 مستويات)',
    '🌳 الهيكل (المجموعات فقط)',
    2, 'coa tree headers');
  return s;
}

// المرحلة 1هـ: محوّل توافق يجعل مزوّد الميزان في الواجهة يقرأ من GL فقط،
// مع الإبقاء على الميزان القديم كمسار احتياطي إذا لم تتحقق بوابة 1د.
function patchGLTrialBalanceUI(input) {
  // Idempotent: the cached bundle may already contain this module.
  if (input.indexOf('/* accounting-ui-1e:') !== -1) return input;
  const uiModule = `<script>
/* accounting-ui-1e: injected by prepare.js; app_fixed.html untouched */
(function () {
  'use strict';
  var A = window.Accounting;
  var BL = window.BusinessLogic;
  if (!A || !BL || typeof A.buildGLTrialBalance !== 'function' || typeof BL.buildTrialBalance !== 'function') return;

  var legacyBuild = BL.buildTrialBalance.bind(BL);
  window.__legacyBuildTrialBalance = legacyBuild;
  window.__glUiAdapter = { active: false, lastReason: 'not-checked', source: 'pending' };

  function amount(n) {
    var v = Number(n);
    return Math.round((isFinite(v) ? v : 0) * 100) / 100;
  }

  function glForUI() {
    if (typeof A.reconcileLegacy !== 'function' || typeof A.reconcile !== 'function') return null;
    var r;
    try { r = A.reconcileLegacy(); } catch (e) { return null; }
    if (!r || r.stop !== false || r.balanced !== true || r.glBalanced !== true
        || r.migrationAllowed !== true || r.unexplained !== 0
        || (r.issues && r.issues.length)) return null;
    try { A.reconcile(); } catch (e) { return null; }
    var s;
    try { s = A.stores(); } catch (e) { return null; }
    if (!s || !s.je.length || !s.gl.length) return null;
    var gl = A.buildGLTrialBalance();
    if (!gl || !gl.totals || gl.totals.reconciled !== true || gl.totals.balanced !== true
        || !gl.leaves || !gl.leaves.length) return null;
    return gl;
  }

  function accountMeta() {
    var map = {};
    try {
      (A.stores().coa || []).forEach(function (a) {
        if (a && a.code) map[String(a.code)] = a;
      });
    } catch (e) { }
    return map;
  }

  function kindOf(code, meta) {
    var t = String((meta && (meta.type || meta.group)) || '').toLowerCase();
    if (t === 'cash' || t === 'bank' || t === 'vodafone' || t === 'asset'
        || /^1/.test(code) || /^ACC-/.test(code)) return 'asset';
    if (t === 'liability' || /^2/.test(code)) return 'liability';
    if (t === 'equity' || /^3/.test(code)) return 'equity';
    if (t === 'revenue' || /^4/.test(code)) return 'revenue';
    if (t === 'expense' || /^5/.test(code)) return 'expense';
    return 'other';
  }

  function groupFor(code, kind) {
    if (kind === 'asset') return '11';
    if (kind === 'liability') return '21';
    if (kind === 'equity') return '31';
    if (kind === 'revenue') return '41';
    if (kind === 'expense') return /^511/.test(code) ? '51' : '52';
    return null;
  }

  function signed(l, kind) {
    var d = Number(l.debit) || 0;
    var c = Number(l.credit) || 0;
    return (kind === 'liability' || kind === 'equity' || kind === 'revenue') ? (c - d) : (d - c);
  }

  function toLegacyShape(gl) {
    var meta = accountMeta();
    var kinds = {};
    var leaves = gl.leaves.map(function (l) {
      var code = String(l.code || '');
      var m = meta[code] || null;
      var kind = kindOf(code, m);
      kinds[code] = kind;
      return {
        parent: groupFor(code, kind),
        code: code,
        name: (m && m.name) || code,
        debit: amount(l.debit),
        credit: amount(l.credit),
        balance: amount((Number(l.debit) || 0) - (Number(l.credit) || 0)),
        opening: amount(l.opening),
        debitMovement: amount(l.debitMovement),
        creditMovement: amount(l.creditMovement),
        closing: amount(l.closing),
        nature: l.nature || (kind === 'liability' || kind === 'equity' || kind === 'revenue' ? 'credit' : 'debit'),
        source: 'GL',
        lines: Number(l.lines) || 0
      };
    });

    var defs = [
      ['1', 'الأصول', null], ['11', 'الأصول المتداولة', '1'],
      ['2', 'الالتزامات', null], ['21', 'الالتزامات المتداولة', '2'],
      ['3', 'حقوق الملكية', null], ['31', 'رأس المال', '3'],
      ['4', 'الإيرادات', null], ['41', 'إيرادات النشاط', '4'],
      ['5', 'المصروفات', null], ['51', 'تكلفة المبيعات', '5'], ['52', 'المصروفات التشغيلية', '5']
    ];
    var nodes = {};
    defs.forEach(function (row) {
      nodes[row[0]] = {
        code: row[0], name: row[1], parent: row[2],
        level: row[2] ? (nodes[row[2]] ? nodes[row[2]].level + 1 : 2) : 1,
        debit: 0, credit: 0
      };
    });
    leaves.forEach(function (l) {
      var parent = groupFor(l.code, kinds[l.code]);
      nodes[l.code] = {
        code: l.code, name: l.name, parent: parent,
        level: parent && nodes[parent] ? nodes[parent].level + 1 : 1,
        debit: l.debit, credit: l.credit
      };
    });
    Object.keys(nodes).sort(function (a, b) { return b.length - a.length; }).forEach(function (code) {
      var n = nodes[code];
      if (n.parent && nodes[n.parent]) {
        nodes[n.parent].debit = amount(nodes[n.parent].debit + n.debit);
        nodes[n.parent].credit = amount(nodes[n.parent].credit + n.credit);
      }
    });
    var order = [];
    defs.concat(leaves).forEach(function (row) {
      var code = Array.isArray(row) ? row[0] : row.code;
      if (order.indexOf(code) < 0) order.push(code);
    });
    var tree = order.map(function (code) { return nodes[code]; }).filter(function (n) {
      return n && (Math.abs(n.debit) >= 0.005 || Math.abs(n.credit) >= 0.005 || n.level <= 2);
    });

    var assets = 0, liabilities = 0, capital = 0;
    var income = { revenue: 0, otherIncome: 0, interest: 0, cogs: 0, expenses: 0, commissions: 0, netProfit: 0 };
    leaves.forEach(function (l) {
      var kind = kinds[l.code];
      var v = signed(l, kind);
      if (kind === 'asset') assets += v;
      else if (kind === 'liability') liabilities += v;
      else if (kind === 'equity') capital += v;
      else if (kind === 'revenue') {
        income.revenue += v;
        if (/^412/.test(l.code)) income.otherIncome += v;
        if (/^413/.test(l.code)) income.interest += v;
      } else if (kind === 'expense') {
        if (/^511/.test(l.code)) income.cogs += v;
        else income.expenses += v;
      }
    });
    income.revenue = amount(income.revenue);
    income.otherIncome = amount(income.otherIncome);
    income.interest = amount(income.interest);
    income.cogs = amount(income.cogs);
    income.expenses = amount(income.expenses);
    income.commissions = 0;
    income.netProfit = amount(income.revenue - income.cogs - income.expenses - income.commissions);

    var summary = {
      assets: amount(assets),
      liabilities: amount(liabilities),
      capital: amount(capital),
      netProfit: income.netProfit,
      difference: amount(gl.totals.difference),
      explained: 0,
      unexplained: 0,
      balanced: gl.totals.balanced === true
    };

    return {
      asOf: new Date().toISOString(),
      source: 'GL',
      leaves: leaves,
      tree: tree,
      explained: 0,
      unexplained: 0,
      totals: {
        debit: amount(gl.totals.debit),
        credit: amount(gl.totals.credit),
        difference: amount(gl.totals.difference),
        explained: 0,
        unexplained: 0,
        explainedFully: false,
        balanced: gl.totals.balanced === true,
        reconciled: gl.totals.reconciled === true,
        note: gl.totals.note || ''
      },
      summary: summary,
      income: income
    };
  }

  BL.buildTrialBalance = function () {
    var gl = glForUI();
    if (!gl) {
      window.__glUiAdapter.active = false;
      window.__glUiAdapter.lastReason = 'legacy-fallback';
      window.__glUiAdapter.source = 'legacy';
      return legacyBuild();
    }
    try {
      var tb = toLegacyShape(gl);
      window.__glUiAdapter.active = true;
      window.__glUiAdapter.lastReason = 'GL';
      window.__glUiAdapter.source = 'GL';
      return tb;
    } catch (e) {
      window.__glUiAdapter.active = false;
      window.__glUiAdapter.lastReason = 'adapter-error:' + String((e && e.message) || e);
      window.__glUiAdapter.source = 'legacy';
      return legacyBuild();
    }
  };
})();
</script>`;
  const at = input.lastIndexOf('</body>');
  if (at < 0) throw new Error('gl1e body anchor missing');
  return input.slice(0, at) + uiModule + '\n' + input.slice(at);
}

/* ------------------------------------------------------------------ */
/* Phase 2أ: freeze legacy startup rewrites. Production data is never  */
/* migrated automatically; an explicit test-only flag is required.     */
/* ------------------------------------------------------------------ */
function patchPhaseTwoSaveSafety(input) {
  // The source may be LF (exact Git blob) or CRLF (Windows checkout), and earlier
  // patches can leave mixed EOLs. Try both forms instead of guessing from input.
  const from = [
    '        ensureContractNumbers();',
    '        migrateTransactionNotes();',
    '        migrateNewFields();',
    '        migrateLegacyMerchantTransactionIds();',
    '        convertReducingContractsToFlat();',
    '        repairInstallments();'
  ].join('\n');
  const to = [
    '        /* phase2-save-safety: legacy rewrites frozen by default */',
    '        if (window.__phase2AllowLegacyRepairs === true) {',
    '            ensureContractNumbers();',
    '            migrateTransactionNotes();',
    '            migrateNewFields();',
    '            migrateLegacyMerchantTransactionIds();',
    '            convertReducingContractsToFlat();',
    '            repairInstallments();',
    '        }'
  ].join('\n');
  const crlfFrom = from.replace(/\n/g, '\r\n');
  const crlfTo = to.replace(/\n/g, '\r\n');
  // Generated boot block has mixed EOLs: CRLF from the base injection, LF from patchArabonArchive.
  const bootRe = / {8}try \{ if \(typeof repairSplitLegAccounts === 'function'\) repairSplitLegAccounts\(\); \} catch \(e\) \{ console\.warn\('split leg repair failed', e\); \}\r?\n {8}try \{ repairAccountOpeningBalances\(\); \} catch \(e\) \{ console\.warn\('account opening repair failed', e\); \}\r?\n {8}try \{ repairArabonArchives\(\); \} catch \(e\) \{ console\.warn\('arabon archive repair failed', e\); \}/;
  const bootTo = [
    '        /* phase2-save-safety: generated boot repairs gated */',
    '        if (window.__phase2AllowLegacyRepairs === true) {',
    "            try { if (typeof repairSplitLegAccounts === 'function') repairSplitLegAccounts(); } catch (e) { console.warn('split leg repair failed', e); }",
    "            try { repairAccountOpeningBalances(); } catch (e) { console.warn('account opening repair failed', e); }",
    "            try { repairArabonArchives(); } catch (e) { console.warn('arabon archive repair failed', e); }",
    '        }'
  ].join('\n');
  let out = input;
  if (out.indexOf(from) >= 0) out = out.replace(from, to);
  else if (out.indexOf(crlfFrom) >= 0) out = out.replace(crlfFrom, crlfTo);
  else throw new Error('phase2 startup migration anchor missing');
  if (!bootRe.test(out)) throw new Error('phase2 generated boot repair anchor missing');
  out = out.replace(bootRe, bootTo);
  return out;
}

// The correction must only run after initializeData() has finished replacing
// the in-memory GL arrays; otherwise a late IDB load could overwrite it.
function patchContractCorrectionDataReady(input) {
  return repOnce(
    input,
    '    initializeData().then(() => {',
    '    initializeData().then(() => {\n        window.__contractCorrectionDataReady = true;',
    'contract correction data-ready'
  );
}

try { html = patchArabonArchive(html); } catch (e) { console.log('patchArabonArchive skipped: ' + e.message); }
try { html = patchAuditExtras(html); } catch (e) { console.log('patchAuditExtras skipped: ' + e.message); }
try { html = patchRoles(html); } catch (e) { console.log('patchRoles skipped: ' + e.message); }
try { html = patchAccountsToolbar(html); } catch (e) { console.log('patchAccountsToolbar skipped: ' + e.message); }
try { html = patchPhaseOneSecurity(html); } catch (e) { throw new Error('critical patch failed: patchPhaseOneSecurity — ' + e.message); }
try { html = patchPhaseTwoSaveSafety(html); } catch (e) { throw new Error('critical patch failed: patchPhaseTwoSaveSafety — ' + e.message); }
try { html = patchContractCorrectionDataReady(html); } catch (e) { throw new Error('critical patch failed: patchContractCorrectionDataReady — ' + e.message); }
try { html = injectPhaseOneRuntime(html); } catch (e) { throw new Error('critical patch failed: injectPhaseOneRuntime — ' + e.message); }
try { html = patchAccountingStores(html); } catch (e) { throw new Error('critical patch failed: patchAccountingStores — ' + e.message); }
try { html = patchGLTrialBalanceUI(html); } catch (e) { console.log('patchGLTrialBalanceUI skipped: ' + e.message); }
try { html = patchCoaAccountCodes(html); } catch (e) { console.log('patchCoaAccountCodes skipped: ' + e.message); }
try { html = patchCoaGroupsOnly(html); } catch (e) { console.log('patchCoaGroupsOnly skipped: ' + e.message); }

// Harden renderProducts against malformed records
function replaceAnyEol(str, from, to) {
  if (str.includes(from)) return str.replace(from, to);
  const crlfFrom = from.replace(/\n/g, '\r\n'), crlfTo = to.replace(/\n/g, '\r\n');
  if (str.includes(crlfFrom)) return str.replace(crlfFrom, crlfTo);
  const lfFrom = from.replace(/\r\n/g, '\n'), lfTo = to.replace(/\r\n/g, '\n');
  if (str.includes(lfFrom)) return str.replace(lfFrom, lfTo);
  return str;
}
html = replaceAnyEol(html, 
  "                '<div><span class=\"text-muted\">💰 شراء</span><br><strong>' + p.costPrice.toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">📦 مصروفات</span><br><strong>' + (p.expenses || 0).toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">💵 بيع</span><br><strong>' + p.sellPrice.toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">' + (profit >= 0 ? '📈 ربح' : '📉 خسارة') + '</span><br><strong class=\"' + profitColor + '\">' + profit.toLocaleString('ar-EG-u-nu-latn') + ' ج (' + profitPct + '%)</strong></div>' +",
  "                '<div><span class=\"text-muted\">💰 شراء</span><br><strong>' + (Number(p.costPrice)||0).toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">📦 مصروفات</span><br><strong>' + (Number(p.expenses)||0).toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">💵 بيع</span><br><strong>' + (Number(p.sellPrice)||0).toLocaleString('ar-EG-u-nu-latn') + ' ج</strong></div>' +\r\n                '<div><span class=\"text-muted\">' + (profit >= 0 ? '📈 ربح' : '📉 خسارة') + '</span><br><strong class=\"' + profitColor + '\">' + (Number(profit)||0).toLocaleString('ar-EG-u-nu-latn') + ' ج (' + profitPct + '%)</strong></div>' +"
);

// One-time repair: cash legs of split payments must never sit in a bank account.
const bodyIdx = html.lastIndexOf('</body>');
if (bodyIdx < 0) throw new Error('body end not found');
html = html.slice(0, bodyIdx) + [
  '<script>',
  'function repairSplitLegAccounts() {',
  "  var KEY = '__split_leg_account_fix_v1__';",
  '  try { if (localStorage.getItem(KEY)) return 0; } catch (e) { }',
  '  var changed = 0;',
  '  var defId = (typeof BusinessLogic !== \'undefined\' && BusinessLogic.defaultAccountId) ? BusinessLogic.defaultAccountId() : null;',
  '  var bankAccs = (typeof accounts !== \'undefined\' ? accounts : []).filter(function (a) { return a && !a.archived && (a.type === \'bank\' || a.type === \'vodafone\'); });',
  '  (typeof transactions !== \'undefined\' ? transactions : []).forEach(function (t) {',
  '    var sid = String((t && t.sourceId) || \'\');',
  '    if (!/_[cb]$/.test(sid)) return;',
  '    var a = null;',
  '    (typeof accounts !== \'undefined\' ? accounts : []).some(function (x) { if (x && x.id == t.accountId) { a = x; return true; } return false; });',
  '    if (!a) return;',
  '    if (sid.slice(-2) === \'_c\' && (a.type === \'bank\' || a.type === \'vodafone\') && defId != null) { t.accountId = defId; changed += 1; }',
  '    else if (sid.slice(-2) === \'_b\' && a.type === \'cash\' && bankAccs.length === 1) { t.accountId = bankAccs[0].id; changed += 1; }',
  '  });',
  '  if (changed && typeof saveData === \'function\') saveData();',
  '  try { localStorage.setItem(KEY, \'1\'); } catch (e) { }',
  '  window.__splitLegRepairCount = changed;',
  '  return changed;',
  '}',
  '</script>'
].join('\n') + '\n' + html.slice(bodyIdx);

/* ------------------------------------------------------------------ */
/* R13: device-scoped sourceId. New operations receive a stable        */
/* ~d<tag> suffix derived from the paired syncDeviceId. Legacy records  */
/* are never rewritten; normalizers learn to strip the suffix first.   */
/* ------------------------------------------------------------------ */
function patchR13DeviceSuffix(sourceHtml) {
  let out = sourceHtml;
  const reps = [
    ["if (sid === sourceId || sid === sourceId + '_c' || sid === sourceId + '_b') return false;",
      "if (window.__r13Base(sid) === window.__r13Base(sourceId)) return false;"],
    ["(String(t.sourceId) === sourceId || String(t.sourceId) === sourceId + '_c' || String(t.sourceId) === sourceId + '_b')",
      "(window.__r13Base(t.sourceId) === window.__r13Base(sourceId))"],
    ["String(t.sourceId).replace(/_[cb]$/, '')", "window.__r13Base(t.sourceId)"],
    ["String(original.sourceId || original.id).replace(/_[cb]$/, '')", "window.__r13Base(original.sourceId || original.id)"],
    ["String(t.sourceId || t.id).replace(/_[cb]$/, '')", "window.__r13Base(t.sourceId || t.id)"],
    ["String(s.sourceId).replace(/_[cb]$/, '')", "window.__r13Base(s.sourceId)"],
    ["String(t.sourceId) !== prefix + String(t.employeeId)", "window.__r13Strip(t.sourceId) !== prefix + String(t.employeeId)"],
    ["if (!/_[cb]$/.test(sid)) return;", "var r13BaseSid = window.__r13Base(sid);\n    if (!/_[cb]$/.test(r13BaseSid)) return;"],
    ["if (sid.slice(-2) === '_c'", "if (r13BaseSid.slice(-2) === '_c'"],
    ["else if (sid.slice(-2) === '_b'", "else if (r13BaseSid.slice(-2) === '_b'"]
  ];
  const counts = reps.map(function (pair) {
    const n = out.split(pair[0]).length - 1;
    out = out.split(pair[0]).join(pair[1]);
    return n;
  });
  if (counts[0] !== 1 || counts[1] !== 1 || counts[6] !== 1) {
    throw new Error('R13 normalizer anchors missing: ' + counts.join(','));
  }

  const r13Script = `
<script>
/* accounting-r13: device sourceId suffix, injected by prepare.js; app_fixed.html untouched */
(function () {
  'use strict';
  function r13Tag() {
    var raw = '';
    try { raw = localStorage.getItem('syncDeviceId') || ''; } catch (e) { }
    var hex = String(raw).replace(/[^0-9a-f]/gi, '').slice(0, 8).toLowerCase();
    if (hex) return hex;
    try {
      var saved = localStorage.getItem('__r13DeviceTag');
      if (saved && /^[0-9a-f]{1,8}$/i.test(saved)) return saved.toLowerCase();
      var bytes = new Uint8Array(4);
      var cryptoObj = window.crypto || window.msCrypto;
      if (cryptoObj && cryptoObj.getRandomValues) cryptoObj.getRandomValues(bytes);
      else { for (var i = 0; i < 4; i += 1) bytes[i] = Math.floor(Math.random() * 256); }
      var tag = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      localStorage.setItem('__r13DeviceTag', tag);
      return tag;
    } catch (e) { return ''; }
  }
  function r13Strip(id) {
    return String(id == null ? '' : id).replace(/~d[0-9a-f]{1,8}/gi, '');
  }
  function r13Base(id) {
    return r13Strip(id).replace(/_[cb]$/, '');
  }
  function r13WithTag(id) {
    var base = r13Strip(id);
    if (!base) return base;
    var tag = r13Tag();
    return tag ? base + '~d' + tag : base;
  }
  window.__r13Tag = r13Tag;
  window.__r13Strip = r13Strip;
  window.__r13Base = r13Base;
  window.__r13WithTag = r13WithTag;
  try {
    var bl = window.BusinessLogic;
    if (bl && typeof bl.postTransaction === 'function' && !bl.__r13PostWrapped) {
      var originalPost = bl.postTransaction;
      bl.postTransaction = function (o) {
        if (o && typeof o === 'object' && o.sourceId != null && typeof o.sourceId !== 'object') {
          o.sourceId = r13WithTag(o.sourceId);
        }
        return originalPost.apply(this, arguments);
      };
      bl.__r13PostWrapped = true;
    }
  } catch (e) { console.warn('r13 wrapper failed', e); }
  window.__r13Ready = true;
})();
</script>
`;
  const endIdx = out.lastIndexOf('</body>');
  if (endIdx < 0) throw new Error('body end not found for R13');
  out = out.slice(0, endIdx) + r13Script + out.slice(endIdx);
  return out;
}
try { html = patchR13DeviceSuffix(html); } catch (e) { console.log('patchR13DeviceSuffix skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Phase 2ب: success is shown only after the save promise settles;      */
/* native KV write failures are surfaced, never swallowed.              */
/* ------------------------------------------------------------------ */
function injectPhaseTwoSaveGate(input) {
  if (input.indexOf('phase2-save-gate') !== -1) return input;
  const script = [
    '<script>',
    '/* phase2-save-gate: no success message before durable save; native KV failures surface */',
    '(function () {',
    "  'use strict';",
    "  var FAIL_KEY = '__phase2SaveFailures';",
    '  var MAX_FAILURES = 100;',
    '  var pending = 0;',
    '  var toastQueue = [];',
    '  var graceTimer = null;',
    '  var dbFailMark = 0;',
    '  var installedToast = null;',
    '',
    '  function recordFailure(reason, detail) {',
    '    try {',
    "      var list = JSON.parse(localStorage.getItem(FAIL_KEY) || '[]');",
    '      if (!Array.isArray(list)) list = [];',
    '      list.push({ at: new Date().toISOString(), reason: String(reason), detail: String(detail == null ? \'\' : detail).slice(0, 200) });',
    '      if (list.length > MAX_FAILURES) list = list.slice(-MAX_FAILURES);',
    '      localStorage.setItem(FAIL_KEY, JSON.stringify(list));',
    '    } catch (e) { /* never block startup */ }',
    '  }',
    '  window.__phase2SaveFailures = recordFailure;',
    '',
    '  function flushToasts() {',
    '    var q = toastQueue;',
    '    toastQueue = [];',
    '    for (var i = 0; i < q.length; i += 1) {',
    '      try { installedToast(q[i][0], q[i][1]); } catch (e) { }',
    '    }',
    '  }',
    '  function dropToasts() { toastQueue = []; }',
    '',
    '  // 1) Detect native SQLite KV write failures without modifying bridge.js.',
    '  try {',
    '    var ab = window.AndroidBridge;',
    '    if (ab) {',
    "      ['dbSet', 'dbRemove', 'dbClear'].forEach(function (name) {",
    "        if (typeof ab[name] !== 'function') return;",
    '        var orig = ab[name];',
    '        ab[name] = function () {',
    '          var r;',
    '          try { r = orig.apply(ab, arguments); }',
    '          catch (e) { dbFailMark += 1; throw e; }',
    '          if (r === false) dbFailMark += 1;',
    '          return r;',
    '        };',
    '      });',
    "      if (typeof ab.dbSetBatch === 'function') {",
    '        var origBatch = ab.dbSetBatch;',
    '        ab.dbSetBatch = function () {',
    '          var r;',
    '          try { r = origBatch.apply(ab, arguments); }',
    '          catch (e) { dbFailMark += 1; throw e; }',
    '          try {',
    "            var o = typeof r === 'string' ? JSON.parse(r) : r;",
    '            if (o && o.ok === false) dbFailMark += 1;',
    '          } catch (e) { dbFailMark += 1; }',
    '          return r;',
    '        };',
    '      }',
    '    }',
    '  } catch (e) { /* detection must not break boot */ }',
    '  window.__phase2DbFailMark = function () { return dbFailMark; };',
    '',
    '  // Synchronous checksum for in-app local snapshots (no async crypto needed).',
    '  window.__phase2Checksum = function (value) {',
    '    var s = JSON.stringify(value), h = 0x811c9dc5;',
    '    for (var i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }',
    '    return h.toString(16);',
    '  };',
    '',
    '  // Phase 2ج: durable short-window idempotency ledger for high-value mutations.',
    '  var IDEM_KEY = \'__phase2IdemLedger\', IDEM_WINDOW = 10 * 60 * 1000;',
    '  var activeIdemKeys = {};',
    '  window.__phase2IdemReady = false;',
    '  function idemLoad() {',
    '    try { var v = JSON.parse(localStorage.getItem(IDEM_KEY) || \'{}\'); return v && typeof v === \'object\' && !Array.isArray(v) ? v : {}; }',
    '    catch (e) { return {}; }',
    '  }',
    '  function idemSave(map) {',
    '    try { localStorage.setItem(IDEM_KEY, JSON.stringify(map)); } catch (e) { recordFailure(\'idempotency_write_failed\', e && e.message); }',
    '  }',
    '  window.__phase2IdemBegin = function (key, meta) {',
    '    var map = idemLoad(), now = Date.now(), e = map[key];',
    '    if (e && now - Number(e.at || 0) < IDEM_WINDOW) {',
    '      if (e.status === \'done\') return false;',
    '      // Only this page session may hold an in_progress key. A stale key',
    '      // from a killed page is retried once boot recovery has classified it.',
    '      if (e.status === \'in_progress\' && (activeIdemKeys[key] || window.__phase2IdemReady !== true)) return false;',
    '    }',
    '    activeIdemKeys[key] = true;',
    '    map[key] = { status: \'in_progress\', at: now, result: meta || null };',
    '    idemSave(map);',
    '    return true;',
    '  };',
    '  window.__phase2IdemPending = function (key, meta) {',
    '    var map = idemLoad();',
    '    if (!map[key]) return;',
    '    map[key].status = \'in_progress\';',
    '    map[key].result = meta || null;',
    '    if (!map[key].at) map[key].at = Date.now();',
    '    idemSave(map);',
    '  };',
    '  window.__phase2IdemComplete = function (key, result) {',
    '    delete activeIdemKeys[key];',
    '    var map = idemLoad();',
    '    map[key] = { status: \'done\', at: Date.now(), result: result || null };',
    '    idemSave(map);',
    '  };',
    '  window.__phase2IdemFail = function (key, reason) {',
    '    delete activeIdemKeys[key];',
    '    var map = idemLoad();',
    '    map[key] = { status: \'failed\', at: Date.now(), reason: String(reason || \'\').slice(0, 120) };',
    '    idemSave(map);',
    '  };',
    '  function queryIdbTx(sourceId) {',
    '    sourceId = String(sourceId || \'\');',
    '    if (!sourceId) return Promise.resolve(false);',
    '    return new Promise(function (resolve) {',
    '      try {',
    '        var open = indexedDB.open(\'SalesManagementDB\');',
    '        open.onsuccess = function () {',
    '          var db = open.result;',
    '          try {',
    '            var tx = db.transaction(\'transactions\', \'readonly\');',
    '            var req = tx.objectStore(\'transactions\').getAll();',
    '            req.onsuccess = function () {',
    '              var rows = req.result || [];',
    '              resolve(rows.some(function (t) { return t && String(t.sourceId) === sourceId; }));',
    '              try { db.close(); } catch (e) { }',
    '            };',
    '            req.onerror = function () { resolve(null); try { db.close(); } catch (e) { } };',
    '            tx.onabort = function () { resolve(null); };',
    '          } catch (e) { resolve(null); try { db.close(); } catch (e2) { } }',
    '        };',
    '        open.onerror = function () { resolve(null); };',
    '        open.onblocked = function () { resolve(null); };',
    '      } catch (e) { resolve(null); }',
    '    });',
    '  }',
    '  function committedTxExists(sourceId) {',
    '    sourceId = String(sourceId || \'\');',
    '    try {',
    '      if (typeof transactions !== \'undefined\' && Array.isArray(transactions)',
    '        && transactions.some(function (t) { return t && String(t.sourceId) === sourceId; })) return Promise.resolve(true);',
    '    } catch (e) { }',
    '    return queryIdbTx(sourceId);',
    '  }',
    '  function finalizeSale(key, result, saveOk) {',
    '    if (saveOk) { window.__phase2IdemComplete(key, result); return; }',
    '    queryIdbTx(result && result.sourceId).then(function (committed) {',
    '      if (committed === true) window.__phase2IdemComplete(key, result);',
    '      else if (committed === false) window.__phase2IdemFail(key, \'save_failed\');',
    '    });',
    '  }',
    '  window.__phase2IdemRecover = function () {',
    '    var map = idemLoad();',
    '    var stale = Object.keys(map).filter(function (key) {',
    '      var e = map[key];',
    '      return e && (e.status === \'in_progress\' || e.status === \'done\')',
    '        && e.result && e.result.sourceId;',
    '    });',
    '    if (!stale.length) return Promise.resolve(0);',
    '    var unresolved = 0;',
    '    return Promise.all(stale.map(function (key) {',
    '      var entry = map[key];',
    '      return committedTxExists(entry.result.sourceId).then(function (committed) {',
    '        if (committed === true) {',
    '          if (entry.status !== \'done\') {',
    '            map[key] = { status: \'done\', at: Date.now(), result: entry.result };',
    '            return 1;',
    '          }',
    '          return 0;',
    '        }',
    '        if (committed === false) {',
    '          map[key] = { status: \'failed\', at: Date.now(), reason: \'interrupted_save\' };',
    '          return 1;',
    '        }',
    '        unresolved += 1;',
    '        return 0;',
    '      });',
    '    })).then(function (counts) {',
    '      if (unresolved) return Promise.reject(new Error(\'idem_recovery_indeterminate\'));',
    '      var changed = counts.reduce(function (s, n) { return s + n; }, 0);',
    '      if (changed) idemSave(map);',
    '      return changed;',
    '    });',
    '  };',
    '  (function recoverIdempotencyOnBoot() {',
    '    var attempts = 0;',
    '    function retry() {',
    '      if (attempts >= 20) return;',
    '      attempts += 1;',
    '      setTimeout(tick, 300);',
    '    }',
    '    function tick() {',
    '      try {',
    '        window.__phase2IdemRecover().then(function () { window.__phase2IdemReady = true; }, retry);',
    '      } catch (e) { retry(); }',
    '    }',
    '    // Start immediately: recovery queries IDB directly and does not depend',
    '    // on the app having hydrated its in-memory arrays yet.',
    '    if (typeof setTimeout === \'function\') setTimeout(tick, 0);',
    '  })();',
    '',
    '  // 2) Hold success/info toasts until the in-flight save settles.',
    '  var baseToast = window.showToast;',
    "  if (typeof baseToast === 'function' && !window.__phase2ToastGateInstalled) {",
    '    installedToast = function () { return baseToast.apply(this, arguments); };',
    '    window.showToast = function (message, type) {',
    "      var t = type || 'success';",
    "      if (t === 'error' || t === 'warning') return baseToast.apply(this, arguments);",
    '      toastQueue.push([message, t]);',
    '      if (pending === 0) {',
    '        if (graceTimer != null) clearTimeout(graceTimer);',
    '        graceTimer = setTimeout(function () {',
    '          graceTimer = null;',
    '          if (pending === 0) flushToasts();',
    '        }, 0);',
    '      }',
    '      return undefined;',
    '    };',
    '    window.__phase2ToastGateInstalled = true;',
    '  }',
    '',
    '  // 3) Save gate: reject on failure, discard queued success, record durably.',
    '  var baseSave = window.saveData;',
    "  if (typeof baseSave === 'function' && !window.__phase2SaveGateInstalled) {",
    '    window.saveData = function () {',
    '      pending += 1;',
    '      var markBefore = dbFailMark;',
    '      var out;',
    '      try { out = baseSave.apply(this, arguments); }',
    '      catch (e) {',
    '        pending -= 1;',
    '        dropToasts();',
    "        recordFailure('save_threw', e && e.message);",
    '        throw e;',
    '      }',
    '      return Promise.resolve(out).then(function (value) {',
    '        pending -= 1;',
    '        if (dbFailMark > markBefore) {',
    '          dropToasts();',
    "          recordFailure('native_kv_write_failed', 'dbFailMark ' + markBefore + ' -> ' + dbFailMark);",
    "          try { baseToast('❌ فشل حفظ البيانات — لم تُحفظ العملية', 'error'); } catch (e) { }",
    "          throw new Error('native_kv_write_failed');",
    '        }',
    '        if (pending === 0) flushToasts();',
    '        return value;',
    '      }, function (e) {',
    '        pending -= 1;',
    '        dropToasts();',
    "        recordFailure('save_rejected', e && e.message);",
    '        throw e;',
    '      });',
    '    };',
    '    window.__phase2SaveGateInstalled = true;',
    '  }',
    '',
    '  // 4) Idempotency wrappers. A repeated intent (double click, resend,',
    '  //    restart) returns the prior refusal instead of a second mutation.',
    '  function idemKeyFor(name, opts) {',
    '    if (opts && opts.idempotencyKey) return name + \'|\' + String(opts.idempotencyKey);',
    '    var o = opts || {}, stable = {};',
    "    ['installmentId', 'amount', 'accountId', 'cashAmount', 'bankAmount',",
    "      'cashAccountId', 'bankAccountId', 'productId', 'merchantId', 'arabonId',",
    "      'slotIndex', 'receiptNo', 'toAccountId', 'fromAccountId', 'notes'",
    "    ].forEach(function (k) { if (o[k] !== undefined) stable[k] = o[k]; });",
    '    return name + \'|\' + window.__phase2Checksum(stable);',
    '  }',
    '  var IDEM_METHODS = [',
    '    \'sellCash\', \'recordInstallmentPayment\', \'recordSlotPayment\',',
    '    \'recordArabonPayment\', \'recordMerchantPaymentIn\', \'recordMerchantPaymentOut\'',
    '  ];',
    '  var LEDGERED_METHODS = { sellCash: true };',
    '  var bl = window.BusinessLogic;',
    '  if (bl && !bl.__phase2IdemWrapped) {',
    '    IDEM_METHODS.forEach(function (name) {',
    '      if (typeof bl[name] !== \'function\') return;',
    '      var orig = bl[name];',
    '      bl[name] = function (opts) {',
    '        if (!LEDGERED_METHODS[name] && !(opts && opts.idempotencyKey)) return orig.apply(this, arguments);',
    '        var key = idemKeyFor(name, opts);',
    '        if (!window.__phase2IdemBegin(key)) {',
    '          try { baseToast(\'⚠️ العملية مُسجّلة مسبقاً — لم تُكرّر\', \'warning\'); } catch (e) { }',
    '          return { success: false, reason: \'duplicate_operation\', idempotent: true };',
    '        }',
    '        var saves = [];',
    '        var previousSave = window.saveData;',
    '        if (typeof previousSave === \'function\') {',
    '          window.saveData = function () {',
    '            var out;',
    '            try { out = previousSave.apply(this, arguments); }',
    '            catch (e) { out = Promise.reject(e); }',
    '            saves.push(Promise.resolve(out).then(function () { return true; }, function () { return false; }));',
    '            return out;',
    '          };',
    '        }',
    '        var res;',
    '        try { res = orig.apply(this, arguments); }',
    '        catch (e) {',
    '          if (typeof previousSave === \'function\') window.saveData = previousSave;',
    '          window.__phase2IdemFail(key, e && e.message);',
    '          throw e;',
    '        }',
    '        if (typeof previousSave === \'function\') window.saveData = previousSave;',
    '        if (res && res.success) {',
    '          var result = { transactionId: res.transactionId, sourceId: res.sourceId };',
    '          window.__phase2IdemPending(key, result);',
    '          if (saves.length) {',
    '            Promise.all(saves).then(function (states) {',
    '              finalizeSale(key, result, states.every(function (ok) { return ok === true; }));',
    '            });',
    '          } else { window.__phase2IdemComplete(key, result); }',
    '        } else { window.__phase2IdemFail(key, res && res.reason); }',
    '        return res;',
    '      };',
    '    });',
    '    bl.__phase2IdemWrapped = true;',
    '  }',
    '  window.__phase2SaveGateReady = true;',
    '})();',
    '</script>',
    ''
  ].join('\n');
  const endIdx = input.lastIndexOf('</body>');
  if (endIdx < 0) throw new Error('body end not found for phase2 save gate');
  return input.slice(0, endIdx) + script + input.slice(endIdx);
}
try { html = injectPhaseTwoSaveGate(html); } catch (e) { console.log('injectPhaseTwoSaveGate skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Phase 2د: every export carries integrity; every restore verifies it  */
/* before touching current data. Legacy backups without a hash remain   */
/* restorable (verifyBackupIntegrity returns legacy:true).               */
/* ------------------------------------------------------------------ */
function patchPhaseTwoBackupIntegrity(input) {
  let out = input;
  // app_fixed.html يحوي تنفيذ سلامة نسخ أحدث (SHA-256) — لا داعي للحقن القديم (FNV-1a).
  if (out.indexOf('async function verifyBackupIntegrity') !== -1
    && out.indexOf('sha256HexOfText') !== -1) return out;
  function once(from, to, label) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\n/g, '\\r?\\n');
    const re = new RegExp(escaped);
    if (!re.test(out)) throw new Error('phase2 backup anchor missing: ' + label);
    out = out.replace(re, function () { return to; });
  }

  once(
    '                snapshot: snapshot || snapshotAll()\n            };\n            recycleBin.unshift(entry);',
    '                snapshot: snapshot || snapshotAll()\n            };\n            entry.integrity = { alg: \'FNV-1a\', value: window.__phase2Checksum(entry.snapshot) };\n            recycleBin.unshift(entry);',
    'recycle create');
  once(
    "        if (!entry) { showToast('العنصر غير موجود في سلة المحذوفات', 'error'); return false; }",
    "        if (!entry) { showToast('العنصر غير موجود في سلة المحذوفات', 'error'); return false; }\n        if (entry.integrity && entry.integrity.value && window.__phase2Checksum(entry.snapshot) !== entry.integrity.value) { showToast('النسخة تالفة — أُلغيت الاستعادة', 'error'); return false; }",
    'recycle restore');
  once(
    "        const entry = { id: 'bk_' + Date.now(), ts: new Date().toISOString(), label: label || ('نسخة ' + new Date().toLocaleString('ar-EG-u-nu-latn')), snapshot: snapshotAll() };\n        backups.unshift(entry);",
    "        const entry = { id: 'bk_' + Date.now(), ts: new Date().toISOString(), label: label || ('نسخة ' + new Date().toLocaleString('ar-EG-u-nu-latn')), snapshot: snapshotAll() };\n        entry.integrity = { alg: 'FNV-1a', value: window.__phase2Checksum(entry.snapshot) };\n        backups.unshift(entry);",
    'backup create');
  once(
    "        if (!entry) { showToast('النسخة غير موجودة', 'error'); return false; }",
    "        if (!entry) { showToast('النسخة غير موجودة', 'error'); return false; }\n        if (entry.integrity && entry.integrity.value && window.__phase2Checksum(entry.snapshot) !== entry.integrity.value) { showToast('النسخة تالفة — أُلغيت الاستعادة', 'error'); return false; }",
    'backup restore');

  // Web Share and Drive plaintext exports must carry the same SHA-256 as manual/encrypted exports.
  once(
    '            };\n            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: \'application/json\' });\n            if (navigator.share && navigator.canShare) {',
    '            };\n            await attachBackupIntegrity(backup);\n            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: \'application/json\' });\n            if (navigator.share && navigator.canShare) {',
    'share export');
  once(
    '            };\n            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: \'application/json\' });\n            const metadata = {',
    '            };\n            await attachBackupIntegrity(backup);\n            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: \'application/json\' });\n            const metadata = {',
    'drive export');

  // Central verification covers file import, Drive SAF restore and auto-backup restore.
  once(
    "        if (!data || typeof data !== 'object') throw new Error('الملف غير صالح');\n        const requiredArrays = ['products', 'merchants', 'transactions', 'installments'];",
    "        if (!data || typeof data !== 'object') throw new Error('الملف غير صالح');\n        const __phase2Integrity = await verifyBackupIntegrity(data);\n        if (!__phase2Integrity.ok) throw new Error('فشل التحقق من سلامة النسخة الاحتياطية — أُلغيت الاستعادة');\n        const requiredArrays = ['products', 'merchants', 'transactions', 'installments'];",
    'applyBackupData');
  return out;
}
try { html = patchPhaseTwoBackupIntegrity(html); } catch (e) { console.log('patchPhaseTwoBackupIntegrity skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Phase 2ج: a sale modal gets one stable key, so a double click cannot  */
/* create two sales; the ledger survives restart and shared retries.     */
/* ------------------------------------------------------------------ */
function patchPhaseTwoIdempotencyUI(input) {
  let out = input;
  function once(from, to, label) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\n/g, '\\r?\\n');
    const re = new RegExp(escaped);
    if (!re.test(out)) throw new Error('phase2 idempotency anchor missing: ' + label);
    out = out.replace(re, function () { return to; });
  }
  once(
    '            let sellTotal = p.sellPrice;\n            let sellQty = 1;',
    '            let sellTotal = p.sellPrice;\n            let sellQty = 1;\n            window.__phase2SaleKey = \'SC-\' + p.id + \'-\' + Date.now();',
    'sale key'
  );
  once(
    "                    notes: 'بيع نقدي | ' + p.name,\n                    date: new Date().toISOString()",
    "                    notes: 'بيع نقدي | ' + p.name,\n                    idempotencyKey: window.__phase2SaleKey,\n                    date: new Date().toISOString()",
    'sale call'
  );
  once(
    '                if (value === null) { newResolve(false); oldResolve?.(null); return; }',
    '                if (saved) return;\n                if (value === null) { newResolve(false); oldResolve?.(null); return; }',
    'sale double click'
  );
  return out;
}
try { html = patchPhaseTwoIdempotencyUI(html); } catch (e) { console.log('patchPhaseTwoIdempotencyUI skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Toast messages carry save/sync/error outcomes; announce them to AT.   */
/* ------------------------------------------------------------------ */
function patchAccessibilityToasts(input) {
  let out = input;
  function once(from, to, label) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\n/g, '\\r?\\n');
    const re = new RegExp(escaped);
    if (!re.test(out)) throw new Error('accessibility toast anchor missing: ' + label);
    out = out.replace(re, function () { return to; });
  }
  once(
    "        const container = document.getElementById('toast-container');\n        const toast = document.createElement('div');",
    [
      "        const container = document.getElementById('toast-container');",
      "        if (container && !container.hasAttribute('aria-live')) {",
      "          container.setAttribute('role', 'status');",
      "          container.setAttribute('aria-live', 'polite');",
      "          container.setAttribute('aria-relevant', 'additions text');",
      "        }",
      "        const toast = document.createElement('div');"
    ].join('\n'),
    'toast container'
  );
  once(
    "        toast.className = 'toast ' + type;\n        const icon =",
    [
      "        toast.className = 'toast ' + type;",
      "        const attention = type === 'error' || type === 'warning';",
      "        toast.setAttribute('role', attention ? 'alert' : 'status');",
      "        toast.setAttribute('aria-live', attention ? 'assertive' : 'polite');",
      "        const icon ="
    ].join('\n'),
    'toast role'
  );
  return out;
}
try { html = patchAccessibilityToasts(html); } catch (e) { console.log('patchAccessibilityToasts skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Accessibility bundle-only layer: 44px targets, named controls and a   */
/* single RTL document direction. app_fixed.html is never modified.      */
/* ------------------------------------------------------------------ */
function injectAccessibility(input) {
  if (input.indexOf('a11yCss') !== -1) return input;
  const style = String.raw`<style id="a11yCss">
html,body{direction:rtl;text-align:right;}
button,[role="button"],summary,.menu-icon,.pagination button,.sale-actions button,.ms-sale-actions button{box-sizing:border-box;min-height:44px;min-width:44px;touch-action:manipulation;}
a[href],input:not([type="hidden"]),select,textarea{box-sizing:border-box;min-height:44px;min-width:44px;touch-action:manipulation;}
input[type="date"],input[type="number"],input[type="tel"],input[type="email"],input[type="url"],.ltr,.num,[dir="ltr"]{direction:ltr;text-align:right;}
/* Modal entry animations scale down to 0.96; compensate so the visual target stays >=44px. */
.emp-modal button,.emp-modal [role="button"],.emp-modal a[href],.emp-modal input:not([type="hidden"]),.emp-modal select,.emp-modal textarea,.modal-container button,.modal-container [role="button"],.modal-container a[href],.modal-container input:not([type="hidden"]),.modal-container select,.modal-container textarea{min-height:48px!important;min-width:48px!important;}
.emp-modal .emp-icon-btn{flex:0 0 48px!important;width:48px!important;height:48px!important;min-height:48px!important;min-width:48px!important;}
:focus-visible{outline:3px solid var(--primary,#00E5FF)!important;outline-offset:2px;}
</style>`;
  const script = String.raw`<script>
/* accessibility-a11y: larger targets, named controls, single RTL document */
(function () {
  'use strict';
  var d = document;
  d.documentElement.setAttribute('lang', 'ar');
  d.documentElement.setAttribute('dir', 'rtl');
  if (d.body) { d.body.style.direction = 'rtl'; d.body.style.textAlign = 'right'; }
  var tc = d.getElementById('toast-container');
  if (tc && !tc.hasAttribute('aria-live')) {
    tc.setAttribute('role', 'status');
    tc.setAttribute('aria-live', 'polite');
    tc.setAttribute('aria-relevant', 'additions text');
  }
  function clean(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 80); }
  function labelOf(el) {
    var a = clean(el.getAttribute('aria-label'));
    if (a) return a;
    var t = clean(el.textContent);
    if (t) return t;
    var ti = clean(el.getAttribute('title'));
    if (ti) return ti;
    var ph = clean(el.getAttribute('placeholder'));
    if (ph) return ph;
    var id = el.id;
    if (id) {
      var labels = d.querySelectorAll('label');
      for (var i = 0; i < labels.length; i += 1) {
        if (labels[i].htmlFor === id || labels[i].getAttribute('for') === id) {
          var lt = clean(labels[i].textContent);
          if (lt) return lt;
        }
      }
    }
    return '';
  }
  function defaultLabel(el) {
    if (el.tagName === 'SELECT') return 'اختيار';
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return 'حقل إدخال';
    return 'زر';
  }
  var SELECTOR = 'button,[role="button"],a[href],input:not([type="hidden"]),select,textarea,summary';
  var beforeUnnamed = 0;
  var afterUnnamed = 0;
  function labelElement(el) {
    if (el.hasAttribute && el.hasAttribute('aria-hidden')) return;
    var name = labelOf(el);
    if (!name) { name = defaultLabel(el); beforeUnnamed += 1; }
    if (!clean(el.getAttribute('aria-label'))) el.setAttribute('aria-label', name);
    if (!labelOf(el)) afterUnnamed += 1;
  }
  function labelAll(root) {
    var list = root.querySelectorAll ? root.querySelectorAll(SELECTOR) : [];
    for (var i = 0; i < list.length; i += 1) labelElement(list[i]);
  }
  labelAll(d);
  if (typeof MutationObserver === 'function') {
    var mo = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        var r = records[i];
        if (r.target && r.target.nodeType === 1 && r.target.matches && r.target.matches(SELECTOR)) labelElement(r.target);
        if (r.addedNodes) {
          for (var j = 0; j < r.addedNodes.length; j += 1) {
            var n = r.addedNodes[j];
            if (n && n.nodeType === 1) labelAll(n);
          }
        }
      }
    });
    mo.observe(d.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['title', 'placeholder', 'aria-label'] });
  }
  window.__a11yReady = true;
  window.__a11yStats = function () {
    return { before: beforeUnnamed, after: afterUnnamed,
      dir: d.documentElement.getAttribute('dir'), lang: d.documentElement.getAttribute('lang') };
  };
})();
</script>`;
  const headIdx = input.indexOf('</head>');
  if (headIdx < 0) throw new Error('accessibility head anchor missing');
  let out = input.slice(0, headIdx) + style + '\n' + input.slice(headIdx);
  const bodyIdx = out.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('accessibility body anchor missing');
  out = out.slice(0, bodyIdx) + script + '\n' + out.slice(bodyIdx);
  return out;
}
try { html = injectAccessibility(html); } catch (e) { console.log('injectAccessibility skipped: ' + e.message); }

/* ------------------------------------------------------------------ */
/* Addition 38: manual light/dark mode. The app already persists        */
/* 'themeMode' and represents light as data-theme=""; this layer adds    */
/* the missing light palette, applies it before first paint and guards   */
/* the existing toggle against unrecognised values.                      */
/* ------------------------------------------------------------------ */
function injectThemeModeSupport(input) {
  if (input.indexOf('themeLightCss') !== -1) return input;
  const style = String.raw`<style id="themeLightCss">
/* theme-mode-toggle-v1: light is data-theme="" (dark keeps data-theme="dark") */
html[data-theme=""] {
    --primary: #0F766E;
    --primary-hover: #0B5F59;
    --primary-light: rgba(15,118,110,0.12);
    --primary-glow: rgba(15,118,110,0.22);
    --secondary: #334155;
    --accent: #6D28D9;
    --accent-light: rgba(109,40,217,0.12);
    --accent-glow: rgba(109,40,217,0.20);
    --success: #047857;
    --success-light: rgba(4,120,87,0.12);
    --danger: #B91C1C;
    --danger-light: rgba(185,28,28,0.10);
    --warning: #B45309;
    --warning-light: rgba(180,83,9,0.12);
    --background: #F8FAFC;
    --card-bg: rgba(255,255,255,0.94);
    --card-bg-solid: #FFFFFF;
    --card-border: rgba(15,23,42,0.12);
    --glass-bg: rgba(255,255,255,0.86);
    --glass-blur: blur(10px);
    --glass-border: 1px solid rgba(15,23,42,0.10);
    --text-main: #0F172A;
    --text-muted: #64748B;
    --border: rgba(15,23,42,0.14);
    --border-strong: rgba(15,23,42,0.24);
    --header-bg: linear-gradient(135deg, #FFFFFF 0%, #EEF2FF 50%, #F8FAFC 100%);
    --header-text: #0F172A;
    --sidebar-bg: linear-gradient(180deg, #FFFFFF, #F1F5F9);
    --sidebar-text: #334155;
    --gradient-primary: linear-gradient(135deg, #0F766E, #2563EB, #6D28D9);
    --gradient-subtle: linear-gradient(135deg, rgba(15,118,110,0.10), rgba(109,40,217,0.10));
    --gradient-surface: linear-gradient(135deg, rgba(255,255,255,0.96), rgba(241,245,249,0.94));
    --shadow-card: 0 4px 24px rgba(15,23,42,0.10), 0 1px 2px rgba(15,23,42,0.06);
    --shadow-hover: 0 4px 12px rgba(15,23,42,0.12);
    --shadow-glow: 0 0 12px rgba(15,118,110,0.18);
    --shadow-accent-glow: 0 0 20px rgba(109,40,217,0.14), 0 0 40px rgba(109,40,217,0.04);
    --neon-cyan: #0F766E;
    --neon-blue: #2563EB;
    --neon-purple: #6D28D9;
    --neon-green: #047857;
    --neon-red: #B91C1C;
}
html[data-theme=""][data-color="emerald"] { --primary: #047857; --primary-hover: #0369A1; --primary-light: rgba(4,120,87,0.12); --primary-glow: rgba(4,120,87,0.22); --neon-cyan: #047857; }
html[data-theme=""][data-color="ocean"] { --primary: #1D4ED8; --primary-hover: #1E40AF; --primary-light: rgba(29,78,216,0.12); --primary-glow: rgba(29,78,216,0.22); --neon-cyan: #1D4ED8; }
html[data-theme=""][data-color="warm"] { --primary: #B45309; --primary-hover: #92400E; --primary-light: rgba(180,83,9,0.12); --primary-glow: rgba(180,83,9,0.22); --neon-cyan: #B45309; }
html[data-theme=""][data-color="crypto"] { --primary: #A16207; --primary-hover: #854D0E; --primary-light: rgba(161,98,7,0.12); --primary-glow: rgba(161,98,7,0.22); --accent: #1D4ED8; --neon-cyan: #A16207; }
html[data-theme=""] body::before,
html[data-theme=""] body::after { opacity: 0.35; }
html[data-theme=""] .menu-icon { color: var(--text-main); }
html[data-theme=""] .menu-icon:hover { background: rgba(15,23,42,0.06); }
html[data-theme=""] .app-header,
html[data-theme=""] .app-header-modern { box-shadow: 0 4px 18px rgba(15,23,42,0.10); }
html[data-theme=""] input,
html[data-theme=""] select,
html[data-theme=""] textarea,
html[data-theme=""] .form-control { background: #FFFFFF; color: #0F172A; }
html[data-theme=""] input:focus,
html[data-theme=""] select:focus,
html[data-theme=""] textarea:focus { background: #FFFFFF; }
html[data-theme=""] input[readonly] { background: var(--primary-light); color: var(--primary); }
html[data-theme=""] .card:hover { border-color: var(--border-strong); }
html[data-theme=""] .side-nav button:not(.close-nav),
html[data-theme=""] .side-nav-modern .nav-item { background: rgba(15,23,42,0.05); border-color: rgba(15,23,42,0.10); color: #0F172A; }
html[data-theme=""] .side-nav button:not(.close-nav):hover,
html[data-theme=""] .side-nav-modern .nav-item:hover { color: var(--primary); }
html[data-theme=""] .side-nav .close-nav { color: #475569; }
html[data-theme=""] .btn-success { background: linear-gradient(135deg, #047857, #059669) !important; }
html[data-theme=""] .btn-danger { background: linear-gradient(135deg, #B91C1C, #991B1B) !important; }
html[data-theme=""] .skeleton { background: linear-gradient(90deg, rgba(15,23,42,0.06) 25%, rgba(15,23,42,0.10) 50%, rgba(15,23,42,0.06) 75%); }
</style>`;

  const early = String.raw`<script>
/* theme-mode-early-v1: apply the saved mode before the first paint */
(function () {
  'use strict';
  try {
    var mode = localStorage.getItem('themeMode') || 'dark';
    document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : '');
  } catch (e) { }
})();
</script>`;

  const runtime = String.raw`<script>
/* theme-mode-toggle-v1: persisted manual light/dark mode */
(function () {
  'use strict';
  function savedMode() {
    try { return localStorage.getItem('themeMode') || 'dark'; } catch (e) { return 'dark'; }
  }
  function persist(mode) {
    var value = mode === 'light' ? 'light' : 'dark';
    try { localStorage.setItem('themeMode', value); } catch (e) { }
    return value;
  }
  function apply(mode) {
    var value = persist(mode);
    document.documentElement.setAttribute('data-theme', value === 'dark' ? 'dark' : '');
    window.__themeMode = value;
    return value;
  }
  var baseSet = window.setThemeMode;
  if (typeof baseSet === 'function') {
    window.setThemeMode = function (mode) { return baseSet(mode === 'light' ? 'light' : 'dark'); };
  }
  window.__themeModeApply = apply;
  window.addEventListener('storage', function (e) {
    if (e && e.key === 'themeMode') apply(e.newValue || 'dark');
  });
  apply(savedMode());
  window.__themeModeReady = true;
})();
</script>`;

  const meta = '<meta name="theme-color" content="#070B14">';
  const metaIdx = input.indexOf(meta);
  if (metaIdx < 0) throw new Error('theme meta anchor missing');
  const lineEnd = input.indexOf('\n', metaIdx);
  const insertAt = lineEnd >= 0 ? lineEnd + 1 : metaIdx + meta.length;
  let out = input.slice(0, insertAt) + early + '\n' + input.slice(insertAt);

  const headIdx = out.indexOf('</head>');
  if (headIdx < 0) throw new Error('theme style head anchor missing');
  out = out.slice(0, headIdx) + style + '\n' + out.slice(headIdx);

  const bodyIdx = out.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('theme runtime body anchor missing');
  return out.slice(0, bodyIdx) + runtime + '\n' + out.slice(bodyIdx);
}

/* ------------------------------------------------------------------ */
/* Neon theme: palette sampled from the uploaded dashboard image.       */
/* Added only to the generated bundle; app_fixed.html is untouched.     */
/* ------------------------------------------------------------------ */
function injectNeonTheme(input) {
  if (input.indexOf('neonLoanThemeCss') !== -1) return input;
  const style = String.raw`<style id="neonLoanThemeCss">
/* neon-loan-theme-v1: Neon Arabic Loan Management Dashboard palette */
[data-color="neonLoan"] {
    --primary: #00D765;
    --primary-hover: #00B85A;
    --primary-light: rgba(0,215,101,0.14);
    --primary-glow: rgba(0,215,101,0.30);
    --secondary: #0D4C8D;
    --accent: #9B44F7;
    --accent-light: rgba(155,68,247,0.16);
    --accent-glow: rgba(155,68,247,0.28);
    --success: #00D765;
    --success-light: rgba(0,215,101,0.12);
    --danger: #FF433F;
    --danger-light: rgba(255,67,63,0.14);
    --warning: #F7B512;
    --warning-light: rgba(247,181,18,0.12);
    --background: #000819;
    --card-bg: rgba(8,24,40,0.78);
    --card-bg-solid: #081828;
    --card-border: rgba(13,76,141,0.35);
    --glass-bg: rgba(8,24,40,0.62);
    --glass-blur: blur(10px);
    --glass-border: 1px solid rgba(0,215,101,0.18);
    --text-main: #F8F8F8;
    --text-muted: #6E8AA8;
    --border: rgba(13,76,141,0.32);
    --border-strong: rgba(0,215,101,0.35);
    --header-bg: linear-gradient(135deg, #000819 0%, #081838 50%, #180818 100%);
    --header-text: #F8F8F8;
    --sidebar-bg: linear-gradient(180deg, #000819, #081838);
    --sidebar-text: #CBD9E8;
    --gradient-primary: linear-gradient(135deg, #00D765, #0D4C8D, #9B44F7);
    --gradient-subtle: linear-gradient(135deg, rgba(0,215,101,0.12), rgba(155,68,247,0.12));
    --gradient-surface: linear-gradient(135deg, rgba(8,24,40,0.92), rgba(24,8,24,0.86));
    --shadow-card: 0 4px 24px rgba(0,0,0,0.55), 0 1px 2px rgba(0,215,101,0.08);
    --shadow-hover: 0 4px 14px rgba(0,215,101,0.18);
    --shadow-glow: 0 0 14px rgba(0,215,101,0.28);
    --shadow-accent-glow: 0 0 20px rgba(155,68,247,0.24), 0 0 40px rgba(13,76,141,0.18);
    --neon-cyan: #00D765;
    --neon-blue: #0D4C8D;
    --neon-purple: #9B44F7;
    --neon-green: #00D765;
    --neon-red: #FF433F;
}
html[data-theme=""][data-color="neonLoan"] {
    --primary: #047A3C;
    --primary-hover: #03632F;
    --primary-light: rgba(0,215,101,0.12);
    --primary-glow: rgba(0,215,101,0.20);
    --secondary: #334155;
    --accent: #6D28D9;
    --accent-light: rgba(109,40,217,0.12);
    --accent-glow: rgba(109,40,217,0.20);
    --success: #047A3C;
    --success-light: rgba(0,215,101,0.10);
    --danger: #C42B26;
    --danger-light: rgba(196,43,38,0.10);
    --warning: #8A6200;
    --warning-light: rgba(138,98,0,0.12);
    --background: #F8FAFC;
    --card-bg: rgba(255,255,255,0.94);
    --card-bg-solid: #FFFFFF;
    --card-border: rgba(13,76,141,0.16);
    --glass-bg: rgba(255,255,255,0.88);
    --glass-border: 1px solid rgba(13,76,141,0.14);
    --text-main: #0F172A;
    --text-muted: #5A7186;
    --border: rgba(13,76,141,0.18);
    --border-strong: rgba(13,76,141,0.28);
    --header-bg: linear-gradient(135deg, #FFFFFF 0%, #EAF7F0 50%, #EEF3FF 100%);
    --header-text: #0F172A;
    --sidebar-bg: linear-gradient(180deg, #FFFFFF, #F1F7FA);
    --sidebar-text: #334155;
    --gradient-primary: linear-gradient(135deg, #047A3C, #0D4C8D, #6D28D9);
    --gradient-subtle: linear-gradient(135deg, rgba(0,215,101,0.10), rgba(109,40,217,0.10));
    --gradient-surface: linear-gradient(135deg, rgba(255,255,255,0.96), rgba(241,247,250,0.94));
    --shadow-card: 0 4px 24px rgba(13,76,141,0.10), 0 1px 2px rgba(15,23,42,0.06);
    --shadow-hover: 0 4px 12px rgba(13,76,141,0.14);
    --shadow-glow: 0 0 12px rgba(0,215,101,0.16);
    --shadow-accent-glow: 0 0 20px rgba(109,40,217,0.14);
    --neon-cyan: #047A3C;
    --neon-blue: #0D4C8D;
    --neon-purple: #6D28D9;
    --neon-green: #047A3C;
    --neon-red: #C42B26;
}
.neon-loan-theme-btn{font-size:.78rem;line-height:1.2;min-height:44px;}
</style>`;

  const runtime = String.raw`<script>
/* neon-loan-theme-v1: palette and settings control */
(function () {
  'use strict';
  window.__neonThemePalette = {
    background: '#000819', green: '#00D765', red: '#FF433F',
    blue: '#0D4C8D', violet: '#9B44F7', amber: '#F7B512', text: '#F8F8F8'
  };
  window.__neonThemeReady = true;
})();
</script>`;

  let out = repOnce(input,
    "    document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : '');\n",
    "    document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : '');\n" +
      "    try {\n" +
      "      var savedColor = localStorage.getItem('themeColor') || 'indigo';\n" +
      "      if (savedColor && savedColor !== 'indigo') document.documentElement.setAttribute('data-color', savedColor);\n" +
      "    } catch (e) { }\n",
    'neon early colour restore');

  out = repOnce(out,
    "            warm: { light: '#d97706', dark: '#070B14' }",
    "            warm: { light: '#d97706', dark: '#070B14' },\n" +
      "            neonLoan: { light: '#F8FAFC', dark: '#000819' }",
    'neon theme meta');

  const cryptoButton = [
    '                        <button class="btn-sm theme-color-btn" data-color="crypto" style="flex:1;min-width:70px;background:#f5a623;color:#080d14;border:2px solid transparent;font-weight:800;" onclick="setColorTheme(\'crypto\')">',
    '                            <span style="display:inline-block;width:14px;height:14px;background:#f5a623;border-radius:50%;border:2px solid #080d14;"></span> كريبتو',
    '                        </button>',
    '                    </div>'
  ].join('\n');
  const neonButton = [
    '                        <button class="btn-sm theme-color-btn neon-loan-theme-btn" data-color="neonLoan" title="Neon Arabic Loan Management Dashboard" style="flex:1 1 100%;min-width:0;min-height:44px;background:linear-gradient(135deg,#00D765 0%,#0D4C8D 55%,#9B44F7 100%);color:#F8F8F8;border:2px solid transparent;font-weight:800;" onclick="setColorTheme(\'neonLoan\')">',
    '                            <span style="display:inline-block;width:14px;height:14px;background:#00D765;border-radius:50%;border:2px solid #F8F8F8;"></span> Neon Arabic Loan Management Dashboard',
    '                        </button>',
    '                    </div>'
  ].join('\n');
  out = repOnce(out, cryptoButton, neonButton, 'neon theme settings button');

  const headIdx = out.indexOf('</head>');
  if (headIdx < 0) throw new Error('neon theme head anchor missing');
  out = out.slice(0, headIdx) + style + '\n' + out.slice(headIdx);

  const bodyIdx = out.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('neon theme runtime body anchor missing');
  return out.slice(0, bodyIdx) + runtime + '\n' + out.slice(bodyIdx);
}

/* ------------------------------------------------------------------ */
/* Module permissions: per-employee function-use matrix.                */
/* Reading is always granted; the manager grants/revokes execution.     */
/* Stored in localStorage only — IndexedDB stays at version 8.          */
/* app_fixed.html is never edited; all changes are bundle-only.         */
/* ------------------------------------------------------------------ */
function injectModulePermissions(input) {
  if (input.indexOf('modulePermissionsCss') !== -1) return input;
  const style = String.raw`<style id="modulePermissionsCss">
/* module-permissions-v1: RTL-safe, no horizontal overflow, 44px targets */
#modulePermissionsCard{max-width:100%;overflow:hidden;}
#modulePermissions .mp-module{border:1px solid var(--border);border-radius:10px;padding:8px;margin:10px 0;background:var(--card-bg);max-width:100%;overflow:hidden;}
#modulePermissions .mp-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:6px;}
#modulePermissions .mp-head strong{flex:1 1 160px;min-width:0;overflow-wrap:anywhere;}
#modulePermissions .mp-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 2px;border-top:1px solid var(--border);}
#modulePermissions .mp-name{flex:1 1 180px;min-width:0;overflow-wrap:anywhere;font-size:0.85rem;}
#modulePermissions .mp-level{flex:0 0 auto;min-height:44px;display:inline-flex;align-items:center;gap:4px;font-size:0.8rem;color:var(--text-muted);}
#modulePermissions input[type="checkbox"]{width:44px;height:44px;min-height:44px;min-width:44px;accent-color:var(--primary);}
#modulePermissions button{min-height:44px;}
#modulePermissionsLive{min-height:24px;margin-top:8px;font-size:0.82rem;color:var(--text-muted);}
</style>`;

  const runtime = String.raw`<script>
/* module-permissions-v1: per-employee function use matrix */
(function () {
  'use strict';
  var MODULES = [
    ['dashboard', 'لوحة التحكم'],
    ['products', 'المنتجات والمخزون'],
    ['transactions', 'المعاملات والخزنة'],
    ['installments', 'عقود التقسيط'],
    ['arabonSales', 'عقود العربون'],
    ['merchantSales', 'مبيعات التجار'],
    ['partners', 'الشركاء'],
    ['accounts', 'الحسابات البنكية'],
    ['reports', 'التقارير المحاسبية'],
    ['settings', 'الإعدادات والنسخ'],
    ['admin', 'الموظفون والعمولات']
  ];
  /* [module, global function (or inline id), Arabic label, legacy key, flags] */
  /* flags: r = read-only (always allowed), a = admin-only, i = inline guard */
  var FUNCS = [
    ['dashboard','applyCommandCenterDate','تحديث نطاق تاريخ اللوحة','','r'],
    ['dashboard','printReceipt','طباعة الإيصال','export',''],
    ['dashboard','esPrintReceipt','طباعة إيصال العملية','export',''],
    ['dashboard','closeReceipt','إغلاق الإيصال','','r'],
    ['dashboard','setPage','تصفح صفحات القوائم','','r'],
    ['dashboard','switchPage','التنقل بين الموديولات','','r'],
    ['dashboard','toggleMenu','فتح/إغلاق القائمة','','r'],
    ['dashboard','_closeModal','إغلاق النافذة','','r'],
    ['dashboard','esCloseOverlay','إغلاق النافذة المنبثقة','','r'],

    ['products','renderProducts','عرض المخزون','','r'],
    ['products','toggleProductForm','فتح نموذج الصنف','','r'],
    ['products','startScanner','مسح الباركود','','r'],
    ['products','stopScanner','إيقاف المسح','','r'],
    ['products','calcProdSplitTotal','حساب تقسيم الدفع','','r'],
    ['products','exportProductsCSV','تصدير الأصناف CSV','export',''],
    ['products','sellProduct','بيع نقدي','sell',''],
    ['products','purchaseProduct','شراء مخزون','purchase',''],
    ['products','editProduct','تعديل صنف','','a'],
    ['products','deleteProduct','حذف صنف','','a'],
    ['products','archiveProduct','أرشفة صنف','',''],
    ['products','unarchiveProduct','استعادة صنف مؤرشف','',''],
    ['products','toggleProdSplit','تبديل تقسيم الدفع','','r'],
    ['products','startStocktake','بدء جرد مخزون','','a'],
    ['products','stocktakeScan','مسح باركود الجرد','',''],
    ['products','stocktakeSetLine','تعديل كمية الجرد','',''],
    ['products','approveStocktake','اعتماد الجرد','','a'],
    ['products','reverseStocktake','عكس جرد معتمد','','a'],
    ['products','saveProduct','حفظ صنف (نموذج)','','i'],
    ['products','importProducts','استيراد أصناف CSV','','i'],

    ['transactions','renderTransactions','عرض المعاملات','','r'],
    ['transactions','toggleExpenseForm','فتح نموذج المصروف','','r'],
    ['transactions','toggleIncomeForm','فتح نموذج الإيراد','','r'],
    ['transactions','showRecordHistory','عرض سجل الحركة','','r'],
    ['transactions','toggleTransDetails','تفاصيل المعاملة','','r'],
    ['transactions','exportTransactionsCSV','تصدير المعاملات CSV','export',''],
    ['transactions','editTransaction','تعديل معاملة','','a'],
    ['transactions','deleteTransaction','حذف معاملة','','a'],
    ['transactions','returnTransaction','إرجاع معاملة','','a'],
    ['transactions','addIncome','تسجيل إيراد (نموذج)','','i'],
    ['transactions','addExpense','تسجيل مصروف (نموذج)','expense_create','i'],

    ['installments','renderInstallments','عرض العقود','','r'],
    ['installments','toggleInstallmentForm','فتح نموذج العقد','','r'],
    ['installments','populateInstPrice','تعبئة السعر','','r'],
    ['installments','openQuickCollect','فتح تحصيل سريع','','r'],
    ['installments','executeQuickCollect','تنفيذ تحصيل سريع','collect_payment',''],
    ['installments','sendBulkWhatsApp','إرسال إشعارات واتساب','',''],
    ['installments','sendWhatsApp','إرسال واتساب','',''],
    ['installments','sendAgreementDemand','إرسال رسالة مطالبة','',''],
    ['installments','sendScheduleWhatsApp','إرسال جدول الأقساط','',''],
    ['installments','refreshAgreementHint','تحديث تلميح الاتفاق','','r'],
    ['installments','exportInstallmentsCSV','تصدير العقود CSV','export',''],
    ['installments','editInstPayment','تعديل قسط','','a'],
    ['installments','deleteInstPayment','حذف قسط','','a'],
    ['installments','undoLastInstPayment','تراجع عن آخر قسط','','a'],
    ['installments','rescheduleInstallment','إعادة جدولة العقد','reschedule','a'],
    ['installments','deleteInstallment','حذف عقد','','a'],
    ['installments','saveInstEdit','حفظ تعديل العقد','','a'],
    ['installments','esRefreshQuote','حساب عرض السداد','','r'],
    ['installments','showSettlementReport','عرض تقرير التسوية','','r'],
    ['installments','showCustomerInstallmentStatement','كشف حساب العميل','','r'],
    ['installments','printCustomerInstallmentStatement','طباعة كشف العميل','export',''],
    ['installments','printInstallmentMergedPDF','طباعة العقد المدمج','export',''],
    ['installments','openSlotPay','فتح سداد القسط','','r'],
    ['installments','confirmSlotPay','تأكيد سداد القسط','collect_payment',''],
    ['installments','saveSlotAgreement','حفظ اتفاق القسط','','a'],
    ['installments','removeSlotAgreement','إزالة اتفاق القسط','','a'],
    ['installments','toggleAgreementPanel','تبديل لوحة الاتفاق','','r'],
    ['installments','toggleInstDetails','تبديل تفاصيل العقد','','r'],
    ['installments','toggleInstEdit','تبديل تعديل العقد','','r'],
    ['installments','toggleSchedule','تبديل جدول الأقساط','','r'],
    ['installments','instSplitSync','مزامنة تقسيم القسط','','r'],
    ['installments','instSplitToggle','تبديل تقسيم القسط','','r'],
    ['installments','saveInstallment','حفظ عقد (نموذج)','installment_create','i'],

    ['arabonSales','renderArabonSales','عرض العربون','','r'],
    ['arabonSales','toggleArabonForm','فتح نموذج العربون','','r'],
    ['arabonSales','calcArabonPrice','حساب سعر العربون','','r'],
    ['arabonSales','calcArabonRemaining','حساب المتبقي','','r'],
    ['arabonSales','_toggleArabonPayMethod','تبديل طريقة الدفع','','r'],
    ['arabonSales','exportArabonCSV','تصدير العربون CSV','export',''],
    ['arabonSales','recordArabonRemaining','تسجيل متبقي العربون','collect_payment',''],
    ['arabonSales','editArabonSale','تعديل عقد العربون','','a'],
    ['arabonSales','deleteArabonSale','حذف عقد العربون','','a'],
    ['arabonSales','unarchiveArabonSale','استعادة عقد عربون مؤرشف','','a'],
    ['arabonSales','showArabonStatement','عرض كشف العربون','','r'],
    ['arabonSales','printArabonStatement','طباعة كشف العربون','export',''],
    ['arabonSales','saveArabon','حفظ عربون (نموذج)','arabon_create','i'],

    ['merchantSales','renderMerchantSales','عرض مبيعات التجار','','r'],
    ['merchantSales','goBackFromMerchant','رجوع من مبيعات التجار','','r'],
    ['merchantSales','showMerchantPage','فتح صفحة التاجر','','r'],
    ['merchantSales','_toggleSplit','تبديل تقسيم الدفع','','r'],
    ['merchantSales','recordMerchantSaleOnPage','تسجيل بيع تاجر','merchant_create',''],
    ['merchantSales','recordMerchantPurchase','تسجيل مشتريات تاجر','merchant_create',''],
    ['merchantSales','recordMerchantPayment','تحصيل من تاجر','collect_payment',''],
    ['merchantSales','recordMerchantPaymentOut','دفع لتاجر','',''],
    ['merchantSales','editMerchantSale','تعديل بيع تاجر','','a'],
    ['merchantSales','deleteMerchantSale','حذف بيع تاجر','','a'],
    ['merchantSales','editMerchantPurchase','تعديل مشتريات تاجر','','a'],
    ['merchantSales','deleteMerchantPurchase','حذف مشتريات تاجر','','a'],
    ['merchantSales','editMerchantPayment','تعديل دفعة تاجر','','a'],
    ['merchantSales','deleteMerchantPayment','حذف دفعة تاجر','','a'],
    ['merchantSales','editMerchantPaymentOut','تعديل دفعة لتاجر','','a'],
    ['merchantSales','deleteMerchantPaymentOut','حذف دفعة لتاجر','','a'],
    ['merchantSales','deleteMerchant','حذف تاجر','','a'],
    ['merchantSales','printMerchantStatement','طباعة كشف التاجر','export',''],
    ['merchantSales','generateMerchantStatementPDF','إنشاء كشف التاجر PDF','export',''],
    ['merchantSales','sendMerchantWhatsApp','إرسال كشف التاجر','',''],
    ['merchantSales','printComprehensiveStatement','طباعة كشف شامل','export',''],
    ['merchantSales','renderComprehensiveRows','عرض الصفوف الشاملة','','r'],

    ['partners','renderPartners','عرض الشركاء','','r'],
    ['partners','togglePartnerForm','فتح نموذج الشريك','','r'],
    ['partners','openPartnerAdmission','فتح قبول شريك','','r'],
    ['partners','openPartnerAdmissionHistory','سجل قبول الشركاء','','r'],
    ['partners','openProfitDistribution','فتح توزيع الأرباح','','r'],
    ['partners','openGoodwillRegister','سجل الشهرة','','r'],
    ['partners','openOwnershipDashboard','لوحة الملكية','','r'],
    ['partners','openPartnerCapitalStatement','كشف رأس مال الشريك','','r'],
    ['partners','editPartner','تعديل شريك','','a'],
    ['partners','deletePartner','حذف شريك','','a'],
    ['partners','addPartnerTransaction','حركة شريك','','a'],
    ['partners','updatePartnerAdmissionPreview','معاينة قبول الشريك','','r'],
    ['partners','renderPartnerAdmissionScenarios','سيناريوهات القبول','','r'],
    ['partners','showPartnerAdmissionDetails','تفاصيل قبول الشريك','','r'],
    ['partners','togglePartnerAdmissionFields','تبديل حقول القبول','','r'],
    ['partners','confirmPartnerAdmission','تأكيد قبول الشريك','','a'],
    ['partners','reversePartnerAdmission','عكس قبول الشريك','','a'],
    ['partners','printPartnerAdmission','طباعة قبول الشريك','export',''],
    ['partners','updateProfitDistributionPreview','معاينة توزيع الأرباح','','r'],
    ['partners','confirmProfitDistribution','تأكيد توزيع الأرباح','','a'],
    ['partners','reverseProfitDistribution','عكس توزيع الأرباح','','a'],
    ['partners','postGoodwillAmortization','ترحيل إطفاء الشهرة','','a'],
    ['partners','printGoodwillRegister','طباعة سجل الشهرة','export',''],
    ['partners','printOwnershipDashboard','طباعة لوحة الملكية','export',''],
    ['partners','printPartnerStatement','طباعة كشف الشريك','export',''],
    ['partners','printPartnerCapitalStatement','طباعة كشف رأس المال','export',''],
    ['partners','showPartnerStatement','عرض كشف الشريك','','r'],
    ['partners','savePartner','حفظ شريك (نموذج)','','i'],

    ['accounts','toggleAccountForm','فتح نموذج الحساب','','r'],
    ['accounts','renderAccounts','عرض الحسابات','','r'],
    ['accounts','editAccount','تعديل حساب','','a'],
    ['accounts','archiveAccount','أرشفة حساب','','a'],
    ['accounts','restoreAccount','استعادة حساب','','a'],
    ['accounts','purgeAccount','حذف حساب نهائي','','a'],
    ['accounts','transferBetweenAccounts','تحويل بين الحسابات','','a'],
    ['accounts','showAccountStatement','عرض كشف الحساب','','r'],
    ['accounts','printAccountStatement','طباعة كشف الحساب','export',''],
    ['accounts','exportAccountStatementCSV','تصدير كشف الحساب CSV','export',''],
    ['accounts','coaDrillDown','تصفح شجرة الحسابات','','r'],
    ['accounts','saveAccount','حفظ حساب (نموذج)','','i'],

    ['reports','openReportDetail','فتح تفاصيل التقرير','','r'],
    ['reports','closeReportDetail','إغلاق تفاصيل التقرير','','r'],
    ['reports','applyDetailDate','تطبيق تاريخ التقرير','','r'],
    ['reports','rerenderCurrentReport','إعادة عرض التقرير','','r'],
    ['reports','renderAuditLog','عرض سجل التدقيق','','r'],
    ['reports','renderCashFlow','عرض التدفق النقدي','','r'],
    ['reports','renderAgeingReport','تقرير الأعمار','','r'],
    ['reports','renderComparison','تقرير المقارنة','','r'],
    ['reports','renderRepairCenter','مركز الإصلاح','','r'],
    ['reports','renderChartOfAccounts','عرض شجرة الحسابات','','r'],
    ['reports','filterSHCIssues','تصفية ملاحظات الفحص','','r'],
    ['reports','filterSHCModule','تصفية حسب الموديول','','r'],
    ['reports','previewRepair','معاينة الإصلاح','','r'],
    ['reports','openRepairTarget','فتح هدف الإصلاح','','r'],
    ['reports','exportCurrentReportCSV','تصدير التقرير الحالي CSV','export',''],
    ['reports','printCurrentReport','طباعة التقرير الحالي','export',''],
    ['reports','exportDailySummaryCSV','تصدير الملخص اليومي CSV','export',''],
    ['reports','printDailySummary','طباعة الملخص اليومي','export',''],
    ['reports','exportGeneralStatementCSV','تصدير الكشف العام CSV','export',''],
    ['reports','printGeneralStatement','طباعة الكشف العام','export',''],
    ['reports','exportPnlCSV','تصدير قائمة الدخل CSV','export',''],
    ['reports','exportProductProfitCSV','تصدير أرباح الأصناف CSV','export',''],
    ['reports','exportStockMovementsCSV','تصدير حركات المخزون CSV','export',''],
    ['reports','exportChartOfAccountsCSV','تصدير شجرة الحسابات CSV','export',''],
    ['reports','printChartOfAccounts','طباعة شجرة الحسابات','export',''],
    ['reports','exportCashFlowExcel','تصدير التدفق النقدي Excel','export',''],
    ['reports','exportCommissionsCSV','تصدير العمولات CSV','export',''],
    ['reports','exportAuditLogCSV','تصدير سجل التدقيق CSV','export',''],
    ['reports','createCommissionPayoutOrder','إنشاء أمر صرف عمولات','','a'],
    ['reports','payoutCommission','صرف عمولة','','a'],
    ['reports','printPayoutOrder','طباعة أمر صرف العمولات','export',''],
    ['reports','reconcileAllStock','تسوية كل المخزون','','a'],
    ['reports','repairAllSafe','إصلاح آمن شامل','','a'],
    ['reports','runSHCScan','تشغيل فحص سلامة','','r'],
    ['reports','cleanOrphanAuditEntries','تنظيف سجلات تدقيق يتيمة','','a'],
    ['reports','cleanOrphanStockMovements','تنظيف حركات مخزون يتيمة','','a'],
    ['reports','esPrintReport','طباعة التقرير','export',''],
    ['reports','esExportReportCsv','تصدير التقرير CSV','export',''],
    ['reports','esShowTrialBalanceReport','عرض ميزان المراجعة','','r'],
    ['reports','showTbUnexplainedReason','بيان الفروق غير المفسّرة','','r'],
    ['reports','esExportBankCsv','تصدير المطابقة البنكية CSV','export',''],

    ['settings','renderDiagnostics','عرض التشخيص','','r'],
    ['settings','clearErrorLog','مسح سجل الأخطاء','','a'],
    ['settings','copyDiagnostics','نسخ التشخيص','','a'],
    ['settings','createBackup','إنشاء نسخة احتياطية','',''],
    ['settings','esCreateBackupNow','إنشاء نسخة احتياطية سريعة','',''],
    ['settings','esRestoreLatestBackupUI','استعادة آخر نسخة احتياطية','','a'],
    ['settings','renderBackupsList','عرض النسخ الاحتياطية','','r'],
    ['settings','openRecycleBin','فتح سلة المحذوفات','','r'],
    ['settings','renderRecycleBinCount','عرض عدّاد السلة','','r'],
    ['settings','restoreFromRecycleBin','استعادة من سلة المحذوفات','','a'],
    ['settings','purgeRecycleBinEntry','حذف نهائي من السلة','','a'],
    ['settings','purgeExpiredRecycleBin','تطهير السلة المنتهية','','a'],
    ['settings','deleteBackup','حذف نسخة احتياطية','','a'],
    ['settings','restoreBackup','استعادة نسخة احتياطية','','a'],
    ['settings','setPeriodLock','تعيين قفل فترة','','a'],
    ['settings','updatePeriodLockStatus','عرض حالة قفل الفترة','','r'],
    ['settings','setColorTheme','اختيار لون الواجهة','','r'],
    ['settings','setThemeMode','اختيار الوضع الفاتح/الداكن','','r'],
    ['settings','toggleRecurringForm','فتح نموذج متكرر','','r'],
    ['settings','cancelRecurringEdit','إلغاء تعديل متكرر','','r'],
    ['settings','editRecurring','تعديل مصروف متكرر','','a'],
    ['settings','deleteRecurring','حذف مصروف متكرر','','a'],
    ['settings','addExpenseCategory','إضافة فئة مصروف','',''],
    ['settings','removeExpenseCategory','حذف فئة مصروف','','a'],
    ['settings','addIncomeCategory','إضافة فئة إيراد','',''],
    ['settings','removeIncomeCategory','حذف فئة إيراد','','a'],
    ['settings','esSetCompanyName','تعديل ترويسة الشركة','','a'],
    ['settings','logoutEmployee','تبديل الجلسة','','r'],
    ['settings','openEmployeeLogin','فتح نموذج تسجيل دخول موظف','','r'],
    ['settings','__syncNow','مزامنة الآن','','a'],
    ['settings','__syncNewCode','إنشاء كود جهاز جديد','','a'],
    ['settings','__syncOpenDashboard','فتح لوحة المزامنة','','a'],
    ['settings','__syncPair','ربط جهاز المزامنة','','a'],
    ['settings','__syncUnpair','فصل جهاز المزامنة','','a'],
    ['settings','esReadBankFile','قراءة كشف بنكي CSV','','a'],
    ['settings','__esBankRun','تحليل الكشف البنكي','','a'],
    ['settings','__openBankReconciliation','فتح المطابقة البنكية','','a'],
    ['settings','saveRecurring','حفظ مصروف متكرر (نموذج)','','i'],
    ['settings','resetAll','إعادة تعيين البيانات','','ai'],

    ['admin','renderEmployees','عرض الموظفين','','r'],
    ['admin','toggleEmployeeForm','فتح نموذج الموظف','','a'],
    ['admin','cancelEmployeeEdit','إلغاء تعديل الموظف','','r'],
    ['admin','editEmployee','تعديل موظف','','a'],
    ['admin','deleteEmployee','حذف موظف','','a'],
    ['admin','stopScanner','إيقاف مسح الموظفين','','r'],
    ['admin','toggleEmployeePermission','تبديل صلاحية الموظف','','a'],
    ['admin','esApprovePayrollStatement','اعتماد كشف العمولات','','a'],
    ['admin','esPrintApprovedPayrollStatement','طباعة كشف العمولات المعتمد','export','a'],
    ['admin','saveEmployee','حفظ موظف (نموذج)','','ai']
  ];

  var BY_ID = {};
  var LEGACY = {};
  FUNCS.forEach(function (f) {
    var fid = f[0] + '.' + f[1];
    BY_ID[fid] = { module: f[0], func: f[1], label: f[2], legacy: f[3], flags: f[4] || '' };
    if (f[3]) { if (!LEGACY[f[3]]) LEGACY[f[3]] = []; LEGACY[f[3]].push(fid); }
  });
  window.__moduleLegacyMap = LEGACY;

  function esIsAdmin() {
    try {
      if (typeof window.esRole === 'function') return window.esRole() === 'admin';
      return typeof window.isAdminSession === 'function' && window.isAdminSession();
    } catch (e) { return false; }
  }
  function esEmpId() {
    try {
      if (typeof currentSession !== 'undefined' && currentSession && currentSession.employeeId != null) {
        return String(currentSession.employeeId);
      }
    } catch (e) { }
    return '';
  }
  function esRoleOf(id) {
    var role = 'viewer';
    try {
      if (typeof employees !== 'undefined' && Array.isArray(employees)) {
        for (var i = 0; i < employees.length; i += 1) {
          var e = employees[i];
          if (e && String(e.id) === String(id)) { role = e.role || 'employee'; break; }
        }
      }
    } catch (e) { }
    try {
      if (typeof currentSession !== 'undefined' && currentSession && String(currentSession.employeeId) === String(id)) {
        role = currentSession.role || role;
      }
    } catch (e) { }
    return role;
  }
  function esSeedUse(id) {
    var role = esRoleOf(id);
    var legacy = [];
    try { legacy = JSON.parse(localStorage.getItem('employeePermissions') || '[]') || []; } catch (e) { legacy = []; }
    var keys = legacy.length ? legacy
      : ((role === 'collector' || role === 'employee')
        ? ['collect_payment', 'installment_create', 'sell', 'arabon_create'] : []);
    var out = [];
    keys.forEach(function (k) {
      (LEGACY[k] || []).forEach(function (fid) { if (out.indexOf(fid) < 0) out.push(fid); });
    });
    return out;
  }
  function esLoadUse(id) {
    id = String(id || '');
    if (!id) return [];
    var key = 'employeeFunctionUse:' + id;
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) return arr.filter(function (x) { return !!BY_ID[x]; });
      }
    } catch (e) { }
    var seeded = esSeedUse(id);
    try { localStorage.setItem(key, JSON.stringify(seeded)); } catch (e) { }
    return seeded;
  }
  var useCache = {};
  function esUseSet() {
    var id = esEmpId();
    if (!id) return [];
    if (!useCache[id]) useCache[id] = esLoadUse(id);
    return useCache[id];
  }
  function esCanUse(module, func) {
    if (esIsAdmin()) return true;
    var id = esEmpId();
    if (!id) return false;
    var fid = String(module) + '.' + String(func);
    if (!BY_ID[fid]) return false;
    return esUseSet().indexOf(fid) !== -1;
  }
  function esAnnounce(text) {
    try {
      var live = document.getElementById('modulePermissionsLive');
      if (live) live.textContent = String(text);
    } catch (e) { }
  }
  function esDeny(module, func) {
    var fid = String(module) + '.' + String(func);
    var label = (BY_ID[fid] && BY_ID[fid].label) || String(func);
    var msg = '🔒 لا تملك صلاحية استخدام: ' + label;
    try { if (typeof window.showToast === 'function') window.showToast(msg, 'error'); } catch (e) { }
    try {
      if (typeof window.logAudit === 'function') {
        window.logAudit('permission:denied', fid, esEmpId(), 'محاولة استخدام وظيفة غير ممنوحة');
      }
    } catch (e) { }
    esAnnounce(msg);
  }
  function esGuard(module, func, fn, adminOnly) {
    if (typeof fn !== 'function') return fn;
    if (fn.__modulePermGuard) return fn;
    var guarded = function () {
      if (adminOnly && !esIsAdmin()) { esDeny(module, func); return; }
      if (!esCanUse(module, func)) { esDeny(module, func); return; }
      return fn.apply(this, arguments);
    };
    guarded.__modulePermGuard = true;
    return guarded;
  }
  window.esCanUse = esCanUse;
  window.esGuard = esGuard;

  var wrapped = 0;
  var missing = [];
  FUNCS.forEach(function (f) {
    var flags = f[4] || '';
    if (flags.indexOf('r') >= 0 || flags.indexOf('i') >= 0) return;
    var parts = f[1].split('.');
    var obj = window;
    for (var i = 0; i < parts.length - 1; i += 1) {
      obj = obj[parts[i]];
      if (!obj) break;
    }
    if (!obj) { missing.push(f[1]); return; }
    var key = parts[parts.length - 1];
    var orig = obj[key];
    if (typeof orig !== 'function') { missing.push(f[1]); return; }
    obj[key] = esGuard(f[0], f[1], orig, flags.indexOf('a') >= 0);
    wrapped += 1;
  });

  function esText(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }
  function esAttr(v) { return esText(v).replace(/'/g, '&#39;'); }
  function el(id) { try { return document.getElementById(id); } catch (e) { return null; } }

  function esSaveUse(emp, set, ref) {
    var clean = set.filter(function (x) { return !!BY_ID[x]; });
    try { localStorage.setItem('employeeFunctionUse:' + emp, JSON.stringify(clean)); } catch (e) { }
    useCache[emp] = clean;
    try {
      if (typeof window.logAudit === 'function') {
        window.logAudit('permission:function_use', String(emp), String(ref || ''), 'تحديث صلاحيات استخدام الوظائف');
      }
    } catch (e) { }
  }
  function esSelectedEmp() {
    var sel = el('modulePermEmployee');
    return sel && sel.value ? String(sel.value) : '';
  }
  function esRenderModuleTable() {
    var box = el('modulePermissions');
    if (!box) return;
    if (!esIsAdmin()) {
      box.innerHTML = '<p style="font-size:0.85rem;color:var(--text-muted);">إعدادات الصلاحيات متاحة للمدير فقط.</p>';
      return;
    }
    var emp = esSelectedEmp();
    if (!emp) {
      box.innerHTML = '<p style="font-size:0.85rem;color:var(--text-muted);">اختر موظفاً لعرض وظائف الموديولات.</p>';
      return;
    }
    var use = esLoadUse(emp);
    var parts = [];
    MODULES.forEach(function (m) {
      var list = FUNCS.filter(function (f) { return f[0] === m[0]; });
      if (!list.length) return;
      parts.push('<div class="mp-module" data-module="' + esAttr(m[0]) + '">');
      parts.push('<div class="mp-head"><strong>' + esText(m[1]) + '</strong>'
        + '<button type="button" class="btn-sm btn-outline" onclick="window.esModuleBulk(&quot;' + esAttr(m[0]) + '&quot;,&quot;grant&quot;)">منح الكل</button>'
        + '<button type="button" class="btn-sm btn-outline" onclick="window.esModuleBulk(&quot;' + esAttr(m[0]) + '&quot;,&quot;revoke&quot;)">سحب الكل</button>'
        + '</div>');
      list.forEach(function (f) {
        var fid = f[0] + '.' + f[1];
        var flags = f[4] || '';
        var ro = flags.indexOf('r') >= 0;
        var adminOnly = flags.indexOf('a') >= 0;
        var on = use.indexOf(fid) >= 0;
        parts.push('<div class="mp-row">');
        parts.push('<span class="mp-name">' + esText(f[2]) + '</span>');
        parts.push('<label class="mp-level"><input type="checkbox" checked disabled aria-label="قراءة: '
          + esAttr(f[2]) + '"> قراءة</label>');
        if (ro) parts.push('<span class="mp-level">قراءة فقط</span>');
        else if (adminOnly) parts.push('<span class="mp-level">مدير فقط</span>');
        else parts.push('<label class="mp-level"><input type="checkbox" data-func="' + esAttr(fid) + '"'
          + (on ? ' checked' : '')
          + ' onchange="window.esToggleModuleFunc(this)" aria-label="استخدام: ' + esAttr(f[2]) + '"> استخدام</label>');
        parts.push('</div>');
      });
      parts.push('</div>');
    });
    box.innerHTML = parts.join('');
  }
  window.renderModulePermissions = function () {
    var sel = el('modulePermEmployee');
    if (!sel) return;
    var prev = sel.value || sel.getAttribute('data-saved') || '';
    var emps = [];
    try { if (typeof employees !== 'undefined' && Array.isArray(employees)) emps = employees; } catch (e) { }
    var opts = ['<option value="">— اختر موظفاً —</option>'];
    emps.forEach(function (e) {
      if (!e || String(e.role || 'employee') === 'admin') return;
      opts.push('<option value="' + esAttr(String(e.id)) + '">' + esText(String(e.name || e.phone || ('موظف ' + e.id))) + '</option>');
    });
    sel.innerHTML = opts.join('');
    if (prev) sel.value = prev;
    sel.setAttribute('data-saved', sel.value || '');
    esRenderModuleTable();
  };
  window.esSelectModuleEmployee = function () {
    var sel = el('modulePermEmployee');
    if (!sel) return;
    sel.setAttribute('data-saved', sel.value || '');
    esRenderModuleTable();
  };
  window.esToggleModuleFunc = function (cb) {
    if (!esIsAdmin()) { cb.checked = !cb.checked; esAnnounce('هذه الإعدادات متاحة للمدير فقط'); return; }
    var emp = esSelectedEmp();
    var fid = cb && cb.getAttribute ? cb.getAttribute('data-func') : '';
    var meta = BY_ID[fid];
    if (!emp || !meta || (meta.flags || '').indexOf('a') >= 0) { if (cb) cb.checked = false; return; }
    var set = esLoadUse(emp).slice();
    var idx = set.indexOf(fid);
    if (cb.checked) { if (idx < 0) set.push(fid); }
    else if (idx >= 0) set.splice(idx, 1);
    esSaveUse(emp, set, fid + (cb.checked ? ':grant' : ':revoke'));
    esAnnounce((cb.checked ? 'تم منح استخدام: ' : 'تم سحب استخدام: ') + BY_ID[fid].label);
  };
  window.esModuleBulk = function (module, action) {
    if (!esIsAdmin()) { esAnnounce('هذه الإعدادات متاحة للمدير فقط'); return; }
    var emp = esSelectedEmp();
    if (!emp) return;
    var ids = FUNCS.filter(function (f) {
      var flags = f[4] || '';
      return f[0] === module && flags.indexOf('r') < 0 && flags.indexOf('a') < 0;
    }).map(function (f) { return f[0] + '.' + f[1]; });
    var set = esLoadUse(emp).slice();
    ids.forEach(function (fid) {
      var idx = set.indexOf(fid);
      if (action === 'grant' && idx < 0) set.push(fid);
      if (action === 'revoke' && idx >= 0) set.splice(idx, 1);
    });
    esSaveUse(emp, set, module + ':' + action);
    esRenderModuleTable();
    esAnnounce((action === 'grant' ? 'تم منح وظائف: ' : 'تم سحب وظائف: ')
      + (MODULES.filter(function (m) { return m[0] === module; })[0] || [module, module])[1]);
  };

  window.__modulePermissionsReady = true;
  window.__modulePerms = {
    ready: true,
    allowModuleRead: true,
    modules: MODULES.length,
    functions: FUNCS.length,
    wrapped: wrapped,
    missing: missing,
    canUse: esCanUse,
    ids: FUNCS.map(function (f) { return f[0] + '.' + f[1]; }),
    adminOnly: FUNCS.filter(function (f) { return (f[4] || '').indexOf('a') >= 0; })
      .map(function (f) { return f[0] + '.' + f[1]; }),
    readOnly: FUNCS.filter(function (f) { return (f[4] || '').indexOf('r') >= 0; })
      .map(function (f) { return f[0] + '.' + f[1]; }),
    preview: function (empId, module, func) {
      return esLoadUse(String(empId)).indexOf(String(module) + '.' + String(func)) !== -1;
    }
  };
  try {
    if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', function () { window.renderModulePermissions(); });
    } else {
      window.renderModulePermissions();
    }
  } catch (e) { }
})();
</script>`;

  let out = input;

  const cardAnchor = [
    '                <div id="permissionSettings" style="font-size:0.85rem;"></div>',
    '            </div>'
  ].join('\n');
  const card = [
    '                <div id="permissionSettings" style="font-size:0.85rem;"></div>',
    '            </div>',
    '',
    '            <div class="card" id="modulePermissionsCard">',
    '                <h3 style="margin:0 0 10px 0; font-size:1rem;">🧩 صلاحيات الموديولات والوظائف</h3>',
    '                <p style="color:var(--text-muted);font-size:0.82rem;margin-bottom:8px;">القراءة مكفولة لكل المستخدمين في الموديولات الـ11. اختر الموظف ثم امنح/اسحب «الاستخدام» لكل وظيفة على حدة.</p>',
    '                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px;">',
    '                    <label for="modulePermEmployee" style="font-weight:600;font-size:0.85rem;">الموظف:</label>',
    '                    <select id="modulePermEmployee" onchange="window.esSelectModuleEmployee()" style="flex:1;min-width:180px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--card-bg);color:var(--text-main);"></select>',
    '                </div>',
    '                <div id="modulePermissions" style="font-size:0.85rem;"></div>',
    '                <div id="modulePermissionsLive" role="status" aria-live="polite"></div>',
    '            </div>'
  ].join('\n');
  out = repOnce(out, cardAnchor, card, 'module permissions card');

  // Reading is now universal: keep every module in the side navigation.
  out = repOnce(out,
    "        document.querySelectorAll('.admin-only-nav').forEach(el => { el.style.display = isEmployee ? 'none' : ''; });",
    "        // module-permissions-v1: navigation is readable for every role; actions are gated individually.",
    'module nav visibility');
  out = repOnce(out,
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc((currentSession && currentSession.name) || 'مشاهد') + '</strong> (' + roleName + ') — الصلاحيات محددة حسب الدور.';",
    "                : '🧑‍💼 الوضع الحالي: <strong>' + esc((currentSession && currentSession.name) || 'مشاهد') + '</strong> (' + roleName + ') — كل الموديولات قابلة للتصفح، والوظائف الممنوحة فقط قابلة للتنفيذ.';",
    'module session status');
  out = repOnce(out, [
    '        const current = document.querySelector(\'.page.active-page\');',
    '        if (isEmployee && current && current.id !== \'dashboard\' && current.id !== \'products\' && current.id !== \'transactions\' && current.id !== \'installments\' && current.id !== \'arabonSales\' && current.id !== \'merchantSales\' && current.id !== \'partners\' && current.id !== \'accounts\') {',
    '            switchPage(\'dashboard\');',
    '        }'
  ].join('\n'), [
    '        // module-permissions-v1: all eleven modules stay browsable for employees.',
    '        const current = document.querySelector(\'.page.active-page\');',
    '        if (isEmployee && current && !current.id) switchPage(\'dashboard\');'
  ].join('\n'), 'module apply redirect');
  out = repOnce(out, [
    '    function switchPage(pageId) {',
    "        const adminOnlyPages = ['reports', 'admin', 'settings'];",
    '        if (!isAdminSession() && adminOnlyPages.includes(pageId)) {',
    "            showToast('هذه الصفحة متاحة للمدير فقط', 'error');",
    "            pageId = 'dashboard';",
    '        }'
  ].join('\n'), [
    '    function switchPage(pageId) {',
    '        // module-permissions-v1: every module is readable; individual functions are gated.'
  ].join('\n'), 'module switchPage');
  out = repOnce(out, [
    '        renderPermissionSettings();',
    '        renderRecurring();'
  ].join('\n'), [
    '        renderPermissionSettings();',
    '        if (typeof window.renderModulePermissions === \'function\') window.renderModulePermissions();',
    '        renderRecurring();'
  ].join('\n'), 'module render settings');

  // One shared permission source: legacy keys resolve through the function matrix.
  out = repOnce(out, [
    '    function hasPermission(action) {',
    '        const perms = PERMISSIONS[currentRole()] || [];',
    "        if (perms.includes('*')) return true;",
    '        if (perms.includes(action)) return true;',
    "        return perms.some(p => String(p).endsWith('.*') && String(action).startsWith(String(p).slice(0, -1)));",
    '    }'
  ].join('\n'), [
    '    function hasPermission(action) {',
    '        if (typeof isAdminSession === \'function\' && isAdminSession()) return true;',
    "        if (action === 'view') return true;",
    '        try {',
    '            var map = window.__moduleLegacyMap || {};',
    '            var ids = map[action] || [];',
    '            for (var i = 0; i < ids.length; i += 1) {',
    "                var parts = ids[i].split('.');",
    "                if (typeof window.esCanUse === 'function' && window.esCanUse(parts[0], parts[1])) return true;",
    '            }',
    '        } catch (e) { }',
    '        // No legacy fallback: a revoked function must stay revoked.',
    '        return false;',
    '    }'
  ].join('\n'), 'module hasPermission');
  out = repOnce(out, [
    '  function esCan(perm) {',
    '    var r = esRole();',
    "    if (r === 'admin') return true;",
    "    if (r === 'viewer') return perm === 'view';",
    "    return ['view', 'collect_payment', 'installment_create', 'sell', 'arabon_create'].indexOf(perm) !== -1;",
    '  }'
  ].join('\n'), [
    '  function esCan(perm) {',
    '    var r = esRole();',
    "    if (r === 'admin') return true;",
    "    if (perm === 'view') return true;",
    "    var map = (typeof window !== 'undefined' && window.__moduleLegacyMap) || {};",
    "    if (!map[perm] || typeof window.esCanUse !== 'function') {",
    '      // Matrix not loaded (isolated harness only): keep legacy role defaults.',
    "      if (r === 'viewer') return perm === 'view';",
    "      return ['collect_payment', 'installment_create', 'sell', 'arabon_create'].indexOf(perm) !== -1;",
    '    }',
    '    try {',
    '      var ids = map[perm] || [];',
    '      for (var i = 0; i < ids.length; i += 1) {',
    "        var parts = ids[i].split('.');",
    "        if (window.esCanUse(parts[0], parts[1])) return true;",
    '      }',
    '    } catch (e) { }',
    '    // Matrix loaded: a revoked use stays revoked, no role fallback.',
    '    return false;',
    '  }'
  ].join('\n'), 'module esCan');

  const inlineGuards = [
    ["document.getElementById('productForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'products', 'saveProduct'],
    ["document.getElementById('incomeForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'transactions', 'addIncome'],
    ["document.getElementById('expenseForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'transactions', 'addExpense'],
    ["document.getElementById('employeeForm').addEventListener('submit', async (e) => {\n        e.preventDefault();", 'admin', 'saveEmployee'],
    ["document.getElementById('recurringForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'settings', 'saveRecurring'],
    ["document.getElementById('installmentForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'installments', 'saveInstallment'],
    ["document.getElementById('arabonForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'arabonSales', 'saveArabon'],
    ["document.getElementById('partnerForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'partners', 'savePartner'],
    ["document.getElementById('accountForm').addEventListener('submit', (e) => {\n        e.preventDefault();", 'accounts', 'saveAccount']
  ];
  inlineGuards.forEach(function (g) {
    out = repOnce(out, g[0], g[0] + "\n        if (window.esCanUse && !window.esCanUse('" + g[1] + "','" + g[2] + "')) return;",
      'module inline guard ' + g[2]);
  });
  out = repOnce(out, [
    "        input.addEventListener('change', (e) => {",
    '            const file = e.target.files[0];',
    '            if (!file) return;'
  ].join('\n'), [
    "        input.addEventListener('change', (e) => {",
    '            const file = e.target.files[0];',
    '            if (!file) return;',
    "            if (window.esCanUse && !window.esCanUse('products','importProducts')) return;"
  ].join('\n'), 'module product import guard');
  out = repOnce(out, [
    "    document.getElementById('resetAllBtn').addEventListener('click', async () => {",
    "        let ok1 = await showConfirmModal("
  ].join('\n'), [
    "    document.getElementById('resetAllBtn').addEventListener('click', async () => {",
    "        if (window.esCanUse && !window.esCanUse('settings','resetAll')) return;",
    "        let ok1 = await showConfirmModal("
  ].join('\n'), 'module reset guard');

  const headIdx = out.indexOf('</head>');
  if (headIdx < 0) throw new Error('module permissions head anchor missing');
  out = out.slice(0, headIdx) + style + '\n' + out.slice(headIdx);
  const bodyIdx = out.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('module permissions body anchor missing');
  return out.slice(0, bodyIdx) + runtime + '\n' + out.slice(bodyIdx);
}

/* ------------------------------------------------------------------ */
/* Addition 37: admin-only, audited commission statement approval.      */
/* The statement is derived from existing commission helpers; approval   */
/* is appended to the audit log only. No sale, payout, stock or GL row   */
/* is created, changed or deleted, and IDB stays at version 8.           */
/* ------------------------------------------------------------------ */
function injectPayrollStatement(input) {
  if (input.indexOf('payrollStatementCss') !== -1) return input;
  const style = String.raw`<style id="payrollStatementCss">
/* payroll-statement-approval-v1: responsive, RTL-safe approval card */
#payrollStatementCard{max-width:100%;overflow:hidden;}
#payrollStatementCard .es-payroll-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}
#payrollStatementCard .es-payroll-row > *{min-width:0;}
#payrollStatementStatus{min-height:24px;}
</style>`;

  const script = String.raw`<script>
/* payroll-statement-approval-v1: admin-only approval, append-only audit */
(function () {
  'use strict';
  var SCHEMA = 'commission-statement-approval-v1';
  var ACTION = 'commission_statement_approve';
  var CARD_ID = 'payrollStatementCard';
  var STATUS_ID = 'payrollStatementStatus';
  var NOTE_ID = 'payrollStatementNote';

  function n(value) {
    var x = Number(value);
    return isFinite(x) ? Math.round(x * 100) / 100 : 0;
  }
  function fmt(value) {
    return n(value).toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function escHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function hash(value) {
    var h = 0x811c9dc5, s = String(value);
    for (var i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function day(value) {
    if (!value) return '';
    var d = new Date(value);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  function dateLabel(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleString('ar-EG-u-nu-latn'); } catch (e) { return d.toISOString(); }
  }
  function auditList() {
    return (typeof auditLog !== 'undefined' && Array.isArray(auditLog)) ? auditLog : null;
  }
  function elementValue(id) {
    var el = document.getElementById(id);
    return el ? String(el.value || '') : '';
  }

  function rangeInfo() {
    var fromInput = document.getElementById('reportDateFrom');
    var toInput = document.getElementById('reportDateTo');
    var range = (typeof getDateRange === 'function') ? getDateRange() : { from: null, to: null };
    var from = (fromInput && fromInput.value) || day(range && range.from);
    var to = (toInput && toInput.value) || day(range && range.to);
    return {
      from: from || '', to: to || '', range: range,
      label: (from || 'البداية') + ' ← ' + (to || 'الآن')
    };
  }

  function statementData() {
    var info = rangeInfo();
    var rows = (typeof getCommissionRows === 'function') ? (getCommissionRows(info.range) || []) : [];
    rows = rows.filter(function (r) { return r && r.emp && r.emp.commissionType !== 'none'; })
      .map(function (r) {
        return {
          empId: String(r.emp.id), name: String(r.emp.name || ''),
          type: String(r.emp.commissionType || ''), value: n(r.emp.commissionValue),
          count: n(r.count), totalProfit: n(r.totalProfit),
          due: n(r.due), paid: n(r.paid), remaining: n(r.remaining)
        };
      })
      .sort(function (a, b) { return a.empId.localeCompare(b.empId); });
    var totals = { due: 0, paid: 0, remaining: 0 };
    rows.forEach(function (r) {
      totals.due = n(totals.due + r.due);
      totals.paid = n(totals.paid + r.paid);
      totals.remaining = n(totals.remaining + r.remaining);
    });
    var basis = info.from + '|' + info.to + '|' + rows.map(function (r) {
      return [r.empId, r.name, r.type, r.value, r.count, r.totalProfit, r.due, r.paid, r.remaining].join('~');
    }).join(';');
    return {
      from: info.from, to: info.to, label: info.label, rows: rows, totals: totals,
      periodKey: info.from + '..' + info.to,
      fingerprint: 'cs1-' + hash(basis)
    };
  }

  function parseApproval(detail) {
    try {
      var value = JSON.parse(String(detail || ''));
      return (value && value.schema === SCHEMA) ? value : null;
    } catch (e) { return null; }
  }
  function getApprovals() {
    var log = auditList() || [];
    var out = [];
    log.forEach(function (entry) {
      if (!entry || entry.action !== ACTION) return;
      var approval = parseApproval(entry.detail);
      if (!approval) return;
      out.push({
        id: entry.id, at: entry.ts, actor: entry.actor || approval.actor || '',
        approvalId: approval.approvalId || '', periodKey: approval.periodKey || '',
        from: approval.from || '', to: approval.to || '', label: approval.label || '',
        fingerprint: approval.fingerprint || '', totals: approval.totals || {},
        employeeCount: Number(approval.employeeCount) || 0,
        note: approval.note || ''
      });
    });
    return out;
  }
  function currentApproval() {
    var statement = statementData();
    var approved = null, stale = null;
    getApprovals().forEach(function (a) {
      if (a.periodKey !== statement.periodKey) return;
      if (a.fingerprint === statement.fingerprint) {
        if (!approved || String(a.at) > String(approved.at)) approved = a;
      } else if (!stale || String(a.at) > String(stale.at)) {
        stale = a;
      }
    });
    return {
      statement: statement, approval: approved, stale: stale,
      status: approved ? 'approved' : (stale ? 'stale' : 'draft')
    };
  }

  function statusHtml(state) {
    if (state.approval) {
      return '<span style="color:var(--success);font-weight:800;">✅ معتمد — ' + escHtml(state.approval.actor)
        + ' — ' + escHtml(dateLabel(state.approval.at)) + '</span>';
    }
    if (state.stale) {
      return '<span style="color:var(--danger);font-weight:800;">⚠️ تغيرت البيانات بعد الاعتماد — يلزم اعتماد جديد</span>';
    }
    return '<span style="color:var(--text-muted);">مسودة — غير معتمدة بعد</span>';
  }

  function renderCard() {
    var box = document.getElementById(CARD_ID);
    if (!box) return;
    var note = elementValue(NOTE_ID);
    var state = currentApproval();
    var s = state.statement;
    box.innerHTML =
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
        '<strong style="font-size:0.95rem;">🧾 اعتماد كشف العمولات</strong>' +
        '<span style="font-size:0.75rem;color:var(--text-muted);">الفترة: ' + escHtml(s.label) + '</span>' +
      '</div>' +
      '<div id="' + STATUS_ID + '" role="status" aria-live="polite" aria-relevant="additions text" style="font-size:0.85rem;margin-bottom:8px;">'
        + statusHtml(state) + '</div>' +
      '<div class="es-payroll-row" style="font-size:0.8rem;margin-bottom:10px;">' +
        '<span>المستحق: <strong style="color:var(--primary);">' + fmt(s.totals.due) + ' ج</strong></span>' +
        '<span>المصروف: <strong style="color:var(--danger);">' + fmt(s.totals.paid) + ' ج</strong></span>' +
        '<span>المتبقي: <strong>' + fmt(s.totals.remaining) + ' ج</strong></span>' +
        '<span>الموظفون: <strong>' + s.rows.length + '</strong></span>' +
      '</div>' +
      '<div class="es-payroll-row" style="margin-bottom:8px;">' +
        '<label for="' + NOTE_ID + '" style="font-size:0.75rem;margin:0;">ملاحظة الاعتماد (اختياري)</label>' +
        '<input id="' + NOTE_ID + '" type="text" maxlength="300" aria-label="ملاحظة اعتماد كشف العمولات" placeholder="مثال: راجعت الأرقام مع المحاسب" value="' + escHtml(note) + '" style="flex:1 1 220px;font-size:0.85rem;">' +
      '</div>' +
      '<div class="es-payroll-row">' +
        '<button type="button" class="btn-sm" onclick="esApprovePayrollStatement()">✅ اعتماد الكشف</button>' +
        '<button type="button" class="btn-sm btn-outline" onclick="esPrintApprovedPayrollStatement()">🖨️ طباعة الكشف المعتمد</button>' +
      '</div>' +
      (state.stale ? '<div style="font-size:0.75rem;color:var(--text-muted);margin-top:8px;">الاعتماد السابق محفوظ في سجل التدقيق ولم يُعدَّل.</div>' : '');
  }

  function removeApproval(detail) {
    var log = auditList();
    if (!log) return;
    for (var i = log.length - 1; i >= 0; i -= 1) {
      if (log[i] && log[i].detail === detail) log.splice(i, 1);
    }
  }

  window.esApprovePayrollStatement = async function () {
    if (typeof requireAdmin === 'function' && !requireAdmin()) return false;
    var state = currentApproval();
    var s = state.statement;
    if (!s.rows.length) {
      if (typeof showToast === 'function') showToast('لا توجد عمولات في الفترة المختارة', 'error');
      return false;
    }
    if (state.approval) {
      if (typeof showToast === 'function') showToast('الكشف معتمد بالفعل لهذه الفترة', 'warning');
      return false;
    }
    if (typeof logAudit !== 'function' || typeof saveData !== 'function') {
      if (typeof showToast === 'function') showToast('❌ تعذّر حفظ الاعتماد — وظيفة الحفظ غير متاحة', 'error');
      return false;
    }
    var note = elementValue(NOTE_ID).trim().slice(0, 300);
    var actor = ((typeof currentSession !== 'undefined' && currentSession && (currentSession.name || currentSession.employeeName))
      || (typeof esRole === 'function' ? esRole() : '') || 'مدير');
    var id = 'PA-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    var payload = {
      schema: SCHEMA, approvalId: id, periodKey: s.periodKey,
      from: s.from, to: s.to, label: s.label, fingerprint: s.fingerprint,
      totals: s.totals, employeeCount: s.rows.length, note: note,
      actor: String(actor), approvedAt: new Date().toISOString()
    };
    var detail = JSON.stringify(payload);
    var beforeCount = getApprovals().length;
    var dbBefore = (typeof window.__phase2DbFailMark === 'function') ? window.__phase2DbFailMark() : 0;

    logAudit(ACTION, 'كشف العمولات', s.periodKey, detail);
    try {
      await saveData();
    } catch (e) {
      removeApproval(detail);
      renderCard();
      if (typeof showToast === 'function') showToast('❌ فشل حفظ قاعدة البيانات — لم يُعتمد الكشف', 'error');
      return false;
    }
    var after = getApprovals();
    var dbAfter = (typeof window.__phase2DbFailMark === 'function') ? window.__phase2DbFailMark() : 0;
    var saved = after.length > beforeCount && after.some(function (a) { return a.approvalId === id; });
    if (!saved || dbAfter > dbBefore) {
      removeApproval(detail);
      try { await saveData(); } catch (e2) { }
      renderCard();
      if (typeof showToast === 'function') showToast('❌ فشل تأكيد حفظ الاعتماد — لم يُعتمد الكشف', 'error');
      return false;
    }
    renderCard();
    if (typeof showToast === 'function') showToast('✅ تم اعتماد كشف العمولات وحفظه في سجل التدقيق', 'success');
    return true;
  };

  window.esPrintApprovedPayrollStatement = function () {
    if (typeof requireAdmin === 'function' && !requireAdmin()) return false;
    var state = currentApproval();
    if (!state.approval) {
      if (typeof showToast === 'function') showToast('اعتمد الكشف أولاً قبل طباعته', 'error');
      return false;
    }
    var s = state.statement, approval = state.approval;
    var rowsHtml = s.rows.map(function (r) {
      return '<tr style="border-bottom:1px solid #e2e8f0;">' +
        '<td style="padding:9px;text-align:right;">' + escHtml(r.name) + '</td>' +
        '<td style="padding:9px;text-align:center;">' + escHtml(r.count) + '</td>' +
        '<td style="padding:9px;text-align:center;">' + fmt(r.due) + ' ج</td>' +
        '<td style="padding:9px;text-align:center;">' + fmt(r.paid) + ' ج</td>' +
        '<td style="padding:9px;text-align:center;">' + fmt(r.remaining) + ' ج</td>' +
        '</tr>';
    }).join('');
    var html = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>كشف عمولات معتمد '
      + escHtml(s.periodKey) + '</title><style>'
      + '*{box-sizing:border-box}body{background:#f8fafc;font-family:Cairo,Tahoma,Arial,sans-serif;padding:26px;color:#0f172a;}'
      + '@media print{body{background:#fff}@page{margin:1cm;size:A4}}'
      + 'table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #cbd5e1;}'
      + 'th{background:#0f766e;color:#fff;padding:10px 8px;text-align:right;}'
      + '.stamp{border:2px solid #047857;color:#047857;padding:6px 12px;border-radius:10px;font-weight:800;display:inline-block;}'
      + '</style></head><body>'
      + '<div style="text-align:center;border-bottom:3px solid #0f766e;padding-bottom:12px;margin-bottom:16px;">'
        + '<div style="font-size:1.35rem;font-weight:800;">🧾 كشف العمولات المعتمد</div>'
        + '<div style="color:#64748b;font-size:0.85rem;">نظام إدارة المشروع</div>'
      + '</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;font-size:0.9rem;">'
        + '<div>الفترة: <strong>' + escHtml(s.label) + '</strong></div>'
        + '<div class="stamp">✅ معتمد</div>'
        + '<div>المعتمد: <strong>' + escHtml(approval.actor) + '</strong></div>'
        + '<div>رقم الاعتماد: <strong>' + escHtml(approval.approvalId || approval.id) + '</strong></div>'
        + '<div>التاريخ: <strong>' + escHtml(dateLabel(approval.at)) + '</strong></div>'
      + '</div>'
      + (approval.note ? '<div style="margin-bottom:14px;font-size:0.85rem;">ملاحظة الاعتماد: ' + escHtml(approval.note) + '</div>' : '')
      + '<table><thead><tr><th>الموظف</th><th>العمليات</th><th>المستحق</th><th>المصروف</th><th>المتبقي</th></tr></thead><tbody>'
      + rowsHtml
      + '</tbody><tfoot><tr style="background:#ecfdf5;font-weight:800;">'
        + '<td colspan="2" style="padding:10px;text-align:left;">الإجمالي</td>'
        + '<td style="padding:10px;text-align:center;">' + fmt(s.totals.due) + ' ج</td>'
        + '<td style="padding:10px;text-align:center;">' + fmt(s.totals.paid) + ' ج</td>'
        + '<td style="padding:10px;text-align:center;">' + fmt(s.totals.remaining) + ' ج</td>'
      + '</tr></tfoot></table>'
      + '<div style="display:flex;justify-content:space-between;margin-top:50px;gap:20px;">'
        + '<div style="flex:1;border-top:1px solid #94a3b8;padding-top:6px;text-align:center;color:#64748b;">توقيع المحاسب</div>'
        + '<div style="flex:1;border-top:1px solid #94a3b8;padding-top:6px;text-align:center;color:#64748b;">توقيع المدير</div>'
      + '</div>'
      + '<div style="text-align:center;margin-top:32px;color:#94a3b8;font-size:0.75rem;">اعتماد إضافي فقط — لا يُغيّر أي حركة مالية أو مخزونية</div>'
      + '<div style="position:fixed;top:12px;left:12px;"><button onclick="window.print()" style="padding:9px 16px;background:#0f766e;color:#fff;border:0;border-radius:8px;font-weight:700;">🖨️ طباعة / حفظ PDF</button></div>'
      + '</body></html>';
    var win = window.open('', '_blank', 'width=900,height=650');
    if (!win || !win.document) {
      if (typeof showToast === 'function') showToast('يرجى السماح بفتح النوافذ المنبثقة لطباعة الكشف', 'error');
      return false;
    }
    win.document.write(html);
    win.document.close();
    if (typeof showToast === 'function') showToast('تم فتح كشف العمولات المعتمد');
    return true;
  };

  function injectCard() {
    var tab = document.getElementById('tabCommissions');
    if (!tab) return;
    if (!document.getElementById(CARD_ID)) {
      var box = document.createElement('div');
      box.className = 'card';
      box.id = CARD_ID;
      var anchor = document.getElementById('commissionsContent');
      if (anchor && anchor.parentNode === tab) tab.insertBefore(box, anchor);
      else tab.insertBefore(box, tab.firstChild);
    }
    renderCard();
  }
  function refresh() { setTimeout(function () { renderCard(); }, 60); }
  function boot(attempt) {
    injectCard();
    if ((attempt || 0) < 20 && !document.getElementById(CARD_ID)) {
      setTimeout(function () { boot((attempt || 0) + 1); }, 300);
    }
  }

  var tabButton = document.querySelector ? document.querySelector('.rs-item[data-tab="tabCommissions"]') : null;
  if (tabButton && tabButton.addEventListener) tabButton.addEventListener('click', refresh);
  ['reportDateFrom', 'reportDateTo'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el && el.addEventListener) el.addEventListener('change', refresh);
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(0); });
  else boot(0);

  window.__payrollStatement = {
    data: statementData, approvals: getApprovals, state: currentApproval,
    approve: window.esApprovePayrollStatement, print: window.esPrintApprovedPayrollStatement,
    render: renderCard
  };
  window.__payrollStatementReady = true;
})();
</script>`;

  const headIdx = input.indexOf('</head>');
  if (headIdx < 0) throw new Error('payroll style head anchor missing');
  let out = input.slice(0, headIdx) + style + '\n' + input.slice(headIdx);
  const bodyIdx = out.lastIndexOf('</body>');
  if (bodyIdx < 0) throw new Error('payroll runtime body anchor missing');
  return out.slice(0, bodyIdx) + script + '\n' + out.slice(bodyIdx);
}

/* ------------------------------------------------------------------ */
/* Smart dashboard layout: keep the document RTL, put the Arabic label  */
/* on the right and isolate each numeric value on the left. Inline      */
/* styles in the source use row-reverse, so the card override is        */
/* intentionally !important. No source file is edited.                  */
/* ------------------------------------------------------------------ */
function injectDashboardDirection(input) {
  if (input.indexOf('dashboardDirectionCss') !== -1) return input;
  const style = String.raw`<style id="dashboardDirectionCss">
/* dashboard-direction-v1: RTL text on the right, numeric values isolated on the left */
#dashboard .cc-kpi-row { direction: rtl !important; }
#dashboard .cc-kpi-row .stat-card {
    flex-direction: row !important;
    justify-content: space-between !important;
    text-align: right !important;
}
#dashboard .cc-kpi-row .stat-card > div:first-child {
    flex: 1 1 auto;
    min-width: 0;
    flex-direction: row-reverse !important;
    justify-content: flex-end !important;
    text-align: right !important;
}
#dashboard .cc-kpi-row .stat-card > .value {
    flex: 0 0 auto;
    text-align: left !important;
    direction: ltr !important;
    unicode-bidi: isolate !important;
    font-variant-numeric: tabular-nums;
}
#dashboard #ccDataSummary > div { text-align: right !important; }
#dashboard #ccDataSummary > div > div:last-child {
    display: grid !important;
    grid-template-columns: minmax(0, 1fr) auto !important;
    align-items: center;
    column-gap: 8px;
    direction: rtl !important;
}
#dashboard #ccDataSummary > div > div:last-child > div:first-child {
    text-align: right !important;
}
#dashboard #ccDataSummary > div > div:last-child > div:last-child {
    text-align: left !important;
    direction: ltr !important;
    unicode-bidi: isolate !important;
    font-variant-numeric: tabular-nums;
}
#dashboard #ccRecentActivity strong {
    text-align: left !important;
    direction: ltr !important;
    unicode-bidi: isolate !important;
    font-variant-numeric: tabular-nums;
}
@media (max-width: 380px) {
    #dashboard .cc-kpi-row .stat-card > .value { font-size: 0.92rem !important; }
    #dashboard #ccDataSummary > div > div:last-child > div:last-child { font-size: 0.78rem !important; }
}
</style>`;
  const headIdx = input.indexOf('</head>');
  if (headIdx < 0) throw new Error('dashboard direction head anchor missing');
  return input.slice(0, headIdx) + style + '\n' + input.slice(headIdx);
}

/* ------------------------------------------------------------------ */
/* Whole-number display: money is shown rounded with thousands          */
/* separators (490400.93 -> 490,401). Only presentation changes:        */
/* stored values, calculations, journal entries and audit records stay  */
/* exactly as they are. Percentages and input values keep their         */
/* decimal precision.                                                   */
/* ------------------------------------------------------------------ */
function injectWholeNumberDisplay(input) {
  if (input.indexOf('wholeNumberDisplayRuntime') !== -1) return input;
  const runtime = String.raw`<script id="wholeNumberDisplayRuntime">
/* whole-number-display-v2: grouped display for toFixed(0) labels */
(function () {
  if (window.__wholeNumberDisplayReady === true) return;
  var nativeToLocale = Number.prototype.toLocaleString;
  var nf = new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 });
  function whole(v) {
    var n = Number(v);
    if (!isFinite(n)) n = 0;
    return nf.format(n);
  }
  Number.prototype.toLocaleString = function (locale) {
    var numericCall = locale == null || typeof locale === 'object'
      || locale === 'en-US' || locale === 'ar-EG' || locale === 'ar-EG-u-nu-latn';
    if (!numericCall) return nativeToLocale.apply(this, arguments);
    return whole(this.valueOf());
  };
  window.__esWholeNumber = whole;
  window.__wholeNumberDisplayReady = true;
})();
</script>`;

  // Every .toFixed(2) that feeds UI text, a report cell or a printed message
  // becomes whole-number display formatting. Only genuine numeric contexts
  // stay at two decimals: parseFloat/Number/Math wrappers, unary plus,
  // input .value assignments and arithmetic/comparison operands.
  function operandStart(str, idx) {
    let i = idx - 1;
    while (i >= 0 && /\s/.test(str[i])) i--;
    if (str[i] === ')') {
      let depth = 0;
      for (; i >= 0; i--) {
        if (str[i] === ')') depth++;
        else if (str[i] === '(') { depth--; if (depth === 0) break; }
      }
      i--;
      while (i >= 0 && /\s/.test(str[i])) i--;
      while (i >= 0 && /[A-Za-z_$]/.test(str[i])) i--;
    }
    while (i >= 0 && /[\w$.]/.test(str[i])) i--;
    return i + 1;
  }
  function isNumericContext(str, idx, after) {
    // Values written into a numeric HTML input attribute must stay at two
    // decimals. A grouped string such as "9,404" is rejected by
    // <input type="number">, leaving .value empty — the settle/confirm and
    // payment buttons then read a zero amount and appear not to work.
    const near = str.slice(Math.max(0, idx - 360), idx);
    if (/<input\b[^;\n]{0,320}$/.test(near)) return true;

    const start = operandStart(str, idx);
    let j = start - 1;
    while (j >= 0 && /\s/.test(str[j])) j--;
    const wrapper = str.slice(Math.max(0, j - 34), j + 1);
    if (/(?:parseFloat|parseInt|Number|Math\.(?:abs|round|floor|ceil|max|min))\($/.test(wrapper)) return true;
    if (str[j] === '+') {
      let k = j - 1;
      while (k >= 0 && /\s/.test(str[k])) k--;
      const prev = str[k];
      if (prev === undefined || /[(,:=[\?!]/.test(prev)
        || /return\s*$/.test(str.slice(Math.max(0, k - 8), k + 1))) return true;
    }
    if (/\.value\s*=\s*[^;]*$/.test(str.slice(Math.max(0, idx - 180), idx))) return true;
    if (/^\s*[*/]/.test(after) || /^\s*[-+]\s*[^\s'"`]/.test(after)
      || /^\s*[<>]=?/.test(after) || /^\s*[=!]==?/.test(after)) return true;
    return false;
  }
  const wholeCall = ".toLocaleString('en-US', { maximumFractionDigits: 0 })";
  let out = input.replace(/\.toFixed\(2\)/g, function (match, offset, str) {
    const after = str.slice(offset + match.length);
    return isNumericContext(str, offset, after) ? match : wholeCall;
  });

  // The treasury/transaction screens (and other display labels) already used
  // toFixed(0), which rounds but does not group. Rewrite only text labels —
  // string concatenations and canvas labels — and leave numeric/audit values
  // (for example the stored stock mismatch value) exactly as they were.
  function isDisplayText(str, idx, after) {
    if (/^\s*\+\s*['"`]/.test(after)) return true;
    const before = str.slice(Math.max(0, idx - 160), idx);
    return /(?:ctx\.)?fillText\(\s*[^()]*$/.test(before);
  }
  out = out.replace(/\.toFixed\(0\)/g, function (match, offset, str) {
    const after = str.slice(offset + match.length);
    if (isNumericContext(str, offset, after) || !isDisplayText(str, offset, after)) return match;
    return wholeCall;
  });

  const headIdx = out.indexOf('</head>');
  if (headIdx < 0) throw new Error('whole number display head anchor missing');
  out = out.slice(0, headIdx) + runtime + '\n' + out.slice(headIdx);
  return out;
}

try { html = injectThemeModeSupport(html); } catch (e) { console.log('injectThemeModeSupport skipped: ' + e.message); }
try { html = injectNeonTheme(html); } catch (e) { console.log('injectNeonTheme skipped: ' + e.message); }
try { html = injectPayrollStatement(html); } catch (e) { console.log('injectPayrollStatement skipped: ' + e.message); }
try { html = injectDashboardDirection(html); } catch (e) { console.log('injectDashboardDirection skipped: ' + e.message); }
try { html = injectWholeNumberDisplay(html); } catch (e) { console.log('injectWholeNumberDisplay skipped: ' + e.message); }
try { html = injectAccessibility(html); } catch (e) { console.log('injectAccessibility skipped: ' + e.message); }

// Run the permission gate last so it can wrap functions added by every other
// injected module (theme, payroll approval, sync, bank reconciliation, a11y).
try { html = injectModulePermissions(html); } catch (e) { console.log('injectModulePermissions skipped: ' + e.message); }

// Keep the generated bundle in LF, matching the Git blobs, even when the
// source checkout is CRLF or an injected block used CRLF literals.
html = html.replace(/\r\n/g, '\n');

/* تقرير توقّع التدفق النقدي — حقنة واحدة تعمل على LF وتتخطى نفسها إن طُبقت. */
try { html = require('./patch-cash-forecast')(html); } catch (e) { throw new Error('critical patch failed: patchCashForecast — ' + e.message); }

html = html.replace("products.push({ id: Date.now() + li, name: name, costPrice: cost, expenses: exp, sellPrice: sell, stock: stock, archived: false });", "products.push({ id: Date.now() + li, name: name, costPrice: cost, expenses: exp, sellPrice: sell, stock: stock, archived: false, category: 'عام' });");
html = html.replace("{ key: 'merchant_create', label: '🏪 مبيعات ومشتريات التجار' }", "{ key: 'merchant_create', label: '🏪 مبيعات ومشتريات التجار' }, { key: 'view_dashboard', label: '📊 عرض لوحة التحكم (الأرقام)' }, { key: 'view_profits', label: '📈 عرض الأرباح والهوامش' }, { key: 'view_bank', label: '🏦 عرض الحسابات البنكية' }, { key: 'view_reports', label: '📑 عرض التقارير' }, { key: 'view_transactions', label: '🧾 عرض قائمة المعاملات' }, { key: 'view_employees', label: '🧑‍💼 عرض الموظفين والصلاحيات' }, { key: 'manage_payroll', label: '💼 إدارة المرتبات والعمولات' }");
html = html.replace('<input type="text" id="prodName" required placeholder="مثال: iPhone 13 Pro">', '<input type="text" id="prodName" required placeholder="مثال: iPhone 13 Pro">' + String.fromCharCode(10) + '                    <div class="form-group" style="margin-top:8px;"><label>الصنف / الفئة (لعمولة الموظف)</label><select id="prodCategory" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);font-size:0.9rem;box-sizing:border-box;background:var(--card-bg);color:var(--text-main);"><option value="عام">عام</option><option value="إكسسوارات">إكسسوارات</option></select></div>');
html = html.replace("accountId: document.getElementById('prodAccountId').value ? parseInt(document.getElementById('prodAccountId').value) : undefined,", "accountId: document.getElementById('prodAccountId').value ? parseInt(document.getElementById('prodAccountId').value) : undefined, category: (document.getElementById('prodCategory') ? document.getElementById('prodCategory').value : 'عام') || 'عام',");
html = html.replace("document.getElementById('prodName').value = p.name;", "document.getElementById('prodName').value = p.name; try { var _pc = document.getElementById('prodCategory'); if (_pc) _pc.value = p.category || 'عام'; } catch (e) { }");
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, html, 'utf8');

// حارس: لا نُخرج حزمة فيها سكربت محقون بخطأ صياغة (كان بيوقف قسم التسوية بصمت)
(function validateInjectedModules() {
  const startMarker = "<script>\n(function () {\n  'use strict';";
  const ready = html.lastIndexOf('window.__esReady = true;');
  const marks = [];
  let idx = html.indexOf(startMarker);
  while (idx >= 0) { marks.push(idx); idx = html.indexOf(startMarker, idx + 1); }
  const start = marks.filter(m => m < ready).pop();
  if (start == null || ready < 0) throw new Error('injected module: start/end marker not found');
  const bodyStart = html.indexOf('>', start) + 1;
  const end = html.indexOf('</script>', ready);
  const code = html.slice(bodyStart, end);
  try { new Function(code); }
  catch (e) { throw new Error('injected module syntax error: ' + e.message); }
})();

const bridgeSrc = fs.readFileSync(path.join(apkDir, 'www', 'bridge.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(apkDir, 'src', 'com', 'salesapp', 'manager', 'MainActivity.java'), 'utf8');
const syncSrc = fs.readFileSync(path.join(apkDir, 'src', 'com', 'salesapp', 'manager', 'SyncManager.java'), 'utf8');
const storeDbSrc = fs.readFileSync(path.join(apkDir, 'src', 'com', 'salesapp', 'manager', 'StoreDb.java'), 'utf8');
const shimCall = bridgeSrc.indexOf('installDbStorageShim();');
const patchStorageFn = bridgeSrc.indexOf('function patchStorage');

const checks = [
  ['Cairo local', html.includes('fonts/cairo.css')],
  ['QR local', html.includes('vendor/html5-qrcode.min.js')],
  ['bridge', html.includes('src="bridge.js"')],
  ['sqlite shim markers', bridgeSrc.includes('__sqlite_migrated_v1__')
    && bridgeSrc.includes('dbSetBatch') && bridgeSrc.includes('__dbStorageStats')
    && bridgeSrc.includes('dbUseEnabled')],
  ['sqlite shim before employee storage patch', shimCall !== -1 && patchStorageFn !== -1 && shimCall < patchStorageFn],
  ['sqlite native bridge methods', ['dbReady', 'dbUseEnabled', 'setDbUseEnabled',
    'dbGet', 'dbSet', 'dbRemove', 'dbClear', 'dbKeys', 'dbGetAll', 'dbSetBatch', 'dbStats']
    .every(n => new RegExp('public\\s+(boolean|String)\\s+' + n + '\\s*\\(').test(mainSrc))],
  ['sqlite kv store', storeDbSrc.includes('CREATE TABLE IF NOT EXISTS')
    && storeDbSrc.includes('key TEXT PRIMARY KEY')
    && storeDbSrc.includes('value TEXT NOT NULL')
    && storeDbSrc.includes('updated_at INTEGER NOT NULL')
    && storeDbSrc.includes('setBatch')],
  ['sqlite kill switch', mainSrc.includes('setDbUseEnabled') && storeDbSrc.includes('PREF_ENABLED')],
  ['no googleapis css', !/fonts\.googleapis\.com\/css2/.test(html)],
  ['no remote QR script', !/script src="https:\/\/unpkg\.com/.test(html)],
  ['commission rate history', html.includes('commissionRateAt') && html.includes('commissionRateHistoryV1')],
  ['undo button removed', !html.includes('id="undoBtn"')],
  ['undo engine removed', !/setUndoLabel|undoLastAction|__undoStack|__undoSuppress|__undoLastSnap|__undoPendingLabel|__undoReady|UNDO_MAX|recordUndoPoint|refreshUndoButton/.test(html)],
  ['undo toast links removed', !html.includes("actionLabel: '↩️ تراجع'") && !html.includes("undo: '↩️ تراجع'")],
  ['backup helpers kept', html.includes('function snapshotAll') && html.includes('function restoreAllSnap') && html.includes('function refreshAllViews')],
  ['global search removed', !html.includes('globalSearchBtn') && !/openGlobalSearch|runGlobalSearch|gsResults/.test(html)],
  ['app renamed', html.includes('<title>إدارة المشروع</title>') && html.includes('<div class="app-title">إدارة المشروع</div>') && !html.includes('إدارة المبيعات') && !html.includes('الإدارة المحاسبية للموبايلات')],
  ['settings collapse button', html.includes("btn.id = 'settingsCollapseBtn'") && html.includes('settings-section-arrow')],
  ['voice assistant removed', !/voiceFab|voicePanel|VoiceAssistant|__voiceResult|__voiceError|__voiceListening|__voicePartial|voiceAssistantMuted|SpeechRecognition|speechSynthesis|SpeechSynthesisUtterance/.test(html)],
  ['daily summary patch', html.indexOf("box.id = 'dailySummaryCard'") !== -1
    && /setDailySummary/.test(html) && /sendDailySummaryNow/.test(html)
    && /function getDailySummaryData/.test(html)],
  ['manual button opens whatsapp directly', html.indexOf('window.__openWhatsAppNow') !== -1
    && html.indexOf('A.openWhatsAppNow') !== -1
    && html.indexOf('window.__openWhatsAppNow();') !== -1
    && html.indexOf('📲 فتح واتساب') !== -1],
  ['compact summary sections', html.indexOf('📈 الحركة اليومية') !== -1
    && html.indexOf('💸 المصروفات') !== -1
    && html.indexOf('🏦 الوضع المالي') !== -1
    && html.indexOf('📋 المديونيات') !== -1
    && html.indexOf('🕒 آخر تحديث:') !== -1
    && html.indexOf('window.__dailySummaryStats') !== -1
    && html.indexOf('ℹ️ حركات اليوم أعلاه') === -1
    && html.indexOf("out.push('📈 صافي التدفق النقدي") === -1],
  ['aging buckets removed', html.indexOf('📊 أعمار المديونية:') === -1
    && html.indexOf('var ag = fin && fin.aging') === -1],
  ['security controls', html.indexOf('hideAmountsInNotification') !== -1
    && html.indexOf('autoLockMinutes') !== -1
    && html.indexOf('BusinessLogic.reconcile()') !== -1],
  ['daily summary uses app data', html.indexOf('getDailySummaryData({ from: null, to: null })') !== -1],
  ['daily summary includes installment alerts', html.indexOf('🚨 العملاء المتأخرون') !== -1
    && html.indexOf('⏰ عملاء مستحقون قريباً') !== -1
    && html.indexOf('installmentAlerts()') !== -1
    && html.indexOf('getInstSchedule(inst)') !== -1],
  ['exact installment wording kept', html.indexOf("'يستحق غداً'") !== -1
    && html.indexOf("'يستحق بعد ' + x.days + ' ' + dayWord(x.days)") !== -1],
  ['daily summary requested layout', html.indexOf('getArabonTotals(a)') !== -1
    && html.indexOf('merchantBalanceParts(m.id).balance') !== -1
    && html.indexOf('installmentRemaining(i)') !== -1
    && html.indexOf('var paidSlot = Number(slot.paidAmount)') !== -1
    && html.indexOf("' إلى ' + arabicDate(c.to)") !== -1
    && html.indexOf("row('الإجمالي'") !== -1
    && html.indexOf("row('عربون العملاء'") !== -1
    && html.indexOf('اجمالي العربون') === -1
    && html.indexOf("out.push('🏪 مديونية التجار:") === -1
    && html.indexOf('🧾 بقية مصروفات الفترة:') === -1
    && html.indexOf('اجمالي مصروفات :') === -1
    && html.indexOf('خطوة الإرسال الأخيرة') === -1
    && html.indexOf('dailySummaryFrom') !== -1
    && html.indexOf('dailySummaryTo') !== -1],
  ['no duplicated liquidity line', (html.match(/row\('إجمالي السيولة', num0\(d\.cash\)/g) || []).length === 1],
  ['split account selects filtered', html.includes("activeAccs.filter(a => a.type === 'cash')")
    && html.includes("activeAccs.filter(a => (a.type === 'bank' || a.type === 'vodafone'))")
    && html.includes('bankAccOpts')],
  ['split leg account validation', html.includes('splitLegAccountsValid')
    && (html.match(/splitLegAccountsValid\(cashAccountId, bankAccountId, cash, bank\)/g) || []).length >= 7],
  ['opening stock split validation', html.indexOf('حساب الكاش المختار غير صحيح') !== -1
    && html.indexOf('اختر حساب بنك/فودافون صحيحاً للمبلغ البنكي') !== -1],
  ['split leg repair', html.indexOf('__split_leg_account_fix_v1__') !== -1],
  ['monthly obligations settings', html.indexOf("var KEY_OBLIGATIONS = 'dailySummaryObligations'") !== -1
    && html.indexOf('💳 الالتزامات والجمعيات الشهرية') !== -1
    && html.indexOf('id="obligationAddBtn"') !== -1
    && html.indexOf('✅ سدّدت الشهر') !== -1
    && html.indexOf('function renderObligations') !== -1],
  ['monthly obligations alert', html.indexOf('💳 التزامات وجمعيات مستحقة') !== -1
    && html.indexOf('function obligationAlerts') !== -1
    && html.indexOf('function obligationPhrase') !== -1
    && html.indexOf('paidMonth === mk') !== -1
    && html.indexOf('diff <= 3') !== -1
    && html.indexOf('Math.min(o.day, maxDay)') !== -1
    && html.indexOf("'متأخرة يومين'") !== -1],
  ['notification headline fields', html.indexOf('netFlow: p.netFlow') !== -1
    && html.indexOf('lateCount: p.lateCount') !== -1],
  ['daily summary contact picker', html.indexOf('dailySummaryPickBtn') !== -1
    && html.indexOf('dailySummaryClearBtn') !== -1
    && html.indexOf('__pickContactNative(\'none\')') !== -1
    && html.indexOf('__fillContactPhone(\'dailySummaryRecipient\'') !== -1],
  ['daily summary card pinned to top', html.indexOf('anchor.nextSibling') !== -1],
  ['all collapse buttons unified', html.indexOf('cat.open = true') !== -1
    && html.indexOf("cat.addEventListener('toggle'") !== -1
    && html.indexOf('__settingsCategoriesAlways') === -1],
  ['daily summary section is foldable', html.indexOf('dailySummaryHeader') !== -1
    && html.indexOf('dailySummaryBody') !== -1
    && html.indexOf('setCardCollapsed') !== -1],
  ['daily summary header stays tappable on master collapse', html.indexOf("c.id === 'dailySummaryCard'") !== -1
    && html.indexOf("window.__refreshSettingsMaster = refreshMaster") !== -1
    && html.indexOf("window.__refreshSettingsMaster === 'function'") !== -1],
  ['categories button stays visible by name on master collapse', html.indexOf("c.tagName === 'DETAILS' && c.querySelector('summary')") !== -1
    && html.indexOf('c.open = !v;') !== -1],
  ['startup renders active page after data load', html.indexOf("var __ap = document.querySelector('.page.active-page'); if (__ap && typeof renderPageById === 'function') renderPageById(__ap.id);") !== -1],
  ['renderProducts hardened against missing numeric fields', html.indexOf("(Number(p.costPrice)||0).toLocaleString('ar-EG-u-nu-latn')") !== -1
    && html.indexOf("(Number(p.sellPrice)||0).toLocaleString('ar-EG-u-nu-latn')") !== -1],
  ['split toggle single-fire patch', html.indexOf('id="prodSplitToggle" onchange="toggleProdSplit()"') !== -1
    && html.indexOf('onclick="event.preventDefault(); event.stopPropagation(); var cb=') !== -1
    && html.indexOf('id="prodSplitToggle" style=') === -1],
  ['opening stock split auto-detect patch', html.indexOf('if (!openingSplitOn && (openingCash > 0 || openingBank > 0)) openingSplitOn = true;') !== -1],
  ['bundle version 1.12.1 patch', html.indexOf('v1.12.1') !== -1
    && html.indexOf("let version = '1.12.1';") !== -1],
  ['dated account opening balance', html.indexOf("type: 'opening_balance', amount: balance, accountId: newAccountId") !== -1
    && html.indexOf("sourceType: 'account_opening'") !== -1
    && html.indexOf('createdAt: createdAt') !== -1],
  ['opening balance keeps balances single-counted', html.indexOf("if (t.type === 'opening_balance' && t.sourceType !== 'account_opening')") !== -1
    && (html.match(/let isIn = INCOME_TRANS_TYPES\.includes\(t\.type\) \|\| isOpening;/g) || []).length >= 3],
  ['opening balance backfill', html.indexOf('function repairAccountOpeningBalances()') !== -1
    && html.indexOf('__account_opening_balance_v1__') !== -1],
  ['arabon paid contracts archived', html.indexOf('function syncArabonArchive(a)') !== -1
    && html.indexOf('__arabon_archive_v1__') !== -1
    && html.indexOf('syncArabonArchive(linkedArabon);') !== -1
    && html.indexOf('syncArabonArchive(newArabon);') !== -1
    && html.indexOf('<option value="archived">📦 الأرشيف</option>') !== -1
    && html.indexOf('window.unarchiveArabonSale') !== -1],
  ['phase1 explicit admin session', html.indexOf("localStorage.getItem('esOwnerUnlocked') === '1'") !== -1
    && html.indexOf("return !!(currentSession && currentSession.role === 'admin');") !== -1
    && html.indexOf('أنت الآن في وضع المشاهد (قراءة فقط)') !== -1
    && html.indexOf('window.esUnlockOwner') !== -1],
  ['phase1 unified login screen', html.indexOf('function esUnifyLogin()') !== -1
    && html.indexOf("document.getElementById('empStartupAdmin')") !== -1
    && html.indexOf("lockScreen.style.display = 'none'") !== -1
    && html.indexOf('window.__lockNow()') !== -1
    && html.indexOf('esUnifiedLoginCss') !== -1
    && html.indexOf('__esLoggingOut') !== -1],
  ['phase1 idb-first save', html.indexOf('await saveAllToIDB();') !== -1
    && html.indexOf("console.warn('saveAllToIDB فشل'") === -1
    && html.indexOf('لم تُحفظ العملية') !== -1],
  ['phase1 locked sync queue', html.indexOf('esQueueLockedOps(pendingOps)') !== -1
    && html.indexOf('MASTER_PROTECTED') !== -1
    && html.indexOf('esSyncLockedOps') !== -1],
  ['phase1 imei unique and arabon audit', html.indexOf('IMEI مكرر للصنف') !== -1
    && html.indexOf("logAudit('arabon_to_installment'") !== -1
    && html.indexOf("logAudit('post_failed'") !== -1],
  ['accounting 1a idb stores', html.indexOf('const DB_VERSION = 8;') !== -1
    && ['chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta']
      .every(name => html.indexOf("'" + name + "'") !== -1 && html.indexOf(name + ': function () { return ' + name + '; }') !== -1)],
  ['accounting 1a mirrors after idb save', (function () {
    const saveAt = html.indexOf('async function saveData()');
    const idbAt = html.indexOf('await saveAllToIDB();', saveAt);
    const mirrorAt = html.indexOf("lsSet('glMeta', JSON.stringify(glMeta));", saveAt);
    return saveAt >= 0 && idbAt > saveAt && mirrorAt > idbAt;
  })()],
  ['accounting 1a engine exports', html.indexOf('window.Accounting = {') !== -1
    && html.indexOf('decimalToMinor') !== -1 && html.indexOf('duplicate_posting') !== -1
    && html.indexOf('unbalanced_journal') !== -1 && html.indexOf('window.__runAccountingMigration') !== -1],
  ['accounting 1a backup lifecycle', html.indexOf('chartOfAccounts, journalEntries, journalLines, generalLedger, glMeta') !== -1
    && html.indexOf("'chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta', 'stocktakeSessions', 'voidLog'") !== -1
    && html.indexOf('__gl1aAutoWrapped') !== -1],
  ['accounting 1a append-only sync', html.indexOf('journalEntries: 1, journalLines: 1, generalLedger: 1, glMeta: 1') !== -1
    && html.indexOf('chartOfAccounts: 1, glMeta: 1') !== -1],
  ['accounting 1b postTransaction bridge', html.indexOf('window.BusinessLogic.__gl1aPostWrapped') !== -1
    && html.indexOf('function journalPlansFor') !== -1
    && /qty: q,\r?\n\s*date: txnDate/.test(html)
    && html.indexOf('wrapped.__gl1aSyncWrapped = true;') !== -1],
  ['accounting 1c direct mutation hooks', html.indexOf('function wrapDirectMutationPaths') !== -1
    && html.indexOf("wrapMethod('sellToMerchant'") !== -1
    && html.indexOf("wrapMethod('voidOperation'") !== -1
    && html.indexOf('function reverseBySource') !== -1
    && html.indexOf("'__gl1c_' + name") !== -1],
  ['accounting 1d legacy reconciliation', html.indexOf('function buildReconciliationReport') !== -1
    && html.indexOf('reconcileLegacy: buildReconciliationReport') !== -1
    && html.indexOf('window.__runAccountingReconciliation') !== -1
    && html.indexOf('migrationAllowed: !stop') !== -1],
  ['accounting 1d protected backfill', html.indexOf('function backfillLegacyGL') !== -1
    && html.indexOf('window.__backfillAccountingGL') !== -1
    && html.indexOf('backfill_blocked:') !== -1
    && html.indexOf('postingPlans: postingPlans') !== -1],
  ['accounting 1e GL trial balance UI', html.indexOf('/* accounting-ui-1e:') !== -1
    && html.indexOf('window.__legacyBuildTrialBalance') !== -1
    && html.indexOf('window.__glUiAdapter') !== -1
    && html.indexOf("BL.buildTrialBalance = function ()") !== -1
    && html.indexOf("window.__glUiAdapter.source = 'GL'") !== -1],
  ['legacy contract-sales correction', html.indexOf('CONTRACT_CORRECTION_KEY') !== -1
    && html.indexOf('function contractSalesCorrectionPlan') !== -1
    && html.indexOf('function isPostedCorrectionRow') !== -1
    && html.indexOf('window.__contractSalesCorrection') !== -1
    && html.indexOf('window.__contractCorrectionDataReady = true;') !== -1
    && html.indexOf("'legacy-contract-sales-correction'") !== -1
    && html.indexOf('contract-sales-correction|legacy-credit-sales|v1') !== -1],
  ['opening-stock capital correction', html.indexOf('OPENING_STOCK_CAPITAL_CORRECTION_KEY') !== -1
    && html.indexOf('function openingStockCapitalCorrectionPlan') !== -1
    && html.indexOf('function isPostedOpeningStockCapitalCorrectionRow') !== -1
    && html.indexOf('window.__openingStockCapitalCorrection') !== -1
    && html.indexOf("'legacy-opening-stock-capital-correction'") !== -1
    && html.indexOf("line('114-INV', amount, 0), line(cash, 0, amount)") !== -1
    && html.indexOf('opening-stock-capital-correction|legacy-cash-funded|v1') !== -1],
  ['cash sale journal mapping', html.indexOf("case 'sell_cash':") !== -1
    && html.indexOf("case 'sale_cash':") !== -1
    && html.indexOf('unmapped_operation:sell_cash') === -1],
  ['R9 canonical sync endpoint', html.indexOf('https://sales-manager-sync-yssc74-preview.freebuff.site') !== -1
    && html.indexOf('https://sales-manager-sync.hossamhany2842002.workers.dev') === -1],
  ['R13 device sourceId suffix', html.indexOf('/* accounting-r13:') !== -1
    && html.indexOf('window.__r13WithTag') !== -1
    && html.indexOf('bl.__r13PostWrapped') !== -1
    && html.indexOf('window.__r13Base(sid)') !== -1],
  ['phase 2a fail-closed IDB save', html.indexOf('const __phase2IdbOk = await saveAllToIDB();') !== -1
    && html.indexOf("if (__phase2IdbOk !== true) throw new Error('idb_save_failed');") !== -1],
  ['phase 2a legacy rewrites frozen', html.indexOf('/* phase2-save-safety: legacy rewrites frozen by default */') !== -1
    && html.indexOf('if (window.__phase2AllowLegacyRepairs === true)') !== -1],
  ['phase 2a generated boot repairs gated', html.indexOf('/* phase2-save-safety: generated boot repairs gated */') !== -1
    && (html.match(/if \(window\.__phase2AllowLegacyRepairs === true\)/g) || []).length >= 2],
  ['phase 2ب save gate ready', html.indexOf('/* phase2-save-gate:') !== -1
    && html.indexOf('window.__phase2SaveGateReady = true;') !== -1
    && html.indexOf('window.__phase2DbFailMark') !== -1
    && html.indexOf("recordFailure('native_kv_write_failed'") !== -1],
  ['phase 2هـ ack-based outbox', html.indexOf("recordSyncFailure('partial_accept', batch.length, accepted)") !== -1
    && html.indexOf("var res = await api('/api/ops', 'POST', { ops: batch });") !== -1
    && html.indexOf("recordSyncFailure('sync_error', 0, -1)") !== -1
    && html.indexOf('__phase2Attempts') !== -1],
  ['phase 2هـ native pull cursor isolated', !syncSrc.includes('cursor = res.optInt("cursor", cursor)')
    && syncSrc.includes('pushOutbox(db, baseUrl, token);')
    && syncSrc.includes('recordSyncFailure(db, "partial_accept", n, accepted)')],
  // التنفيذ الحالي في المصدر: SHA-256 بدل FNV-1a، مع تفعيل التحقق عند الاستعادة.
  ['phase 2د backup integrity', html.indexOf('function attachBackupIntegrity') !== -1
    && html.indexOf('async function verifyBackupIntegrity') !== -1
    && html.indexOf('sha256HexOfText') !== -1
    && html.indexOf('timingSafeEqualHex') !== -1
    // المصدر الأصلي يملك ثلاثة مسارات نسخ احتياطي؛ الحزمة المشحونة تضيف مساراً رابعاً.
    && (html.match(/await attachBackupIntegrity\(backup\);/g) || []).length >= 3],
  ['phase 2ج idempotency ledger', html.indexOf('window.__phase2IdemBegin') !== -1
    && html.indexOf('__phase2IdemLedger') !== -1
    && html.indexOf("reason: 'duplicate_operation'") !== -1
    && html.indexOf('window.__phase2SaleKey') !== -1
    && html.indexOf("if (saved) return;") !== -1],
  ['crash-safe idempotency completion', html.indexOf('function finalizeSale(') !== -1
    && html.indexOf('window.__phase2IdemPending') !== -1
    && html.indexOf('window.__phase2IdemRecover') !== -1
    && html.indexOf('function queryIdbTx(') !== -1
    && html.indexOf('interrupted_save') !== -1
    && html.indexOf("states.every(function (ok) { return ok === true; })") !== -1
    && html.indexOf('window.__phase2IdemReady') !== -1
    && html.indexOf('activeIdemKeys[key]') !== -1
    && html.indexOf('idem_recovery_indeterminate') !== -1],
  ['accessibility layer', html.indexOf('<style id="a11yCss">') !== -1
    && html.indexOf('/* accessibility-a11y:') !== -1
    && html.indexOf('min-height:44px') !== -1
    && html.indexOf('min-width:44px') !== -1
    && html.indexOf(':focus-visible') !== -1
    && html.indexOf("d.documentElement.setAttribute('dir', 'rtl')") !== -1
    && html.indexOf('.modal-container button') !== -1
    && html.indexOf('min-height:48px!important;min-width:48px!important') !== -1
    && html.indexOf("attributeFilter: ['title', 'placeholder', 'aria-label']") !== -1
    && html.indexOf('window.__a11yStats') !== -1
    && html.indexOf("container.setAttribute('aria-live', 'polite')") !== -1
    && html.indexOf("toast.setAttribute('role', attention ? 'alert' : 'status')") !== -1],
  ['addition 38 light/dark theme', html.indexOf('<style id="themeLightCss">') !== -1
    && html.indexOf('/* theme-mode-toggle-v1:') !== -1
    && html.indexOf('html[data-theme=""]') !== -1
    && html.indexOf('--background: #F8FAFC;') !== -1
    && html.indexOf("--primary-light: rgba(15,118,110,0.12)") !== -1
    && html.indexOf("localStorage.getItem('themeMode') || 'dark'") !== -1
    && html.indexOf("setAttribute('data-theme', mode === 'dark' ? 'dark' : '')") !== -1
    && html.indexOf('window.__themeModeReady = true') !== -1
    && html.indexOf("window.addEventListener('storage'") !== -1],
  ['addition 37 payroll statement approval', html.indexOf('<style id="payrollStatementCss">') !== -1
    && html.indexOf('/* payroll-statement-approval-v1:') !== -1
    && html.indexOf("var CARD_ID = 'payrollStatementCard';") !== -1
    && html.indexOf("var STATUS_ID = 'payrollStatementStatus';") !== -1
    && html.indexOf('window.esApprovePayrollStatement = async function') !== -1
    && html.indexOf('window.esPrintApprovedPayrollStatement = function') !== -1
    && html.indexOf("ACTION = 'commission_statement_approve'") !== -1
    && html.indexOf("logAudit(ACTION, 'كشف العمولات'") !== -1
    && html.indexOf('await saveData();') !== -1
    && html.indexOf('window.__payrollStatementReady = true') !== -1
    && html.indexOf('getCommissionRows(info.range)') !== -1],
  ['smart dashboard text right / numbers left', html.indexOf('<style id="dashboardDirectionCss">') !== -1
    && html.indexOf('/* dashboard-direction-v1:') !== -1
    && html.indexOf('#dashboard .cc-kpi-row .stat-card > .value') !== -1
    && html.indexOf('direction: ltr !important;') !== -1
    && html.indexOf('#ccDataSummary > div > div:last-child') !== -1
    && html.indexOf('#ccRecentActivity strong') !== -1],
];

console.log('index.html written: ' + target);
console.log('size: ' + fs.statSync(target).size + ' bytes (source ' + before.length + ' chars)');
for (const [name, ok] of checks) console.log((ok ? 'OK   ' : 'FAIL ') + name);
const failedChecks = checks.filter(c => !c[1]).map(c => c[0]);
if (failedChecks.length) {
  throw new Error('bundle validation failed (' + failedChecks.length + '): ' + failedChecks.join('; '));
}
