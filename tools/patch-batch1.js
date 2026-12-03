#!/usr/bin/env node
/* patch-batch1.js — ترحيلات مخطط البيانات + فحص النسخ الاحتياطي + بوابة الإقفال
   كل استبدال يجب أن يطابق مرة واحدة بالضبط، وإلا يتوقف السكربت بفشل واضح. */
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'android-apk', 'tools', 'index-cached-source.html');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(name, find, replace) { patches.push({ name, find, replace }); }

/* ── 1) متغيرات إصدار المخطط (مبكرة، بلا TDZ) ── */
patch('schema-vars',
`    let fiscalClosings = safeParse(localStorage.getItem('fiscalClosings'), []);
    if (!Array.isArray(fiscalClosings)) fiscalClosings = [];
`,
`    let fiscalClosings = safeParse(localStorage.getItem('fiscalClosings'), []);
    if (!Array.isArray(fiscalClosings)) fiscalClosings = [];
    // ═══ إصدار مخطط البيانات: نسخة أحدث لا تُدمج أبداً داخل تطبيق أقدم ═══
    var CURRENT_SCHEMA_VERSION = 1;
    function readSchemaVersion() {
        var v = parseInt(localStorage.getItem('schemaVersion') || '0', 10);
        return isFinite(v) && v > 0 ? v : 0;
    }
    function schemaIsNewer(payloadVersion) {
        var v = Number(payloadVersion);
        return isFinite(v) && v > 0 && v > CURRENT_SCHEMA_VERSION;
    }
`);

/* ── 2) تضمين الإصدار في اللقطات ── */
patch('snapshot-version',
`                periodLockDate: periodLockDate,
                fiscalClosings: __cloneDeep(fiscalClosings)
            };`,
`                periodLockDate: periodLockDate,
                fiscalClosings: __cloneDeep(fiscalClosings),
                schemaVersion: CURRENT_SCHEMA_VERSION
            };`);

/* ── 3) رفض استعادة لقطة من إصدار أحدث ── */
patch('restore-guard',
`    function restoreAllSnap(s) {
        if (!s) return false;
        products = s.products || [];`,
`    function restoreAllSnap(s) {
        if (!s) return false;
        if (schemaIsNewer(s.schemaVersion)) {
            try { showToast('⛔ هذه النسخة من إصدار أحدث (' + s.schemaVersion + ') — حدّث التطبيق قبل الاستعادة', 'error'); } catch (e) { }
            return false;
        }
        products = s.products || [];`);

