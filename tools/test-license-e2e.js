#!/usr/bin/env node
/* test-license-e2e.js — تجربة دورة الترخيص كاملة على بيئة preview (لا يطبع السرّ ولا المفتاح كاملاً) */
'use strict';
const fs = require('fs');
const path = require('path');

const BASE = process.env.LIC_BASE || 'https://sales-manager-sync-yssc74-preview.freebuff.site';
const SECRET_FILE = path.join(__dirname, '..', 'sync-server', '.license-admin-secret');

async function call(pathName, opts = {}) {
    const headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {});
    const res = await fetch(BASE + pathName, {
        method: opts.method || 'GET',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    return { status: res.status, data };
}

function mask(s) {
    const v = String(s || '');
    return v ? v.slice(0, 5) + '…' + v.slice(-2) : '';
}

(async () => {
    const out = {};
    const secret = fs.readFileSync(SECRET_FILE, 'utf8').trim();

    // 1) الإصدار بسرّ خاطئ
    const wrong = await call('/api/license/issue', { method: 'POST', headers: { 'x-license-admin': 'wrong-secret' }, body: { count: 1 } });
    out.issueWrongSecret = { status: wrong.status, error: wrong.data.error };

    // 2) الإصدار بالسرّ الصحيح
    const issued = await call('/api/license/issue', { method: 'POST', headers: { 'x-license-admin': secret }, body: { plan: 'trial', days: 30, count: 1, maxDevices: 1 } });
    out.issue = { status: issued.status, ok: issued.data.ok, plan: issued.data.plan, days: issued.data.days, maxDevices: issued.data.maxDevices, keysReturned: (issued.data.keys || []).length };
    const key = (issued.data.keys || [])[0];
    out.keyMasked = mask(key);

    // 3) جهاز A: مساحة عمل جديدة
    const pa = await call('/api/pair', { method: 'POST', body: { deviceName: 'license-test-A', platform: 'cli' } });
    out.pairA = { status: pa.status, workspace: !!pa.data.workspaceId, role: pa.data.role, hasCode: !!pa.data.pairCode };
    const tokenA = pa.data.token;

    // 4) حالة الترخيص قبل التفعيل
    const st0 = await call('/api/license/status', { headers: { authorization: 'Bearer ' + tokenA } });
    out.statusBefore = { status: st0.status, active: st0.data.active, reason: st0.data.reason, enforced: st0.data.enforced };

    // 5) التفعيل
    const act = await call('/api/license/activate', { method: 'POST', headers: { authorization: 'Bearer ' + tokenA }, body: { key: key } });
    out.activate = { status: act.status, ok: act.data.ok, active: act.data.active, plan: act.data.plan, enforced: act.data.enforced };

    // 6) الحالة بعد التفعيل
    const st1 = await call('/api/license/status', { headers: { authorization: 'Bearer ' + tokenA } });
    out.statusAfter = { status: st1.status, active: st1.data.active, plan: st1.data.plan, enforced: st1.data.enforced, expiresAt: st1.data.expiresAt };

    // 7) جهاز B ينضم بنفس الكود ثم يحاول التفعيل (حد جهاز واحد)
    const pb = await call('/api/pair', { method: 'POST', body: { deviceName: 'license-test-B', platform: 'cli', code: pa.data.pairCode } });
    out.pairB = { status: pb.status, joined: !!pb.data.token, role: pb.data.role };
    const actB = await call('/api/license/activate', { method: 'POST', headers: { authorization: 'Bearer ' + pb.data.token }, body: { key: key } });
    out.activateSecondDevice = { status: actB.status, error: actB.data.error, maxDevices: actB.data.maxDevices };

    // 8) هل تُمنع المزامنة بلا ترخيص/بعد التفعيل؟ (يجب أن تبقى تعمل)
    const pushNoAuthGate = await call('/api/ops', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + tokenA },
        body: { ops: [{ opId: 'lictest-' + Date.now(), store: 'transactions', entityId: 'lic-1', kind: 'upsert', ts: new Date().toISOString(), payload: { id: 'lic-1', amount: 1 } }] }
    });
    out.opsStillAccepted = { status: pushNoAuthGate.status, accepted: pushNoAuthGate.data.accepted, error: pushNoAuthGate.data.error };

    // 9) مفتاح غير موجود
    const badAct = await call('/api/license/activate', { method: 'POST', headers: { authorization: 'Bearer ' + tokenA }, body: { key: 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ' } });
    out.activateInvalidKey = { status: badAct.status, error: badAct.data.error };

    console.log(JSON.stringify(out, null, 1));
})().catch((e) => { console.error('FAILED', e && e.message); process.exit(1); });
