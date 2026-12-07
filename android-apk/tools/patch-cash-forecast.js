/*
 * cash-forecast-report-v1 — تقرير توقّع التدفق النقدي.
 *
 * حقنة واحدة (idempotent) تُطبَّق على مصدر الحزمة:
 *   - عنصر قائمة في صفحة التقارير
 *   - تبويب #tabCashForecast + حاوية العرض
 *   - عنوان التقرير + خطاف renderReportTab + سجل صلاحيات الموديول
 *   - window.renderCashForecast (يحسب من جداول الاستحقاق الفعلية)
 *
 * الاستخدام:  node android-apk/tools/patch-cash-forecast.js <file.html>
 * أو:        require('./patch-cash-forecast')(html)
 */
'use strict';

const MARKER = '/* cash-forecast-report-v1:';

const NAV_ANCHOR = '                    <div class="rs-item" data-tab="tabCashFlow" onclick="openReportDetail(\'tabCashFlow\')"><span>💸</span> التدفق النقدي</div>';
const NAV_INSERT = '\n                    <div class="rs-item" data-tab="tabCashForecast" onclick="openReportDetail(\'tabCashForecast\')"><span>🔮</span> توقّع التدفق النقدي</div>';

// المصدر المشحون يضم تبويب التقرير الشهري؛ app_fixed.html الأقدم لا يضمه.
const TAB_ANCHORS = [
    '                <div id="tabMonthly" class="report-tab" style="display:none;">',
    '                <div id="tabAgeing" class="report-tab" style="display:none;">',
    '                <!-- أزرار التصدير -->'
];

const TAB_BLOCK = [
    '                <div id="tabCashForecast" class="report-tab" style="display:none;">',
    '                    <h3 style="font-size:1rem;margin-bottom:4px;">🔮 توقّع التدفق النقدي</h3>',
    '                    <p style="color:var(--text-muted);font-size:0.82rem;margin-bottom:12px;">توقّع النقد المتوقع تحصيله من الأقساط والعربون، مقابل المصروفات المتكررة، خلال الأشهر القادمة. يُحسب من جداول الاستحقاق الفعلية بلا قيود تقديرية.</p>',
    '                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">',
    '                        <select id="cashForecastMonths" onchange="renderCashForecast()" style="padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--card-bg);color:var(--text-main);font-family:inherit;">',
    '                            <option value="1">شهر واحد</option>',
    '                            <option value="3" selected>3 أشهر</option>',
    '                            <option value="6">6 أشهر</option>',
    '                            <option value="12">12 شهرًا</option>',
    '                        </select>',
    '                        <button class="btn-sm btn-outline" style="width:auto;" onclick="renderCashForecast()">🔄 تحديث</button>',
    '                    </div>',
    '                    <div id="cashForecastContent"></div>',
    '                </div>',
    ''
].join('\n');

const HOOK_ANCHOR = "        if (tabId === 'tabCashFlow') { setTimeout(() => renderCashFlow(), 50); }";
const HOOK_INSERT = "\n        if (tabId === 'tabCashForecast') { setTimeout(() => renderCashForecast(), 50); }";

const TITLES_OBJECT = 'const REPORT_TITLES = {';
const TITLE_INSERT = "\n        tabCashForecast: '🔮 توقّع التدفق النقدي',";

const FN_ANCHOR = '    window.renderAgeingReport = function () {';

const PERM_ANCHOR = "    ['reports','renderAgeingReport','تقرير الأعمار','','r'],";
const PERM_INSERT = "\n    ['reports','renderCashForecast','توقّع التدفق النقدي','','r'],";

const REFRESH_ANCHOR = "            'updateStorageInfo', 'renderChartOfAccounts', 'renderCashFlow', 'renderAgeingReport',";
const REFRESH_REPLACEMENT = "            'updateStorageInfo', 'renderChartOfAccounts', 'renderCashFlow', 'renderAgeingReport', 'renderCashForecast',";

