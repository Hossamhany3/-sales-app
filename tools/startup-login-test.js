#!/usr/bin/env node
/*
 * startup-login-test.js — اختبار مستقل لشاشة القفل وتسجيل الدخول.
 *
 * يشغّل Chrome headless بملف تعريف معزول، يزرع موظفًا وهميًا بكود PIN معروف
 * (PBKDF2 مثل التطبيق)، ثم يختبر:
 *   - ظهور شاشة القفل وقائمة الموظفين الذين لديهم PIN فقط.
 *   - الكود الخاطئ 1..4 مع عدّاد المحاولات المتبقية.
 *   - القفل بعد المحاولة الخامسة، ومنع الكود الصحيح أثناء القفل.
 *   - الدخول الصحيح بعد انتهاء القفل (بمحاكاة انتهاء المهلة).
 *   - عودة شاشة القفل بعد تسجيل الخروج وإمكانية الدخول مرة أخرى.
 *
 * لا يتصل بجهاز ولا يقرأ بيانات حقيقية. الاستخدام:
 *   node tools/startup-login-test.js
 */
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'android-apk', 'www');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'android-apk', 'version.json'), 'utf8')).version;
const EMP_ID = 'PIN-E2E';
const EMP_NAME = 'موظف قفل تجريبي';
const PIN = '2468';
const WRONG = '0000';
const MAX_ATTEMPTS = 5;

let pass = 0, fail = 0;
function check(label, ok, detail) {
    if (ok) { pass++; console.log('PASS  ' + label + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('FAIL  ' + label + (detail ? ' — ' + detail : '')); }
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function pinHash(pin) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(String(pin), Buffer.from(salt, 'hex'), 150000, 32, 'sha256').toString('hex');
    return 'pbkdf2$150000$' + salt + '$' + hash;
}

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
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'salesapp-login-e2e-'));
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