/* ── 4) ترحيلات المخطط + تشغيلها عند الإقلاع ── */
patch('migrations',
`    // تهيئة period lock input عند تحميل الإعدادات
    (function initPeriodLock() {`,
`    // ═══ ترحيلات مخطط البيانات: تُنفَّذ مرة واحدة عند الترقية فقط ═══
    var SCHEMA_MIGRATIONS = {
        1: function () {
            // v1: سلامة الإقفالات (ترتيب + إزالة تكرار) واستعادة تاريخ القفل من آخر إقفال.
            if (!Array.isArray(fiscalClosings)) fiscalClosings = [];
            var seen = {}, list = [];
            fiscalClosings.forEach(function (c) {
                if (!c || !c.month) return;
                var k = String(c.month);
                if (seen[k]) return;
                seen[k] = 1; list.push(c);
            });
            list.sort(function (a, b) { return String(a.month) < String(b.month) ? -1 : (String(a.month) > String(b.month) ? 1 : 0); });
            var changed = list.length !== fiscalClosings.length;
            fiscalClosings = list;
            var lastClose = list.length ? list[list.length - 1] : null;
            if (lastClose && lastClose.lockTo && (!periodLockDate || String(periodLockDate).slice(0, 10) < String(lastClose.lockTo).slice(0, 10))) {
                periodLockDate = String(lastClose.lockTo).slice(0, 10);
                lsSet('periodLockDate', periodLockDate);
                changed = true;
            }
            if (changed) lsSet('fiscalClosings', JSON.stringify(fiscalClosings));
            return changed ? 'fixed' : 'clean';
        }
    };
    function migrateSchema() {
        var from = readSchemaVersion();
        if (from > CURRENT_SCHEMA_VERSION) {
            try { logAudit('system', 'مخطط البيانات', 'blocked', 'البيانات بإصدار ' + from + ' أعلى من إصدار التطبيق ' + CURRENT_SCHEMA_VERSION); } catch (e) { }
            try { showToast('⛔ بياناتك من إصدار أحدث من التطبيق — لن تُعدَّل. حدّث التطبيق.', 'error'); } catch (e) { }
            return { ok: false, from: from, to: from, ran: [] };
        }
        var ran = [];
        for (var v = from + 1; v <= CURRENT_SCHEMA_VERSION; v++) {
            var fn = SCHEMA_MIGRATIONS[v];
            if (typeof fn !== 'function') { lsSet('schemaVersion', String(v)); continue; }
            try { fn(); ran.push(v); lsSet('schemaVersion', String(v)); }
            catch (e) { console.warn('schema migration ' + v + ' failed', e); break; }
        }
        var to = readSchemaVersion();
        if (from !== to) { try { logAudit('system', 'مخطط البيانات', 'migrate', 'ترقية من ' + from + ' إلى ' + to); } catch (e) { } }
        return { ok: true, from: from, to: to, ran: ran };
    }
    try { window.__schemaMigration = migrateSchema(); } catch (e) { console.warn('migrateSchema', e); }
    window.SCHEMA_VERSION = CURRENT_SCHEMA_VERSION;
    window.readSchemaVersion = readSchemaVersion;
    window.__schemaInfo = function () { return { current: CURRENT_SCHEMA_VERSION, stored: readSchemaVersion() }; };

    // تهيئة period lock input عند تحميل الإعدادات
    (function initPeriodLock() {`);

/* ── 5) المزامنة: رفض حمولة أحدث ── */
patch('sync-guard',
`  function applyFullSnapshotPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;`,
`  function applyFullSnapshotPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (typeof schemaIsNewer === 'function' && schemaIsNewer(payload.schemaVersion)) return false;`);

