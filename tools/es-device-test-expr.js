(async function () {
  'use strict';
  var results = [];
  function check(name, ok, detail) {
    results.push({ name: name, pass: !!ok, detail: detail == null ? '' : String(detail) });
  }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmt(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function addMonths(s, n) {
    var p = String(s).split('-').map(Number);
    return fmt(new Date(p[0], p[1] - 1 + n, p[2]));
  }
  function addDays(s, n) {
    var p = String(s).split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    d.setDate(d.getDate() + n);
    return fmt(d);
  }
  function r2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function fmtMoney(n) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function buttonsWith(onclickPart) {
    return Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      return (b.getAttribute('onclick') || '').indexOf(onclickPart) >= 0;
    });
  }

  function contract(o) {
    var months = o.months || 12;
    var principal = o.principal || 12000;
    var upfront = o.paidUpfront || 0;
    var ratePct = o.ratePct == null ? 10 : o.ratePct;
    var total = r2(principal * (1 + ratePct / 100));
    var monthly = r2(total / months);
    var firstDue = o.firstDueDate || '2026-01-15';
    var paidThrough = o.paidThrough || 0;
    var schedule = [];
    var remaining = 0;
    for (var i = 0; i < months; i++) {
      var due = addMonths(firstDue, i);
      var amount = i === months - 1 ? r2(total - monthly * (months - 1)) : monthly;
      var paid = i < paidThrough;
      var paidDate = paid ? (o.late ? addDays(due, 12) : due) : null;
      schedule.push({
        id: 's' + (i + 1), dueDate: due, amountDue: amount,
        isPaid: paid, paidAmount: paid ? amount : 0, paidDate: paidDate
      });
      if (!paid) remaining = r2(remaining + amount);
    }
    return {
      id: o.id, contractNo: o.contractNo, merchantId: 1, productId: 'p1',
      employeeId: 1, deviceName: 'هاتف اختبار', date: '2025-12-15',
      firstDueDate: firstDue, purchasePrice: r2(principal + upfront),
      paidUpfront: upfront, totalAfterInterest: total, monthlyAmount: monthly,
      numInstallments: months, remainingBalance: remaining, schedule: schedule,
      isPaid: !!o.isPaid, contractStatus: o.contractStatus || 'ACTIVE',
      scheduleVersion: o.scheduleVersion || 1,
      settlementBasis: o.settlementBasis || null
    };
  }

  var forbiddenCalls = [];
  var oldFetch = window.fetch;
  var oldOpen = XMLHttpRequest.prototype.open;
  window.fetch = function (u) {
    var s = String(u);
    if (/\/api\/(snapshot|ops)(\?|$)/.test(s)) forbiddenCalls.push(s);
    return oldFetch.apply(this, arguments);
  };
  XMLHttpRequest.prototype.open = function (m, u) {
    var s = String(u);
    if (/\/api\/(snapshot|ops)(\?|$)/.test(s)) forbiddenCalls.push(s);
    return oldOpen.apply(this, arguments);
  };

  var syncBefore = {
    syncEnabled: localStorage.getItem('syncEnabled'),
    syncOutbox: localStorage.getItem('syncOutbox'),
    lastTs: localStorage.getItem('__lastSnapshotPushAt'),
    cursor: localStorage.getItem('syncCursor')
  };
  var baselineCounts = {
    installments: installments.length,
    transactions: transactions.length,
    settlementEvents: settlementEvents.length,
    settlementLedger: settlementLedger.length,
    receiptSeq: receiptSeq,
    auditLog: auditLog.length
  };
  var backup = {
    installments: clone(installments),
    transactions: clone(transactions),
    settlementEvents: clone(settlementEvents),
    settlementLedger: clone(settlementLedger),
    receiptSeq: receiptSeq,
    auditLog: clone(auditLog)
  };

  function add(inst) { installments.push(inst); return inst; }
  function settle(inst, date) {
    var q = esQuote(inst, date);
    if (!q.ok) return { quote: q, result: { success: false, reason: q.reason } };
    return { quote: q, result: esSettle(inst, { date: date, amount: q.final, quote: q }) };
  }
  function evOf(opId) {
    return settlementEvents.find(function (e) { return e && e.opId === opId; });
  }
  function ledgerFor(opId) {
    return settlementLedger.filter(function (l) { return l && (l.sourceOpId === opId || l.journalId === opId || l.journalId === 'REV-' + opId); });
  }

  try {
    // 1) No late installments
    {
      var c1 = add(contract({ id: 900001, contractNo: 'TEST-ES-1', paidThrough: 5 }));
      var q1 = esQuote(c1, '2026-06-15');
      check('1-1 quote ok', q1.ok, q1.reason || ('final=' + q1.final));
      check('1-2 future interest excluded', q1.ok && q1.futureExcluded > 0 && q1.final < q1.remainingInstallments,
        q1.futureExcluded + ' < ' + q1.remainingInstallments);
      var r1 = settle(c1, '2026-06-15');
      check('1-3 settlement succeeds', r1.result.success, r1.result.reason || r1.result.opId);
      check('1-4 closed status and zero balance', c1.contractStatus === 'CLOSED_EARLY' && c1.remainingBalance === 0);
      check('1-5 cash posted', transactions.some(function (t) {
        return t && t.type === 'payment_in' && Math.abs(t.amount - q1.final) <= 0.01;
      }));
    }

    // 2) Late installments
    {
      var c2 = add(contract({ id: 900002, contractNo: 'TEST-ES-2', paidThrough: 4, late: true }));
      var q2 = esQuote(c2, '2026-06-15');
      check('2-1 late quote ok', q2.ok, q2.reason || ('final=' + q2.final));
      check('2-2 accrued interest included', q2.ok && q2.accrued > 0, 'accrued=' + q2.accrued);
      var r2res = settle(c2, '2026-06-15');
      check('2-3 late settlement succeeds', r2res.result.success, r2res.result.reason || r2res.result.opId);
    }

    // 3) Rescheduled contract with preserved basis
    {
      var basis = {
        principal: 12000, totalInterest: 1000, monthlyAmount: 1300,
        numInstallments: 10, startDate: '2025-12-15'
      };
      var c3 = add(contract({
        id: 900003, contractNo: 'TEST-ES-3', principal: 12000,
        ratePct: 1000 / 12000 * 100, months: 10,
        paidThrough: 4, scheduleVersion: 2, settlementBasis: basis
      }));
      var q3 = esQuote(c3, '2026-07-15');
      check('3-1 stored basis accepted', q3.ok, q3.reason || ('rate=' + (q3.basis && q3.basis.rate)));
      check('3-2 stored basis values used', q3.ok && q3.basis.totalInterest === 1000 && q3.basis.monthlyAmount === 1300,
        q3.basis && (q3.basis.totalInterest + '/' + q3.basis.monthlyAmount));
      var r3 = settle(c3, '2026-07-15');
      check('3-3 rescheduled settlement succeeds', r3.result.success, r3.result.reason || r3.result.opId);
    }

    // 4) Largely paid contract
    {
      var c4 = add(contract({ id: 900004, contractNo: 'TEST-ES-4', paidThrough: 10 }));
      var q4 = esQuote(c4, '2026-11-15');
      check('4-1 largely paid quote ok', q4.ok, q4.reason || ('final=' + q4.final));
      check('4-2 small remaining balance', q4.ok && q4.principal < 2500 && q4.futureExcluded >= 0,
        'principal=' + q4.principal + ', future=' + q4.futureExcluded);
      var r4 = settle(c4, '2026-11-15');
      check('4-3 largely paid settlement succeeds', r4.result.success, r4.result.reason || r4.result.opId);
    }

    // 5) Zero future interest
    {
      var c5 = add(contract({ id: 900005, contractNo: 'TEST-ES-5', paidThrough: 11 }));
      var lastDue = c5.schedule[c5.schedule.length - 1].dueDate;
      var q5 = esQuote(c5, lastDue);
      check('5-1 final-slot quote ok', q5.ok, q5.reason || ('final=' + q5.final));
      check('5-2 zero future interest', q5.ok && q5.futureExcluded === 0, 'future=' + q5.futureExcluded);
      var r5 = settle(c5, lastDue);
      check('5-3 final-slot settlement succeeds', r5.result.success, r5.result.reason || r5.result.opId);
    }

    // 6) Fully paid contract rejection
    {
      var txBefore6 = transactions.length;
      var c6 = add(contract({ id: 900006, contractNo: 'TEST-ES-6', paidThrough: 12, isPaid: true }));
      var q6 = esQuote(c6, '2026-11-25');
      var r6 = esSettle(c6, { date: '2026-11-25', amount: 0, quote: q6 });
      check('6-1 quote rejects fully paid', !q6.ok && q6.reason === 'contract_closed', q6.reason);
      check('6-2 settle rejects fully paid', !r6.success && r6.reason === 'contract_closed', r6.reason);
      check('6-3 no transactions created', transactions.length === txBefore6, transactions.length - txBefore6);
    }

    // 7) Closed contract rejection
    {
      var c7 = add(contract({
        id: 900007, contractNo: 'TEST-ES-7', paidThrough: 6,
        contractStatus: 'CLOSED_EARLY', remainingBalance: 0, isPaid: true
      }));
      var q7 = esQuote(c7, '2026-11-25');
      var r7 = esSettle(c7, { date: '2026-11-25', amount: 0, quote: q7 });
      check('7-1 quote rejects closed', !q7.ok && q7.reason === 'contract_closed', q7.reason);
      check('7-2 settle rejects closed', !r7.success && r7.reason === 'contract_closed', r7.reason);
    }

    // 8) Duplicate collection rejection
    {
      var c8 = add(contract({ id: 900008, contractNo: 'TEST-ES-8', paidThrough: 5 }));
      var first8 = settle(c8, '2026-06-15');
      check('8-1 first settlement succeeds', first8.result.success, first8.result.reason || first8.result.opId);
      var ev8 = evOf(first8.result.opId);
      var b8 = ev8 && ev8.before;
      if (b8) {
        c8.remainingBalance = b8.remainingBalance;
        c8.contractStatus = b8.contractStatus;
        c8.isPaid = b8.isPaid;
        c8.schedule = clone(b8.schedule);
        c8.monthlyAmount = b8.monthlyAmount;
        c8.settlementBasis = b8.settlementBasis;
      }
      var q8b = esQuote(c8, '2026-06-15');
      var txBefore8 = transactions.filter(function (t) { return t && t.type === 'payment_in'; }).length;
      var again8 = esSettle(c8, { date: '2026-06-15', amount: q8b.final, quote: q8b });
      check('8-2 duplicate rejected', !again8.success && again8.reason === 'duplicate_collection', again8.reason);
      check('8-3 no second cash transaction',
        transactions.filter(function (t) { return t && t.type === 'payment_in'; }).length === txBefore8,
        transactions.filter(function (t) { return t && t.type === 'payment_in'; }).length - txBefore8);
    }

    // 9) Approved settlement reversal
    {
      var c9 = add(contract({ id: 900009, contractNo: 'TEST-ES-9', paidThrough: 5 }));
      var first9 = settle(c9, '2026-06-15');
      var op9 = first9.result.opId;
      var beforeTxns9 = transactions.length;
      var rev9 = esReverseSettlement(op9, 'خطأ محاسبي');
      check('9-1 reversal succeeds', rev9.success, rev9.reason || rev9.opId);
      check('9-2 original transaction retained', transactions.length > beforeTxns9 && transactions.some(function (t) {
        return t && t.type === 'payment_in';
      }));
      check('9-3 reversing transaction posted', transactions.some(function (t) {
        return t && t.type === 'payment_out' && String(t.notes).indexOf('عكس تسوية') >= 0;
      }));
      check('9-4 reversing journal posted', settlementLedger.some(function (l) { return l && l.reversalOf === op9; }));
      check('9-5 contract restored', c9.remainingBalance > 0 && c9.contractStatus === 'ACTIVE' && !c9.isPaid,
        c9.remainingBalance + '/' + c9.contractStatus);
      check('9-6 cancelled slots restored', c9.schedule.some(function (s) { return s && !s.isPaid && !s.cancelled; }));
      check('9-7 event marked reversed', settlementEvents.some(function (e) { return e && e.opId === op9 && e.reversed === true; }));
    }

    // 10) Customer / cash / ledger reconciliation
    {
      var c10 = add(contract({ id: 900010, contractNo: 'TEST-ES-10', paidThrough: 5 }));
      var first10 = settle(c10, '2026-06-15');
      var q10 = first10.quote;
      var lines10 = ledgerFor(first10.result.opId);
      var debit10 = 0, credit10 = 0, badGroups10 = 0;
      var groups10 = {};
      lines10.forEach(function (l) {
        debit10 = r2(debit10 + l.debit);
        credit10 = r2(credit10 + l.credit);
        groups10[l.journalId] = groups10[l.journalId] || { d: 0, c: 0 };
        groups10[l.journalId].d = r2(groups10[l.journalId].d + l.debit);
        groups10[l.journalId].c = r2(groups10[l.journalId].c + l.credit);
      });
      Object.keys(groups10).forEach(function (k) {
        if (Math.abs(groups10[k].d - groups10[k].c) > 0.01) badGroups10++;
      });
      var cashIn10 = r2(transactions.filter(function (t) {
        return t && t.type === 'payment_in' && t.instId === c10.id
          && String(t.sourceType || '').indexOf('installment_settlement') >= 0;
      }).reduce(function (a, t) { return a + t.amount; }, 0));
      check('10-1 customer balance zero', c10.remainingBalance === 0 && c10.contractStatus === 'CLOSED_EARLY');
      check('10-2 cash equals settlement', Math.abs(cashIn10 - q10.final) <= 0.01, cashIn10 + ' vs ' + q10.final);
      check('10-3 ledger balanced', Math.abs(debit10 - credit10) <= 0.01 && badGroups10 === 0,
        debit10 + ' / ' + credit10 + ', bad=' + badGroups10);
      showSettlementReport('reconciliation');
      var reportHtml = document.getElementById('esOverlay') ? document.getElementById('esOverlay').innerHTML : '';
      var wordBalanced = String.fromCharCode(1605, 1578, 1608, 1575, 1586, 1606);
      var wordClean = String.fromCharCode(1587, 1604, 1610, 1605);
      check('10-4 reconciliation report says balanced',
        reportHtml.indexOf(wordBalanced) >= 0 && reportHtml.indexOf(wordClean) >= 0,
        'balanced=' + reportHtml.indexOf(wordBalanced) + ', clean=' + reportHtml.indexOf(wordClean));
      esCloseOverlay();
    }

    // 11) Full flow driven by the new UI button
    {
      // The device is currently on the employee PIN gate. Temporarily expose the
      // app exactly as a logged-in employee would see it, then restore it.
      var oldGateUnlocked = window.__empGateUnlocked;
      var gateEl = document.getElementById('empStartupGate');
      var oldGateDisplay = gateEl ? gateEl.style.display : null;
      var appEl = document.getElementById('appContainer');
      var oldAppDisplay = appEl ? appEl.style.display : null;
      window.__empGateUnlocked = true;
      if (gateEl) gateEl.style.display = 'none';
      if (appEl) appEl.style.display = 'block';

      var c11 = add(contract({
        id: 900011, contractNo: 'TEST-ES-UI-11', paidThrough: 3,
        firstDueDate: '2026-08-15'
      }));
      renderInstallments();

      var openBtns = buttonsWith('settleInstallmentFull(' + c11.id + ')');
      check('11-1 new button rendered once', openBtns.length === 1, 'count=' + openBtns.length);
      var openBtn = openBtns[0];
      var openBtnText = openBtn ? (openBtn.innerText || openBtn.textContent || '') : '';
      check('11-2 button label simplified',
        !!openBtn && openBtnText.indexOf('تسوية العقد') >= 0
          && openBtnText.indexOf('سداد كامل المتبقي') < 0,
        openBtnText);

      openBtn.click();
      await wait(60);
      var ov = document.getElementById('esOverlay');
      var ovcs = ov ? getComputedStyle(ov) : null;
      var overlayText = ov ? (ov.innerText || ov.textContent || '') : '';
      check('11-3 overlay is solid and interactive',
        !!ovcs && ovcs.opacity === '1' && ovcs.pointerEvents === 'auto'
          && /^rgb\(\d+, \d+, \d+\)$/.test(ovcs.backgroundColor),
        ovcs && (ovcs.backgroundColor + ' | ' + ovcs.opacity + ' | ' + ovcs.pointerEvents));
      var hit = document.elementFromPoint(3, 3);
      check('11-4 overlay owns background taps',
        !!ov && (hit === ov || ov.contains(hit)), hit && (hit.id || hit.tagName));
      var mo = document.getElementById('modalOverlay');
      check('11-5 inactive app modal fully hidden',
        !!mo && getComputedStyle(mo).display === 'none', mo && getComputedStyle(mo).display);
      check('11-6 explanatory note removed',
        overlayText.indexOf('تُشطب الفوائد المستقبلية فقط') < 0
          && overlayText.indexOf('لا يشمل المبلغ أي خصم تجاري') < 0);
      check('11-7 simplified quote labels',
        overlayText.indexOf('المتبقي قبل التسوية') >= 0
          && overlayText.indexOf('الأصل المتبقي') >= 0
          && overlayText.indexOf('الفوائد المستحقة') >= 0
          && overlayText.indexOf('الفوائد المشطوبة') >= 0
          && overlayText.indexOf('المبلغ المطلوب') >= 0);

      var settleDate = document.getElementById('esDate')
        ? document.getElementById('esDate').value : new Date().toISOString().slice(0, 10);
      var q11 = esQuote(c11, settleDate);
      var confirmBtns = buttonsWith('esConfirmSettlement(' + c11.id + ')');
      var confirmBtn = confirmBtns[0];
      var confirmText = confirmBtn ? (confirmBtn.innerText || confirmBtn.textContent || '') : '';
      check('11-8 confirm button simplified',
        confirmBtns.length === 1 && !!confirmBtn
          && confirmText.indexOf('تحصيل وإغلاق العقد') >= 0
          && confirmText.indexOf('تأكيد التحصيل') < 0,
        confirmText);
      confirmBtn.click();
      await wait(60);

      var receiptEv = settlementEvents.find(function (e) {
        return e && e.contractId === c11.id && e.kind === 'settlement' && !e.reversalOf;
      });
      var receiptText = document.getElementById('esOverlay')
        ? (document.getElementById('esOverlay').innerText || '') : '';
      check('11-9 receipt opened from button flow',
        !!receiptEv && receiptText.indexOf('إيصال تسوية العقد') >= 0
          && receiptText.indexOf(String(receiptEv.receiptNo || receiptEv.opId)) >= 0);
      check('11-10 receipt shows collected amount',
        q11.ok && receiptText.indexOf(fmtMoney(q11.final)) >= 0,
        q11.ok ? fmtMoney(q11.final) : q11.reason);
      check('11-11 contract closed with zero balance',
        c11.contractStatus === 'CLOSED_EARLY' && r2(c11.remainingBalance) === 0);

      var revBtn = buttonsWith('esAskReverse(').filter(function (b) {
        return b.dataset.op === (receiptEv && receiptEv.opId);
      })[0];
      check('11-12 reverse button present', !!revBtn,
        receiptEv && receiptEv.opId);

      var oldConfirm = window.confirm, oldPrompt = window.prompt, oldSession = currentSession;
      window.confirm = function () { return true; };
      window.prompt = function () { return 'اختبار الزر'; };
      currentSession = null;
      try {
        revBtn.click();
        await wait(60);
      } finally {
        window.confirm = oldConfirm;
        window.prompt = oldPrompt;
        currentSession = oldSession;
      }
      check('11-13 reversal recorded without deleting original',
        !!receiptEv && receiptEv.reversed === true
          && settlementEvents.some(function (e) {
            return e && e.kind === 'settlement_reversal' && e.reversalOf === receiptEv.opId;
          }));
      check('11-14 contract restored after reversal',
        c11.contractStatus !== 'CLOSED_EARLY' && r2(c11.remainingBalance) > 0,
        c11.contractStatus + ' / ' + c11.remainingBalance);
      check('11-15 overlay closed and modal class cleared',
        !document.getElementById('esOverlay') && !document.body.classList.contains('es-modal-open'),
        document.body.className);

      var revLines = settlementLedger.filter(function (l) {
        return l && (l.sourceOpId === receiptEv.opId || l.sourceOpId === 'REV-' + receiptEv.opId
          || l.journalId === receiptEv.opId || l.journalId === 'REV-' + receiptEv.opId);
      });
      var revDebit = r2(revLines.reduce(function (a, l) { return a + Number(l.debit || 0); }, 0));
      var revCredit = r2(revLines.reduce(function (a, l) { return a + Number(l.credit || 0); }, 0));
      check('11-16 original + reversal journals balanced',
        revLines.length >= 4 && Math.abs(revDebit - revCredit) <= 0.01,
        revDebit + ' / ' + revCredit + ', lines=' + revLines.length);

      var reportBtns = buttonsWith('showSettlementReport(');
      var settlementsBtn = reportBtns.filter(function (b) { return b.dataset.report === 'settlements'; })[0];
      check('11-17 report buttons present', reportBtns.length >= 3, 'count=' + reportBtns.length);
      settlementsBtn.click();
      await wait(30);
      var settlementsText = document.getElementById('esOverlay')
        ? (document.getElementById('esOverlay').innerText || '') : '';
      check('11-18 settlements report shows test contract',
        settlementsText.indexOf('تقرير تسوية العقود') >= 0
          && settlementsText.indexOf('TEST-ES-UI-11') >= 0);
      esCloseOverlay();

      var reconBtn = reportBtns.filter(function (b) { return b.dataset.report === 'reconciliation'; })[0];
      reconBtn.click();
      await wait(30);
      var reconText = document.getElementById('esOverlay')
        ? (document.getElementById('esOverlay').innerText || '') : '';
      var wordBalanced11 = String.fromCharCode(1605, 1578, 1608, 1575, 1586, 1606);
      var wordClean11 = String.fromCharCode(1587, 1604, 1610, 1605);
      check('11-19 reconciliation report balanced',
        reconText.indexOf(wordBalanced11) >= 0 && reconText.indexOf(wordClean11) >= 0);
      esCloseOverlay();
    }

    // UI presence inside the existing action bar
    {
      renderInstallments();
      var bodyHtml = document.body.innerHTML;
      check('UI settle button present', bodyHtml.indexOf('settleInstallmentFull(') >= 0);
      check('UI closed badge present', bodyHtml.indexOf('CLOSED_EARLY') >= 0 || bodyHtml.indexOf('مُسو') >= 0);
    }
  } catch (e) {
    check('device test runner', false, e && e.stack ? e.stack : String(e));
  } finally {
    window.fetch = oldFetch;
    XMLHttpRequest.prototype.open = oldOpen;
    if (syncBefore.syncOutbox != null) localStorage.setItem('syncOutbox', syncBefore.syncOutbox);
    if (typeof oldGateUnlocked !== 'undefined') window.__empGateUnlocked = oldGateUnlocked;
    if (typeof gateEl !== 'undefined' && gateEl && oldGateDisplay != null) gateEl.style.display = oldGateDisplay;
    if (typeof appEl !== 'undefined' && appEl && oldAppDisplay != null) appEl.style.display = oldAppDisplay;
    try {
      installments = clone(backup.installments);
      transactions = clone(backup.transactions);
      settlementEvents = clone(backup.settlementEvents);
      settlementLedger = clone(backup.settlementLedger);
      receiptSeq = backup.receiptSeq;
      auditLog = clone(backup.auditLog);
      saveData();
      renderInstallments();
      renderTransactions();
      renderDashboard();
      renderAccounts();
    } catch (e) {
      check('cleanup', false, e && e.message ? e.message : String(e));
    }
  }

  var syncAfter = {
    syncEnabled: localStorage.getItem('syncEnabled'),
    syncOutbox: localStorage.getItem('syncOutbox'),
    lastTs: localStorage.getItem('__lastSnapshotPushAt'),
    cursor: localStorage.getItem('syncCursor')
  };
  var finalCounts = {
    installments: installments.length,
    transactions: transactions.length,
    settlementEvents: settlementEvents.length,
    settlementLedger: settlementLedger.length,
    receiptSeq: receiptSeq,
    auditLog: auditLog.length
  };
  var passed = results.filter(function (r) { return r.pass; }).length;
  return {
    passed: passed,
    total: results.length,
    results: results,
    syncBefore: syncBefore,
    syncAfter: syncAfter,
    syncUnchanged: JSON.stringify(syncBefore) === JSON.stringify(syncAfter),
    forbiddenCalls: forbiddenCalls,
    baselineCounts: baselineCounts,
    finalCounts: finalCounts,
    restored: JSON.stringify(baselineCounts) === JSON.stringify(finalCounts)
  };
})()