function initScript() {
    const employees = [
        {
            id: EMP_ID, name: EMP_NAME, role: 'employee', status: 'active',
            baseSalary: 1000, allowance: 0, deduction: 0, hireDate: '2020-01-01',
            commissionType: 'none', commissionValue: 0, pinHash: pinHash(PIN)
        },
        {
            id: 'NO-PIN-E2E', name: 'موظف بلا كود', role: 'employee', status: 'active',
            baseSalary: 900, allowance: 0, deduction: 0, hireDate: '2020-01-01',
            commissionType: 'none', commissionValue: 0, pinHash: ''
        }
    ];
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
            // Seed once per profile: a reload must keep the stored lockout.
            if (!localStorage.getItem('__loginE2ESeeded')) {
                localStorage.clear();
                localStorage.setItem('employees', ${JSON.stringify(JSON.stringify(employees))});
                localStorage.setItem('products', '[]');
                localStorage.setItem('merchants', '[]');
                localStorage.setItem('transactions', '[]');
                localStorage.setItem('installments', '[]');
                localStorage.setItem('employeePermissions', '{}');
                localStorage.setItem('themeMode', 'dark');
                localStorage.setItem('syncEnabled', '0');
                localStorage.setItem('__loginE2ESeeded', '1');
            }
        } catch (e) { }
    })();`;
}

async function main() {
    const exe = chromePath();
    if (!exe) {
        console.log('SKIP  startup-login-test — Chrome/Edge not found (set CHROME_PATH)');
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
        await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + site.port + '/index.html?login-e2e=1' });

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
            while (Date.now() - started < (timeoutMs || 15000)) {
                try {
                    if (await evaluate(expression)) return true;
                } catch (e) { lastError = e.message; }
                await sleep(150);
            }
            throw new Error('timeout waiting for ' + (label || expression) + (lastError ? ' (' + lastError + ')' : ''));
        }

        await waitFor(
            "document.readyState === 'complete' && typeof window.empV2Tab === 'function' && !!document.getElementById('empStartupGate')",
            45000,
            'startup gate'
        );
        await waitFor("getComputedStyle(document.getElementById('empStartupGate')).display !== 'none'", 10000, 'gate visible');

        const gate = await evaluate(`(function () {
            var opts = Array.prototype.map.call(document.querySelectorAll('#empStartupEmp option'), function (o) {
                return { value: o.value, text: o.textContent.trim() };
            });
            return {
                options: opts,
                app: getComputedStyle(document.getElementById('appContainer')).display,
                hint: (document.getElementById('empStartupHint') || {}).textContent || '',
                session: localStorage.getItem('employeeSession')
            };
        })()`);
        check('startup gate is visible with a PIN employee', gate.options.length === 1 && gate.options[0].value === EMP_ID,
            JSON.stringify(gate.options));
        check('employee without PIN is not offered on the lock screen', !gate.options.some(o => o.value === 'NO-PIN-E2E'));
        check('app content is hidden while locked', gate.app === 'none', gate.app);
        check('no session exists before login', !gate.session);

        async function attempt(pin) {
            await evaluate(`(function () {
                var pin = document.getElementById('empStartupPin');
                pin.value = ${JSON.stringify(pin)};
                document.getElementById('empStartupLogin').click();
                return true;
            })()`);
        }

        const attempts = [];
        for (let n = 1; n <= MAX_ATTEMPTS - 1; n++) {
            await attempt(WRONG);
            await waitFor(
                "localStorage.getItem('empPinAttempts:" + EMP_ID + "') === '" + n + "'",
                6000,
                'failed attempt ' + n
            );
            attempts.push(await evaluate(`(function () {
                return {
                    n: localStorage.getItem('empPinAttempts:${EMP_ID}'),
                    err: (document.getElementById('empStartupErr') || {}).textContent || '',
                    session: localStorage.getItem('employeeSession')
                };
            })()`));
            check('wrong PIN #' + n + ' counts and reports remaining tries',
                attempts[n - 1].n === String(n)
                && attempts[n - 1].err.indexOf('المحاولات المتبقية: ' + (MAX_ATTEMPTS - n)) !== -1
                && !attempts[n - 1].session,
                attempts[n - 1].err.trim());
        }

        await attempt(WRONG);
        await waitFor(
            "!!localStorage.getItem('empPinLockUntil:" + EMP_ID + "')",
            6000,
            'lockout after fifth failure'
        );
        const locked = await evaluate(`(function () {
            var until = parseInt(localStorage.getItem('empPinLockUntil:${EMP_ID}') || '0', 10) || 0;
            return {
                until: until,
                remainingMs: until - Date.now(),
                attemptsKey: localStorage.getItem('empPinAttempts:${EMP_ID}'),
                err: (document.getElementById('empStartupErr') || {}).textContent || '',
                session: localStorage.getItem('employeeSession')
            };
        })()`);
        check('fifth wrong PIN locks the employee for about 15 minutes',
            locked.remainingMs > 14 * 60 * 1000 && locked.remainingMs <= 15 * 60 * 1000,
            Math.round(locked.remainingMs / 1000) + 's');
        check('lockout message is shown and no session starts',
            locked.err.indexOf('قفل') !== -1 && !locked.session,
            locked.err.trim());
        check('attempt counter is cleared when the lock is stored', locked.attemptsKey === null, String(locked.attemptsKey));

        // إعادة فتح الصفحة: القفل الدائم يجب أن يبقى في localStorage.
        await cdp.send('Page.reload', { ignoreCache: true });
        await waitFor(
            "document.readyState === 'complete' && typeof window.empV2Tab === 'function' && !!document.getElementById('empStartupGate')",
            30000,
            'gate after reload'
        );
        await waitFor("getComputedStyle(document.getElementById('empStartupGate')).display !== 'none'", 10000, 'gate visible after reload');
        const afterReload = await evaluate(`(function () {
            return {
                lockKey: localStorage.getItem('empPinLockUntil:${EMP_ID}'),
                attemptsKey: localStorage.getItem('empPinAttempts:${EMP_ID}'),
                session: localStorage.getItem('employeeSession'),
                gate: getComputedStyle(document.getElementById('empStartupGate')).display,
                options: document.querySelectorAll('#empStartupEmp option').length
            };
        })()`);
        check('lockout survives a page reload',
            !!afterReload.lockKey && Number(afterReload.lockKey) === locked.until
            && afterReload.attemptsKey === null && !afterReload.session
            && afterReload.gate !== 'none' && afterReload.options === 1,
            JSON.stringify({ lock: !!afterReload.lockKey, gate: afterReload.gate, options: afterReload.options }));

        await attempt(PIN);
        await sleep(500);
        const whileLocked = await evaluate(`(function () {
            return {
                err: (document.getElementById('empStartupErr') || {}).textContent || '',
                session: localStorage.getItem('employeeSession'),
                gate: getComputedStyle(document.getElementById('empStartupGate')).display
            };
        })()`);
        check('correct PIN is rejected while the lock is active',
            !whileLocked.session && whileLocked.gate !== 'none'
            && whileLocked.err.indexOf('محاولات كثيرة') !== -1,
            whileLocked.err.trim());

        // محاكاة انتهاء المهلة بدل انتظار 15 دقيقة.
        await evaluate("localStorage.removeItem('empPinLockUntil:" + EMP_ID + "'); true");
        await attempt(PIN);
        await waitFor(
            "!!localStorage.getItem('employeeSession') && getComputedStyle(document.getElementById('empStartupGate')).display === 'none'",
            8000,
            'successful login after lock expiry'
        );
        const loggedIn = await evaluate(`(function () {
            var sess = null;
            try { sess = JSON.parse(localStorage.getItem('employeeSession') || 'null'); } catch (e) { }
            return {
                session: sess,
                app: getComputedStyle(document.getElementById('appContainer')).display,
                gate: getComputedStyle(document.getElementById('empStartupGate')).display,
                employeeMode: document.body.classList.contains('employee-mode'),
                attemptsKey: localStorage.getItem('empPinAttempts:${EMP_ID}'),
                lockKey: localStorage.getItem('empPinLockUntil:${EMP_ID}')
            };
        })()`);
        check('correct PIN logs the employee in after the lock expires',
            loggedIn.session && String(loggedIn.session.employeeId) === EMP_ID
            && loggedIn.session.role === 'employee' && loggedIn.app === 'block' && loggedIn.gate === 'none',
            JSON.stringify({ id: loggedIn.session && loggedIn.session.employeeId, app: loggedIn.app, gate: loggedIn.gate }));
        check('employee-only mode is applied after login', loggedIn.employeeMode === true);
        check('failed attempts and lock are cleared after a successful login',
            loggedIn.attemptsKey === null && loggedIn.lockKey === null,
            'attempts=' + loggedIn.attemptsKey + ' lock=' + loggedIn.lockKey);

        // تسجيل الخروج يجب أن يعيد شاشة القفل.
        await evaluate("window.logoutEmployee(); true");
        await waitFor(
            "!localStorage.getItem('employeeSession') && getComputedStyle(document.getElementById('empStartupGate')).display !== 'none'",
            10000,
            'gate after logout'
        );
        const afterLogout = await evaluate(`(function () {
            return {
                gate: getComputedStyle(document.getElementById('empStartupGate')).display,
                app: getComputedStyle(document.getElementById('appContainer')).display,
                session: localStorage.getItem('employeeSession')
            };
        })()`);
        check('logout returns to the lock screen and hides the app',
            afterLogout.gate !== 'none' && !afterLogout.session && afterLogout.app === 'none',
            JSON.stringify(afterLogout));

        // الدخول الصحيح مرة أخرى بعد الخروج.
        await attempt(PIN);
        await waitFor(
            "!!localStorage.getItem('employeeSession') && getComputedStyle(document.getElementById('empStartupGate')).display === 'none'",
            8000,
            'second successful login'
        );
        const relogin = await evaluate("!!localStorage.getItem('employeeSession')");
        check('employee can log in again after logout', relogin === true);

        const overflow = await evaluate("({scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth})");
        check('lock screen has no horizontal overflow', overflow.scrollWidth <= overflow.clientWidth + 2,
            overflow.scrollWidth + '/' + overflow.clientWidth);
    } finally {
        if (cdp) cdp.close();
        if (chrome) await chrome.close();
        await site.close();
    }

    console.log('\n' + pass + '/' + (pass + fail) + ' startup login checks passed');
    return fail ? 1 : 0;
}

main().then(code => process.exit(code)).catch(err => {
    console.error('FAIL  startup login test crashed — ' + (err && err.message ? err.message : err));
    process.exit(1);
});