/* ── 6) فحص صحة النسخ الاحتياطي ── */
patch('backup-health',
`    window.restoreBackup = async function (id) {`,
`    // ═══ فحص صحة النسخ الاحتياطية: تكامل + بنية + تطابق الإقفالات ═══
    window.verifyBackupHealth = async function (silent) {
        const report = { at: new Date().toISOString(), ok: true, issues: [], backups: (backups || []).length, records: 0, sizeKb: 0, schema: null };
        try {
            const list = Array.isArray(backups) ? backups : [];
            if (!list.length) { report.ok = false; report.issues.push('لا توجد نسخة احتياطية محفوظة'); }
            const latest = list[0];
            if (latest) {
                report.schema = latest.snapshot && latest.snapshot.schemaVersion != null ? latest.snapshot.schemaVersion : null;
                if (!latest.snapshot || typeof latest.snapshot !== 'object') {
                    report.ok = false; report.issues.push('النسخة الأخيرة بلا بيانات');
                } else {
                    if (latest.integrity && latest.integrity.value && typeof window.__phase2Checksum === 'function'
                        && window.__phase2Checksum(latest.snapshot) !== latest.integrity.value) {
                        report.ok = false; report.issues.push('بصمة النسخة الأخيرة لا تطابق محتواها (تلف)');
                    }
                    let records = 0;
                    ['products', 'transactions', 'installments', 'merchants', 'accounts', 'journalEntries'].forEach(function (k) {
                        if (Array.isArray(latest.snapshot[k])) records += latest.snapshot[k].length;
                    });
                    report.records = records;
                    if (records === 0) { report.ok = false; report.issues.push('النسخة الأخيرة فارغة من الحركات'); }
                    try { report.sizeKb = Math.round(JSON.stringify(latest.snapshot).length / 1024); } catch (e) { }
                    const snapClosings = Array.isArray(latest.snapshot.fiscalClosings) ? latest.snapshot.fiscalClosings : [];
                    const snapRetained = snapClosings.reduce(function (s, c) { return s + (Number(c && c.net) || 0); }, 0);
                    const curRetained = (typeof window.fiscalStats === 'function') ? window.fiscalStats(null).retained : null;
                    if (curRetained != null && snapClosings.length && Math.abs(snapRetained - curRetained) > 1) {
                        report.ok = false;
                        report.issues.push('أرباح الإقفال في النسخة (' + snapRetained.toFixed(2) + ') لا تطابق الحالي (' + Number(curRetained).toFixed(2) + ') — أنشئ نسخة جديدة');
                    }
                }
            }
        } catch (e) {
            report.ok = false; report.issues.push('فشل الفحص: ' + (e && e.message ? e.message : e));
        }
        try { lsSet('backupHealth', JSON.stringify(report)); } catch (e) { }
        try { window.renderBackupHealth(); } catch (e) { }
        if (!report.ok) {
            try { logAudit('backup', 'فحص النسخ', 'failed', report.issues.join(' | ')); } catch (e) { }
            if (!silent) showToast('🩺 النسخ الاحتياطي يحتاج انتباهك: ' + report.issues[0], 'error');
        } else if (!silent) {
            showToast('✅ النسخ الاحتياطي سليم (' + report.records + ' سجل، ' + report.sizeKb + ' ك.ب)');
        }
        return report;
    };
    window.renderBackupHealth = function () {
        const box = document.getElementById('backupHealthBox');
        if (!box) return;
        let r = null;
        try { r = JSON.parse(localStorage.getItem('backupHealth') || 'null'); } catch (e) { r = null; }
        if (!r) { box.innerHTML = '<span style="color:var(--text-muted);">لم يُجرَ فحص بعد.</span>'; return; }
        const when = new Date(r.at).toLocaleString('ar-EG-u-nu-latn');
        box.innerHTML = (r.ok
            ? '<div style="color:var(--success);font-weight:600;">✅ سليم — ' + r.records + ' سجل · ' + r.sizeKb + ' ك.ب · ' + esc(String(r.backups)) + ' نسخة</div>'
            : '<div style="color:var(--danger);font-weight:600;">⚠️ مشاكل: ' + r.issues.map(function (x) { return esc(x); }).join(' · ') + '</div>')
            + '<div style="color:var(--text-muted);font-size:0.75rem;margin-top:4px;">آخر فحص: ' + esc(when) + '</div>';
    };
    // فحص تلقائي مرة كل يوم عند الإقلاع (صامت ما لم توجد مشكلة)
    setTimeout(function () {
        try {
            let last = null;
            try { last = JSON.parse(localStorage.getItem('backupHealth') || 'null'); } catch (e) { last = null; }
            if (!last || (Date.now() - new Date(last.at).getTime()) > 24 * 3600 * 1000) {
                window.verifyBackupHealth(true);
            } else {
                window.renderBackupHealth();
            }
        } catch (e) { }
    }, 4000);

    window.restoreBackup = async function (id) {`);

/* ── 7) بطاقة الفحص في الإعدادات ── */
patch('backup-health-card',
`                <div id="backupsList" style="font-size:0.82rem;"></div>
            </div>`,
`                <div id="backupsList" style="font-size:0.82rem;"></div>
            </div>

            <div class="card">
                <h3 style="margin:0 0 8px 0; font-size:1rem;">🩺 فحص صحة النسخ الاحتياطي</h3>
                <p style="color:var(--text-muted);font-size:0.82rem;margin-bottom:8px;">يتحقق من بصمة النسخة الأخيرة وعدد الحركات وتطابق أرباح الإقفال — ثم يعيد النتيجة كل 24 ساعة.</p>
                <div id="backupHealthBox" style="font-size:0.85rem;margin-bottom:8px;"></div>
                <button class="btn-sm btn-outline" style="width:auto;" onclick="window.verifyBackupHealth(false)">🔎 فحص الآن</button>
            </div>`);

