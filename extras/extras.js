/* ============================================================================
   وحدة الإضافات (Extras) — ميزات جديدة معزولة تماماً عن منطق البيع والحفظ
   ----------------------------------------------------------------------------
   قواعد حاكمة:
   - لا تعديل على أي دالة بيع/حفظ/ترحيل قائمة، ولا على شكل بياناتها.
   - كل بيانات الوحدة في مفتاح واحد مستقل: localStorage['xExtras'].
   - أي فشل داخل الوحدة لا يُسقط التطبيق (كل نقطة دخول داخل try/catch).
   - الدوال النقية (x*) قابلة للاختبار في Node بدون DOM.
   ========================================================================== */
(function () {
  'use strict';

  var ROOT = (typeof window !== 'undefined') ? window : globalThis;
  var XKEY = 'xExtras';
  var XVER = 1;

  /* ─────────────────────────── أدوات عامة ─────────────────────────── */

  function xNum(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function xRound(n, d) { var p = Math.pow(10, d == null ? 2 : d); return Math.round(xNum(n) * p) / p; }
  function xMoney(n) { return xNum(n).toFixed(2); }
  function xUid(prefix) { return (prefix || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function xToday() { var d = new Date(); d.setHours(0, 0, 0, 0); return d; }
  function xIsoDay(d) {
    var x = (d instanceof Date) ? d : new Date(d);
    if (isNaN(x.getTime())) return '';
    var m = ('0' + (x.getMonth() + 1)).slice(-2);
    var day = ('0' + x.getDate()).slice(-2);
    return x.getFullYear() + '-' + m + '-' + day;
  }
  function xEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // تمرير معرّف داخل onclick="..." بأمان: اقتباس مفرد داخلي مع هروب
  function xJs(v) {
    return "'" + String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/</g, '\\u003c') + "'";
  }
  function xDaysBetween(a, b) {
    var d1 = new Date(a), d2 = new Date(b);
    if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return NaN;
    d1.setHours(0, 0, 0, 0); d2.setHours(0, 0, 0, 0);
    return Math.round((d2 - d1) / 86400000);
  }
  function xNorm(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function xDigits(s) { return String(s == null ? '' : s).replace(/\D+/g, ''); }

  /* ───────────────────────── قراءة بيانات التطبيق ─────────────────────────
     نقرأ من localStorage فقط (قراءة صافية) — نفس المصدر الذي يكتبه saveData().
     لا نلمس أي مصفوفة في الذاكرة لأنها داخل نطاق إغلاق لا نصل إليه بأمان. */

  function xStorage() {
    try { return (typeof localStorage !== 'undefined') ? localStorage : null; } catch (e) { return null; }
  }
  function xRead(key, fallback) {
    var st = xStorage();
    if (!st) return fallback;
    try {
      var raw = st.getItem(key);
      if (raw == null || raw === '') return fallback;
      var v = JSON.parse(raw);
      return (v == null) ? fallback : v;
    } catch (e) { return fallback; }
  }
  function xReadArr(key) { var v = xRead(key, []); return Array.isArray(v) ? v : []; }
  function xReadObj(key) { var v = xRead(key, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }

  function xAppData() {
    return {
      products: xReadArr('products'),
      merchants: xReadArr('merchants'),
      transactions: xReadArr('transactions'),
      installments: xReadArr('installments'),
      arabonSales: xReadArr('arabonSales'),
      accounts: xReadArr('accounts'),
      stockMovements: xReadArr('stockMovements'),
      auditLog: xReadArr('auditLog')
    };
  }

  /* ───────────────────────── حالة الوحدة والتخزين ───────────────────────── */

  function xDefaults() {
    return {
      v: XVER,
      updatedAt: '',
      productMeta: {},        // { [productId]: {barcode, reorder, taxRate, trackImei} }
      deviceUnits: [],        // وحدات IMEI
      creditLimits: {},       // { [merchantId]: رقم }
      branches: [],           // [{id,name,active}]
      branchOf: {},           // { [txId]: branchId }
      bankRecs: [],           // مطابقات التسوية البنكية
      periodCloses: [],       // فترات مقفلة + لقطة نتيجة + قيد إقفال مقترح
      tax: { enabled: false, rate: 14, inclusive: false, note: '' },
      transfers: [],          // سندات تحويل بين المخازن
      waLog: {},              // { [installmentId|dueDate]: iso }
      auditSeals: [],         // أختام سجل التدقيق
      handledConflicts: [],   // تعارضات عولجت يدوياً
      settings: { reminderDays: 7, warrantyAlertDays: 30 }
    };
  }

  var XMEM = null;

  function xData() {
    if (XMEM) return XMEM;
    var base = xDefaults();
    var raw = null;
    try { var st = xStorage(); raw = st ? st.getItem(XKEY) : null; } catch (e) { raw = null; }
    var loaded = null;
    if (raw) { try { loaded = JSON.parse(raw); } catch (e) { loaded = null; } }
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) { XMEM = base; return XMEM; }
    // دمج آمن مع الافتراضيات: أي مفتاح جديد يظهر تلقائياً للنسخ القديمة
    Object.keys(base).forEach(function (k) {
      if (loaded[k] === undefined || loaded[k] === null) loaded[k] = base[k];
    });
    ['productMeta', 'creditLimits', 'branchOf', 'waLog', 'tax', 'settings'].forEach(function (k) {
      if (!loaded[k] || typeof loaded[k] !== 'object' || Array.isArray(loaded[k])) loaded[k] = base[k];
    });
    ['deviceUnits', 'branches', 'bankRecs', 'transfers', 'auditSeals', 'handledConflicts', 'periodCloses'].forEach(function (k) {
      if (!Array.isArray(loaded[k])) loaded[k] = [];
    });
    loaded.v = XVER;
    XMEM = loaded;
    return XMEM;
  }

  function xSave() {
    var d = xData();
    d.updatedAt = new Date().toISOString();
    try {
      var st = xStorage();
      if (st) st.setItem(XKEY, JSON.stringify(d));
    } catch (e) {
      try { xToast('تعذر حفظ بيانات الإضافات: ' + (e && e.message ? e.message : e), 'error'); } catch (e2) { }
    }
    return d;
  }

  function xToast(msg, type) {
    try {
      if (typeof ROOT.showToast === 'function') { ROOT.showToast(msg, type || 'success'); return; }
    } catch (e) { }
    try { if (typeof ROOT.alert === 'function') ROOT.alert(msg); } catch (e2) { }
  }

  /* ───────────────────── 1) سلسلة أختام سجل التدقيق ─────────────────────
     لا نعدّل logAudit() إطلاقاً. نختم بصمة تراكمية على أول N سطر، ونحتفظ
     بعددها في الختم. أي تعديل/حذف لسطر داخل النطاق المخزّم يغيّر البصمة. */

  function xHash32(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function xAuditFingerprint(e) {
    e = e || {};
    return [e.id, e.ts, e.action, e.entity, e.ref, e.detail].join('|');
  }

  function xSealLog(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var h = '00000000';
    for (var i = 0; i < list.length; i++) h = xHash32(h + '#' + xAuditFingerprint(list[i]));
    return {
      count: list.length,
      seal: h,
      lastTs: list.length ? (list[list.length - 1].ts || '') : ''
    };
  }

  function xVerifySeal(entries, seal) {
    var list = Array.isArray(entries) ? entries : [];
    if (!seal || typeof seal.count !== 'number') return { ok: false, reason: 'no_seal', count: list.length };
    if (seal.count > list.length) {
      return { ok: false, reason: 'entries_removed', sealedCount: seal.count, count: list.length, expected: seal.seal, actual: null };
    }
    var cur = xSealLog(list.slice(0, seal.count));
    return {
      ok: cur.seal === seal.seal,
      reason: cur.seal === seal.seal ? 'ok' : 'tampered',
      sealedCount: seal.count,
      count: list.length,
      added: list.length - seal.count,
      expected: seal.seal,
      actual: cur.seal
    };
  }

  /* ─────────────────── 2) تدقيق انحراف المخزون المشتق ─────────────────── */

  function xStockOf(productId, movements) {
    var q = 0;
    (Array.isArray(movements) ? movements : []).forEach(function (m) {
      if (!m || String(m.productId) !== String(productId)) return;
      var n = xNum(m.qty);
      if (m.type === 'in') q += n;
      else if (m.type === 'out') q -= n;
      else if (m.type === 'adjustment') q += n;
    });
    return xRound(q, 3);
  }

  function xStockDrift(products, movements) {
    var out = [];
    (Array.isArray(products) ? products : []).forEach(function (p) {
      if (!p) return;
      var mine = (Array.isArray(movements) ? movements : []).filter(function (m) { return m && String(m.productId) === String(p.id); });
      if (!mine.length) return; // صنف بلا حركات: رصيده الافتتاحي غير قابل للتحقق
      var computed = xStockOf(p.id, movements);
      var stored = xNum(p.stock);
      var diff = xRound(stored - computed, 3);
      if (Math.abs(diff) > 0.001) {
        out.push({ productId: p.id, name: p.name || '', stored: stored, computed: computed, diff: diff, movements: mine.length });
      }
    });
    return out;
  }

  function xOrphanRefs(data) {
    var d = data || {};
    var pIds = {}, mIds = {}, iIds = {}, aIds = {};
    (d.products || []).forEach(function (p) { if (p) pIds[String(p.id)] = 1; });
    (d.merchants || []).forEach(function (m) { if (m) mIds[String(m.id)] = 1; });
    (d.installments || []).forEach(function (i) { if (i) iIds[String(i.id)] = 1; });
    (d.arabonSales || []).forEach(function (a) { if (a) aIds[String(a.id)] = 1; });
    var issues = [];
    (d.transactions || []).forEach(function (t) {
      if (!t) return;
      if (t.productId && !pIds[String(t.productId)]) issues.push({ kind: 'حركة', id: t.id, missing: 'صنف ' + t.productId });
      if (t.instId && !iIds[String(t.instId)]) issues.push({ kind: 'حركة', id: t.id, missing: 'عقد ' + t.instId });
      if (t.arabonId && !aIds[String(t.arabonId)]) issues.push({ kind: 'حركة', id: t.id, missing: 'عربون ' + t.arabonId });
    });
    (d.installments || []).forEach(function (i) {
      if (!i) return;
      if (i.productId && !pIds[String(i.productId)]) issues.push({ kind: 'عقد', id: i.id, missing: 'صنف ' + i.productId });
      if (i.merchantId && !mIds[String(i.merchantId)]) issues.push({ kind: 'عقد', id: i.id, missing: 'عميل ' + i.merchantId });
    });
    return issues;
  }

  /* ───────────────────────── 3) حد الائتمان ───────────────────────── */

  function xOutstanding(installments, arabonSales) {
    var map = {};
    (Array.isArray(installments) ? installments : []).forEach(function (i) {
      if (!i || i.isPaid) return;
      var k = String(i.merchantId);
      map[k] = xNum(map[k]) + xNum(i.remainingBalance);
    });
    (Array.isArray(arabonSales) ? arabonSales : []).forEach(function (a) {
      if (!a || a.isPaid) return;
      var k = String(a.merchantId);
      map[k] = xNum(map[k]) + xNum(a.remainingAmount);
    });
    Object.keys(map).forEach(function (k) { map[k] = xRound(map[k], 2); });
    return map;
  }

  function xCreditStatus(limit, outstanding, extra) {
    var lim = xNum(limit), out = xNum(outstanding), add = xNum(extra);
    if (lim <= 0) return { status: 'none', allowed: true, used: out, remaining: null, percent: null };
    var after = out + add;
    var pct = xRound((after / lim) * 100, 1);
    var status = after > lim ? 'over' : (pct >= 80 ? 'near' : 'ok');
    return { status: status, allowed: after <= lim, used: xRound(after, 2), remaining: xRound(lim - after, 2), percent: pct, limit: lim };
  }

  /* ───────────────────────── 4) الضريبة ───────────────────────── */

  function xTaxBreakdown(netOrGross, rate, inclusive) {
    var v = xNum(netOrGross), r = xNum(rate);
    if (r <= 0) return { net: xRound(v, 2), tax: 0, gross: xRound(v, 2), rate: 0 };
    if (inclusive) {
      var net = v / (1 + r / 100);
      return { net: xRound(net, 2), tax: xRound(v - net, 2), gross: xRound(v, 2), rate: r };
    }
    var tax = v * r / 100;
    return { net: xRound(v, 2), tax: xRound(tax, 2), gross: xRound(v + tax, 2), rate: r };
  }

  /* ───────────────────── 5) التسوية البنكية: CSV والمطابقة ───────────────────── */

  function xParseAmount(raw) {
    if (raw == null) return NaN;
    var s = String(raw).trim();
    if (!s) return NaN;
    var neg = /^\(.*\)$/.test(s) || /^-/.test(s);
    s = s.replace(/[()]/g, '').replace(/[^\d.,-]/g, '');
    // 1.234,56 (أوروبي) أو 1,234.56 (أمريكي) — الفاصل الأخير يحدد العشري إن تبعه 1-2 رقم
    if (s.indexOf(',') > -1 && s.indexOf('.') > -1) {
      var lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
      var tail = (lastDot > lastComma) ? (s.length - lastDot - 1) : (s.length - lastComma - 1);
      if (tail === 1 || tail === 2) {
        if (lastDot > lastComma) s = s.replace(/,/g, '');
        else s = s.replace(/\./g, '').replace(',', '.');
      } else {
        s = s.replace(/[.,]/g, ''); // كل الفواصل آلاف (مثل رمز عملة بنقطة + 1,000)
      }
    } else if ((s.match(/,/g) || []).length === 1 && /,\d{1,2}$/.test(s)) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
    s = s.replace(/^[.,]+|[.,]+$/g, '');
    var n = parseFloat(s);
    if (!isFinite(n)) return NaN;
    return neg ? -Math.abs(n) : n;
  }

  function xParseDate(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) {
      return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    }
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) {
      var y = m[3].length === 2 ? ('20' + m[3]) : m[3];
      return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    }
    var d = new Date(s);
    return isNaN(d.getTime()) ? '' : xIsoDay(d);
  }

  function xSplitCsvLine(line, delim) {
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') {
        if (q && line.charAt(i + 1) === '"') { cur += '"'; i++; }
        else q = !q;
      } else if (ch === delim && !q) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  function xParseBankCsv(text) {
    var rows = [];
    var lines = String(text == null ? '' : text).split(/\r?\n/).filter(function (l) { return String(l).trim() !== ''; });
    if (!lines.length) return rows;
    var delim = ',';
    var counts = { ',': 0, ';': 0, '\t': 0 };
    lines.slice(0, 5).forEach(function (l) { Object.keys(counts).forEach(function (d) { counts[d] += (l.split(d).length - 1); }); });
    Object.keys(counts).forEach(function (d) { if (counts[d] > counts[delim]) delim = d; });

    var head = xSplitCsvLine(lines[0], delim).map(function (c) { return xNorm(c); });
    var dateIdx = -1, amtIdx = -1, descIdx = -1;
    head.forEach(function (c, i) {
      if (dateIdx < 0 && /(تاريخ|date|يوم)/.test(c)) dateIdx = i;
      if (amtIdx < 0 && /(مبلغ|قيمه|amount|value|مدين|دائن|debit|credit)/.test(c)) amtIdx = i;
      if (descIdx < 0 && /(بيان|وصف|تفاصيل|desc|detail|note|ملاحظ)/.test(c)) descIdx = i;
    });
    var hasHeader = dateIdx > -1 || amtIdx > -1;
    var start = hasHeader ? 1 : 0;

    for (var li = start; li < lines.length; li++) {
      var cells = xSplitCsvLine(lines[li], delim);
      var date = '', amount = NaN, desc = '';
      if (hasHeader) {
        date = xParseDate(cells[dateIdx]);
        amount = xParseAmount(cells[amtIdx]);
        desc = descIdx > -1 ? String(cells[descIdx] || '').trim() : '';
        if (isNaN(amount) && amtIdx > -1) {
          // بعض الكشوف تفصل مدين/دائن في عمودين
          for (var ci = 0; ci < cells.length; ci++) {
            if (ci === dateIdx) continue;
            var v = xParseAmount(cells[ci]);
            if (!isNaN(v) && v !== 0) { amount = v; break; }
          }
        }
      } else {
        date = xParseDate(cells[0]);
        var nums = [];
        cells.forEach(function (c, i) { var v = xParseAmount(c); if (!isNaN(v) && i > 0) nums.push({ i: i, v: v }); });
        if (nums.length) { amount = nums[nums.length - 1].v; }
        desc = cells.slice(1).filter(function (c) { return isNaN(xParseAmount(c)); }).join(' ').trim();
      }
      if (!date || !isFinite(amount)) continue;
      rows.push({ date: date, amount: xRound(amount, 2), desc: desc, raw: lines[li] });
    }
    return rows;
  }

  function xMatchBank(txs, rows, opts) {
    var o = opts || {};
    var tolAmount = o.tolAmount == null ? 1 : xNum(o.tolAmount);
    var tolDays = o.tolDays == null ? 3 : xNum(o.tolDays);
    var pairs = [], usedRows = {}, usedTx = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r, ri) {
      if (!r || isNaN(r.amount)) return;
      var best = null;
      (Array.isArray(txs) ? txs : []).forEach(function (t) {
        if (!t || usedTx[String(t.id)]) return;
        var amt = xNum(t.amount);
        var diff = Math.abs(Math.abs(amt) - Math.abs(xNum(r.amount)));
        if (diff > tolAmount) return;
        var dd = Math.abs(xDaysBetween(r.date, t.date));
        if (!isFinite(dd) || dd > tolDays) return;
        var score = 100 - dd * 5 - diff * 10;
        if (!best || score > best.score) best = { tx: t, score: score, days: dd, diff: diff };
      });
      if (best) {
        usedRows[ri] = 1; usedTx[String(best.tx.id)] = 1;
        pairs.push({ rowIndex: ri, row: r, txId: best.tx.id, tx: best.tx, score: xRound(best.score, 1), days: best.days });
      }
    });
    var unmatchedRows = (Array.isArray(rows) ? rows : []).filter(function (r, i) { return !usedRows[i]; });
    var unmatchedTxs = (Array.isArray(txs) ? txs : []).filter(function (t) { return t && !usedTx[String(t.id)]; });
    return { pairs: pairs, unmatchedRows: unmatchedRows, unmatchedTxs: unmatchedTxs };
  }

  /* ─────────────────── 6) الباركود والحد الأدنى للمخزون ─────────────────── */

  function xReorderList(products, meta) {
    var m = meta || {};
    var out = [];
    (Array.isArray(products) ? products : []).forEach(function (p) {
      if (!p) return;
      var pm = m[String(p.id)] || {};
      var rp = xNum(pm.reorder);
      if (rp <= 0) return;
      var stock = xNum(p.stock);
      if (stock <= rp) out.push({ productId: p.id, name: p.name || '', stock: stock, reorder: rp, deficit: xRound(rp - stock, 2) });
    });
    return out.sort(function (a, b) { return b.deficit - a.deficit; });
  }

  // جدول Code39 (نمط 3 من 9 بعرض 12 وحدة) — يُطبع كـSVG بلا مكتبات
  var XCODE39 = {
    '0': '101001101101', '1': '110100101011', '2': '101100101011', '3': '110110010101',
    '4': '101001101011', '5': '110100110101', '6': '101100110101', '7': '101001011011',
    '8': '110100101101', '9': '101100101101',
    'A': '110101001011', 'B': '101101001011', 'C': '110110100101', 'D': '101011001011',
    'E': '110101100101', 'F': '101101100101', 'G': '101010011011', 'H': '110101001101',
    'I': '101101001101', 'J': '101011001101', 'K': '110101010011', 'L': '101101010011',
    'M': '110110101001', 'N': '101011010011', 'O': '110101101001', 'P': '101101101001',
    'Q': '101010110011', 'R': '110101011001', 'S': '101101011001', 'T': '101011011001',
    'U': '110010101011', 'V': '100110101011', 'W': '110011010101', 'X': '100101101011',
    'Y': '110010110101', 'Z': '100110110101',
    '-': '100101011011', '.': '110010101101', ' ': '100110101101', '$': '100100100101',
    '/': '100100101001', '+': '100101001001', '%': '101001001001', '*': '100101101101'
  };

  function xCode39Svg(text, opts) {
    var o = opts || {};
    var height = o.height || 44;
    var unit = o.unit || 2;
    var raw = String(text == null ? '' : text).toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '');
    if (!raw) return '';
    var bits = XCODE39['*'] + '0'; // فاصل ضيق بين الرموز
    for (var i = 0; i < raw.length; i++) {
      var pat = XCODE39[raw.charAt(i)];
      if (!pat) continue;
      bits += pat + '0';
    }
    bits += XCODE39['*'];
    var width = bits.length * unit;
    var rects = '';
    for (var j = 0; j < bits.length; j++) {
      if (bits.charAt(j) !== '1') continue;
      rects += '<rect x="' + (j * unit) + '" y="0" width="' + unit + '" height="' + height + '" fill="#000"/>';
    }
    var label = o.label === false ? '' :
      '<text x="' + (width / 2) + '" y="' + (height + 14) + '" font-family="monospace" font-size="12" text-anchor="middle" fill="#000">' + xEsc(raw) + '</text>';
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + (height + 20) + '" viewBox="0 0 ' + width + ' ' + (height + 20) + '">' +
      '<rect width="100%" height="100%" fill="#fff"/>' + rects + label + '</svg>';
  }

  /* ─────────────────── 7) IMEI والضمان ─────────────────── */

  function xImeiOk(imei) {
    var s = xDigits(imei);
    if (s.length !== 15) return false;
    var sum = 0, dbl = false;
    for (var i = s.length - 1; i >= 0; i--) {
      var d = parseInt(s.charAt(i), 10);
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d; dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  function xWarrantyEnd(soldAtIso, months) {
    var d = new Date(soldAtIso);
    if (isNaN(d.getTime())) return '';
    var m = Math.round(xNum(months));
    if (m <= 0) return xIsoDay(d);
    var day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + m);
    var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return xIsoDay(d);
  }

  function xWarrantyStatus(soldAtIso, months, refIso) {
    if (!soldAtIso) return { status: 'none', label: 'غير مسجّل', end: '' };
    var end = xWarrantyEnd(soldAtIso, months);
    if (!end) return { status: 'none', label: 'غير مسجّل', end: '' };
    var ref = refIso ? new Date(refIso) : new Date();
    var left = xDaysBetween(ref, end);
    if (left < 0) return { status: 'expired', label: 'منتهي منذ ' + Math.abs(left) + ' يوم', end: end, daysLeft: left };
    if (left <= 30) return { status: 'soon', label: 'ينتهي خلال ' + left + ' يوم', end: end, daysLeft: left };
    return { status: 'active', label: 'ساري حتى ' + end, end: end, daysLeft: left };
  }

  /* ─────────────────── 8) تذكيرات الأقساط ─────────────────── */

  function xScheduleOf(inst) {
    if (!inst) return [];
    var sc = inst.schedule || inst.installments || inst.paymentsPlan;
    if (Array.isArray(sc)) {
      return sc.map(function (s) {
        if (s == null) return null;
        if (typeof s === 'string' || typeof s === 'number') return { dueDate: xIsoDay(s), amount: xNum(inst.monthlyAmount), paid: false };
        return {
          dueDate: xIsoDay(s.dueDate || s.date || s.due || ''),
          amount: xNum(s.amount != null ? s.amount : (s.value != null ? s.value : inst.monthlyAmount)),
          paid: !!(s.paid || s.isPaid || s.status === 'paid')
        };
      }).filter(Boolean);
    }
    return [];
  }

  function xReminderList(installments, merchants, todayIso, days) {
    var today = todayIso || xIsoDay(new Date());
    var win = xNum(days);
    var nameOf = {};
    (Array.isArray(merchants) ? merchants : []).forEach(function (m) { if (m) nameOf[String(m.id)] = m.name || ''; });
    var out = [];
    (Array.isArray(installments) ? installments : []).forEach(function (i) {
      if (!i || i.isPaid) return;
      var sc = xScheduleOf(i);
      var unpaid = sc.filter(function (s) { return s && !s.paid && s.dueDate; });
      if (!unpaid.length && xNum(i.remainingBalance) > 0) {
        // عقد بلا جدول: نستخدم أول تاريخ استحقاق والمبلغ الشهري كتقدير واحد
        var due = xIsoDay(i.firstDueDate || i.date || '');
        if (due) unpaid = [{ dueDate: due, amount: xNum(i.monthlyAmount) || xNum(i.remainingBalance), paid: false, estimated: true }];
      }
      unpaid.forEach(function (s) {
        var dd = xDaysBetween(today, s.dueDate);
        if (!isFinite(dd)) return;
        if (dd > win) return;
        out.push({
          instId: i.id, merchantId: i.merchantId,
          name: nameOf[String(i.merchantId)] || ('عميل ' + i.merchantId),
          amount: xRound(s.amount, 2), dueDate: s.dueDate,
          daysLate: -dd, estimated: !!s.estimated,
          totalRemaining: xNum(i.remainingBalance)
        });
      });
    });
    return out.sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : (a.dueDate > b.dueDate ? 1 : 0); });
  }

  function xReminderMessage(tpl, item, extra) {
    var t = String(tpl == null ? '' : tpl);
    var e = extra || {};
    return t
      .replace(/\{الاسم\}/g, item ? (item.name || '') : '')
      .replace(/\{المبلغ\}/g, item ? xMoney(item.amount) : '')
      .replace(/\{التاريخ\}/g, item ? (item.dueDate || '') : '')
      .replace(/\{المتبقي\}/g, item ? xMoney(item.totalRemaining) : '')
      .replace(/\{المحل\}/g, e.shop || '');
  }

  function xWaNumber(phone) {
    var d = xDigits(phone);
    if (!d) return '';
    if (d.indexOf('00') === 0) d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === '0') d = '20' + d.slice(1);
    if (d.length === 10 && d.charAt(0) === '1') d = '20' + d;
    return d;
  }

  /* ─────────────────── 9) التحويل بين المخازن/الفروع ─────────────────── */

  function xValidateTransfer(products, t) {
    var p = (Array.isArray(products) ? products : []).filter(function (x) { return x && String(x.id) === String(t && t.productId); })[0];
    if (!p) return { ok: false, reason: 'product_not_found' };
    var qty = Math.floor(xNum(t && t.qty));
    if (!(qty > 0)) return { ok: false, reason: 'invalid_qty' };
    if (!t || !t.fromBranch || !t.toBranch) return { ok: false, reason: 'missing_branch' };
    if (String(t.fromBranch) === String(t.toBranch)) return { ok: false, reason: 'same_branch' };
    if (xNum(p.stock) < qty) return { ok: false, reason: 'insufficient_stock' };
    return { ok: true, product: p, qty: qty };
  }

  function xBranchStock(movements, branchId) {
    var q = 0;
    (Array.isArray(movements) ? movements : []).forEach(function (m) {
      if (!m || !m.branchId || String(m.branchId) !== String(branchId)) return;
      var n = xNum(m.qty);
      if (m.type === 'in') q += n; else if (m.type === 'out') q -= n; else if (m.type === 'adjustment') q += n;
    });
    return xRound(q, 3);
  }

  /* ─────────────────── 10) ملخص الفرع (بُعد تكلفة) ─────────────────── */

  var X_REVENUE_TYPES = { sell_cash: 1, sell: 1, income: 1 };
  function xBranchSummary(transactions, branchOf, fromIso, toIso) {
    var from = fromIso ? new Date(fromIso) : null;
    var to = toIso ? new Date(toIso) : null;
    if (to) to.setHours(23, 59, 59, 999);
    var res = {};
    var unassigned = { count: 0, revenue: 0, expenses: 0 };
    (Array.isArray(transactions) ? transactions : []).forEach(function (t) {
      if (!t) return;
      var d = new Date(t.date);
      if (isNaN(d.getTime())) return;
      if (from && d < from) return;
      if (to && d > to) return;
      var amt = xNum(t.amount);
      var isRev = !!X_REVENUE_TYPES[t.type];
      var isRefund = t.type === 'sale_return';
      var isExp = t.type === 'expense' && t.sourceType !== 'commission_payout';
      if (!isRev && !isRefund && !isExp) return;
      if (isRefund) amt = -amt;
      var bId = (branchOf || {})[String(t.id)] || '';
      if (!bId) {
        unassigned.count++;
        if (isExp) unassigned.expenses += amt; else unassigned.revenue += amt;
        return;
      }
      if (!res[bId]) res[bId] = { branchId: bId, revenue: 0, expenses: 0, count: 0 };
      res[bId].count++;
      if (isExp) res[bId].expenses += amt; else res[bId].revenue += amt;
    });
    Object.keys(res).forEach(function (k) {
      res[k].revenue = xRound(res[k].revenue, 2);
      res[k].expenses = xRound(res[k].expenses, 2);
      res[k].net = xRound(res[k].revenue - res[k].expenses, 2);
    });
    return { byBranch: res, unassigned: { count: unassigned.count, revenue: xRound(unassigned.revenue, 2), expenses: xRound(unassigned.expenses, 2) } };
  }

  /* ─────────────────── 11) إقفال الفترة وقيود الإقفال ───────────────────
     الوحدة لا ترحّل قيداً تلقائياً. تُنتج قيد إقفال متوازناً للمراجعة/الطباعة،
     وتثبّت لقطة نتيجة الفترة، وتكشف أي سجل بتاريخ يقع داخل فترة مقفلة. */

  function xClosingEntry(totals, retainedName) {
    var t = totals || {};
    var rev = xRound(xNum(t.revenue), 2);
    var cogs = xRound(xNum(t.cogs), 2);
    var exp = xRound(xNum(t.expenses), 2);
    var interest = xRound(xNum(t.interest), 2);
    var commissions = xRound(xNum(t.commissions), 2);
    // نفس معادلة صافي الربح في التطبيق: الإيراد + الفوائد − التكلفة − المصروفات − العمولات
    var net = xRound(rev + interest - cogs - exp - commissions, 2);
    var ret = retainedName || 'الأرباح المحتجزة';
    var lines = [];
    if (rev) lines.push({ account: 'الإيرادات', side: 'debit', debit: rev, credit: 0 });
    if (interest) lines.push({ account: 'أرباح فوائد التقسيط', side: 'debit', debit: interest, credit: 0 });
    if (cogs) lines.push({ account: 'تكلفة المبيعات', side: 'credit', debit: 0, credit: cogs });
    if (exp) lines.push({ account: 'المصروفات', side: 'credit', debit: 0, credit: exp });
    if (commissions) lines.push({ account: 'عمولات الموظفين', side: 'credit', debit: 0, credit: commissions });
    if (net > 0) lines.push({ account: ret, side: 'credit', debit: 0, credit: net });
    else if (net < 0) lines.push({ account: ret, side: 'debit', debit: Math.abs(net), credit: 0 });
    var deb = lines.reduce(function (s, l) { return s + l.debit; }, 0);
    var cre = lines.reduce(function (s, l) { return s + l.credit; }, 0);
    return {
      revenue: rev, cogs: cogs, expenses: exp, interest: interest, commissions: commissions, net: net,
      lines: lines, debit: xRound(deb, 2), credit: xRound(cre, 2),
      balanced: Math.abs(deb - cre) < 0.005
    };
  }

  function xClosedPeriodIssues(transactions, installments, closes) {
    var list = Array.isArray(closes) ? closes : [];
    var out = [];
    function inside(day) {
      if (!day) return null;
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (!c || !c.from || !c.to) continue;
        if (day >= c.from && day <= c.to) return c;
      }
      return null;
    }
    (Array.isArray(transactions) ? transactions : []).forEach(function (t) {
      if (!t) return;
      var day = xIsoDay(t.date);
      var c = inside(day);
      if (c) out.push({ kind: 'حركة', id: t.id, date: day, closeId: c.id || '', type: t.type || '', amount: xNum(t.amount) });
    });
    (Array.isArray(installments) ? installments : []).forEach(function (i) {
      if (!i) return;
      var day = xIsoDay(i.date || i.firstDueDate);
      var c = inside(day);
      if (c) out.push({ kind: 'عقد', id: i.id, date: day, closeId: c.id || '', type: 'installment', amount: xNum(i.purchasePrice) });
    });
    return out;
  }

  /* ─────────────────── 12) البحث الشامل ─────────────────── */

  function xSearchAll(query, data, limit) {
    var q = xNorm(query);
    var max = limit || 6;
    if (q.length < 2) return { groups: [], total: 0 };
    var d = data || {};
    var groups = [];
    function push(name, icon, field, items, map) {
      var hits = [];
      (items || []).forEach(function (it) {
        if (!it || hits.length >= max) return;
        if (xNorm(it[field]).indexOf(q) === -1) return;
        hits.push(map(it));
      });
      if (hits.length) groups.push({ name: name, icon: icon, items: hits });
    }
    push('أصناف', '📦', 'name', d.products, function (p) {
      return { id: p.id, title: p.name || '', sub: 'مخزون: ' + xNum(p.stock) + ' • سعر: ' + xMoney(p.sellPrice) };
    });
    push('عملاء', '👤', 'name', d.merchants, function (m) {
      return { id: m.id, title: m.name || '', sub: m.phone || '' };
    });
    push('حسابات', '🏦', 'name', d.accounts, function (a) {
      return { id: a.id, title: (a.name || '') + (a.code ? ' — ' + a.code : ''), sub: a.type || '' };
    });
    push('عقود تقسيط', '📅', 'id', d.installments, function (i) {
      return { id: i.id, title: 'عقد #' + i.id + ' — ' + (i.productName || ''), sub: 'متبقي: ' + xMoney(i.remainingBalance) + ' • ' + (i.numInstallments || 0) + ' قسط' };
    });
    push('حركات', '💰', 'notes', d.transactions, function (t) {
      return { id: t.id, title: (t.notes || t.type || ''), sub: xMoney(t.amount) + ' • ' + xIsoDay(t.date) };
    });
    push('عربون', '📝', 'id', d.arabonSales, function (a) {
      return { id: a.id, title: 'عربون #' + a.id, sub: 'متبقي: ' + xMoney(a.remainingAmount) };
    });
    // بحث بالهاتف والباركود أيضاً
    var qd = xDigits(query);
    if (qd.length >= 4) {
      var byPhone = (d.merchants || []).filter(function (m) { return m && xDigits(m.phone).indexOf(qd) > -1; }).slice(0, max);
      if (byPhone.length && !groups.some(function (g) { return g.name === 'هاتف'; })) {
        groups.push({
          name: 'هاتف', icon: '📞', items: byPhone.map(function (m) { return { id: m.id, title: m.name || '', sub: m.phone || '' }; })
        });
      }
    }
    var total = groups.reduce(function (s, g) { return s + g.items.length; }, 0);
    return { groups: groups, total: total };
  }

  /* ─────────────────── 12) استعادة آمنة (dry-run) ─────────────────── */

  var X_BACKUP_KEYS = ['products', 'merchants', 'transactions', 'installments', 'merchantSales', 'merchantPayments',
    'merchantPurchases', 'merchantPaymentsOut', 'partners', 'accounts', 'stockMovements', 'arabonSales',
    'employees', 'recurringExpenses', 'auditLog', 'expenseCategories', 'incomeCategories', 'stocktakeSessions', 'voidLog'];

  function xBackupDiff(current, incoming) {
    var cur = current || {}, inc = incoming || {};
    var rows = [], warnings = [], removedTotal = 0, addedTotal = 0;
    X_BACKUP_KEYS.forEach(function (k) {
      var a = Array.isArray(cur[k]) ? cur[k].length : 0;
      var b = Array.isArray(inc[k]) ? inc[k].length : 0;
      var delta = b - a;
      if (delta < 0) removedTotal += -delta;
      if (delta > 0) addedTotal += delta;
      if (a !== b) rows.push({ key: k, current: a, incoming: b, delta: delta });
    });
    if (!Array.isArray(inc.products) || !Array.isArray(inc.transactions) || !Array.isArray(inc.installments)) {
      warnings.push('النسخة لا تحتوي الحقول الجوهرية (products/transactions/installments) — ستُرفض من بوابة الاستعادة.');
    }
    if (removedTotal > 0) {
      warnings.push('النسخة تحذف ' + removedTotal + ' سجلاً مقارنة بالحالي. راجع الجدول قبل المتابعة.');
    }
    var incomingCore = (inc.products || []).length + (inc.transactions || []).length + (inc.installments || []).length;
    if (incomingCore === 0) warnings.push('النسخة فارغة من البيانات الجوهرية — بوابة التطبيق سترفضها.');
    try {
      var orphan = xOrphanRefs({ products: inc.products, merchants: inc.merchants, transactions: inc.transactions, installments: inc.installments, arabonSales: inc.arabonSales });
      if (orphan.length) warnings.push('النسخة تحتوي ' + orphan.length + ' مرجعاً مفقوداً (حد الرفض: 2% من السجلات).');
    } catch (e) { }
    return { rows: rows, warnings: warnings, removedTotal: removedTotal, addedTotal: addedTotal, incomingCore: incomingCore };
  }

  /* ─────────────────── تصدير للاختبارات ─────────────────── */

  var PURE = {
    xNum: xNum, xRound: xRound, xIsoDay: xIsoDay, xDaysBetween: xDaysBetween, xNorm: xNorm,
    xHash32: xHash32, xSealLog: xSealLog, xVerifySeal: xVerifySeal,
    xStockOf: xStockOf, xStockDrift: xStockDrift, xOrphanRefs: xOrphanRefs,
    xOutstanding: xOutstanding, xCreditStatus: xCreditStatus,
    xTaxBreakdown: xTaxBreakdown, xParseAmount: xParseAmount, xParseDate: xParseDate,
    xParseBankCsv: xParseBankCsv, xMatchBank: xMatchBank,
    xReorderList: xReorderList, xCode39Svg: xCode39Svg,
    xImeiOk: xImeiOk, xWarrantyEnd: xWarrantyEnd, xWarrantyStatus: xWarrantyStatus,
    xScheduleOf: xScheduleOf, xReminderList: xReminderList, xReminderMessage: xReminderMessage, xWaNumber: xWaNumber,
    xValidateTransfer: xValidateTransfer, xBranchStock: xBranchStock, xBranchSummary: xBranchSummary,
    xClosingEntry: xClosingEntry, xClosedPeriodIssues: xClosedPeriodIssues,
    xSearchAll: xSearchAll, xBackupDiff: xBackupDiff,
    defaults: xDefaults, read: xRead, appData: xAppData,
    data: xData, save: xSave, reload: function () { XMEM = null; return xData(); }
  };

  ROOT.Extras = Object.assign({}, ROOT.Extras || {}, PURE);

  /* ═════════════════════════════ واجهة المستخدم ═════════════════════════════ */
  if (typeof document === 'undefined') return;

  var UI = {
    tab: 'system',
    bankRows: null,
    bankMatch: null,
    bankText: '',
    sellUnit: null,
    searchQuery: ''
  };

  var TABS = [
    { id: 'system', icon: '🩺', label: 'صحة النظام' },
    { id: 'close', icon: '🔐', label: 'إقفال الفترة' },
    { id: 'bank', icon: '🏦', label: 'التسوية البنكية' },
    { id: 'imei', icon: '📱', label: 'IMEI والضمان' },
    { id: 'credit', icon: '💳', label: 'حدود الائتمان' },
    { id: 'stock', icon: '📦', label: 'الطلب والباركود' },
    { id: 'reminders', icon: '💬', label: 'تذكير الأقساط' },
    { id: 'tax', icon: '🧾', label: 'الضريبة' },
    { id: 'branches', icon: '🏬', label: 'الفروع والتحويلات' },
    { id: 'print', icon: '🖨️', label: 'القوالب' },
    { id: 'restore', icon: '🛡️', label: 'استعادة آمنة' },
    { id: 'search', icon: '🔍', label: 'البحث الشامل' }
  ];

  var XCSS = '' +
    '#xFab{position:fixed;right:16px;bottom:calc(150px + env(safe-area-inset-bottom,0px));z-index:9000;width:52px;height:52px;border-radius:16px;border:1px solid rgba(99,102,241,.45);background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;font-size:22px;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 26px rgba(2,8,23,.35);cursor:pointer;-webkit-tap-highlight-color:transparent;}' +
    '#xFab:active{transform:scale(.94);}' +
    '#xOverlay{position:fixed;inset:0;z-index:9600;display:none;background:rgba(3,7,18,.68);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);}' +
    '#xOverlay.open{display:block;}' +
    '#xOverlay .x-sheet{position:absolute;inset:0;margin:auto;max-width:1000px;height:100%;max-height:100%;display:flex;flex-direction:column;background:var(--background,#f8fafc);color:var(--text-main,#0f172a);}' +
    '@media(min-width:760px){#xOverlay .x-sheet{inset:24px;height:auto;max-height:calc(100% - 48px);border-radius:18px;border:1px solid var(--border,#e2e8f0);box-shadow:0 26px 70px rgba(0,0,0,.45);overflow:hidden;}}' +
    '.x-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--border,#e2e8f0);background:var(--card-bg,#fff);}' +
    '.x-title{flex:1;font-weight:800;font-size:1rem;}' +
    '.x-x{width:36px;height:36px;border-radius:50%;border:none;background:rgba(148,163,184,.18);color:inherit;font-size:1rem;cursor:pointer;}' +
    '.x-tabs{display:flex;gap:6px;overflow-x:auto;padding:10px 12px;border-bottom:1px solid var(--border,#e2e8f0);background:var(--card-bg,#fff);-webkit-overflow-scrolling:touch;}' +
    '.x-chip{flex:0 0 auto;padding:7px 12px;border-radius:999px;border:1px solid var(--border,#e2e8f0);background:transparent;color:inherit;font-size:.8rem;font-family:inherit;cursor:pointer;white-space:nowrap;}' +
    '.x-chip.on{background:var(--primary,#4f46e5);border-color:var(--primary,#4f46e5);color:#fff;font-weight:700;}' +
    '.x-body{flex:1;overflow:auto;padding:14px;}' +
    '.x-card{background:var(--card-bg,#fff);border:1px solid var(--border,#e2e8f0);border-radius:14px;padding:12px;margin-bottom:12px;}' +
    '.x-card h4{margin:0 0 8px;font-size:.9rem;display:flex;align-items:center;gap:6px;}' +
    '.x-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;}' +
    '.x-kpi{background:var(--card-bg,#fff);border:1px solid var(--border,#e2e8f0);border-radius:12px;padding:10px;text-align:center;}' +
    '.x-kpi b{display:block;font-size:1.25rem;}' +
    '.x-kpi span{font-size:.72rem;color:var(--text-muted,#64748b);}' +
    '.x-btn{border:none;border-radius:10px;padding:9px 13px;font-family:inherit;font-size:.82rem;font-weight:700;background:var(--primary,#4f46e5);color:#fff;cursor:pointer;}' +
    '.x-btn.ghost{background:rgba(148,163,184,.16);color:inherit;}' +
    '.x-btn.danger{background:var(--danger,#dc2626);}' +
    '.x-btn.ok{background:var(--success,#059669);}' +
    '.x-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0;}' +
    '.x-in,.x-sel,.x-ta{padding:9px 10px;border-radius:10px;border:1px solid var(--border,#e2e8f0);background:var(--card-bg,#fff);color:inherit;font-family:inherit;font-size:.82rem;max-width:100%;}' +
    '.x-ta{width:100%;min-height:96px;resize:vertical;font-family:monospace;direction:ltr;text-align:left;}' +
    '.x-tbl{width:100%;border-collapse:collapse;font-size:.78rem;}' +
    '.x-tbl th,.x-tbl td{padding:6px 4px;border-bottom:1px solid var(--border,#e2e8f0);text-align:right;vertical-align:top;}' +
    '.x-tbl th{font-size:.72rem;color:var(--text-muted,#64748b);font-weight:700;}' +
    '.x-mut{color:var(--text-muted,#64748b);font-size:.74rem;line-height:1.7;}' +
    '.x-bad{display:inline-block;padding:2px 8px;border-radius:999px;font-size:.7rem;font-weight:700;}' +
    '.x-bad.ok{background:rgba(5,150,105,.15);color:#059669;}' +
    '.x-bad.warn{background:rgba(245,158,11,.18);color:#b45309;}' +
    '.x-bad.err{background:rgba(220,38,38,.15);color:#dc2626;}' +
    '.x-pre{background:rgba(148,163,184,.12);border-radius:10px;padding:8px;font-size:.7rem;direction:ltr;text-align:left;overflow:auto;max-height:180px;white-space:pre-wrap;}' +
    '.x-empty{text-align:center;padding:18px;color:var(--text-muted,#64748b);font-size:.82rem;}';

  function xEl(id) { return document.getElementById(id); }
  function xVal(id) { var el = xEl(id); return el ? el.value : ''; }
  function xChk(id) { var el = xEl(id); return !!(el && el.checked); }
  function xBranchName(id) {
    if (!id) return '—';
    var b = xData().branches.filter(function (x) { return String(x.id) === String(id); })[0];
    return b ? b.name : String(id);
  }
  function xProductName(id) {
    var p = xAppData().products.filter(function (x) { return String(x.id) === String(id); })[0];
    return p ? (p.name || '') : ('#' + id);
  }
  function xAccountName(id) {
    var a = xAppData().accounts.filter(function (x) { return String(x.id) === String(id); })[0];
    return a ? (a.name || '') : String(id || '');
  }

  /* ───────────────────────── الهيكل ───────────────────────── */

  function buildShell() {
    if (xEl('xOverlay')) return;
    var st = document.createElement('style');
    st.id = 'extrasStyles'; st.textContent = XCSS;
    document.head.appendChild(st);

    var fab = document.createElement('div');
    fab.id = 'xFab';
    fab.setAttribute('role', 'button');
    fab.setAttribute('tabindex', '0');
    fab.setAttribute('aria-label', 'مركز الإضافات');
    fab.setAttribute('title', 'مركز الإضافات (Alt+K)');
    fab.textContent = '🧩';
    fab.onclick = function () { open(UI.tab); };
    document.body.appendChild(fab);

    var ov = document.createElement('div');
    ov.id = 'xOverlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = '<div class="x-sheet">' +
      '<div class="x-head"><div class="x-title">🧩 مركز الإضافات</div>' +
      '<button type="button" class="x-x" aria-label="إغلاق" onclick="Extras.close()">✕</button></div>' +
      '<div class="x-tabs" id="xTabs"></div>' +
      '<div class="x-body" id="xBody"></div></div>';
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    document.body.appendChild(ov);

    var tabs = xEl('xTabs');
    tabs.innerHTML = TABS.map(function (t) {
      return '<button type="button" class="x-chip" data-x="' + t.id + '" onclick="Extras.open(\'' + t.id + '\')">' + t.icon + ' ' + t.label + '</button>';
    }).join('');

    // مدخل في قائمة التقارير إن وُجدت
    try {
      var list = document.querySelector('#reports .report-list');
      if (list && !document.getElementById('xNavItem')) {
        var item = document.createElement('div');
        item.className = 'rs-item';
        item.id = 'xNavItem';
        item.innerHTML = '<span>🧩</span> الإضافات (جديد)';
        item.onclick = function () { open('system'); };
        list.appendChild(item);
      }
    } catch (e) { }

    document.addEventListener('keydown', function (ev) {
      if ((ev.altKey || ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'k') {
        ev.preventDefault(); open('search');
      }
      if (ev.key === 'Escape' && UI.open) close();
    });
  }

  var UIOPEN = false;
  function open(tab) {
    buildShell();
    UI.tab = tab || 'system';
    UIOPEN = true;
    var ov = xEl('xOverlay');
    if (ov) ov.classList.add('open');
    try { document.body.style.overflow = 'hidden'; } catch (e) { }
    render();
  }
  function close() {
    UIOPEN = false;
    var ov = xEl('xOverlay');
    if (ov) ov.classList.remove('open');
    try { document.body.style.overflow = ''; } catch (e) { }
  }

  function render() {
    var body = xEl('xBody');
    if (!body) return;
    var tabs = xEl('xTabs');
    if (tabs) {
      Array.prototype.forEach.call(tabs.children, function (c) {
        c.classList.toggle('on', c.getAttribute('data-x') === UI.tab);
      });
    }
    var html = '';
    try {
      if (UI.tab === 'system') html = viewSystem();
      else if (UI.tab === 'close') html = viewClose();
      else if (UI.tab === 'bank') html = viewBank();
      else if (UI.tab === 'imei') html = viewImei();
      else if (UI.tab === 'credit') html = viewCredit();
      else if (UI.tab === 'stock') html = viewStock();
      else if (UI.tab === 'reminders') html = viewReminders();
      else if (UI.tab === 'tax') html = viewTax();
      else if (UI.tab === 'branches') html = viewBranches();
      else if (UI.tab === 'print') html = viewPrint();
      else if (UI.tab === 'restore') html = viewRestore();
      else if (UI.tab === 'search') html = viewSearch();
      else html = '<div class="x-empty">تبويب غير معروف</div>';
    } catch (e) {
      html = '<div class="x-card"><h4>⚠️ خطأ في العرض</h4><div class="x-mut">' + xEsc(e && e.message ? e.message : e) + '</div></div>';
    }
    body.innerHTML = html;
    body.scrollTop = 0;
  }

  /* ───────────────────────── 1) صحة النظام ───────────────────────── */

  function failEntries() {
    var raw = xRead('__phase2SaveFailures', []);
    var arr = [];
    if (Array.isArray(raw)) arr = raw;
    else if (raw && typeof raw === 'object') arr = Object.keys(raw).map(function (k) { return raw[k]; });
    return arr.filter(Boolean).map(function (x) {
      if (typeof x === 'string') return { ts: '', text: x };
      return { ts: x.ts || x.at || x.time || '', text: x.reason || x.message || x.error || JSON.stringify(x).slice(0, 160) };
    });
  }

  function viewSystem() {
    var fail = failEntries();
    var syncFails = xReadArr('syncFailures');
    var outbox = xReadArr('syncOutbox');
    var lastSync = xRead('syncLastAt', '');
    var conflicts = xReadArr('syncConflicts');
    var d = xData();
    var app = xAppData();
    var log = app.auditLog;
    var drift = xStockDrift(app.products, app.stockMovements);
    var orphans = xOrphanRefs({ products: app.products, merchants: app.merchants, transactions: app.transactions, installments: app.installments, arabonSales: app.arabonSales });

    var h = '';
    h += '<div class="x-grid">';
    h += '<div class="x-kpi"><b style="color:' + (fail.length ? '#dc2626' : '#059669') + '">' + fail.length + '</b><span>فشل حفظ مسجّل</span></div>';
    h += '<div class="x-kpi"><b style="color:' + (syncFails.length ? '#dc2626' : '#059669') + '">' + syncFails.length + '</b><span>فشل مزامنة</span></div>';
    h += '<div class="x-kpi"><b>' + outbox.length + '</b><span>عملية بانتظار الرفع</span></div>';
    h += '<div class="x-kpi"><b>' + drift.length + '</b><span>انحراف مخزون</span></div>';
    h += '<div class="x-kpi"><b>' + orphans.length + '</b><span>مرجع مفقود</span></div>';
    h += '<div class="x-kpi"><b>' + log.length + '</b><span>سطر تدقيق</span></div>';
    h += '</div>';

    h += '<div class="x-card"><h4>💾 فشل الحفظ' + (fail.length ? ' <span class="x-bad err">يحتاج مراجعة</span>' : ' <span class="x-bad ok">سليم</span>') + '</h4>';
    if (!fail.length) h += '<div class="x-mut">لا توجد إخفاقات حفظ مسجّلة. هذا يعني أن بوابة IDB وبوابة KV لم ترفض أي عملية.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>الوقت</th><th>السبب</th></tr>';
      fail.slice(-8).reverse().forEach(function (f) {
        h += '<tr><td class="x-mut">' + xEsc(f.ts ? String(f.ts).slice(0, 19).replace('T', ' ') : '—') + '</td><td>' + xEsc(f.text) + '</td></tr>';
      });
      h += '</table>';
    }
    h += '</div>';

    h += '<div class="x-card"><h4>🔄 المزامنة</h4>';
    h += '<div class="x-mut">آخر مزامنة: ' + (lastSync ? xEsc(String(lastSync).slice(0, 19).replace('T', ' ')) : 'لم تتم') +
      ' • بانتظار الرفع: ' + outbox.length + ' • إخفاقات مسجلة: ' + syncFails.length + '</div>';
    if (syncFails.length) {
      h += '<div class="x-pre">' + xEsc(JSON.stringify(syncFails.slice(-3), null, 1)).slice(0, 500) + '</div>';
    }
    h += '<div class="x-mut" style="margin-top:6px">ملاحظة: كشف التعارض لا يعمل إلا إذا سجّلته طبقة المزامنة في <code>syncConflicts</code>. الوحدة تعرض ما هو مسجّل فقط ولا تخترع تعارضاً.</div>';
    h += '</div>';

    h += '<div class="x-card"><h4>⚔️ تعارضات مسجّلة (' + conflicts.length + ')</h4>';
    if (!conflicts.length) h += '<div class="x-mut">لا تعارضات مسجّلة.</div>';
    else {
      conflicts.slice(0, 10).forEach(function (c, i) {
        var id = c.id != null ? c.id : ('c' + i);
        h += '<div style="border-top:1px solid var(--border,#e2e8f0);padding-top:8px;margin-top:8px">';
        h += '<div style="font-size:.8rem;font-weight:700">' + xEsc(c.entity || c.store || 'كيان') + ' #' + xEsc(c.ref || c.recordId || '') + '</div>';
        h += '<div class="x-pre">' + xEsc(JSON.stringify({ local: c.local || c.mine || null, remote: c.remote || c.cloud || null }, null, 1)).slice(0, 600) + '</div>';
        h += '<div class="x-row"><button class="x-btn ghost" onclick="Extras.conflictCopy(' + xJs(id) + ')">📋 نسخ نسخة السحاب</button>' +
          '<button class="x-btn ok" onclick="Extras.conflictHandled(' + xJs(id) + ')">✔️ تعليم كمُعالَج</button></div>';
        h += '</div>';
      });
      if (d.handledConflicts.length) h += '<div class="x-mut" style="margin-top:8px">مُعالَج يدوياً: ' + d.handledConflicts.length + '</div>';
    }
    h += '</div>';

    h += '<div class="x-card"><h4>📦 انحراف المخزون (قراءة فقط)</h4>';
    if (!drift.length) h += '<div class="x-mut">كل صنف له حركات، رصيده المخزّن يطابق مجموع الحركات. ✅</div>';
    else {
      h += '<div class="x-mut" style="margin-bottom:6px">الفرق قد يكون مخزوناً افتتاحياً غير مسجّل كحركة — راجع الجرد قبل أي تصحيح.</div>';
      h += '<table class="x-tbl"><tr><th>الصنف</th><th>مخزّن</th><th>من الحركات</th><th>الفرق</th><th>حركات</th></tr>';
      drift.slice(0, 25).forEach(function (r) {
        h += '<tr><td>' + xEsc(r.name) + '</td><td>' + r.stored + '</td><td>' + r.computed + '</td><td style="color:#dc2626;font-weight:700">' + r.diff + '</td><td class="x-mut">' + r.movements + '</td></tr>';
      });
      h += '</table>';
      if (typeof ROOT.openReportDetail === 'function') {
        h += '<div class="x-row"><button class="x-btn ghost" onclick="Extras.go(\'tabStocktake\')">🔢 فتح الجرد</button></div>';
      }
    }
    h += '</div>';

    h += '<div class="x-card"><h4>🔗 مراجع مفقودة</h4>';
    if (!orphans.length) h += '<div class="x-mut">لا حركة أو عقد يشير إلى كيان محذوف. ✅</div>';
    else {
      h += '<table class="x-tbl"><tr><th>النوع</th><th>المعرّف</th><th>المفقود</th></tr>';
      orphans.slice(0, 25).forEach(function (o) {
        h += '<tr><td>' + xEsc(o.kind) + '</td><td class="x-mut">' + xEsc(o.id) + '</td><td>' + xEsc(o.missing) + '</td></tr>';
      });
      h += '</table>';
      if (orphans.length > 25) h += '<div class="x-mut">+ ' + (orphans.length - 25) + ' أخرى</div>';
    }
    h += '</div>';

    h += '<div class="x-card"><h4>🔒 ختم سجل التدقيق</h4>';
    h += '<div class="x-mut">ختم تراكمي على أول N سطر. أي تعديل أو حذف داخل النطاق المخزّم يغيّر البصمة ويظهر ⚠️.</div>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.sealNow()">🔒 ختم الآن (' + log.length + ' سطر)</button>' +
      '<button class="x-btn ghost" onclick="Extras.verifySeals()">🔍 تحقق من كل الأختام</button></div>';
    if (!d.auditSeals.length) h += '<div class="x-mut">لا أختام بعد.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>#</th><th>الوقت</th><th>الأسطر</th><th>الحالة</th></tr>';
      d.auditSeals.slice(-10).reverse().forEach(function (s, i) {
        var v = UI.sealResults && UI.sealResults[s.id];
        var badge = !v ? '<span class="x-bad warn">لم يُتحقق</span>' : (v.ok ? '<span class="x-bad ok">مطابق</span>' : '<span class="x-bad err">مُعدَّل</span>');
        h += '<tr><td class="x-mut">' + (d.auditSeals.length - i) + '</td><td class="x-mut">' + xEsc(String(s.ts || '').slice(0, 19).replace('T', ' ')) + '</td><td>' + s.count + '</td><td>' + badge + '</td></tr>';
      });
      h += '</table>';
      if (UI.sealResults) {
        var bad = Object.keys(UI.sealResults).filter(function (k) { return !UI.sealResults[k].ok; });
        if (bad.length) h += '<div class="x-mut" style="color:#dc2626;margin-top:6px">⚠️ ' + bad.length + ' ختم لا يطابق السجل الحالي. راجع سجل التدقيق.</div>';
        else h += '<div class="x-mut" style="color:#059669;margin-top:6px">✅ كل الأختام مطابقة.</div>';
      }
    }
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 1ب) إقفال الفترة ───────────────────────── */

  function xPeriodTotals(from, to) {
    try {
      var BL = ROOT.BusinessLogic;
      if (BL && typeof BL.computeIncomeStatement === 'function') {
        var r = BL.computeIncomeStatement({ from: from, to: to });
        return {
          revenue: xNum(r.revenue), cogs: xNum(r.cogs), expenses: xNum(r.expenses),
          interest: xNum(r.interestProfit), commissions: xNum(r.totalCommissions), net: xNum(r.netProfit)
        };
      }
    } catch (e) { }
    // احتياطي: حساب مباشر من الحركات
    var rev = 0, exp = 0;
    xAppData().transactions.forEach(function (t) {
      if (!t) return;
      var day = xIsoDay(t.date);
      if (day < from || day > to) return;
      if (t.type === 'sell_cash' || t.type === 'sell' || t.type === 'income') rev += xNum(t.amount);
      if (t.type === 'sale_return') rev -= xNum(t.amount);
      if (t.type === 'expense' && t.sourceType !== 'commission_payout') exp += xNum(t.amount);
    });
    return { revenue: rev, cogs: 0, expenses: exp, interest: 0, commissions: 0, net: rev - exp };
  }

  function xPrevMonthRange() {
    var now = new Date();
    var first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    var last = new Date(now.getFullYear(), now.getMonth(), 0);
    return { from: xIsoDay(first), to: xIsoDay(last) };
  }

  function viewClose() {
    var app = xAppData();
    var d = xData();
    var def = xPrevMonthRange();
    var from = UI.closeFrom || def.from;
    var to = UI.closeTo || def.to;
    var h = '';
    h += '<div class="x-card"><h4>🔐 إقفال فترة وقيد الإقفال</h4>';
    h += '<div class="x-mut">الوحدة لا ترحّل أي قيد تلقائياً ولا تعدّل ميزان التطبيق: تُنتج <b>قيد إقفال متوازناً</b> للمراجعة والطباعة، وتثبّت لقطة نتيجة الفترة، ثم تكشف أي سجل بتاريخ يقع داخل فترة مقفلة.</div>';
    h += '<div class="x-row"><input id="xCloseFrom" class="x-in" type="date" value="' + xEsc(from) + '" style="width:160px">' +
      '<span class="x-mut">←</span><input id="xCloseTo" class="x-in" type="date" value="' + xEsc(to) + '" style="width:160px">' +
      '<button class="x-btn" onclick="Extras.closePreview()">👁️ معاينة الإقفال</button></div>';
    if (UI.closePreview) {
      var p = UI.closePreview;
      h += '<div class="x-grid" style="margin:8px 0">' +
        '<div class="x-kpi"><b>' + xMoney(p.entry.revenue) + '</b><span>الإيراد</span></div>' +
        '<div class="x-kpi"><b>' + xMoney(p.entry.cogs) + '</b><span>التكلفة</span></div>' +
        '<div class="x-kpi"><b>' + xMoney(p.entry.expenses) + '</b><span>المصروفات</span></div>' +
        '<div class="x-kpi"><b style="color:' + (p.entry.net < 0 ? '#dc2626' : '#059669') + '">' + xMoney(p.entry.net) + '</b><span>صافي الفترة</span></div></div>';
      h += '<table class="x-tbl"><tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr>';
      p.entry.lines.forEach(function (l) {
        h += '<tr><td>' + xEsc(l.account) + '</td><td>' + (l.debit ? xMoney(l.debit) : '—') + '</td><td>' + (l.credit ? xMoney(l.credit) : '—') + '</td></tr>';
      });
      h += '<tr style="font-weight:800"><td>الإجمالي</td><td>' + xMoney(p.entry.debit) + '</td><td>' + xMoney(p.entry.credit) + '</td></tr></table>';
      h += '<div class="x-row">' + (p.entry.balanced
        ? '<span class="x-bad ok">✅ القيد متوازن</span>'
        : '<span class="x-bad err">⚠️ القيد غير متوازن</span>') +
        '<button class="x-btn ok" onclick="Extras.closeCommit()">🔒 تثبيت الإقفال</button>' +
        '<button class="x-btn ghost" onclick="Extras.closePrintPreview()">🖨️ طباعة قيد الإقفال</button></div>';
      h += '<div class="x-mut">الفترة ' + xEsc(p.from) + ' ← ' + xEsc(p.to) + '</div>';
    }
    h += '</div>';

    h += '<div class="x-card"><h4>📚 فترات مقفلة (' + d.periodCloses.length + ')</h4>';
    if (!d.periodCloses.length) h += '<div class="x-empty">لا فترات مقفلة بعد.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>الفترة</th><th>الصافي</th><th>ثُبّت في</th><th></th></tr>';
      d.periodCloses.slice().reverse().forEach(function (c) {
        h += '<tr><td class="x-mut">' + xEsc(c.from) + ' ← ' + xEsc(c.to) + '</td><td>' + xMoney(c.totals && c.totals.net) + '</td>' +
          '<td class="x-mut">' + xEsc(String(c.at || '').slice(0, 16).replace('T', ' ')) + '</td>' +
          '<td><button class="x-btn ghost" onclick="Extras.closePrint(' + xJs(c.id) + ')">🖨️</button>' +
          ' <button class="x-btn ghost" onclick="Extras.closeRemove(' + xJs(c.id) + ')">🗑️</button></td></tr>';
      });
      h += '</table>';
    }
    h += '</div>';

    var issues = xClosedPeriodIssues(app.transactions, app.installments, d.periodCloses);
    h += '<div class="x-card"><h4>🕵️ سجلات داخل فترة مقفلة (' + issues.length + ')</h4>';
    if (!issues.length) h += '<div class="x-mut">لا سجل بتاريخ يقع داخل فترة مقفلة. ✅</div>';
    else {
      h += '<div class="x-mut" style="margin-bottom:6px">كشف فقط — لم يُمنع أو يُعدّل أي سجل. راجعها يدوياً قبل إعداد الإقليم النهائي.</div>';
      h += '<table class="x-tbl"><tr><th>النوع</th><th>المعرّف</th><th>التاريخ</th><th>المبلغ</th></tr>';
      issues.slice(0, 25).forEach(function (i) {
        h += '<tr><td>' + xEsc(i.kind) + '</td><td class="x-mut">' + xEsc(i.id) + '</td><td class="x-mut">' + xEsc(i.date) + '</td><td>' + xMoney(i.amount) + '</td></tr>';
      });
      h += '</table>';
      if (issues.length > 25) h += '<div class="x-mut">+ ' + (issues.length - 25) + ' أخرى</div>';
    }
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 2) التسوية البنكية ───────────────────────── */

  function bankAccounts() {
    var acc = xAppData().accounts.filter(function (a) { return a && !a.archived; });
    return acc.filter(function (a) {
      var t = xNorm(a.type || '');
      return /بنك|bank|نقد|خز/.test(t) || acc.length <= 4;
    });
  }

  function viewBank() {
    var accs = bankAccounts();
    var d = xData();
    var h = '';
    h += '<div class="x-card"><h4>🏦 1) اختر الحساب وألصق كشف البنك</h4>';
    h += '<div class="x-row"><select id="xBankAcc" class="x-sel" onchange="Extras.bankPickAcc()">' +
      '<option value="">— الحساب —</option>' +
      accs.map(function (a) { return '<option value="' + xEsc(a.id) + '"' + (String(UI.bankAccount) === String(a.id) ? ' selected' : '') + '>' + xEsc(a.name || a.code || a.id) + '</option>'; }).join('') +
      '</select>';
    h += '<input type="file" accept=".csv,.txt,text/csv" class="x-in" onchange="Extras.bankFile(this)">';
    h += '</div>';
    h += '<textarea id="xBankText" class="x-ta" placeholder="تاريخ,بيان,مبلغ&#10;2026-01-15,تحويل من عميل,5000">' + xEsc(UI.bankText) + '</textarea>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.bankParse()">📥 تحليل الكشف</button>';
    if (UI.bankRows && UI.bankRows.length) h += '<button class="x-btn ghost" onclick="Extras.bankMatch()">🔗 اقترح مطابقة</button>';
    h += '</div>';
    h += '<div class="x-mut">يقبل CSV بفاصلة أو فاصلة منقوطة، مع أو بدون رأس جدول. التواريخ: yyyy-mm-dd أو dd/mm/yyyy.</div>';
    h += '</div>';

    if (UI.bankRows && UI.bankRows.length) {
      var m = UI.bankMatch;
      h += '<div class="x-card"><h4>📄 سطور الكشف (' + UI.bankRows.length + ')</h4>';
      h += '<table class="x-tbl"><tr><th>✓</th><th>التاريخ</th><th>البيان</th><th>المبلغ</th>' + (m ? '<th>مطابقة مقترحة</th>' : '') + '</tr>';
      UI.bankRows.forEach(function (r, i) {
        var pr = m ? m.pairs.filter(function (p) { return p.rowIndex === i; })[0] : null;
        h += '<tr><td><input type="checkbox" id="xbrow_' + i + '"' + (pr ? ' checked' : '') + '></td>' +
          '<td>' + xEsc(r.date) + '</td><td class="x-mut">' + xEsc(r.desc).slice(0, 60) + '</td>' +
          '<td>' + xMoney(r.amount) + '</td>' +
          (m ? '<td>' + (pr ? ('حركة #' + xEsc(pr.txId) + ' ±' + pr.days + ' يوم') : '<span class="x-bad warn">بلا مطابقة</span>') + '</td>' : '') +
          '</tr>';
      });
      h += '</table>';
      if (m) {
        h += '<div class="x-row"><button class="x-btn ok" onclick="Extras.bankConfirm()">✅ تأكيد المطابقات المحددة</button>' +
          '<button class="x-btn ghost" onclick="Extras.bankExportUnmatched()">📎 تصدير غير المطابَق</button></div>';
        h += '<div class="x-mut">مطابقات مقترحة: ' + m.pairs.length + ' • سطور بلا مطابقة: ' + m.unmatchedRows.length + ' • حركات بلا سطر: ' + m.unmatchedTxs.length + '</div>';
      }
      h += '</div>';
    }

    h += '<div class="x-card"><h4>✅ مطابقات مؤكدة (' + d.bankRecs.length + ')</h4>';
    if (!d.bankRecs.length) h += '<div class="x-mut">لا مطابقات محفوظة بعد.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>التاريخ</th><th>الحساب</th><th>حركة</th><th>مبلغ الكشف</th><th></th></tr>';
      d.bankRecs.slice(-20).reverse().forEach(function (r) {
        h += '<tr><td class="x-mut">' + xEsc(r.row && r.row.date) + '</td><td>' + xEsc(xAccountName(r.accountId)) + '</td>' +
          '<td class="x-mut">#' + xEsc(r.txId) + '</td><td>' + xMoney(r.row && r.row.amount) + '</td>' +
          '<td><button class="x-btn ghost" onclick="Extras.bankUndo(' + xJs(r.id) + ')">↩️</button></td></tr>';
      });
      h += '</table>';
    }
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 3) IMEI والضمان ───────────────────────── */

  function viewImei() {
    var app = xAppData();
    var d = xData();
    var h = '';
    h += '<div class="x-card"><h4>➕ إضافة وحدات (IMEI)</h4>';
    h += '<div class="x-row"><select id="xImeiProduct" class="x-sel">' +
      app.products.filter(function (p) { return p && !p.archived; }).map(function (p) { return '<option value="' + xEsc(p.id) + '">' + xEsc(p.name) + '</option>'; }).join('') +
      '</select></div>';
    h += '<textarea id="xImeiList" class="x-ta" placeholder="IMEI واحد في كل سطر (15 رقماً)"></textarea>';
    h += '<div class="x-row"><input id="xImeiCost" class="x-in" type="number" step="0.01" placeholder="تكلفة الوحدة" style="flex:1">' +
      '<input id="xImeiWarranty" class="x-in" type="number" placeholder="ضمان/شهر" value="12" style="width:110px">' +
      '<input id="xImeiDate" class="x-in" type="date" style="width:150px"></div>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.imeiAdd()">💾 إضافة</button>' +
      '<span class="x-mut">توثيقي فقط — لا يُنشئ قيداً محاسبياً ولا يخصم مخزوناً.</span></div>';
    h += '</div>';

    h += '<div class="x-card"><h4>🔎 بحث واستعلام ضمان</h4>';
    h += '<div class="x-row"><input id="xImeiQuery" class="x-in" placeholder="IMEI أو اسم العميل" style="flex:1" value="' + xEsc(UI.imeiQuery || '') + '">' +
      '<button class="x-btn ghost" onclick="Extras.imeiLookup()">🔍</button></div>';
    var q = xNorm(UI.imeiQuery || '');
    var units = d.deviceUnits.slice().reverse().filter(function (u) {
      if (!q) return true;
      return xNorm(u.imei).indexOf(q) > -1 || xNorm(u.customer).indexOf(q) > -1 || xNorm(xProductName(u.productId)).indexOf(q) > -1;
    });
    if (UI.sellUnit) {
      var su = d.deviceUnits.filter(function (u) { return String(u.id) === String(UI.sellUnit); })[0];
      if (su) {
        h += '<div class="x-card" style="background:rgba(99,102,241,.06)"><h4>📤 تسجيل بيع الوحدة ' + xEsc(su.imei) + '</h4>';
        h += '<div class="x-row"><input id="xSellCustomer" class="x-in" placeholder="اسم العميل" style="flex:1">' +
          '<input id="xSellPhone" class="x-in" placeholder="الهاتف" style="width:140px"></div>';
        h += '<div class="x-row"><input id="xSellPrice" class="x-in" type="number" step="0.01" placeholder="سعر البيع" style="flex:1">' +
          '<input id="xSellDate" class="x-in" type="date" value="' + xIsoDay(new Date()) + '" style="width:150px">' +
          '<input id="xSellWarranty" class="x-in" type="number" placeholder="ضمان/شهر" value="' + xNum(su.warrantyMonths || 12) + '" style="width:110px"></div>';
        h += '<div class="x-row"><button class="x-btn ok" onclick="Extras.imeiSellSave()">✅ حفظ البيع</button>' +
          '<button class="x-btn ghost" onclick="Extras.imeiSellCancel()">إلغاء</button></div></div>';
      }
    }
    h += '</div>';

    h += '<div class="x-card"><h4>📱 الوحدات (' + d.deviceUnits.length + ')</h4>';
    if (!units.length) h += '<div class="x-empty">لا وحدات مسجّلة' + (q ? ' تطابق البحث' : '') + '.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>IMEI</th><th>الصنف</th><th>الحالة</th><th>الضمان</th><th></th></tr>';
      units.slice(0, 60).forEach(function (u) {
        var st = u.status === 'sold' ? '<span class="x-bad warn">مُباع</span>' : '<span class="x-bad ok">متاح</span>';
        var w = u.status === 'sold' ? xWarrantyStatus(u.soldAt, u.warrantyMonths, null) : { label: '—' };
        h += '<tr><td style="font-family:monospace">' + xEsc(u.imei) + '</td><td class="x-mut">' + xEsc(xProductName(u.productId)).slice(0, 22) + '</td>' +
          '<td>' + st + (u.customer ? '<div class="x-mut">' + xEsc(u.customer) + '</div>' : '') + '</td>' +
          '<td class="x-mut">' + xEsc(w.label) + '</td>' +
          '<td>' + (u.status === 'sold'
            ? '<button class="x-btn ghost" onclick="Extras.imeiUnsell(' + xJs(u.id) + ')">↩️</button>'
            : '<button class="x-btn ghost" onclick="Extras.imeiSell(' + xJs(u.id) + ')">📤</button>') +
          ' <button class="x-btn ghost" onclick="Extras.imeiDel(' + xJs(u.id) + ')">🗑️</button></td></tr>';
      });
      h += '</table>';
    }
    h += '</div>';

    var soon = d.deviceUnits.filter(function (u) {
      if (u.status !== 'sold') return false;
      var s = xWarrantyStatus(u.soldAt, u.warrantyMonths, null);
      return s.status === 'soon' || s.status === 'expired';
    });
    if (soon.length) {
      h += '<div class="x-card"><h4>⏳ ضمانات تحتاج متابعة (' + soon.length + ')</h4><table class="x-tbl"><tr><th>IMEI</th><th>العميل</th><th>الحالة</th></tr>';
      soon.slice(0, 20).forEach(function (u) {
        var s = xWarrantyStatus(u.soldAt, u.warrantyMonths, null);
        h += '<tr><td style="font-family:monospace">' + xEsc(u.imei) + '</td><td>' + xEsc(u.customer) + '</td><td class="x-mut">' + xEsc(s.label) + '</td></tr>';
      });
      h += '</table></div>';
    }
    return h;
  }

  /* ───────────────────────── 4) حدود الائتمان ───────────────────────── */

  function viewCredit() {
    var app = xAppData();
    var d = xData();
    var outstanding = xOutstanding(app.installments, app.arabonSales);
    var rows = app.merchants.map(function (m) {
      var lim = xNum(d.creditLimits[String(m.id)]);
      var out = xNum(outstanding[String(m.id)]);
      var st = xCreditStatus(lim, out, 0);
      return { m: m, lim: lim, out: out, st: st };
    }).filter(function (r) { return r.lim > 0 || r.out > 0; });
    rows.sort(function (a, b) { return (b.st.percent || 0) - (a.st.percent || 0); });
    var over = rows.filter(function (r) { return r.st.status === 'over'; });

    var h = '';
    if (over.length) {
      h += '<div class="x-card" style="border-color:rgba(220,38,38,.5);background:rgba(220,38,38,.06)"><h4>🚨 تجاوز حد الائتمان (' + over.length + ')</h4><div class="x-mut">' +
        over.map(function (r) { return xEsc(r.m.name) + ' — متجاوز ' + xMoney(Math.abs(r.st.remaining)) + ' ج'; }).join('<br>') + '</div></div>';
    }
    h += '<div class="x-card"><h4>💳 حد الائتمان لكل عميل</h4>';
    h += '<div class="x-mut">المديونية = مجموع المتبقي في عقود التقسيط + متبقي العربون. الحد صفر = بلا حد.</div>';
    h += '<table class="x-tbl"><tr><th>العميل</th><th>الحد</th><th>المديونية</th><th>الاستخدام</th></tr>';
    rows.forEach(function (r) {
      var badge = r.st.status === 'over' ? '<span class="x-bad err">تجاوز</span>' : r.st.status === 'near' ? '<span class="x-bad warn">قريب</span>' : (r.lim ? '<span class="x-bad ok">سليم</span>' : '<span class="x-bad">بلا حد</span>');
      h += '<tr><td>' + xEsc(r.m.name) + (r.m.phone ? '<div class="x-mut">' + xEsc(r.m.phone) + '</div>' : '') + '</td>' +
        '<td><input class="x-in" id="xcl_' + xEsc(r.m.id) + '" type="number" step="100" value="' + (r.lim || '') + '" style="width:100px"></td>' +
        '<td>' + xMoney(r.out) + '</td><td>' + badge + (r.st.percent != null ? ' <span class="x-mut">' + r.st.percent + '%</span>' : '') + '</td></tr>';
    });
    h += '</table>';
    if (!rows.length) h += '<div class="x-empty">لا عملاء لديهم مديونية أو حد ائتمان بعد.</div>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.creditSave()">💾 حفظ الحدود</button>' +
      '<button class="x-btn ghost" onclick="Extras.creditExport()">📎 تصدير CSV</button></div>';
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 5) الطلب والباركود ───────────────────────── */

  function viewStock() {
    var app = xAppData();
    var d = xData();
    var low = xReorderList(app.products, d.productMeta);
    var h = '';
    if (low.length) {
      h += '<div class="x-card" style="border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.07)"><h4>📉 أصناف تحت حد الطلب (' + low.length + ')</h4>' +
        '<div class="x-mut">' + low.slice(0, 12).map(function (l) { return xEsc(l.name) + ' (' + l.stock + '/' + l.reorder + ')'; }).join(' • ') + '</div>' +
        '<div class="x-row"><button class="x-btn" onclick="Extras.purchaseSuggestion()">🖨️ طباعة اقتراح شراء</button></div></div>';
    }
    h += '<div class="x-card"><h4>📦 حد إعادة الطلب والباركود</h4>';
    h += '<div class="x-mut">حد الطلب = أقل كمية مقبولة قبل التنبيه. الباركود يُستخدم في الملصقات والبحث.</div>';
    h += '<div class="x-row"><input id="xStockFilter" class="x-in" placeholder="فلتر بالاسم" style="flex:1" oninput="Extras.stockFilter(this.value)"></div>';
    h += '<table class="x-tbl"><tr><th>الصنف</th><th>مخزون</th><th>حد الطلب</th><th>الباركود</th><th></th></tr>';
    var f = xNorm(UI.stockFilter || '');
    app.products.filter(function (p) { return p && !p.archived && (!f || xNorm(p.name).indexOf(f) > -1); }).slice(0, 80).forEach(function (p) {
      var pm = d.productMeta[String(p.id)] || {};
      h += '<tr><td>' + xEsc(p.name) + '</td><td style="color:' + (xNum(p.stock) <= xNum(pm.reorder) ? '#dc2626' : 'inherit') + '">' + xNum(p.stock) + '</td>' +
        '<td><input class="x-in" id="xrp_' + xEsc(p.id) + '" type="number" min="0" value="' + (pm.reorder || '') + '" style="width:80px"></td>' +
        '<td><input class="x-in" id="xbc_' + xEsc(p.id) + '" value="' + xEsc(pm.barcode || '') + '" style="width:130px" placeholder="EAN/Code39"></td>' +
        '<td><button class="x-btn ghost" onclick="Extras.printLabel(' + xJs(p.id) + ')">🖨️</button></td></tr>';
    });
    h += '</table>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.stockSave()">💾 حفظ</button>' +
      '<button class="x-btn ghost" onclick="Extras.printLabels()">🖨️ طباعة ملصقات الظاهر</button></div>';
    if (typeof ROOT.BarcodeDetector !== 'undefined') {
      h += '<div class="x-row"><button class="x-btn ok" onclick="Extras.scanCamera()">📷 مسح بالكاميرا</button></div>';
    } else {
      h += '<div class="x-mut">المسح بالكاميرا غير مدعوم في هذه النسخة من WebView. استخدم قارئ باركود USB/بلوتوث (يُدخل النص كأنه لوحة مفاتيح) أو ابحث بالكود في البحث الشامل.</div>';
    }
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 6) تذكير الأقساط ───────────────────────── */

  function viewReminders() {
    var app = xAppData();
    var d = xData();
    var days = xNum(d.settings.reminderDays || 7);
    var list = xReminderList(app.installments, app.merchants, xIsoDay(new Date()), days);
    var tpl = d.settings.msgTemplate || 'مرحباً {الاسم}، تذكير ودّي بقسط {المبلغ} ج مستحق بتاريخ {التاريخ}. شكراً لك.';
    var h = '';
    h += '<div class="x-card"><h4>💬 إعداد التذكير</h4>';
    h += '<div class="x-row"><label class="x-mut">نافذة الأيام</label><input id="xRemDays" class="x-in" type="number" min="0" max="90" value="' + days + '" style="width:80px">' +
      '<span class="x-mut">يظهر كل قسط مستحق خلال هذه الأيام أو متأخر.</span></div>';
    h += '<textarea id="xRemTpl" class="x-ta" style="min-height:64px;direction:rtl;text-align:right">' + xEsc(tpl) + '</textarea>';
    h += '<div class="x-mut">المتغيرات: {الاسم} {المبلغ} {التاريخ} {المتبقي}</div>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.remSaveTpl()">💾 حفظ الإعداد</button>' +
      '<button class="x-btn ghost" onclick="Extras.remExport()">📎 تصدير القائمة</button></div></div>';

    h += '<div class="x-card"><h4>📅 المستحقات (' + list.length + ')</h4>';
    if (!list.length) h += '<div class="x-empty">لا أقساط مستحقة في هذه النافذة. 🎉</div>';
    else {
      h += '<table class="x-tbl"><tr><th>✓</th><th>العميل</th><th>الاستحقاق</th><th>المبلغ</th><th>الحالة</th><th></th></tr>';
      list.slice(0, 80).forEach(function (r, i) {
        var st = r.daysLate > 0 ? '<span class="x-bad err">متأخر ' + r.daysLate + ' يوم</span>' : '<span class="x-bad ok">مستحق</span>';
        var key = String(r.instId) + '|' + r.dueDate;
        var sent = d.waLog[key];
        if (sent) st += ' <span class="x-mut">أُرسل ' + xEsc(String(sent).slice(0, 10)) + '</span>';
        h += '<tr><td><input type="checkbox" id="xrem_' + i + '" data-key="' + xEsc(key) + '"></td>' +
          '<td>' + xEsc(r.name) + '</td><td class="x-mut">' + xEsc(r.dueDate) + '</td><td>' + xMoney(r.amount) + (r.estimated ? '<span class="x-mut">*</span>' : '') + '</td>' +
          '<td>' + st + '</td><td><button class="x-btn ghost" onclick="Extras.remSend(' + i + ')">💬 واتساب</button></td></tr>';
      });
      h += '</table>';
      h += '<div class="x-row"><button class="x-btn ok" onclick="Extras.remSendSelected()">💬 إرسال المحدد</button>' +
        '<button class="x-btn ghost" onclick="Extras.remMarkSelected()">✔️ تعليم كمُرسل</button></div>';
      h += '<div class="x-mut">* مبلغ تقديري لأنه لا يوجد جدول أقساط محفوظ للعقد.</div>';
    }
    h += '</div>';
    UI.remList = list;
    return h;
  }

  /* ───────────────────────── 7) الضريبة ───────────────────────── */

  function viewTax() {
    var d = xData();
    var t = d.tax || {};
    var h = '';
    h += '<div class="x-card"><h4>🧾 إعداد الضريبة</h4>';
    h += '<div class="x-row"><label class="x-mut"><input type="checkbox" id="xTaxOn"' + (t.enabled ? ' checked' : '') + '> مفعّلة</label>' +
      '<label class="x-mut"><input type="checkbox" id="xTaxInc"' + (t.inclusive ? ' checked' : '') + '> الأسعار شاملة الضريبة</label></div>';
    h += '<div class="x-row"><input id="xTaxRate" class="x-in" type="number" step="0.1" value="' + xNum(t.rate || 14) + '" style="width:100px"><span class="x-mut">نسبة الضريبة %</span></div>';
    h += '<div class="x-row"><button class="x-btn" onclick="Extras.taxSave()">💾 حفظ</button></div>';
    h += '<div class="x-mut">الوحدة لا تعدّل أسعار الأصناف ولا القيود. الحساب تقديري من إيراد الفترة.</div></div>';

    var period = UI.taxMonth || xIsoDay(new Date()).slice(0, 7);
    var from = period + '-01';
    var dt = new Date(from); dt.setMonth(dt.getMonth() + 1); dt.setDate(0);
    var to = xIsoDay(dt);
    var rev = null;
    try {
      if (ROOT.BusinessLogic && typeof ROOT.BusinessLogic.computeIncomeStatement === 'function') {
        var r = ROOT.BusinessLogic.computeIncomeStatement({ from: from, to: to });
        if (r && isFinite(r.revenue)) rev = xNum(r.revenue);
      }
    } catch (e) { rev = null; }
    if (rev == null) {
      rev = 0;
      xAppData().transactions.forEach(function (tx) {
        if (!tx) return;
        var day = xIsoDay(tx.date);
        if (day < from || day > to) return;
        if (tx.type === 'sell_cash' || tx.type === 'sell' || tx.type === 'income') rev += xNum(tx.amount);
        if (tx.type === 'sale_return') rev -= xNum(tx.amount);
      });
    }
    var b = xTaxBreakdown(rev, xNum(t.rate || 14), !!t.inclusive);
    h += '<div class="x-card"><h4>📊 تقدير الضريبة للفترة</h4>';
    h += '<div class="x-row"><input id="xTaxMonth" class="x-in" type="month" value="' + period + '" onchange="Extras.taxMonth(this.value)"></div>';
    h += '<div class="x-grid">' +
      '<div class="x-kpi"><b>' + xMoney(b.net) + '</b><span>صافي الإيراد</span></div>' +
      '<div class="x-kpi"><b style="color:#b45309">' + xMoney(b.tax) + '</b><span>الضريبة التقديرية</span></div>' +
      '<div class="x-kpi"><b>' + xMoney(b.gross) + '</b><span>الإجمالي شامل الضريبة</span></div>' +
      '</div>';
    h += '<div class="x-mut">الفترة ' + from + ' ← ' + to + ' • المصدر: ' + (rev != null ? 'محرك قائمة الدخل' : 'حساب مباشر') + '. راجع محاسبك قبل التقديم.</div>';
    h += '<div class="x-row"><button class="x-btn ghost" onclick="Extras.taxExport()">📎 تصدير CSV</button></div>';
    h += '</div>';
    return h;
  }

  /* ───────────────────────── 8) الفروع والتحويلات ───────────────────────── */

  function viewBranches() {
    var app = xAppData();
    var d = xData();
    var h = '';
    h += '<div class="x-card"><h4>🏬 الفروع / مراكز التكلفة</h4>';
    h += '<div class="x-row"><input id="xBrName" class="x-in" placeholder="اسم الفرع" style="flex:1">' +
      '<button class="x-btn" onclick="Extras.branchAdd()">➕ إضافة</button></div>';
    if (!d.branches.length) h += '<div class="x-empty">لا فروع بعد. أضف فرعاً ثم عيّن الحركات إليه.</div>';
    else {
      h += '<table class="x-tbl"><tr><th>الفرع</th><th>الحالة</th><th></th></tr>';
      d.branches.forEach(function (b) {
        h += '<tr><td>' + xEsc(b.name) + '</td><td>' + (b.active === false ? '<span class="x-bad">موقوف</span>' : '<span class="x-bad ok">نشط</span>') + '</td>' +
          '<td><button class="x-btn ghost" onclick="Extras.branchToggle(' + xJs(b.id) + ')">' + (b.active === false ? '▶️' : '⏸️') + '</button> ' +
          '<button class="x-btn ghost" onclick="Extras.branchRename(' + xJs(b.id) + ')">✏️</button></td></tr>';
      });
      h += '</table>';
    }
    h += '</div>';

    if (d.branches.length) {
      var period = UI.brMonth || xIsoDay(new Date()).slice(0, 7);
      var from = period + '-01';
      var dt = new Date(from); dt.setMonth(dt.getMonth() + 1); dt.setDate(0);
      var sum = xBranchSummary(app.transactions, d.branchOf, from, xIsoDay(dt));
      h += '<div class="x-card"><h4>📊 ملخص الفروع — ' + period + '</h4>';
      h += '<div class="x-row"><input id="xBrMonth" class="x-in" type="month" value="' + period + '" onchange="Extras.brMonth(this.value)"></div>';
      h += '<table class="x-tbl"><tr><th>الفرع</th><th>إيراد</th><th>مصروف</th><th>صافي</th><th>حركات</th></tr>';
      Object.keys(sum.byBranch).forEach(function (k) {
        var r = sum.byBranch[k];
        h += '<tr><td>' + xEsc(xBranchName(k)) + '</td><td>' + xMoney(r.revenue) + '</td><td>' + xMoney(r.expenses) + '</td><td style="font-weight:700;color:' + (r.net < 0 ? '#dc2626' : '#059669') + '">' + xMoney(r.net) + '</td><td class="x-mut">' + r.count + '</td></tr>';
      });
      h += '</table>';
      h += '<div class="x-mut">حركات غير معيّنة: ' + sum.unassigned.count + ' (إيراد ' + xMoney(sum.unassigned.revenue) + ' / مصروف ' + xMoney(sum.unassigned.expenses) + ')</div>';
      h += '</div>';

      h += '<div class="x-card"><h4>🔗 تعيين فرع للحركات</h4>';
      h += '<div class="x-row"><select id="xBrBulk" class="x-sel">' + d.branches.map(function (b) { return '<option value="' + xEsc(b.id) + '">' + xEsc(b.name) + '</option>'; }).join('') + '</select>' +
        '<input id="xBrBulkFrom" class="x-in" type="date" style="width:150px"><input id="xBrBulkTo" class="x-in" type="date" style="width:150px">' +
        '<button class="x-btn" onclick="Extras.branchBulkAssign()">تعيين للفترة</button></div>';
      h += '<table class="x-tbl"><tr><th>التاريخ</th><th>الحركة</th><th>المبلغ</th><th>الفرع</th></tr>';
      app.transactions.slice(-30).reverse().forEach(function (t) {
        h += '<tr><td class="x-mut">' + xEsc(xIsoDay(t.date)) + '</td><td class="x-mut">' + xEsc(String(t.notes || t.type || '').slice(0, 34)) + '</td><td>' + xMoney(t.amount) + '</td>' +
          '<td><select class="x-sel" onchange="Extras.branchAssign(' + xJs(t.id) + ',this.value)">' +
          '<option value="">—</option>' + d.branches.map(function (b) { return '<option value="' + xEsc(b.id) + '"' + (String(d.branchOf[String(t.id)]) === String(b.id) ? ' selected' : '') + '>' + xEsc(b.name) + '</option>'; }).join('') +
          '</select></td></tr>';
      });
      h += '</table></div>';

      h += '<div class="x-card"><h4>🔁 تحويل بين المخازن</h4>';
      h += '<div class="x-row"><select id="xTrFrom" class="x-sel">' + d.branches.map(function (b) { return '<option value="' + xEsc(b.id) + '">' + xEsc(b.name) + '</option>'; }).join('') + '</select>' +
        '<span class="x-mut">→</span><select id="xTrTo" class="x-sel">' + d.branches.map(function (b) { return '<option value="' + xEsc(b.id) + '">' + xEsc(b.name) + '</option>'; }).join('') + '</select></div>';
      h += '<div class="x-row"><select id="xTrProduct" class="x-sel" style="flex:1">' + app.products.filter(function (p) { return p && !p.archived; }).map(function (p) { return '<option value="' + xEsc(p.id) + '">' + xEsc(p.name) + ' (' + xNum(p.stock) + ')</option>'; }).join('') + '</select>' +
        '<input id="xTrQty" class="x-in" type="number" min="1" value="1" style="width:80px">' +
        '<button class="x-btn" onclick="Extras.transferCreate()">🔁 تسجيل التحويل</button></div>';
      h += '<div class="x-mut">يُسجّل حركتي خروج/دخول على نفس الصنف (صافي المخزون الكلي لا يتغيّر) بوسم الفرع لبناء رصيد كل فرع.</div>';
      if (d.transfers.length) {
        h += '<table class="x-tbl"><tr><th>التاريخ</th><th>من</th><th>إلى</th><th>الصنف</th><th>كمية</th><th></th></tr>';
        d.transfers.slice(-15).reverse().forEach(function (t) {
          h += '<tr><td class="x-mut">' + xEsc(t.date) + '</td><td>' + xEsc(xBranchName(t.fromBranch)) + '</td><td>' + xEsc(xBranchName(t.toBranch)) + '</td>' +
            '<td class="x-mut">' + xEsc(xProductName(t.productId)).slice(0, 20) + '</td><td>' + xNum(t.qty) + '</td>' +
            '<td><button class="x-btn ghost" onclick="Extras.transferPrint(' + xJs(t.id) + ')">🖨️</button></td></tr>';
        });
        h += '</table>';
      }
      h += '</div>';
    }
    return h;
  }

  /* ───────────────────────── 9) القوالب ───────────────────────── */

  function viewPrint() {
    var app = xAppData();
    var type = UI.printType || 'invoice';
    var h = '';
    h += '<div class="x-card"><h4>🖨️ طباعة القوالب</h4>';
    h += '<div class="x-row"><select id="xPrintType" class="x-sel" onchange="Extras.printType(this.value)">' +
      '<option value="invoice"' + (type === 'invoice' ? ' selected' : '') + '>فاتورة</option>' +
      '<option value="contract"' + (type === 'contract' ? ' selected' : '') + '>عقد تقسيط</option>' +
      '<option value="statement"' + (type === 'statement' ? ' selected' : '') + '>كشف حساب عميل</option>' +
      '<option value="voucher"' + (type === 'voucher' ? ' selected' : '') + '>سند تحويل</option>' +
      '</select></div>';
    if (type === 'invoice') {
      h += '<div class="x-row"><select id="xPrintId" class="x-sel" style="flex:1">' +
        app.transactions.slice(-60).reverse().map(function (t) { return '<option value="' + xEsc(t.id) + '">#' + xEsc(t.id) + ' — ' + xEsc(String(t.notes || t.type).slice(0, 30)) + ' — ' + xMoney(t.amount) + '</option>'; }).join('') +
        '</select><button class="x-btn" onclick="Extras.printDoc(\'invoice\')">🖨️ طباعة</button></div>';
    } else if (type === 'contract') {
      h += '<div class="x-row"><select id="xPrintId" class="x-sel" style="flex:1">' +
        app.installments.slice(-60).reverse().map(function (i) { return '<option value="' + xEsc(i.id) + '">عقد #' + xEsc(i.id) + ' — ' + xMoney(i.purchasePrice) + ' — ' + (i.numInstallments || 0) + ' قسط</option>'; }).join('') +
        '</select><button class="x-btn" onclick="Extras.printDoc(\'contract\')">🖨️ طباعة</button></div>';
    } else if (type === 'statement') {
      h += '<div class="x-row"><select id="xPrintId" class="x-sel" style="flex:1">' +
        app.merchants.map(function (m) { return '<option value="' + xEsc(m.id) + '">' + xEsc(m.name) + '</option>'; }).join('') +
        '</select><button class="x-btn" onclick="Extras.printDoc(\'statement\')">🖨️ طباعة</button></div>';
    } else {
      h += '<div class="x-row"><select id="xPrintId" class="x-sel" style="flex:1">' +
        xData().transfers.map(function (t) { return '<option value="' + xEsc(t.id) + '">' + xEsc(t.date) + ' — ' + xEsc(xBranchName(t.fromBranch)) + ' → ' + xEsc(xBranchName(t.toBranch)) + '</option>'; }).join('') +
        '</select><button class="x-btn" onclick="Extras.printDoc(\'voucher\')">🖨️ طباعة</button></div>';
    }
    h += '<div class="x-mut">يُفتح قالب مستقل قابل للطباعة أو الحفظ PDF عبر «طباعة ← حفظ كـPDF» في أندرويد.</div></div>';
    return h;
  }

  /* ───────────────────────── 10) استعادة آمنة ───────────────────────── */

  function viewRestore() {
    var h = '';
    h += '<div class="x-card"><h4>🛡️ معاينة قبل الاستعادة (dry-run)</h4>';
    h += '<div class="x-mut">اختر ملف النسخة الاحتياطية. لن يُكتب أي شيء — نعرض الفروق والتحذيرات أولاً، ثم تُكمل عبر بوابة الاستعادة الرسمية (فحص SHA-256 والمراجع).</div>';
    h += '<div class="x-row"><input type="file" accept=".json,application/json" class="x-in" onchange="Extras.restoreFile(this)"></div>';
    if (UI.restoreDiff) {
      var df = UI.restoreDiff;
      h += '<div class="x-grid" style="margin:8px 0">' +
        '<div class="x-kpi"><b style="color:#059669">+' + df.addedTotal + '</b><span>سجلات تُضاف</span></div>' +
        '<div class="x-kpi"><b style="color:' + (df.removedTotal ? '#dc2626' : 'inherit') + '">-' + df.removedTotal + '</b><span>سجلات تُحذف</span></div>' +
        '<div class="x-kpi"><b>' + df.rows.length + '</b><span>مفاتيح مختلفة</span></div></div>';
      if (df.warnings.length) {
        h += '<div class="x-card" style="border-color:rgba(220,38,38,.45);background:rgba(220,38,38,.06)"><h4>⚠️ تحذيرات</h4><div class="x-mut">' + df.warnings.map(xEsc).join('<br>') + '</div></div>';
      } else {
        h += '<div class="x-mut" style="color:#059669">✅ لا تحذيرات: النسخة تحتوي الحقول الجوهرية ولا تحذف سجلات.</div>';
      }
      if (df.rows.length) {
        h += '<table class="x-tbl"><tr><th>المفتاح</th><th>الحالي</th><th>النسخة</th><th>الفرق</th></tr>';
        df.rows.forEach(function (r) {
          h += '<tr><td>' + xEsc(r.key) + '</td><td>' + r.current + '</td><td>' + r.incoming + '</td><td style="color:' + (r.delta < 0 ? '#dc2626' : '#059669') + '">' + (r.delta > 0 ? '+' : '') + r.delta + '</td></tr>';
        });
        h += '</table>';
      }
      h += '<div class="x-row"><button class="x-btn ghost" onclick="Extras.restoreReport()">📎 تنزيل التقرير</button>' +
        (typeof ROOT.restoreBackup === 'function' ? '<button class="x-btn danger" onclick="Extras.restoreProceed()">➡️ متابعة إلى بوابة الاستعادة</button>' : '') + '</div>';
    }
    h += '</div>';
    h += '<div class="x-card"><h4>ℹ️ ملاحظات</h4><div class="x-mut">• بيانات الإضافات (IMEI، حدود الائتمان، الفروع، التسوية البنكية…) في مفتاح مستقل <code>xExtras</code> ولا تتأثر باستعادة نسخة التطبيق، لكن معرّفاتها قد تشير إلى سجلات حُذفت.<br>• استخدم «تصدير الإضافات» من هذا التبويب للاحتفاظ بنسخة منها.</div>' +
      '<div class="x-row"><button class="x-btn ghost" onclick="Extras.extrasExport()">📤 تصدير الإضافات</button>' +
      '<input type="file" accept=".json" class="x-in" onchange="Extras.extrasImport(this)"></div></div>';
    return h;
  }

  /* ───────────────────────── 11) البحث الشامل ───────────────────────── */

  function viewSearch() {
    var app = xAppData();
    var q = UI.searchQuery || '';
    var res = xSearchAll(q, app, 8);
    var h = '';
    h += '<div class="x-card"><h4>🔍 بحث شامل</h4>';
    h += '<div class="x-row"><input id="xSearchInput" class="x-in" style="flex:1" placeholder="اسم صنف، عميل، هاتف، رقم عقد، باركود…" value="' + xEsc(q) + '" oninput="Extras.searchInput(this.value)">';
    h += '</div>';
    h += '<div class="x-mut">الاختصار: Alt+K أو Ctrl+K من أي شاشة.</div>';
    if (q.length >= 2) {
      if (!res.total) h += '<div class="x-empty">لا نتائج لـ «' + xEsc(q) + '»</div>';
      res.groups.forEach(function (g) {
        h += '<div style="margin-top:10px"><div style="font-size:.78rem;font-weight:800;color:var(--text-muted);margin-bottom:4px">' + g.icon + ' ' + g.name + '</div>';
        g.items.forEach(function (it) {
          h += '<div class="x-row" style="justify-content:space-between;border-bottom:1px solid var(--border,#e2e8f0);padding:6px 0">' +
            '<div><div style="font-size:.84rem;font-weight:600">' + xEsc(it.title) + '</div><div class="x-mut">' + xEsc(it.sub) + '</div></div>' +
            '<button class="x-btn ghost" onclick="Extras.searchCopy(' + xJs(it.id) + ')">📋</button></div>';
        });
        h += '</div>';
      });
    }
    h += '</div>';
    return h;
  }

  /* ───────────────────────── الإجراءات ───────────────────────── */

  function failCount24() {
    var now = Date.now();
    return failEntries().filter(function (f) {
      if (!f.ts) return false;
      var t = new Date(f.ts).getTime();
      return isFinite(t) && (now - t) < 86400000;
    }).length;
  }

  ROOT.Extras.open = function (tab) { open(tab); };
  ROOT.Extras.close = close;
  ROOT.Extras.go = function (tab) {
    close();
    try { if (typeof ROOT.openReportDetail === 'function') ROOT.openReportDetail(tab); } catch (e) { }
  };
  ROOT.Extras.closePreview = function () {
    var from = xVal('xCloseFrom') || UI.closeFrom;
    var to = xVal('xCloseTo') || UI.closeTo;
    if (!from || !to || from > to) { xToast('فترة غير صالحة', 'error'); return; }
    UI.closeFrom = from; UI.closeTo = to;
    var totals = xPeriodTotals(from, to);
    UI.closePreview = { from: from, to: to, totals: totals, entry: xClosingEntry(totals) };
    render();
  };
  ROOT.Extras.closeCommit = function () {
    var p = UI.closePreview;
    if (!p) return;
    if (!p.entry.balanced) { xToast('لا يمكن تثبيت قيد غير متوازن', 'error'); return; }
    var d = xData();
    var dup = d.periodCloses.filter(function (c) { return c.from === p.from && c.to === p.to; })[0];
    if (dup) { xToast('هذه الفترة مقفلة مسبقاً', 'error'); return; }
    if (ROOT.confirm && !ROOT.confirm('تثبيت إقفال الفترة ' + p.from + ' ← ' + p.to + '؟ لن يُرحَّل أي قيد تلقائياً.')) return;
    d.periodCloses.push({
      id: xUid('close'), from: p.from, to: p.to, at: new Date().toISOString(),
      totals: p.totals, entry: p.entry
    });
    UI.closePreview = null;
    xSave();
    xToast('ثُبّت إقفال الفترة (لقطة + قيد للمراجعة)');
    render();
  };
  ROOT.Extras.closePrintPreview = function () {
    var p = UI.closePreview;
    if (!p) return;
    xPrintClosing(p);
  };
  ROOT.Extras.closePrint = function (id) {
    var c = xData().periodCloses.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!c) return;
    xPrintClosing(c);
  };
  ROOT.Extras.closeRemove = function (id) {
    if (!ROOT.confirm || !ROOT.confirm('إلغاء تثبيت هذا الإقفال؟ (لن يتأثر أي سجل محاسبي)')) return;
    var d = xData();
    d.periodCloses = d.periodCloses.filter(function (x) { return String(x.id) !== String(id); });
    xSave();
    xToast('أُلغي تثبيت الإقفال');
    render();
  };

  ROOT.Extras.sealNow = function () {
    try {
      var log = xAppData().auditLog;
      var d = xData();
      var s = xSealLog(log);
      d.auditSeals.push({ id: xUid('seal'), ts: new Date().toISOString(), count: s.count, seal: s.seal, lastTs: s.lastTs });
      if (d.auditSeals.length > 30) d.auditSeals = d.auditSeals.slice(-30);
      xSave();
      xToast('تم ختم ' + s.count + ' سطر تدقيق', 'success');
      render();
    } catch (e) { xToast('تعذر الختم: ' + e.message, 'error'); }
  };
  ROOT.Extras.verifySeals = function () {
    try {
      var log = xAppData().auditLog;
      var d = xData();
      UI.sealResults = {};
      d.auditSeals.forEach(function (s) { UI.sealResults[s.id] = xVerifySeal(log, s); });
      var bad = Object.keys(UI.sealResults).filter(function (k) { return !UI.sealResults[k].ok; }).length;
      xToast(bad ? ('⚠️ ' + bad + ' ختم غير مطابق') : '✅ كل الأختام مطابقة', bad ? 'error' : 'success');
      render();
    } catch (e) { xToast('تعذر التحقق: ' + e.message, 'error'); }
  };
  ROOT.Extras.conflictCopy = function (id) {
    try {
      var arr = xReadArr('syncConflicts');
      var c = arr.filter(function (x) { return String(x.id) === String(id); })[0] || arr[0];
      var txt = JSON.stringify((c && (c.remote || c.cloud)) || c || {}, null, 2);
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { xToast('نُسخت نسخة السحاب'); }, function () { xToast('تعذر النسخ', 'error'); });
      else xToast('الحافظة غير متاحة', 'error');
    } catch (e) { xToast('تعذر النسخ', 'error'); }
  };
  ROOT.Extras.conflictHandled = function (id) {
    var d = xData();
    if (d.handledConflicts.indexOf(String(id)) === -1) d.handledConflicts.push(String(id));
    xSave();
    xToast('عُلم كمُعالَج (لا يُحذف من سجل المزامنة)');
    render();
  };

  /* البنك */
  ROOT.Extras.bankPickAcc = function () { UI.bankAccount = xVal('xBankAcc'); };
  ROOT.Extras.bankFile = function (input) {
    var f = input && input.files && input.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      UI.bankText = String(rd.result || '');
      var t = xEl('xBankText'); if (t) t.value = UI.bankText;
      ROOT.Extras.bankParse();
    };
    rd.readAsText(f, 'utf-8');
  };
  ROOT.Extras.bankParse = function () {
    UI.bankText = xVal('xBankText') || UI.bankText;
    UI.bankAccount = xVal('xBankAcc') || UI.bankAccount;
    UI.bankRows = xParseBankCsv(UI.bankText);
    UI.bankMatch = null;
    if (!UI.bankRows.length) xToast('لم أجد سطوراً صالحة في الكشف', 'error');
    render();
  };
  ROOT.Extras.bankMatch = function () {
    var app = xAppData();
    var accId = UI.bankAccount || xVal('xBankAcc');
    var rows = UI.bankRows || [];
    if (!rows.length) { xToast('حلّل الكشف أولاً', 'error'); return; }
    var dates = rows.map(function (r) { return r.date; }).filter(Boolean).sort();
    var from = dates[0] || '';
    var to = dates[dates.length - 1] || '';
    var txs = app.transactions.filter(function (t) {
      if (!t) return false;
      if (accId && String(t.accountId) !== String(accId)) return false;
      var d = xIsoDay(t.date);
      return (!from || d >= from) && (!to || d <= to);
    });
    UI.bankMatch = xMatchBank(txs, rows, { tolAmount: 1, tolDays: 4 });
    xToast('اقتراحات: ' + UI.bankMatch.pairs.length);
    render();
  };
  ROOT.Extras.bankConfirm = function () {
    var d = xData();
    var m = UI.bankMatch;
    if (!m) return;
    var n = 0;
    m.pairs.forEach(function (p) {
      var cb = xEl('xbrow_' + p.rowIndex);
      if (!cb || !cb.checked) return;
      var exists = d.bankRecs.some(function (r) { return String(r.txId) === String(p.txId); });
      if (exists) return;
      d.bankRecs.push({ id: xUid('rec'), accountId: UI.bankAccount || '', txId: p.txId, row: p.row, matchedAt: new Date().toISOString(), score: p.score });
      n++;
    });
    xSave();
    xToast(n ? ('حُفظت ' + n + ' مطابقة') : 'لا مطابقات محددة', n ? 'success' : 'error');
    render();
  };
  ROOT.Extras.bankUndo = function (id) {
    var d = xData();
    d.bankRecs = d.bankRecs.filter(function (r) { return String(r.id) !== String(id); });
    xSave(); render();
  };
  ROOT.Extras.bankExportUnmatched = function () {
    var m = UI.bankMatch;
    if (!m) return;
    var lines = ['date,description,amount'];
    m.unmatchedRows.forEach(function (r) { lines.push([r.date, '"' + String(r.desc).replace(/"/g, '""') + '"', r.amount].join(',')); });
    xDownload('bank-unmatched-' + xIsoDay(new Date()) + '.csv', lines.join('\n'), 'text/csv');
  };

  /* IMEI */
  ROOT.Extras.imeiAdd = function () {
    var d = xData();
    var pid = xVal('xImeiProduct');
    if (!pid) { xToast('اختر الصنف', 'error'); return; }
    var cost = xNum(xVal('xImeiCost'));
    var wm = xNum(xVal('xImeiWarranty')) || 12;
    var date = xVal('xImeiDate') || xIsoDay(new Date());
    var raw = String(xVal('xImeiList') || '').split(/\r?\n/).map(function (s) { return xDigits(s); }).filter(Boolean);
    if (!raw.length) { xToast('ألصق IMEI واحداً على الأقل', 'error'); return; }
    var added = 0, dup = 0, bad = 0;
    raw.forEach(function (imei) {
      if (d.deviceUnits.some(function (u) { return u.imei === imei; })) { dup++; return; }
      if (!xImeiOk(imei)) { bad++; return; }
      d.deviceUnits.push({ id: xUid('u'), imei: imei, productId: pid, status: 'in_stock', cost: cost, warrantyMonths: wm, purchasedAt: date, createdAt: new Date().toISOString() });
      added++;
    });
    xSave();
    var t = xEl('xImeiList'); if (t) t.value = '';
    xToast('أُضيف ' + added + (dup ? ' • مكرر ' + dup : '') + (bad ? ' • غير صالح ' + bad : ''), added ? 'success' : 'error');
    render();
  };
  ROOT.Extras.imeiLookup = function () {
    UI.imeiQuery = xVal('xImeiQuery');
    render();
  };
  ROOT.Extras.imeiSell = function (id) { UI.sellUnit = String(id); render(); };
  ROOT.Extras.imeiSellCancel = function () { UI.sellUnit = null; render(); };
  ROOT.Extras.imeiSellSave = function () {
    var d = xData();
    var u = d.deviceUnits.filter(function (x) { return String(x.id) === String(UI.sellUnit); })[0];
    if (!u) return;
    var name = String(xVal('xSellCustomer') || '').trim();
    if (!name) { xToast('اسم العميل مطلوب', 'error'); return; }
    u.status = 'sold';
    u.customer = name;
    u.phone = String(xVal('xSellPhone') || '').trim();
    u.salePrice = xNum(xVal('xSellPrice'));
    u.soldAt = xVal('xSellDate') || xIsoDay(new Date());
    u.warrantyMonths = xNum(xVal('xSellWarranty')) || u.warrantyMonths || 12;
    UI.sellUnit = null;
    xSave();
    xToast('سُجّل بيع الوحدة — ضمان حتى ' + xWarrantyEnd(u.soldAt, u.warrantyMonths));
    render();
  };
  ROOT.Extras.imeiUnsell = function (id) {
    var d = xData();
    var u = d.deviceUnits.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!u) return;
    u.status = 'in_stock'; u.customer = ''; u.phone = ''; u.salePrice = 0; u.soldAt = '';
    xSave(); render();
  };
  ROOT.Extras.imeiDel = function (id) {
    var d = xData();
    if (!ROOT.confirm || !ROOT.confirm('حذف الوحدة من السجل؟')) return;
    d.deviceUnits = d.deviceUnits.filter(function (x) { return String(x.id) !== String(id); });
    xSave(); render();
  };

  /* الائتمان */
  ROOT.Extras.creditSave = function () {
    var d = xData();
    var app = xAppData();
    var n = 0;
    app.merchants.forEach(function (m) {
      var el = xEl('xcl_' + m.id);
      if (!el) return;
      var v = xNum(el.value);
      if (v > 0) { d.creditLimits[String(m.id)] = v; n++; } else delete d.creditLimits[String(m.id)];
    });
    xSave();
    xToast('حُفظت ' + n + ' حد ائتمان');
    render();
  };
  ROOT.Extras.creditExport = function () {
    var app = xAppData(), d = xData();
    var out = xOutstanding(app.installments, app.arabonSales);
    var lines = ['merchant,phone,limit,outstanding,percent,status'];
    app.merchants.forEach(function (m) {
      var lim = xNum(d.creditLimits[String(m.id)]), o = xNum(out[String(m.id)]);
      if (!lim && !o) return;
      var s = xCreditStatus(lim, o, 0);
      lines.push([m.name, m.phone || '', lim, o, s.percent == null ? '' : s.percent, s.status].join(','));
    });
    xDownload('credit-limits-' + xIsoDay(new Date()) + '.csv', lines.join('\n'), 'text/csv');
  };

  /* المخزون */
  ROOT.Extras.stockFilter = function (v) { UI.stockFilter = v; render(); };
  ROOT.Extras.stockSave = function () {
    var d = xData();
    var app = xAppData();
    var n = 0;
    app.products.forEach(function (p) {
      var rp = xEl('xrp_' + p.id), bc = xEl('xbc_' + p.id);
      if (!rp && !bc) return;
      var meta = d.productMeta[String(p.id)] || {};
      if (rp) { var r = xNum(rp.value); if (r > 0) meta.reorder = r; else delete meta.reorder; }
      if (bc) { var b = String(bc.value || '').trim(); if (b) meta.barcode = b; else delete meta.barcode; }
      if (Object.keys(meta).length) { d.productMeta[String(p.id)] = meta; n++; }
      else delete d.productMeta[String(p.id)];
    });
    xSave();
    xToast('حُفظت بيانات ' + n + ' صنف');
    render();
  };
  ROOT.Extras.printLabel = function (pid) {
    var p = xAppData().products.filter(function (x) { return String(x.id) === String(pid); })[0];
    if (!p) return;
    var meta = xData().productMeta[String(pid)] || {};
    var code = meta.barcode || String(p.id);
    xPrintHtml('ملصق ' + p.name, '<div style="display:flex;flex-wrap:wrap;gap:12px">' + xLabelBlock(p, code) + '</div>');
  };
  ROOT.Extras.printLabels = function () {
    var d = xData();
    var f = xNorm(UI.stockFilter || '');
    var list = xAppData().products.filter(function (p) { return p && !p.archived && (!f || xNorm(p.name).indexOf(f) > -1); }).slice(0, 40);
    if (!list.length) { xToast('لا أصناف للطباعة', 'error'); return; }
    var html = list.map(function (p) {
      var meta = d.productMeta[String(p.id)] || {};
      return xLabelBlock(p, meta.barcode || String(p.id));
    }).join('');
    xPrintHtml('ملصقات الأسعار', '<div style="display:flex;flex-wrap:wrap;gap:12px">' + html + '</div>');
  };
  ROOT.Extras.purchaseSuggestion = function () {
    var low = xReorderList(xAppData().products, xData().productMeta);
    if (!low.length) { xToast('لا أصناف تحت الحد', 'error'); return; }
    var rows = low.map(function (l) {
      return '<tr><td>' + xEsc(l.name) + '</td><td>' + l.stock + '</td><td>' + l.reorder + '</td><td style="font-weight:700">' + l.deficit + '</td></tr>';
    }).join('');
    xPrintHtml('اقتراح شراء', '<h3>اقتراح شراء — ' + xIsoDay(new Date()) + '</h3>' +
      '<table><thead><tr><th>الصنف</th><th>المخزون</th><th>حد الطلب</th><th>المطلوب شراؤه</th></tr></thead><tbody>' + rows + '</tbody></table>');
  };
  ROOT.Extras.scanCamera = function () {
    try {
      var Det = ROOT.BarcodeDetector;
      var det = new Det({ formats: ['code_39', 'ean_13', 'code_128', 'qr_code'] });
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { xToast('الكاميرا غير متاحة', 'error'); return; }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
        var v = document.createElement('video');
        v.setAttribute('playsinline', '');
        v.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:9900;background:#000';
        v.srcObject = stream; v.play();
        document.body.appendChild(v);
        var stop = function () {
          try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
          v.remove();
        };
        var tick = function () {
          det.detect(v).then(function (codes) {
            if (codes && codes.length) {
              var val = codes[0].rawValue;
              stop();
              UI.searchQuery = val; UI.tab = 'search'; render();
              xToast('قُرئ: ' + val);
            } else setTimeout(tick, 250);
          }).catch(function () { setTimeout(tick, 400); });
        };
        v.addEventListener('click', stop);
        setTimeout(tick, 400);
        xToast('اضغط على الصورة لإلغاء المسح');
      }, function () { xToast('تعذر الوصول للكاميرا', 'error'); });
    } catch (e) { xToast('المسح غير مدعوم', 'error'); }
  };

  /* التذكيرات */
  ROOT.Extras.remSaveTpl = function () {
    var d = xData();
    d.settings.reminderDays = xNum(xVal('xRemDays'));
    d.settings.msgTemplate = String(xVal('xRemTpl') || '');
    xSave(); xToast('حُفظ إعداد التذكير'); render();
  };
  ROOT.Extras.remSend = function (i) {
    var r = (UI.remList || [])[i];
    if (!r) return;
    var app = xAppData();
    var m = app.merchants.filter(function (x) { return String(x.id) === String(r.merchantId); })[0];
    var phone = xWaNumber(m && m.phone);
    if (!phone) { xToast('لا يوجد هاتف صالح للعميل', 'error'); return; }
    var msg = xReminderMessage(xData().settings.msgTemplate || '', r, {});
    ROOT.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(msg), '_blank');
    var d = xData();
    d.waLog[String(r.instId) + '|' + r.dueDate] = new Date().toISOString();
    xSave();
    xToast('فُتح واتساب وسُجّل الإرسال');
    render();
  };
  ROOT.Extras.remSendSelected = function () {
    var list = UI.remList || [];
    var app = xAppData();
    var picked = [];
    list.forEach(function (r, i) { if (xChk('xrem_' + i)) picked.push(r); });
    if (!picked.length) { xToast('حدّد قسطاً واحداً على الأقل', 'error'); return; }
    if (picked.length > 5 && !ROOT.confirm('سيُفتح ' + picked.length + ' رابط واتساب. قد يمنع المتصفح بعضها. متابعة؟')) return;
    var d = xData();
    picked.forEach(function (r, k) {
      setTimeout(function () {
        var m = app.merchants.filter(function (x) { return String(x.id) === String(r.merchantId); })[0];
        var phone = xWaNumber(m && m.phone);
        if (!phone) return;
        var msg = xReminderMessage(d.settings.msgTemplate || '', r, {});
        try { ROOT.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(msg), '_blank'); } catch (e) { }
        d.waLog[String(r.instId) + '|' + r.dueDate] = new Date().toISOString();
        xSave();
        if (k === picked.length - 1) render();
      }, k * 600);
    });
  };
  ROOT.Extras.remMarkSelected = function () {
    var list = UI.remList || [];
    var d = xData();
    var n = 0;
    list.forEach(function (r, i) {
      if (!xChk('xrem_' + i)) return;
      d.waLog[String(r.instId) + '|' + r.dueDate] = new Date().toISOString();
      n++;
    });
    xSave(); xToast('عُلم ' + n + ' كمرسل'); render();
  };
  ROOT.Extras.remExport = function () {
    var list = UI.remList || [];
    var lines = ['customer,dueDate,amount,daysLate,remaining'];  
    list.forEach(function (r) { lines.push([r.name, r.dueDate, r.amount, r.daysLate, r.totalRemaining].join(',')); });
    xDownload('reminders-' + xIsoDay(new Date()) + '.csv', lines.join('\n'), 'text/csv');
  };

  /* الضريبة */
  ROOT.Extras.taxSave = function () {
    var d = xData();
    d.tax = { enabled: xChk('xTaxOn'), inclusive: xChk('xTaxInc'), rate: xNum(xVal('xTaxRate')), note: '' };
    xSave(); xToast('حُفظ إعداد الضريبة'); render();
  };
  ROOT.Extras.taxMonth = function (v) { UI.taxMonth = v; render(); };
  ROOT.Extras.taxExport = function () {
    var d = xData();
    var period = UI.taxMonth || xIsoDay(new Date()).slice(0, 7);
    var from = period + '-01';
    var dt = new Date(from); dt.setMonth(dt.getMonth() + 1); dt.setDate(0);
    var to = xIsoDay(dt);
    var rev = 0;
    try { rev = xNum(ROOT.BusinessLogic.computeIncomeStatement({ from: from, to: to }).revenue); } catch (e) { rev = 0; }
    var b = xTaxBreakdown(rev, xNum(d.tax.rate), !!d.tax.inclusive);
    xDownload('tax-' + period + '.csv', 'period,net,tax,gross\n' + [period, b.net, b.tax, b.gross].join(','), 'text/csv');
  };

  /* الفروع */
  ROOT.Extras.branchAdd = function () {
    var name = String(xVal('xBrName') || '').trim();
    if (!name) { xToast('اسم الفرع مطلوب', 'error'); return; }
    var d = xData();
    d.branches.push({ id: xUid('br'), name: name, active: true, createdAt: new Date().toISOString() });
    xSave(); xToast('أُضيف الفرع'); render();
  };
  ROOT.Extras.branchToggle = function (id) {
    var d = xData();
    d.branches.forEach(function (b) { if (String(b.id) === String(id)) b.active = b.active === false; });
    xSave(); render();
  };
  ROOT.Extras.branchRename = function (id) {
    var d = xData();
    var b = d.branches.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!b) return;
    var v = ROOT.prompt ? ROOT.prompt('اسم الفرع', b.name) : null;
    if (v == null) return;
    b.name = String(v).trim() || b.name;
    xSave(); render();
  };
  ROOT.Extras.branchAssign = function (txId, branchId) {
    var d = xData();
    if (branchId) d.branchOf[String(txId)] = branchId; else delete d.branchOf[String(txId)];
    xSave();
  };
  ROOT.Extras.brMonth = function (v) { UI.brMonth = v; render(); };
  ROOT.Extras.branchBulkAssign = function () {
    var d = xData();
    var bId = xVal('xBrBulk');
    var from = xVal('xBrBulkFrom'), to = xVal('xBrBulkTo');
    if (!bId) { xToast('اختر الفرع', 'error'); return; }
    var n = 0;
    xAppData().transactions.forEach(function (t) {
      var day = xIsoDay(t.date);
      if (from && day < from) return;
      if (to && day > to) return;
      d.branchOf[String(t.id)] = bId; n++;
    });
    xSave(); xToast('عُيّن ' + n + ' حركة للفرع'); render();
  };
  ROOT.Extras.transferCreate = function () {
    var d = xData();
    var app = xAppData();
    var t = { id: xUid('tr'), date: xIsoDay(new Date()), fromBranch: xVal('xTrFrom'), toBranch: xVal('xTrTo'), productId: xVal('xTrProduct'), qty: xVal('xTrQty') };
    var v = xValidateTransfer(app.products, t);
    if (!v.ok) {
      var msgs = { product_not_found: 'الصنف غير موجود', invalid_qty: 'كمية غير صالحة', missing_branch: 'اختر الفرعين', same_branch: 'الفرعان متطابقان', insufficient_stock: 'المخزون غير كافٍ' };
      xToast(msgs[v.reason] || v.reason, 'error'); return;
    }
    var BL = ROOT.BusinessLogic;
    if (BL && typeof BL.addStockMovement === 'function') {
      try {
        BL.addStockMovement({ productId: v.product.id, productName: v.product.name, type: 'out', qty: v.qty, ref: 'تحويل بين المخازن', sourceType: 'transfer', sourceId: t.id, branchId: t.fromBranch, date: t.date + 'T00:00:00.000Z', notes: 'إلى ' + xBranchName(t.toBranch) });
        BL.addStockMovement({ productId: v.product.id, productName: v.product.name, type: 'in', qty: v.qty, ref: 'تحويل بين المخازن', sourceType: 'transfer', sourceId: t.id, branchId: t.toBranch, date: t.date + 'T00:00:00.000Z', notes: 'من ' + xBranchName(t.fromBranch) });
        if (typeof ROOT.saveData === 'function') ROOT.saveData();
      } catch (e) { xToast('تعذر تسجيل الحركات: ' + e.message, 'error'); return; }
    } else {
      xToast('تم تسجيل المستند فقط (واجهة الحركات غير متاحة)', 'error');
    }
    d.transfers.push({ id: t.id, date: t.date, fromBranch: t.fromBranch, toBranch: t.toBranch, productId: t.productId, qty: v.qty, createdAt: new Date().toISOString() });
    xSave();
    xToast('سُجّل التحويل');
    render();
  };
  ROOT.Extras.transferPrint = function (id) {
    var t = xData().transfers.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!t) return;
    xPrintHtml('سند تحويل', '<h3>سند تحويل مخزون</h3><table><tbody>' +
      '<tr><th>التاريخ</th><td>' + xEsc(t.date) + '</td></tr>' +
      '<tr><th>من</th><td>' + xEsc(xBranchName(t.fromBranch)) + '</td></tr>' +
      '<tr><th>إلى</th><td>' + xEsc(xBranchName(t.toBranch)) + '</td></tr>' +
      '<tr><th>الصنف</th><td>' + xEsc(xProductName(t.productId)) + '</td></tr>' +
      '<tr><th>الكمية</th><td>' + xNum(t.qty) + '</td></tr></tbody></table>');
  };

  /* القوالب والطباعة */
  ROOT.Extras.printType = function (v) { UI.printType = v; render(); };
  ROOT.Extras.printDoc = function (type) {
    var app = xAppData();
    var id = xVal('xPrintId');
    if (type === 'invoice') {
      var t = app.transactions.filter(function (x) { return String(x.id) === String(id); })[0];
      if (!t) return;
      var p = app.products.filter(function (x) { return String(x.id) === String(t.productId); })[0];
      xPrintHtml('فاتورة #' + t.id, xDocHead('فاتورة') +
        '<table><tbody>' +
        '<tr><th>رقم الفاتورة</th><td>' + xEsc(t.id) + '</td><th>التاريخ</th><td>' + xEsc(xIsoDay(t.date)) + '</td></tr>' +
        '<tr><th>العميل/البيان</th><td colspan="3">' + xEsc(t.notes || t.type || '') + '</td></tr>' +
        '<tr><th>الصنف</th><td>' + xEsc(p ? p.name : '—') + '</td><th>الوسيلة</th><td>' + xEsc(xAccountName(t.accountId)) + '</td></tr>' +
        '<tr><th>المبلغ</th><td><b>' + xMoney(t.amount) + ' ج</b></td><th>الخصم</th><td>' + xMoney(t.discount || 0) + ' ج</td></tr>' +
        '</tbody></table>' + xDocSign());
    } else if (type === 'contract') {
      var i = app.installments.filter(function (x) { return String(x.id) === String(id); })[0];
      if (!i) return;
      var m = app.merchants.filter(function (x) { return String(x.id) === String(i.merchantId); })[0];
      var sc = xScheduleOf(i);
      var rows = sc.length ? sc.map(function (s, k) {
        return '<tr><td>' + (k + 1) + '</td><td>' + xEsc(s.dueDate) + '</td><td>' + xMoney(s.amount) + '</td><td>' + (s.paid ? 'مدفوع' : '—') + '</td></tr>';
      }).join('') : '<tr><td colspan="4">لا جدول محفوظ</td></tr>';
      xPrintHtml('عقد #' + i.id, xDocHead('عقد بيع بالتقسيط') +
        '<table><tbody>' +
        '<tr><th>العميل</th><td>' + xEsc(m ? m.name : '—') + '</td><th>الهاتف</th><td>' + xEsc(m ? (m.phone || '') : '') + '</td></tr>' +
        '<tr><th>قيمة العقد</th><td>' + xMoney(i.purchasePrice) + ' ج</td><th>المقدم</th><td>' + xMoney(i.paidUpfront) + ' ج</td></tr>' +
        '<tr><th>عدد الأقساط</th><td>' + xNum(i.numInstallments) + '</td><th>القسط الشهري</th><td>' + xMoney(i.monthlyAmount) + ' ج</td></tr>' +
        '<tr><th>إجمالي بعد الفوائد</th><td>' + xMoney(i.totalAfterInterest) + ' ج</td><th>المتبقي</th><td>' + xMoney(i.remainingBalance) + ' ج</td></tr>' +
        '</tbody></table><h4>جدول الأقساط</h4>' +
        '<table><thead><tr><th>#</th><th>الاستحقاق</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>' + rows + '</tbody></table>' + xDocSign());
    } else if (type === 'statement') {
      var mm = app.merchants.filter(function (x) { return String(x.id) === String(id); })[0];
      if (!mm) return;
      var list = app.installments.filter(function (x) { return String(x.merchantId) === String(mm.id); });
      var total = list.reduce(function (s, x) { return s + xNum(x.remainingBalance); }, 0);
      var body = list.map(function (x) {
        return '<tr><td>#' + xEsc(x.id) + '</td><td>' + xMoney(x.purchasePrice) + '</td><td>' + xMoney(x.remainingBalance) + '</td><td>' + (x.isPaid ? 'مكتمل' : 'جاري') + '</td></tr>';
      }).join('') || '<tr><td colspan="4">لا عقود</td></tr>';
      xPrintHtml('كشف حساب ' + mm.name, xDocHead('كشف حساب عميل') +
        '<div style="margin-bottom:8px">العميل: <b>' + xEsc(mm.name) + '</b> ' + xEsc(mm.phone || '') + '</div>' +
        '<table><thead><tr><th>العقد</th><th>القيمة</th><th>المتبقي</th><th>الحالة</th></tr></thead><tbody>' + body + '</tbody></table>' +
        '<h4>إجمالي المتبقي: ' + xMoney(total) + ' ج</h4>' + xDocSign());
    }
  };

  /* الاستعادة والإضافات */
  ROOT.Extras.restoreFile = function (input) {
    var f = input && input.files && input.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var inc = JSON.parse(String(rd.result || '{}'));
        var cur = {};
        X_BACKUP_KEYS.forEach(function (k) { var v = xRead(k, null); if (v != null) cur[k] = v; });
        UI.restoreDiff = xBackupDiff(cur, inc);
        UI.restoreRaw = inc;
        render();
      } catch (e) { xToast('ملف غير صالح: ' + e.message, 'error'); }
    };
    rd.readAsText(f, 'utf-8');
  };
  ROOT.Extras.restoreReport = function () {
    var df = UI.restoreDiff;
    if (!df) return;
    var lines = ['key,current,incoming,delta'];
    df.rows.forEach(function (r) { lines.push([r.key, r.current, r.incoming, r.delta].join(',')); });
    lines.push('');
    df.warnings.forEach(function (w) { lines.push('#' + String(w).replace(/,/g, ';')); });
    xDownload('restore-preview-' + xIsoDay(new Date()) + '.csv', lines.join('\n'), 'text/csv');
  };
  ROOT.Extras.restoreProceed = function () {
    if (!UI.restoreDiff) return;
    var hasBlocking = UI.restoreDiff.warnings.some(function (w) { return /فارغة|الجوهرية/.test(w); });
    if (hasBlocking && !ROOT.confirm('التحذيرات تشير إلى نسخة غير صالحة. بوابة الاستعادة سترفضها على الأرجح. متابعة؟')) return;
    close();
    try { ROOT.restoreBackup(); } catch (e) { xToast('تعذر فتح بوابة الاستعادة', 'error'); }
  };
  ROOT.Extras.extrasExport = function () {
    xDownload('extras-' + xIsoDay(new Date()) + '.json', JSON.stringify(xData(), null, 2), 'application/json');
  };
  ROOT.Extras.extrasImport = function (input) {
    var f = input && input.files && input.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var inc = JSON.parse(String(rd.result || '{}'));
        if (!inc || typeof inc !== 'object') throw new Error('صيغة غير صالحة');
        if (!ROOT.confirm('استبدال بيانات الإضافات الحالية بالنسخة المختارة؟')) return;
        XMEM = null;
        try { xStorage().setItem(XKEY, JSON.stringify(inc)); } catch (e) { }
        xToast('استُعيدت بيانات الإضافات');
        render();
      } catch (e) { xToast('ملف غير صالح: ' + e.message, 'error'); }
    };
    rd.readAsText(f, 'utf-8');
  };

  /* البحث */
  ROOT.Extras.searchInput = function (v) {
    UI.searchQuery = String(v || '');
    render();
    var el = xEl('xSearchInput');
    if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { } }
  };
  ROOT.Extras.searchCopy = function (id) {
    try {
      if (navigator.clipboard) navigator.clipboard.writeText(String(id));
      xToast('نُسخ المعرّف ' + id);
    } catch (e) { xToast(String(id)); }
  };

  /* ───────────────────────── أدوات الطباعة ───────────────────────── */

  function xDocHead(title) {
    return '<div style="text-align:center;margin-bottom:10px"><h2 style="margin:0">' + xEsc(title) + '</h2>' +
      '<div style="font-size:12px;color:#555">' + xIsoDay(new Date()) + '</div></div>';
  }
  function xDocSign() {
    return '<div style="display:flex;justify-content:space-between;margin-top:36px;font-size:12px">' +
      '<div>توقيع البائع: __________</div><div>توقيع العميل: __________</div></div>';
  }
  function xLabelBlock(p, code) {
    return '<div style="border:1px solid #ccc;border-radius:8px;padding:6px;width:200px;text-align:center;page-break-inside:avoid">' +
      '<div style="font-size:11px;font-weight:700;margin-bottom:2px">' + xEsc(String(p.name).slice(0, 34)) + '</div>' +
      '<div style="font-size:14px;font-weight:800;margin-bottom:3px">' + xMoney(p.sellPrice) + ' ج</div>' +
      (xCode39Svg(code, { height: 34, unit: 1.4 }) || '<div style="font-size:10px">' + xEsc(code) + '</div>') + '</div>';
  }
  function xPrintHtml(title, body) {
    var w = null;
    try { w = ROOT.open('', '_blank', 'width=900,height=700'); } catch (e) { w = null; }
    if (!w) { xToast('المتصفح منع نافذة الطباعة', 'error'); return; }
    var html = '<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>' + xEsc(title) + '</title>' +
      '<style>body{font-family:Arial,"Segoe UI",sans-serif;padding:18px;color:#111}' +
      'table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}' +
      'th,td{border:1px solid #bbb;padding:6px;text-align:right}' +
      'h3,h4{margin:8px 0}@media print{body{padding:0}}</style></head><body>' + body + '</body></html>';
    try {
      w.document.open(); w.document.write(html); w.document.close();
      setTimeout(function () { try { w.focus(); w.print(); } catch (e) { } }, 350);
    } catch (e) { xToast('تعذر الطباعة', 'error'); }
  }
  function xDownload(name, text, mime) {
    try {
      var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name; a.style.display = 'none';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 800);
    } catch (e) { xToast('تعذر التنزيل', 'error'); }
  }

  function xPrintClosing(c) {
    var e = c.entry || {};
    var rows = (e.lines || []).map(function (l) {
      return '<tr><td>' + xEsc(l.account) + '</td><td>' + (l.debit ? xMoney(l.debit) : '—') + '</td><td>' + (l.credit ? xMoney(l.credit) : '—') + '</td></tr>';
    }).join('');
    xPrintHtml('قيد إقفال ' + c.from + ' ← ' + c.to,
      xDocHead('قيد إقفال فترة') +
      '<div style="margin-bottom:8px">الفترة: <b>' + xEsc(c.from) + ' ← ' + xEsc(c.to) + '</b></div>' +
      '<table><thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead><tbody>' + rows +
      '<tr style="font-weight:800"><td>الإجمالي</td><td>' + xMoney(e.debit) + '</td><td>' + xMoney(e.credit) + '</td></tr></tbody></table>' +
      '<div style="margin-top:8px;font-size:12px">صافي الفترة: ' + xMoney(e.net) + ' ج — ' + (e.balanced ? 'متوازن ✅' : 'غير متوازن ⚠️') + '</div>' +
      '<div style="margin-top:6px;font-size:11px;color:#666">قيد للمراجعة والطباعة — لم يُرحّل آلياً إلى دفتر اليومية.</div>' +
      xDocSign());
  }

  ROOT.Extras.xPrintHtml = xPrintHtml;
  ROOT.Extras.xDownload = xDownload;
  ROOT.Extras.failCount24 = failCount24;

  /* ───────────────────────── الإقلاع ───────────────────────── */
  function boot() {
    try { buildShell(); } catch (e) { }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 400); });
  else setTimeout(boot, 400);
})();
