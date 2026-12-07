#!/usr/bin/env node
/*
 * bridge-e2e-test.js — فحص E2E حقيقي لواجهتي المرتبات والصلاحيات.
 *
 * يشغّل Chrome headless محليًا، يحقن جسر Android وهميًا وموظفين اختباريين،
 * ثم يتفاعل مع نفس DOM الذي يراه المستخدم: تبويب المرتبات، نافذة الصلاحيات،
 * «الكل»، والحفظ. لا يلمس جهازًا ولا بيانات إنتاج.
 *
 * الاستخدام: node tools/bridge-e2e-test.js
 * إن لم يوجد Chrome: يطبع SKIP وينتهي بنجاح.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'android-apk', 'www');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'android-apk', 'version.json'), 'utf8')).version;

let pass = 0, fail = 0;
function check(label, ok, detail) {
    if (ok) { pass++; console.log('PASS  ' + label + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('FAIL  ' + label + (detail ? ' — ' + detail : '')); }
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function chromePath() {
    const candidates = [
        process.env.CHROME_PATH,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    ].filter(Boolean);
    return candidates.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}

function contentType(file) {
    const ext = path.extname(file).toLowerCase();
    return ({
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf'
    })[ext] || 'application/octet-stream';
}

function startServer() {
    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            let urlPath = '/';
            try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { }
            if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
            const file = path.resolve(WWW, '.' + urlPath);
            if (!file.startsWith(WWW) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
                res.writeHead(404, { 'content-type': 'text/plain' });
                res.end('not found');
                return;
            }
            res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-store' });
            fs.createReadStream(file).pipe(res);
        });
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({
            server,
            port: server.address().port,
            close: () => new Promise(r => server.close(r))
        }));
    });
}

class CDP {
    constructor(ws) {
        this.ws = ws;
        this.nextId = 1;
        this.pending = new Map();
        this.closed = false;
        ws.onmessage = (ev) => {
            let msg;
            try { msg = JSON.parse(ev.data); } catch (e) { return; }
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result || {});
            }
        };
        ws.onclose = () => {
            this.closed = true;
            for (const { reject } of this.pending.values()) reject(new Error('CDP socket closed'));
            this.pending.clear();
        };
    }

    static connect(url) {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(url);
            const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 15000);
            ws.onopen = () => { clearTimeout(timer); resolve(new CDP(ws)); };
            ws.onerror = (e) => { clearTimeout(timer); reject(new Error('CDP connect failed: ' + (e.message || e))); };
        });
    }

    send(method, params) {
        if (this.closed) return Promise.reject(new Error('CDP closed'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
    }

    close() { try { this.ws.close(); } catch (e) { } }
}

async function launchChrome(exe) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'salesapp-e2e-'));
    const proc = spawn(exe, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-extensions',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

    let stderr = '';
    proc.stderr.on('data', d => { stderr += d.toString(); });
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = '';
    for (let i = 0; i < 150; i++) {
        if (fs.existsSync(portFile)) {
            try {
                port = String(fs.readFileSync(portFile, 'utf8')).split(/\r?\n/)[0].trim();
                if (port) break;
            } catch (e) { /* Chrome may still be writing the file */ }
        }
        if (proc.exitCode !== null) break;
        await sleep(100);
    }
    if (!port) {
        try { proc.kill(); } catch (e) { }
        throw new Error('Chrome debugging port not found. ' + stderr.slice(0, 300));
    }

    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
        try {
            const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
            target = list.find(t => t.type === 'page');
        } catch (e) { }
        if (!target) await sleep(100);
    }
    if (!target) {
        try { proc.kill(); } catch (e) { }
        throw new Error('Chrome page target not found');
    }

    return {
        proc,
        profile,
        wsUrl: target.webSocketDebuggerUrl,
        close: async () => {
            try { proc.kill(); } catch (e) { }
            await sleep(300);
            try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { }
        }
    };
}

const EMPLOYEES = [
    {
        id: 'E2E-1', name: 'موظف اختبار أ', role: 'employee', status: 'active',
        baseSalary: 5000, allowance: 500, deduction: 0, hireDate: '2020-01-01',
        commissionType: 'none', commissionValue: 0
    },
    {
        id: 'E2E-2', name: 'موظف اختبار ب', role: 'collector', status: 'active',
        baseSalary: 4000, allowance: 0, deduction: 200, hireDate: '2021-01-01',
        commissionType: 'none', commissionValue: 0
    }
];