/* ── 8) رسم حالة الفحص عند الإقلاع ── */
patch('init-render-health',
`            window.renderFiscalClosings();
        } catch (e) { /* تجاهل */ }
    })();

    window.renderCashFlow = function () {`,
`            window.renderFiscalClosings();
            try { window.renderBackupHealth(); } catch (e2) { /* تجاهل */ }
        } catch (e) { /* تجاهل */ }
    })();

    window.renderCashFlow = function () {`);

/* ── 9) بوابة المطابقة قبل الإقفال ── */
patch('close-gate',
`        const inc = computeIncomeStatement({ from: r.from, to: r.to });
        const rec = {`,
`        // بوابة المطابقة: لا نُقفل شهراً وفيه فروق معروفة دون علمك وتوثيقها.
        let reconIssues = [];
        try { if (typeof BusinessLogic !== 'undefined' && typeof BusinessLogic.reconcile === 'function') reconIssues = BusinessLogic.reconcile() || []; } catch (e) { reconIssues = []; }
        const closeOpts = (typeof arguments[1] === 'object' && arguments[1]) ? arguments[1] : {};
        if (reconIssues.length && !closeOpts.force) { window.showFiscalIssues(monthKey, reconIssues); return false; }
        const inc = computeIncomeStatement({ from: r.from, to: r.to });
        const rec = {`);

/* ── 10) توثيق الفروق داخل الإقفال ── */
patch('close-record-issues',
`            createdBy: (typeof currentActor === 'function' ? (currentActor().name || 'المدير') : 'المدير')
        };`,
`            createdBy: (typeof currentActor === 'function' ? (currentActor().name || 'المدير') : 'المدير'),
            reconcileIssues: reconIssues.slice(0, 20).map(function (x) { return (x && (x.message || x.issue || x.text)) ? String(x.message || x.issue || x.text).slice(0, 200) : String(x).slice(0, 200); })
        };`);