const RUNTIME = [
    '    /* cash-forecast-report-v1: تقرير توقّع التدفق النقدي (أقساط + عربون + مصروفات متكررة) */',
    '    window.renderCashForecast = function () {',
    '        const container = document.getElementById("cashForecastContent");',
    '        if (!container) return;',
    '        const money = v => (Number(v) || 0).toLocaleString("ar-EG-u-nu-latn", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ج";',
    '        const esc2 = v => (typeof esc === "function") ? esc(v) : String(v == null ? "" : v);',
    '        const sel = document.getElementById("cashForecastMonths");',
    '        const months = Math.max(1, Math.min(24, parseInt(sel && sel.value, 10) || 3));',
    '        const today = new Date();',
    '        const todayKey = localDateKey(today);',
    '        const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);',
    '',
    '        const buckets = [];',
    '        for (let i = 0; i < months; i++) {',
    '            const d = new Date(monthStart.getFullYear(), monthStart.getMonth() + i, 1);',
    '            buckets.push({',
    '                key: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"),',
    '                label: d.toLocaleDateString("ar-EG-u-nu-latn", { month: "long", year: "numeric" }),',
    '                inst: 0, arabon: 0, expenses: 0',
    '            });',
    '        }',
    '        const bucketOf = d => {',
    '            if (!d) return null;',
    '            const k = String(d).slice(0, 7);',
    '            for (let i = 0; i < buckets.length; i++) { if (buckets[i].key === k) return buckets[i]; }',
    '            return null;',
    '        };',
    '',
    '        let overdueInst = 0, overdueArabon = 0, undatedArabon = 0, instCount = 0, arabonCount = 0;',
    '',
    '        (installments || []).forEach(inst => {',
    '            if (!inst || inst.isPaid) return;',
    '            const sched = (typeof getInstSchedule === "function") ? getInstSchedule(inst) : (inst.schedule || []);',
    '            (sched || []).forEach(s => {',
    '                if (!s || s.isPaid || s.cancelled) return;',
    '                const base = (s.amountDue != null ? Number(s.amountDue) : (Number(inst.monthlyAmount) || 0));\n                const amt = Math.max(0, base - (Number(s.paidAmount) || 0));',
    '                if (!amt) return;',
    '                const due = s.dueDate ? String(s.dueDate).slice(0, 10) : "";',
    '                if (!due) return;',
    '                if (due < todayKey) { overdueInst += amt; return; }',
    '                const b = bucketOf(due);',
    '                if (b) { b.inst += amt; instCount++; }',
    '            });',
    '        });',
    '',
    '        (arabonSales || []).forEach(a => {',
    '            if (!a || a.isPaid) return;',
    '            const amt = Math.max(0, Number(a.remainingAmount) || 0);',
    '            if (!amt) return;',
    '            const due = a.dueDate ? String(a.dueDate).slice(0, 10) : "";',
    '            if (!due) { undatedArabon += amt; return; }',
    '            if (due < todayKey) { overdueArabon += amt; return; }',
    '            const b = bucketOf(due);',
    '            if (b) { b.arabon += amt; arabonCount++; }',
    '        });',
    '',
    '        (recurringExpenses || []).forEach(rec => {',
    '            if (!rec) return;',
    '            const amt = Number(rec.amount) || 0;',
    '            if (!amt) return;',
    '            buckets.forEach(b => {',
    '                const parts = b.key.split("-");',
    '                const yy = Number(parts[0]), mm = Number(parts[1]);',
    '                const dim = new Date(yy, mm, 0).getDate();',
    '                let count = 1;',
    '                if (rec.frequency === "weekly") {',
    '                    const target = Number(rec.day);',
    '                    const wd = (target >= 0 && target <= 6) ? target : 1;',
    '                    count = 0;',
    '                    for (let day = 1; day <= dim; day++) {',
    '                        if (new Date(yy, mm - 1, day).getDay() === wd) count++;',
    '                    }',
    '                } else if (rec.frequency === "monthly") {',
    '                    count = 1;',
    '                } else {',
    '                    count = dim;',
    '                }',
    '                b.expenses += amt * count;',
    '            });',
    '        });',
    '',
    '        let totalIn = 0, totalOut = 0;',
    '        let cumulative = 0;',
    '        const rows = buckets.map(b => {',
    '            const inflow = b.inst + b.arabon;',
    '            const net = inflow - b.expenses;',
    '            cumulative += net;',
    '            totalIn += inflow; totalOut += b.expenses;',
    '            const color = net >= 0 ? "var(--success)" : "var(--danger)";',
    '            return "<tr style=\\"border-bottom:1px solid var(--border);\\">" +',
    '                "<td style=\\"padding:6px;font-size:0.8rem;\\">" + esc2(b.label) + "</td>" +',
    '                "<td style=\\"padding:6px;text-align:left;font-size:0.8rem;\\">" + money(b.inst) + "</td>" +',
    '                "<td style=\\"padding:6px;text-align:left;font-size:0.8rem;\\">" + money(b.arabon) + "</td>" +',
    '                "<td style=\\"padding:6px;text-align:left;font-size:0.8rem;color:#dc2626;\\">" + money(b.expenses) + "</td>" +',
    '                "<td style=\\"padding:6px;text-align:left;font-size:0.8rem;font-weight:700;color:" + color + ";\\">" + money(net) + "</td>" +',
    '                "<td style=\\"padding:6px;text-align:left;font-size:0.8rem;font-weight:700;\\">" + money(cumulative) + "</td>" +',
    '                "</tr>";',
    '        }).join("");',
    '',
    '        const overdue = overdueInst + overdueArabon;',
    '        let html = "";',
    '        html += "<div style=\\"display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;\\">";',
    '        html += "<div class=\\"stat-card-modern\\" style=\\"flex:1;min-width:110px;\\"><div class=\\"stat-label\\">متأخرات مستحقة الآن</div><div class=\\"stat-value\\" style=\\"font-size:0.9rem;color:#dc2626;\\">" + money(overdue) + "</div></div>";',
    '        html += "<div class=\\"stat-card-modern\\" style=\\"flex:1;min-width:110px;\\"><div class=\\"stat-label\\">نقد متوقع (داخل الفترة)</div><div class=\\"stat-value\\" style=\\"font-size:0.9rem;color:var(--success);\\">" + money(totalIn) + "</div></div>";',
    '        html += "<div class=\\"stat-card-modern\\" style=\\"flex:1;min-width:110px;\\"><div class=\\"stat-label\\">مصروفات متكررة</div><div class=\\"stat-value\\" style=\\"font-size:0.9rem;color:#dc2626;\\">" + money(totalOut) + "</div></div>";',
    '        html += "<div class=\\"stat-card-modern\\" style=\\"flex:1;min-width:110px;\\"><div class=\\"stat-label\\">صافي متوقع</div><div class=\\"stat-value\\" style=\\"font-size:0.9rem;color:" + (totalIn - totalOut >= 0 ? "var(--success)" : "var(--danger)") + ";\\">" + money(totalIn - totalOut) + "</div></div>";',
    '        html += "</div>";',
    '',
    '        html += "<div class=\\"card\\" style=\\"padding:10px;overflow-x:auto;\\"><table style=\\"width:100%;border-collapse:collapse;min-width:0;\\">" +',
    '            "<thead><tr style=\\"border-bottom:2px solid var(--border);\\">" +',
    '            "<th style=\\"padding:6px;text-align:right;font-size:0.74rem;color:var(--text-muted);\\">الشهر</th>" +',
    '            "<th style=\\"padding:6px;text-align:left;font-size:0.74rem;color:var(--text-muted);\\">أقساط</th>" +',
    '            "<th style=\\"padding:6px;text-align:left;font-size:0.74rem;color:var(--text-muted);\\">عربون</th>" +',
    '            "<th style=\\"padding:6px;text-align:left;font-size:0.74rem;color:var(--text-muted);\\">مصروفات</th>" +',
    '            "<th style=\\"padding:6px;text-align:left;font-size:0.74rem;color:var(--text-muted);\\">صافي الشهر</th>" +',
    '            "<th style=\\"padding:6px;text-align:left;font-size:0.74rem;color:var(--text-muted);\\">تراكمي</th>" +',
    '            "</tr></thead><tbody>" + rows + "</tbody></table></div>";',
    '',
    '        if (!instCount && !arabonCount && !totalOut && !overdue) {',
    '            html += "<div class=\\"empty-state\\" style=\\"margin-top:10px;\\"><div class=\\"empty-text\\">لا توجد استحقاقات أو مصروفات متكررة في هذه الفترة</div><div class=\\"empty-sub\\">أضف أقساطًا أو عربونًا بتاريخ استحقاق، أو مصروفًا متكررًا من الإعدادات</div></div>";',
    '        }',
    '',
    '        const notes = [];',
    '        if (overdue > 0) notes.push("المتأخرات (" + money(overdue) + ") مستحقة قبل اليوم ولم تُحصّل بعد — لم تُوزَّع على الأشهر.");',
    '        if (undatedArabon > 0) notes.push("عربون بدون تاريخ استحقاق: " + money(undatedArabon) + " — لم يُدرج في التوقع.");',
    '        notes.push("التوقع تقديري: يفترض تحصيل كل قسط في تاريخ استحقاقه وسداد المصروف المتكرر في موعده، ولا يشمل مبيعات نقدية مستقبلية أو التزامات غير مسجّلة.");',
    '        html += "<div class=\\"card\\" style=\\"padding:10px;margin-top:10px;font-size:0.78rem;color:var(--text-muted);\\">" + notes.map(n => "• " + n).join("<br>") + "</div>";',
    '',
    '        container.innerHTML = html;',
    '    };',
    '    window.exportCashForecastCSV = function () {',
    '        try {',
    '            const c = document.getElementById("cashForecastContent");',
    '            if (!c) return;',
    '            showToast("استخدم زر CSV في أعلى النافذة لتصدير هذا التقرير");',
    '        } catch (e) { showError("تعذر التصدير", e.message); }',
    '    };',
    ''
].join('\n');