function initScript() {
    return `(function () {
        window.AndroidBridge = {
            getPlatform: function () { return 'android'; },
            getAppVersion: function () { return ${JSON.stringify(VERSION)}; },
            getVersionName: function () { return ${JSON.stringify(VERSION)}; },
            isBiometricAvailable: function () { return false; },
            setSecureScreen: function () { },
            showToast: function () { },
            showNotification: function () { },
            exitApp: function () { }
        };
        try { Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true }); } catch (e) { }
        try {
            localStorage.clear();
            localStorage.setItem('employees', ${JSON.stringify(JSON.stringify(EMPLOYEES))});
            localStorage.setItem('products', '[]');
            localStorage.setItem('merchants', '[]');
            localStorage.setItem('transactions', '[]');
            localStorage.setItem('installments', '[]');
            localStorage.setItem('employeePermissions', '{}');
            localStorage.setItem('themeMode', 'dark');
            localStorage.setItem('syncEnabled', '0');
        } catch (e) { }
    })();`;
}

async function main() {
    const exe = chromePath();
    if (!exe) {
        console.log('SKIP  bridge-e2e-test — Chrome/Edge not found (set CHROME_PATH)');
        return 0;
    }

    const site = await startServer();
    let chrome = null;
    let cdp = null;
    try {
        chrome = await launchChrome(exe);
        cdp = await CDP.connect(chrome.wsUrl);

        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 390, height: 844, deviceScaleFactor: 2, mobile: true
        });
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript() });
        await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + site.port + '/index.html?e2e=1' });

        async function evaluate(expression) {
            const r = await cdp.send('Runtime.evaluate', {
                expression,
                awaitPromise: true,
                returnByValue: true,
                userGesture: true
            });
            if (r.exceptionDetails) {
                const ex = r.exceptionDetails.exception;
                throw new Error('JS: ' + ((ex && ex.description) || r.exceptionDetails.text));
            }
            return r.result ? r.result.value : undefined;
        }

        async function waitFor(expression, timeoutMs, label) {
            const started = Date.now();
            let lastError = '';
            while (Date.now() - started < (timeoutMs || 30000)) {
                try {
                    if (await evaluate(expression)) return true;
                } catch (e) { lastError = e.message; }
                await sleep(150);
            }
            throw new Error('timeout waiting for ' + (label || expression) + (lastError ? ' (' + lastError + ')' : ''));
        }

        await waitFor(
            "document.readyState === 'complete' && typeof window.empV2Tab === 'function' && typeof window.esPayrollStats === 'function' && !!window.__modulePerms && !!document.getElementById('empV2TabPay')",
            45000,
            'app bridge ready'
        );

        // لا نختبر شاشة القفل هنا؛ نفتح الجلسة كمدير ثم نعيد رسم الواجهة.
        await evaluate(`(function () {
            window.__empGateUnlocked = true;
            var gate = document.getElementById('empStartupGate');
            if (gate) gate.style.display = 'none';
            var app = document.getElementById('appContainer');
            if (app) app.style.display = 'block';
            window.empModuleRefresh();
            return true;
        })()`);
        await waitFor("document.querySelectorAll('.ev2-card').length >= 2", 15000, 'employee cards');

        // 1) تبويب المرتبات عبر نقرة حقيقية على الزر.
        await evaluate("document.getElementById('empV2TabPay').click(); true");
        await waitFor("document.querySelectorAll('.pv3-kpi').length === 4 && document.querySelectorAll('.pv3-emp').length === 2",
            15000, 'payroll KPIs and employee cards');

        const payroll = await evaluate(`(function () {
            var card = document.getElementById('payrollCard');
            return {
                kpis: document.querySelectorAll('.pv3-kpi').length,
                rows: document.querySelectorAll('.pv3-emp').length,
                oldCard: card ? getComputedStyle(card).display : 'missing',
                due: (document.querySelector('.pv3-banner b') || {}).textContent || ''
            };
        })()`);
        check('payroll tab renders 4 KPIs', payroll.kpis === 4, String(payroll.kpis));
        check('payroll tab renders both employees', payroll.rows === 2, String(payroll.rows));
        check('legacy #payrollCard stays hidden', payroll.oldCard === 'none', payroll.oldCard);
        check('payroll due total is shown', /[0-9]/.test(payroll.due), payroll.due);

        const aboutVersion = await evaluate(`(function () {
            return Array.prototype.some.call(document.querySelectorAll('span'), function (s) {
                return s.textContent.trim() === ${JSON.stringify('v' + VERSION)};
            });
        })()`);
        check('about screen uses version.json version', aboutVersion === true, 'v' + VERSION);

        // 2) فتح الصلاحيات من قائمة الموظف بنقرة DOM حقيقية.
        const openedMenu = await evaluate(`(function () {
            var card = document.querySelector('.ev2-card[data-id="E2E-1"]');
            if (!card) return false;
            var dots = card.querySelector('.ev2-dots');
            if (!dots) return false;
            dots.click();
            var menu = card.querySelector('.ev2-menu');
            if (!menu) return false;
            var btn = Array.prototype.find.call(menu.querySelectorAll('button'), function (b) {
                return b.textContent.indexOf('الصلاحيات') !== -1;
            });
            if (!btn) return false;
            btn.click();
            return true;
        })()`);
        check('permissions action opens from employee menu', openedMenu === true);
        await waitFor("(function(){var o=document.getElementById('empPermOverlay');return !!o && getComputedStyle(o).display !== 'none';})()",
            10000, 'permissions modal');

        const perms = await evaluate(`(function () {
            var expected = (window.__modulePerms.funcs || []).filter(function (f) {
                return String(f.flags || '').indexOf('r') === -1;
            }).length;
            return {
                modules: document.querySelectorAll('#empPermList .pf-mod').length,
                functions: document.querySelectorAll('#empPermList input[data-fid]').length,
                expected: expected,
                badges: document.querySelectorAll('#empPermList .pf-badge').length,
                sum: (document.querySelector('#empPermList .pf-sum') || {}).textContent || ''
            };
        })()`);
        check('permissions modal lists 11 modules', perms.modules === 11, String(perms.modules));
        check('permissions modal lists every usable function', perms.functions === perms.expected && perms.functions > 0,
            perms.functions + '/' + perms.expected);
        check('admin-only badges are rendered', perms.badges > 0, String(perms.badges));

        // 3) «الكل» لأول شاشة ثم الحفظ، والتحقق من التخزين.
        const toggled = await evaluate(`(function () {
            function total() {
                return parseInt((document.querySelector('#empPermList .pf-sum b') || {}).textContent || '0', 10) || 0;
            }
            var before = total();
            var all = document.querySelector('#empPermList .pf-mod .pf-sw');
            if (!all) return { ok: false, before: before };
            all.click();
            var after = total();
            // النقر الثاني يجب أن يطفئ نفس الشاشة (وليس قيمة ثابتة من وقت الرسم).
            document.querySelector('#empPermList .pf-mod .pf-sw').click();
            var off = total();
            document.querySelector('#empPermList .pf-mod .pf-sw').click();
            var onAgain = total();
            document.getElementById('empPermSave').click();
            return { ok: true, before: before, after: after, off: off, onAgain: onAgain };
        })()`);
        check('"all" grants the module functions', toggled.ok === true && toggled.after > toggled.before,
            toggled.before + ' -> ' + toggled.after);
        check('"all" switch toggles back off', toggled.off === toggled.before,
            toggled.after + ' -> ' + toggled.off);
        check('"all" switch toggles on again', toggled.onAgain === toggled.after,
            toggled.off + ' -> ' + toggled.onAgain);
        await waitFor("(function(){var o=document.getElementById('empPermOverlay');return !o || getComputedStyle(o).display === 'none';})()",
            10000, 'permissions save closes');

        const saved = await evaluate(`(function () {
            var ids = window.__modulePerms.loadUse('E2E-1') || [];
            var raw = null;
            try { raw = JSON.parse(localStorage.getItem('employeeFunctionUse:E2E-1') || '[]'); } catch (e) { }
            return { count: ids.length, raw: Array.isArray(raw) ? raw.length : -1 };
        })()`);
        check('saved permissions persist for the employee', saved.count > 0 && saved.raw === saved.count,
            'memory=' + saved.count + ' storage=' + saved.raw);

        // إعادة الفتح تتأكد أن المحفوظ هو المعروض.
        await evaluate("window.empModulePerms('E2E-1'); true");
        await waitFor("(function(){var o=document.getElementById('empPermOverlay');return !!o && getComputedStyle(o).display !== 'none';})()",
            10000, 'permissions modal reopened');
        const persisted = await evaluate(`(function () {
            var b = document.querySelector('#empPermList .pf-sum b');
            return b ? parseInt(b.textContent || '0', 10) : -1;
        })()`);
        check('reopened modal shows the saved grant', persisted === saved.count, persisted + ' vs ' + saved.count);
    } finally {
        if (cdp) cdp.close();
        if (chrome) await chrome.close();
        await site.close();
    }

    console.log('\n' + pass + '/' + (pass + fail) + ' bridge E2E checks passed');
    return fail ? 1 : 0;
}

main().then(code => process.exit(code)).catch(err => {
    console.error('FAIL  bridge E2E crashed — ' + (err && err.message ? err.message : err));
    process.exit(1);
});