/* ── 11) مودال الفروق + تفاصيل الإقفال ── */
patch('fiscal-modals',
`    function sessionEmployeeId() {`,
`    // مودال فروق المطابقة قبل الإقفال
    window.showFiscalIssues = function (monthKey, issues) {
        const list = (issues || []).slice(0, 25).map(function (x) {
            const t = (x && (x.message || x.issue || x.text)) ? (x.message || x.issue || x.text) : String(x);
            return '<li style="margin-bottom:4px;">' + esc(String(t)) + '</li>';
        }).join('');
        document.getElementById('modalIcon').textContent = '⚠️';
        document.getElementById('modalTitle').textContent = 'فروق قبل إقفال ' + fiscalMonthLabel(monthKey);
        document.getElementById('modalMessage').innerHTML =
            '<div style="margin-bottom:10px;">وُجدت فروق مطابقة يجب معرفتها قبل تجميد أرباح الشهر:</div>' +
            '<ul style="margin:0 0 10px 18px;padding:0;font-size:0.85rem;line-height:1.7;">' + list + '</ul>' +
            '<div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:10px;">«إقفال مع الملاحظات» يُجمّد الرقم كما هو ويُسجّل الفروق داخل سجل الإقفال وسجل التدقيق.</div>' +
            '<div style="display:flex;gap:8px;">' +
            '<button class="btn-sm btn-success" style="flex:1;width:auto;" onclick="window._closeModal(); window.closeMonth(&quot;' + esc(monthKey) + '&quot;, { force: true })">إقفال مع الملاحظات</button>' +
            '<button class="btn-sm btn-outline" style="flex:1;width:auto;" onclick="window._closeModal()">إلغاء</button>' +
            '</div>';
        document.getElementById('modalInput').style.display = 'none';
        document.getElementById('modalNumberInput').style.display = 'none';
        document.getElementById('modalSelectInput').style.display = 'none';
        document.getElementById('modalAccountRow').style.display = 'none';
        document.getElementById('modalConfirmBtn').style.display = 'none';
        document.getElementById('modalCancelBtn').style.display = 'none';
        document.getElementById('modalOverlay').classList.add('show');
        try {
            logAudit('finance', 'محاولة إقفال بفروق', monthKey, 'فروق: ' + (issues || []).length + ' — ' + (issues || []).slice(0, 3).join(' | '));
        } catch (e) { }
    };
    // تفاصيل الإقفال: مكوّنات الربح + أثره في سجل التدقيق
    window.showClosingDetails = function (id) {
        const c = (window.getFiscalClosings ? window.getFiscalClosings() : []).find(function (x) { return String(x.id) === String(id); });
        if (!c) { showToast('الإقفال غير موجود', 'error'); return; }
        const row = function (label, val, color) {
            return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed var(--border);font-size:0.85rem;">' +
                '<span>' + label + '</span><strong style="color:' + (color || 'inherit') + ';">' + fiscalMoney(val) + ' ج</strong></div>';
        };
        const related = (auditLog || []).filter(function (e) {
            try { return JSON.stringify(e).indexOf(c.month) >= 0; } catch (err) { return false; }
        }).slice(-12).reverse();
        const auditHtml = related.length ? related.map(function (e) {
            return '<div style="font-size:0.75rem;color:var(--text-muted);padding:3px 0;">' +
                esc(String(e.ts || '').slice(0, 16).replace('T', ' ')) + ' — ' + esc(e.actor || '') + ': ' + esc(e.detail || e.action || '') + '</div>';
        }).join('') : '<div style="font-size:0.78rem;color:var(--text-muted);">لا سجلات مرتبطة.</div>';
        document.getElementById('modalIcon').textContent = '🔍';
        document.getElementById('modalTitle').textContent = 'تفاصيل إقفال ' + fiscalMonthLabel(c.month);
        document.getElementById('modalMessage').innerHTML =
            '<div style="margin-bottom:8px;">' +
            row('الإيراد', c.revenue) + row('تكلفة المبيعات', -c.cogs) + row('المصروفات', -c.expenses) +
            row('فائدة التقسيط المثبتة', c.interestProfit, 'var(--success)') + row('العمولات', -c.commissions) +
            '<div style="display:flex;justify-content:space-between;padding:8px 0;font-weight:800;">' +
            '<span>صافي الشهر المُرحّل</span><span style="color:' + (c.net >= 0 ? 'var(--success)' : 'var(--danger)') + ';">' + fiscalMoney(c.net) + ' ج</span></div>' +
            (c.reconcileIssues && c.reconcileIssues.length
                ? '<div style="font-size:0.78rem;color:var(--danger);margin-top:6px;">⚠️ أُقفل مع ' + c.reconcileIssues.length + ' ملاحظة مطابقة: ' + esc(c.reconcileIssues.slice(0, 3).join(' | ')) + '</div>'
                : '<div style="font-size:0.78rem;color:var(--success);margin-top:6px;">✅ أُقفل بدون فروق مطابقة</div>') +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:6px;"><div style="font-weight:700;font-size:0.82rem;margin-bottom:4px;">📜 سجل التدقيق</div>' + auditHtml + '</div>';
        document.getElementById('modalInput').style.display = 'none';
        document.getElementById('modalNumberInput').style.display = 'none';
        document.getElementById('modalSelectInput').style.display = 'none';
        document.getElementById('modalAccountRow').style.display = 'none';
        document.getElementById('modalConfirmBtn').textContent = 'إغلاق';
        document.getElementById('modalConfirmBtn').style.display = '';
        document.getElementById('modalConfirmBtn').onclick = function () { window._closeModal(); };
        document.getElementById('modalCancelBtn').style.display = 'none';
        document.getElementById('modalOverlay').classList.add('show');
    };

    function sessionEmployeeId() {`);

