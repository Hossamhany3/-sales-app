#!/usr/bin/env node
/* patch-license-server.js — ترخيص عبر السيرفر، معطّل افتراضياً (لا يمنع أي طلب) */
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'sync-server', 'worker.js');
const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
let src = raw.split('\r\n').join('\n');

const patches = [];
function patch(n, f, r) { patches.push({ name: n, find: f, replace: r }); }

/* 1) جداول الترخيص داخل ensureSchema (idempotent) */
patch('license-ddl',
`      'CREATE TABLE IF NOT EXISTS workspace_prune (workspace_id TEXT PRIMARY KEY, pruned_through INTEGER NOT NULL DEFAULT 0, pruned_at TEXT, deleted_ops INTEGER NOT NULL DEFAULT 0, snapshot_id TEXT)'
    ];`,
`      'CREATE TABLE IF NOT EXISTS workspace_prune (workspace_id TEXT PRIMARY KEY, pruned_through INTEGER NOT NULL DEFAULT 0, pruned_at TEXT, deleted_ops INTEGER NOT NULL DEFAULT 0, snapshot_id TEXT)',
      'CREATE TABLE IF NOT EXISTS licenses (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, plan TEXT NOT NULL, max_devices INTEGER NOT NULL DEFAULT 1, expires_at TEXT, status TEXT NOT NULL DEFAULT \\'active\\', created_at TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS license_devices (license_id TEXT NOT NULL, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, bound_at TEXT NOT NULL, PRIMARY KEY (license_id, device_id))',
      'CREATE INDEX IF NOT EXISTS idx_license_devices_ws ON license_devices(workspace_id, device_id)'
    ];`);

/* 2) دوال الترخيص قبل الراوتر */
patch('license-handlers',
`/* ---------------- router ---------------- */`,
`/* ---------------- licenses (معطّل افتراضياً) ---------------- */
// مهم: لا يوجد أي فحص ترخيص في مسارات المزامنة/الاقتران/الدفع.
// الترخيص يظهر كحالة فقط، والقفل (إن فُعّل) قرار عميل لا سيرفر:
// LICENSING_ENFORCED=1 في بيئة العامل يجعل status يقول enforced=true فقط.
function licensingEnforced(env) {
  return String(env && env.LICENSING_ENFORCED || '') === '1';
}

function normalizeLicenseKey(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
}

async function licenseKeyHash(key) {
  return sha256Hex('lic:' + normalizeLicenseKey(key));
}

function formatLicenseKey(hex) {
  return (String(hex).slice(0, 20).toUpperCase().match(/.{1,5}/g) || []).join('-');
}

function licenseState(row) {
  if (!row) return { active: false, reason: 'no_license', plan: null, expiresAt: null };
  const expired = row.expires_at ? (new Date(row.expires_at).getTime() < Date.now()) : false;
  const ok = row.status === 'active' && !expired;
  return {
    active: ok,
    reason: ok ? null : (expired ? 'expired' : 'inactive'),
    plan: row.plan || null,
    expiresAt: row.expires_at || null
  };
}

async function licenseRowFor(env, workspaceId, deviceId) {
  return await env.DB.prepare(
    'SELECT l.id, l.plan, l.expires_at, l.status FROM license_devices d JOIN licenses l ON l.id = d.license_id WHERE d.workspace_id = ?1 AND d.device_id = ?2'
  ).bind(workspaceId, deviceId).first();
}

async function handleLicenseStatus(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const row = await licenseRowFor(env, device.workspaceId, device.id);
  const st = licenseState(row);
  return json({
    enforced: licensingEnforced(env),
    licensingAvailable: true,
    active: st.active,
    reason: st.reason,
    plan: st.plan,
    expiresAt: st.expiresAt
  });
}

async function handleLicenseActivate(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const key = normalizeLicenseKey(body.key);
  if (key.length < 10) return json({ error: 'invalid_key' }, 400);
  const hash = await licenseKeyHash(key);
  const lic = await env.DB.prepare('SELECT id, plan, max_devices, expires_at, status FROM licenses WHERE key_hash = ?1').bind(hash).first();
  if (!lic) return json({ error: 'invalid_key' }, 404);
  const st = licenseState(lic);
  if (!st.active) return json({ error: 'license_' + (st.reason || 'inactive') }, 410);
  const bound = await env.DB.prepare('SELECT device_id FROM license_devices WHERE license_id = ?1').bind(lic.id).all();
  const ids = (bound.results || []).map(function (r) { return r.device_id; });
  if (ids.indexOf(device.id) < 0) {
    const maxDevices = Number(lic.max_devices || 1);
    if (ids.length >= maxDevices) return json({ error: 'device_limit', maxDevices: maxDevices }, 409);
    await env.DB.prepare('INSERT OR IGNORE INTO license_devices (license_id, workspace_id, device_id, bound_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(lic.id, device.workspaceId, device.id, nowIso()).run();
  }
  return json({ ok: true, enforced: licensingEnforced(env), active: true, plan: lic.plan, expiresAt: lic.expires_at || null });
}

async function handleLicenseIssue(request, env) {
  const secret = String(env && env.LICENSE_ADMIN_SECRET || '');
  if (!secret) return json({ error: 'issuer_disabled' }, 503);
  const got = String(request.headers.get('x-license-admin') || '');
  const [a, b] = await Promise.all([sha256Hex(got), sha256Hex(secret)]);
  if (a !== b) return json({ error: 'forbidden' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const plan = String(body.plan || 'basic').slice(0, 20);
  const days = Math.max(1, Math.min(3650, Number(body.days) || 365));
  const count = Math.max(1, Math.min(50, Number(body.count) || 1));
  const maxDevices = Math.max(1, Math.min(20, Number(body.maxDevices) || 1));
  const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
  const keys = [];
  for (let i = 0; i < count; i++) {
    const key = formatLicenseKey(randomHex(10));
    await env.DB.prepare('INSERT OR IGNORE INTO licenses (id, key_hash, plan, max_devices, expires_at, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(crypto.randomUUID(), await licenseKeyHash(key), plan, maxDevices, expiresAt, 'active', nowIso()).run();
    keys.push(key);
  }
  return json({ ok: true, keys: keys, plan: plan, days: days, expiresAt: expiresAt, maxDevices: maxDevices });
}

/* ---------------- router ---------------- */`);

/* 3) المسارات (لا تُضاف أي بوابة على المسارات الأخرى) */
patch('license-routes',
`  if (method === 'GET' && path === '/api/snapshot/list') return handleSnapshotList(request, env);`,
`  if (method === 'GET' && path === '/api/snapshot/list') return handleSnapshotList(request, env);
  if (method === 'GET' && path === '/api/license/status') return handleLicenseStatus(request, env);
  if (method === 'POST' && path === '/api/license/activate') return handleLicenseActivate(request, env);
  if (method === 'POST' && path === '/api/license/issue') return handleLicenseIssue(request, env);`);

let failed = 0;
for (const p of patches) {
    const c = src.split(p.find).length - 1;
    if (c !== 1) { console.error('✗ ' + p.name + ': ' + c); failed++; continue; }
    src = src.replace(p.find, () => p.replace);
    console.log('✓ ' + p.name);
}
if (failed) process.exit(1);
fs.writeFileSync(FILE, src.split('\n').join(eol), 'utf8');
console.log('تم تعديل worker.js');