function apply(input) {
    let html = String(input == null ? '' : input);
    if (html.indexOf(MARKER) !== -1) return html; // already applied

    // العمل على LF حتى تتطابق المراسي مع بقية أدوات البناء
    const hadCrlf = /\r\n/.test(html);
    html = html.replace(/\r\n/g, '\n');

    function once(anchor, replacement, label) {
        const at = html.indexOf(anchor);
        if (at < 0) throw new Error('cash-forecast anchor missing: ' + label);
        html = html.slice(0, at) + replacement + html.slice(at + anchor.length);
    }

    once(NAV_ANCHOR, NAV_ANCHOR + NAV_INSERT, 'reports list item');

    const tabAnchor = TAB_ANCHORS.find(a => html.indexOf(a) !== -1);
    if (!tabAnchor) throw new Error('cash-forecast anchor missing: tab container');
    once(tabAnchor, TAB_BLOCK + tabAnchor, 'tab container');

    once(HOOK_ANCHOR, HOOK_ANCHOR + HOOK_INSERT, 'renderReportTab hook');

    const titlesAt = html.indexOf(TITLES_OBJECT);
    if (titlesAt < 0) throw new Error('cash-forecast anchor missing: REPORT_TITLES');
    const titlesOpen = html.indexOf('{', titlesAt) + 1;
    html = html.slice(0, titlesOpen) + TITLE_INSERT + html.slice(titlesOpen);

    once(FN_ANCHOR, RUNTIME + '\n' + FN_ANCHOR, 'renderer function');

    // سجل صلاحيات الموديول يُبنى في الحزمة المشحونة فقط؛ غيابه في المصدر الأصلي مقبول.
    if (html.indexOf(PERM_ANCHOR) !== -1) {
        once(PERM_ANCHOR, PERM_ANCHOR + PERM_INSERT, 'module permission entry');
    }
    once(REFRESH_ANCHOR, REFRESH_REPLACEMENT, 'refreshAllViews list');

    if (html.indexOf('window.renderCashForecast') < 0 || html.indexOf('id="cashForecastContent"') < 0) {
        throw new Error('cash-forecast injection incomplete');
    }
    return hadCrlf ? html.replace(/\n/g, '\r\n') : html;
}

module.exports = apply;

if (require.main === module) {
    const fs = require('fs');
    const path = require('path');
    const file = process.argv[2];
    if (!file) {
        console.error('usage: node patch-cash-forecast.js <file.html>');
        process.exit(2);
    }
    const abs = path.resolve(file);
    const before = fs.readFileSync(abs, 'utf8');
    const after = apply(before);
    if (after === before) {
        console.log('already applied: ' + file);
    } else {
        fs.writeFileSync(abs, after, 'utf8');
        console.log('patched: ' + file);
    }
}