/* ── 12) زر التفاصيل في قائمة الإقفالات ── */
patch('closing-row-button',
`            '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.askReopenMonth(\\'' + esc(c.id) + '\\')">🔓 فتح</button></div>'`,
`            '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.showClosingDetails(\\'' + esc(c.id) + '\\')">🔍 تفاصيل</button>' +
            '<button class="btn-sm btn-outline" style="width:auto;font-size:0.75rem;" onclick="window.askReopenMonth(\\'' + esc(c.id) + '\\')">🔓 فتح</button></div>'`);

/* ── 13) الفائدة المؤجلة (غير المكتسبة) ── */
patch('deferred-interest-fn',
`    // طبيعة التصنيف تحدد حسابه: مصروف 521 | مسحوبات 313 | أصل 114 | التزام 211 | إيراد 412/411.`,
`    // الفائدة التعاقدية التي لم تُكتسب بعد (أقساط لم تُسدَّد) — رقم إعلامي لا يدخل الربح.
    window.deferredInterestTotal = function (atMs) {
        const at = atMs || Date.now();
        let deferred = 0;
        (installments || []).forEach(function (inst) {
            if (!inst) return;
            if (inst.settlement && inst.settlement.date) return; // عقد مسوّى: فائدته أُثبتت/أُسقطت بالتسوية
            const total = (typeof installmentTotalInterest === 'function') ? (installmentTotalInterest(inst) || 0) : 0;
            if (!(total > 0)) return;
            const earned = installmentInterestEarnedAt(inst, at) || 0;
            const rest = total - earned;
            if (rest > 0) deferred += rest;
        });
        return fiscalRound(deferred);
    };

    // طبيعة التصنيف تحدد حسابه: مصروف 521 | مسحوبات 313 | أصل 114 | التزام 211 | إيراد 412/411.`);

/* ── 14) سطر الفائدة المؤجلة في قائمة الدخل ── */
patch('deferred-interest-html',
`                        <div class="flex-between" style="padding:6px 0;"><span>📆 أرباح غير مرحّلة (لم تُقفل)</span> <strong id="repOpenProfit">0</strong></div>`,
`                        <div class="flex-between" style="padding:6px 0;"><span>📆 أرباح غير مرحّلة (لم تُقفل)</span> <strong id="repOpenProfit">0</strong></div>
                        <div class="flex-between" style="padding:6px 0;" title="فائدة التعاقدات لم تُحصّل بعد — لا تدخل الربح حتى السداد"><span>⏳ فائدة مؤجلة (غير مكتسبة)</span> <strong id="repDeferredInterest" style="color:var(--text-muted)">0</strong></div>`);

/* ── 15) تحديث السطر عند رسم القائمة ── */
patch('deferred-interest-render',
`                document.getElementById('repTotalProfit').innerHTML = fiscalMoney(fs.total) + ' ج';
            }
        } catch (e) { }`,
`                document.getElementById('repTotalProfit').innerHTML = fiscalMoney(fs.total) + ' ج';
                if (document.getElementById('repDeferredInterest')) {
                    document.getElementById('repDeferredInterest').innerHTML = fiscalMoney(window.deferredInterestTotal ? window.deferredInterestTotal() : 0) + ' ج';
                }
            }
        } catch (e) { }`);

/* ── تنفيذ ── */
let failed = 0;
for (const p of patches) {
    const count = src.split(p.find).length - 1;
    if (count !== 1) {
        console.error('✗ ' + p.name + ': عدد المطابقات = ' + count + ' (المطلوب 1)');
        failed++;
        continue;
    }
    src = src.replace(p.find, () => p.replace);
    console.log('✓ ' + p.name);
}
if (failed) { console.error('\nفشل ' + failed + ' تعديل — لم يُكتب الملف.'); process.exit(1); }
fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('\nتم حفظ ' + patches.length + ' تعديلاً في ' + FILE);
