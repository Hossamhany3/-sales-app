// يُقيَّم داخل WebView عبر tools/cdp-eval.js — لا يعدّل أي بيانات.
(function () {
  var evs = (typeof settlementEvents !== 'undefined' && settlementEvents) || [];
  var arr = (typeof installments !== 'undefined' && Array.isArray(installments)) ? installments : [];
  var settled = arr.filter(function (i) { return i && (i.contractStatus === 'CLOSED_EARLY' || i.settlement); });
  var settleSrc = typeof window.esSettle === 'function' ? String(window.esSettle) : '';
  var a11y = {
    ready: window.__a11yReady === true,
    css: !!document.getElementById('a11yCss'),
    dir: document.documentElement.getAttribute('dir'),
    lang: document.documentElement.getAttribute('lang'),
    toastLive: (function () {
      var tc = document.getElementById('toast-container');
      return !!tc && tc.getAttribute('role') === 'status' && tc.getAttribute('aria-live') === 'polite';
    }())
  };
  try {
    var a11ySel = 'button,[role="button"],a[href],input:not([type="hidden"]),select,textarea,summary';
    var controls = Array.prototype.slice.call(document.querySelectorAll(a11ySel)).filter(function (el) {
      return el.getClientRects && el.getClientRects().length > 0;
    });
    a11y.visible = controls.length;
    a11y.minTap = controls.length ? Math.min.apply(null, controls.map(function (el) {
      var r = el.getBoundingClientRect();
      return Math.round(Math.min(r.width, r.height) * 10) / 10;
    })) : 0;
    a11y.unnamed = controls.filter(function (el) {
      var s = String(el.getAttribute('aria-label') || '') + String(el.textContent || '')
        + String(el.getAttribute('title') || '') + String(el.getAttribute('placeholder') || '');
      return !s.replace(/\s+/g, ' ').trim();
    }).length;
  } catch (e) { a11y.error = String((e && e.message) || e); }
  return JSON.stringify({
    events: evs.length,
    count: arr.length,
    settledCount: settled.length,
    activeSample: arr.slice(0, 2).map(function (i) {
      return {
        no: i.contractNo, status: i.contractStatus, remaining: i.remainingBalance,
        total: i.totalAfterInterest, purchase: i.purchasePrice, upfront: i.paidUpfront
      };
    }),
    cardCss: !!document.getElementById('esCardsCss'),
    discountAdminOnly: settleSrc.indexOf('discount_admin_only') !== -1,
    reasonRequired: settleSrc.indexOf('adjustment_reason_required') !== -1,
    safeCap: settleSrc.indexOf('large_adjustment_confirm_required') !== -1,
    roles: typeof window.esRole === 'function' && typeof window.esCan === 'function',
    auditFilters: !!document.getElementById('auditLogUser') && !!document.getElementById('auditLogFrom'),
    bankReconciliation: typeof window.__openBankReconciliation === 'function' && typeof window.esReadBankFile === 'function',
    trialBalanceReport: typeof window.esShowTrialBalanceReport === 'function' && typeof window.esCompany === 'function',
    backups: typeof window.esListBackups === 'function' && typeof window.esRestoreBackup === 'function',
    payrollStatement: window.__payrollStatementReady === true
      && typeof window.esApprovePayrollStatement === 'function'
      && typeof window.esPrintApprovedPayrollStatement === 'function'
      && !!document.getElementById('payrollStatementCard'),
    themeMode: (function () {
      var ready = window.__themeModeReady === true && typeof window.setThemeMode === 'function'
        && !!document.getElementById('themeLightCss');
      var root = document.documentElement;
      var old = root.getAttribute('data-theme');
      var lightBg = '', darkBg = '';
      try {
        root.setAttribute('data-theme', '');
        lightBg = getComputedStyle(document.body).backgroundColor;
        root.setAttribute('data-theme', 'dark');
        darkBg = getComputedStyle(document.body).backgroundColor;
      } catch (e) { }
      try {
        if (old == null) root.removeAttribute('data-theme');
        else root.setAttribute('data-theme', old);
      } catch (e) { }
      return ready && !!lightBg && lightBg !== darkBg;
    })(),
    neonTheme: (function () {
      var ready = window.__neonThemeReady === true && !!document.getElementById('neonLoanThemeCss');
      var btn = document.querySelector('.theme-color-btn[data-color="neonLoan"]');
      var named = !!btn && String(btn.textContent || '').indexOf('Neon Arabic Loan Management Dashboard') !== -1;
      var root = document.documentElement;
      var oldColor = root.getAttribute('data-color');
      var oldTheme = root.getAttribute('data-theme');
      var primary = '', neonBg = '', baseBg = '';
      try {
        root.setAttribute('data-theme', 'dark');
        root.removeAttribute('data-color');
        baseBg = getComputedStyle(document.body).backgroundColor;
        root.setAttribute('data-color', 'neonLoan');
        neonBg = getComputedStyle(document.body).backgroundColor;
        primary = getComputedStyle(root).getPropertyValue('--primary').trim();
      } catch (e) { }
      try {
        if (oldColor == null) root.removeAttribute('data-color');
        else root.setAttribute('data-color', oldColor);
        if (oldTheme == null) root.removeAttribute('data-theme');
        else root.setAttribute('data-theme', oldTheme);
      } catch (e) { }
      return {
        ready: ready, named: named, primary: primary,
        differs: !!neonBg && neonBg !== baseBg,
        palette: window.__neonThemePalette || null
      };
    })(),
    modulePermissions: (function () {
      var stats = window.__modulePerms || {};
      var card = document.getElementById('modulePermissionsCard');
      var select = document.getElementById('modulePermEmployee');
      var live = document.getElementById('modulePermissionsLive');
      var navVisible = true;
      try {
        ['reports', 'admin', 'settings'].forEach(function (p) {
          var btn = document.querySelector('.admin-only-nav[data-page="' + p + '"]');
          if (btn && getComputedStyle(btn).display === 'none') navVisible = false;
        });
      } catch (e) { navVisible = false; }
      return {
        ready: window.__modulePermissionsReady === true && typeof window.esCanUse === 'function',
        css: !!document.getElementById('modulePermissionsCss'),
        card: !!card && !!select && !!live,
        modules: stats.modules || 0,
        functions: stats.functions || 0,
        wrapped: stats.wrapped || 0,
        missing: (stats.missing || []).length,
        adminCanUse: typeof window.esCanUse === 'function' ? window.esCanUse('products', 'sellProduct') : false,
        navVisible: navVisible,
        allowModuleRead: stats.allowModuleRead === true,
        preview: typeof stats.preview === 'function'
      };
    })(),
    startupLogin: (function () {
      var gate = document.getElementById('empStartupGate');
      var admin = document.getElementById('empStartupAdmin');
      var lock = document.getElementById('lockScreen');
      var app = document.getElementById('appContainer');
      function shown(el) { return !!el && getComputedStyle(el).display !== 'none'; }
      var gateShown = shown(gate);
      return {
        gateShown: gateShown,
        adminShown: shown(admin),
        adminPinGated: !!admin && String(admin.onclick || '').indexOf('esUnlockOwner') !== -1,
        lockHidden: !shown(lock),
        appHiddenWhenLocked: !gateShown || !shown(app),
        loginFormUnwrapped: typeof window.openEmployeeLogin === 'function'
          && !window.openEmployeeLogin.__modulePermGuard,
        loginFormAvailable: !!(window.__modulePerms && window.__modulePerms.adminOnly
          && window.__modulePerms.adminOnly.indexOf('settings.openEmployeeLogin') === -1),
        rtl: document.documentElement.dir === 'rtl' && document.documentElement.lang === 'ar'
      };
    })(),
    dashboardDirection: (function () {
      var card = document.querySelector('#dashboard .cc-kpi-row .stat-card');
      var sum = document.querySelector('#ccDataSummary > div > div:last-child');
      if (!card || !sum || !document.getElementById('dashboardDirectionCss')) return false;
      var label = card.children && card.children[0];
      var value = card.querySelector('.value');
      var sumLabel = sum.children && sum.children[0];
      var sumValue = sum.children && sum.children[1];
      if (!label || !value || !sumLabel || !sumValue) return false;
      var lr = label.getBoundingClientRect();
      var vr = value.getBoundingClientRect();
      var slr = sumLabel.getBoundingClientRect();
      var svr = sumValue.getBoundingClientRect();
      var cs = getComputedStyle(card);
      var vs = getComputedStyle(value);
      var ss = getComputedStyle(sum);
      return getComputedStyle(document.documentElement).direction === 'rtl'
        && cs.direction === 'rtl' && cs.flexDirection === 'row'
        && vs.direction === 'ltr' && vs.textAlign === 'left'
        && ss.display === 'grid'
        && lr.left >= vr.right - 2
        && slr.left >= svr.right - 2;
    })(),
    wholeNumberDisplay: (function () {
      var cash = document.getElementById('ccCash');
      var txt = cash ? String(cash.textContent || '').trim() : '';
      return {
        ready: window.__wholeNumberDisplayReady === true && typeof window.__esWholeNumber === 'function',
        formatted: typeof window.__esWholeNumber === 'function' ? window.__esWholeNumber(490400.93) : '',
        cash: txt,
        noDecimals: !/\d\.\d/.test(txt),
        grouped: txt === '—' || /^\d{1,3}(?:,\d{3})*\s*ج?$/.test(txt)
      };
    })(),
    treasuryTransactions: (function () {
      function moneyOk(value) {
        var s = String(value == null ? '' : value).trim();
        if (!s || /\d\.\d/.test(s)) return false;
        return /^[+\-]?\d{1,3}(?:,\d{3})*(?:\s*ج)?$/.test(s);
      }
      function texts(selector) {
        return Array.prototype.slice.call(document.querySelectorAll(selector))
          .map(function (el) { return String(el.textContent || '').trim(); });
      }
      var error = '';
      try {
        if (typeof window.renderTransactions !== 'function') throw new Error('no renderTransactions');
        if (typeof window.renderAccounts !== 'function') throw new Error('no renderAccounts');
        window.renderTransactions();
        window.renderAccounts();
      } catch (e) { error = String((e && e.message) || e); }
      var kpis = texts('#transCapital, #transNet, #transTotal');
      var dayTotals = texts('#transactionsLog > div > span:last-child');
      var amounts = texts('#transactionsLog strong');
      var accountTotals = texts('#accountsList .stat-value');
      var accountBalances = texts('#accountsList div[style*="font-size:1.4rem"]');
      var all = kpis.concat(dayTotals, amounts, accountTotals, accountBalances);
      return {
        ready: !error && kpis.length === 3,
        error: error,
        kpis: kpis,
        dayTotals: dayTotals,
        amounts: amounts,
        accountTotals: accountTotals,
        accountBalances: accountBalances,
        allGrouped: all.length > 0 && all.every(moneyOk)
      };
    })(),
    reportCodes: (function () {
      var previous = window.__esLastReport;
      var codes = [];
      try {
        window.showSettlementReport('trialbalance');
        codes = (((window.__esLastReport || {}).rows) || []).map(function (r) { return String(r[0]); })
          .filter(function (c) { return c !== 'الإجمالي' && c !== 'الفرق'; });
      } catch (e) { codes = ['ERROR:' + String((e && e.message) || e)]; }
      try { if (typeof window.esCloseOverlay === 'function') window.esCloseOverlay(); } catch (e) {}
      window.__esLastReport = previous;
      return codes;
    })(),
    coaCodes: (function () {
      var codes = [];
      try {
        if (typeof window.renderChartOfAccounts !== 'function') throw new Error('no render function');
        window.renderChartOfAccounts();
        codes = Array.prototype.slice.call(document.querySelectorAll('#coaContent table td:first-child'))
          .map(function (td) { return String(td.textContent || '').trim(); })
          .filter(function (c) { return c && c !== 'الإجمالي' && c !== 'الحالة'; });
      } catch (e) { codes = ['ERROR:' + String((e && e.message) || e)]; }
      return codes;
    })(),
    a11y: a11y,
    viewport: {
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    },
    tb: window.BusinessLogic.buildTrialBalance().totals,
    legacyTb: (typeof window.__legacyBuildTrialBalance === 'function'
      ? window.__legacyBuildTrialBalance() : window.BusinessLogic.buildTrialBalance()).totals,
    glUiActive: !!(window.__glUiAdapter && window.__glUiAdapter.active === true),
    correction: window.__contractSalesCorrection || null,
    capitalCorrection: window.__openingStockCapitalCorrection || null,
    arGapCorrection: window.__installmentArGapCorrection || null,
    arGapCogsCorrection: window.__installmentArGapCogsCorrection || null,
    costLeg: (function () {
      try {
        var key = 'installment-ar-gap-cogs-correction|1795972464571|v1';
        var je = (typeof journalEntries !== 'undefined' && Array.isArray(journalEntries))
          ? journalEntries.filter(function (e) { return e && String(e.sourceKey) === key; }) : [];
        var jl = (typeof journalLines !== 'undefined' && Array.isArray(journalLines)) ? journalLines : [];
        var debit = 0, credit = 0;
        if (je.length === 1) {
          jl.forEach(function (l) {
            if (l && String(l.entryId) === String(je[0].id)) {
              debit += Number(l.debit) || 0;
              credit += Number(l.credit) || 0;
            }
          });
        }
        var status = window.__installmentArGapCogsCorrection || null;
        return {
          status: status && status.status, entryCount: je.length, debit: debit, credit: credit,
          balanced: je.length === 1 && Math.round(debit) === 2002000 && Math.round(credit) === 2002000
        };
      } catch (e) { return { error: String((e && e.message) || e) }; }
    })(),
    netProfit: (function () {
      try { return window.BusinessLogic.buildTrialBalance().summary.netProfit; }
      catch (e) { return null; }
    })(),
    arTree: (function () {
      try {
        var tb = window.BusinessLogic.buildTrialBalance();
        return Math.round((tb.leaves || []).filter(function (l) {
          return String(l.code) === '115-AR';
        }).reduce(function (s, l) { return s + (Number(l.balance) || 0); }, 0) * 100) / 100;
      } catch (e) { return null; }
    })(),
    arDrill: Math.round(arr.filter(function (i) {
      return i && (Number(i.remainingBalance) || 0) > 0.01;
    }).reduce(function (s, i) { return s + (Number(i.remainingBalance) || 0); }, 0) * 100) / 100
  });
})()
