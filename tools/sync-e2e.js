#!/usr/bin/env node
/* sync-e2e.js — اختبار مزامنة جهازين فعليًا على بيئة preview:
   اقتران، دفع/سحب، تكرار opId، فصل صلاحيات العضو، تعارض تحديث نفس السجل، والأصل.
   لا يطبع أي توكن كاملًا. */
'use strict';

const BASE = process.env.SYNC_BASE || 'https://sales-manager-sync-yssc74-preview.freebuff.site';
const ORIGIN = process.env.SYNC_ORIGIN || BASE;

let pass = 0, fail = 0;
function check(name, ok, detail) {
    if (ok) { pass++; console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

async function call(pathName, { method = 'GET', token, body, origin = ORIGIN } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (origin) headers.origin = origin;
    if (token) headers.authorization = 'Bearer ' + token;
    const res = await fetch(BASE + pathName, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await res.json(); } catch (e) { }
    return { status: res.status, data };
}

const op = (opId, store, entityId, payload, kind = 'upsert') => ({ opId, store, entityId, kind, payload });

(async () => {
    const stamp = Date.now();

    // 1) جهاز A: مساحة عمل جديدة (admin)
    const a = await call('/api/pair', { method: 'POST', body: { deviceName: 'sync-e2e-A-' + stamp, platform: 'cli' } });
    check('A يقترن كمدير', a.status === 200 && !!a.data.token && a.data.role === 'admin', 'role=' + a.data.role + ' status=' + a.status);
    const tokenA = a.data.token;
    const code = a.data.pairCode;

    // 2) دفع ثلاثة سجلات من A
    const tx1 = op('e2e-a-1-' + stamp, 'transactions', 900001 + (stamp % 1000), { id: 900001 + (stamp % 1000), amount: 100, note: 'A' });
    const tx2 = op('e2e-a-2-' + stamp, 'transactions', 900002 + (stamp % 1000), { id: 900002 + (stamp % 1000), amount: 250, note: 'A' });
    const pr1 = op('e2e-a-3-' + stamp, 'products', 900003 + (stamp % 1000), { id: 900003 + (stamp % 1000), name: 'صنف A', price: 30 });
    const pushA = await call('/api/ops', { method: 'POST', token: tokenA, body: { ops: [tx1, tx2, pr1] } });
    check('A يدفع 3 عمليات', pushA.status === 200 && pushA.data.accepted === 3, 'accepted=' + pushA.data.accepted + ' rejected=' + JSON.stringify(pushA.data.rejected || []));

    // 3) تكرار نفس opId (شبكة أعادت المحاولة) — يجب ألا يتضاعف
    const dup = await call('/api/ops', { method: 'POST', token: tokenA, body: { ops: [tx1, tx2, pr1] } });
    const afterDup = await call('/api/ops?since=0', { token: tokenA });
    const idsAfterDup = (afterDup.data.ops || []).map(o => o.opId);
    const uniqueCount = idsAfterDup.filter(id => id === tx1.opId).length;
    check('إعادة نفس opId لا تُضاعف', uniqueCount === 1, 'تكرار واحد=' + uniqueCount + ' (accepted الثانية=' + dup.data.accepted + ')');

    // 4) جهاز B ينضم بالكود
    const b = await call('/api/pair', { method: 'POST', body: { deviceName: 'sync-e2e-B-' + stamp, platform: 'cli', code } });
    check('B ينضم كعضو', b.status === 200 && !!b.data.token && b.data.role !== 'admin', 'role=' + b.data.role);
    const tokenB = b.data.token;

    // 5) B يسحب ويرى كل شيء
    const pullB = await call('/api/ops?since=0', { token: tokenB });
    const seenB = (pullB.data.ops || []).map(o => o.opId);
    check('B يرى عمليات A', [tx1.opId, tx2.opId, pr1.opId].every(id => seenB.includes(id)), 'count=' + seenB.length);
    const cursorB = pullB.data.cursor;

    // 6) B يدفع حركة مشروعة (مخزن مسموح)
    const txB = op('e2e-b-1-' + stamp, 'transactions', 900004 + (stamp % 1000), { id: 900004 + (stamp % 1000), amount: 77, note: 'B' });
    const pushB = await call('/api/ops', { method: 'POST', token: tokenB, body: { ops: [txB] } });
    check('B يدفع حركة', pushB.status === 200 && pushB.data.accepted === 1, 'accepted=' + pushB.data.accepted + ' rejected=' + JSON.stringify(pushB.data.rejected || []));

    // 7) A يسحب من مؤشره فيرى حركة B
    const pullA = await call('/api/ops?since=' + cursorB, { token: tokenA });
    check('A يرى حركة B بعد مؤشره', (pullA.data.ops || []).some(o => o.opId === txB.opId), 'new=' + (pullA.data.ops || []).length);

    // 8) فصل الصلاحيات: عضو يحاول الحذف ومخزن إدارة
    const delOp = await call('/api/ops', { method: 'POST', token: tokenB, body: { ops: [op('e2e-b-del-' + stamp, 'transactions', 900004, null, 'delete')] } });
    const delReason = (delOp.data.rejected || [])[0] && (delOp.data.rejected || [])[0].reason;
    check('العضو لا يحذف', delReason === 'admin_only_delete', 'reason=' + delReason);

    const admStore = await call('/api/ops', { method: 'POST', token: tokenB, body: { ops: [op('e2e-b-adm-' + stamp, 'employees', 5, { id: 5, name: 'x' })] } });
    const admReason = (admStore.data.rejected || [])[0] && (admStore.data.rejected || [])[0].reason;
    check('العضو لا يكتب مخزن الإدارة', admReason === 'forbidden_store', 'reason=' + admReason);

    // 9) تعارض: نفس السجل يعدّله الجهازان — كلاهما يُخزَّن، والترتيب هو الحاكم
    const conflictA = await call('/api/ops', { method: 'POST', token: tokenA, body: { ops: [op('e2e-conf-a-' + stamp, 'transactions', tx1.entityId, { id: tx1.entityId, amount: 999, note: 'A-edited' })] } });
    const conflictB = await call('/api/ops', { method: 'POST', token: tokenB, body: { ops: [op('e2e-conf-b-' + stamp, 'transactions', tx1.entityId, { id: tx1.entityId, amount: 111, note: 'B-edited' })] } });
    const allOps = await call('/api/ops?since=0', { token: tokenA });
    const sameEntity = (allOps.data.ops || []).filter(o => String(o.entityId) === String(tx1.entityId));
    const lastNote = sameEntity.length ? sameEntity[sameEntity.length - 1].payload.note : null;
    check('التعارض يُخزَّن كعمليتين والترتيب يفصل', conflictA.status === 200 && conflictB.status === 200 && sameEntity.length >= 2, 'ops=' + sameEntity.length + ' last=' + lastNote);

    // 10) أصل أجنبي يُرفض
    const evil = await call('/api/ops?since=0', { token: tokenA, origin: 'https://evil.example' });
    check('أصل أجنبي مرفوض', evil.status === 403, 'status=' + evil.status);

    // 11) snapshot: دفع ثم أحدث
    const snap = await call('/api/snapshot', { method: 'POST', token: tokenA, body: { payload: { transactions: [tx1.payload, tx2.payload], products: [pr1.payload] }, kind: 'full' } });
    const latest = await call('/api/snapshot/latest', { token: tokenB });
    check('اللقطة تُكتب وتُقرأ', snap.status === 200 && latest.status === 200 && !!latest.data.snapshot, 'push=' + snap.status + ' latest=' + latest.status);
    // العضو لا يكتب لقطة كاملة (تستبدل حالة المساحة).
    const snapB = await call('/api/snapshot', { method: 'POST', token: tokenB, body: { payload: { transactions: [] } } });
    check('العضو لا يكتب لقطة', snapB.status === 403, 'status=' + snapB.status);

    // 12) الحالة
    const st = await call('/api/state', { token: tokenA });
    check('الحالة تعرض جهازين', st.status === 200 && st.data.devices >= 2, 'devices=' + st.data.devices + ' ops=' + st.data.ops);

    console.log('\n' + (fail ? '❌ فشل ' + fail + ' من ' + (pass + fail) : '✅ نجح كل الفحوص (' + pass + ')'));
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
