/**
 * Sales Manager sync API (Cloudflare Worker + D1).
 * Offline-first: devices push immutable operations and pull everything newer than a cursor.
 * Extended: roles/admin, snapshots, device management, web dashboard, full-state endpoints.
 * No third-party dependencies.
 */

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: Object.assign({}, JSON_HEADERS, extraHeaders) });
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const RATE = {
  ipWindowMs: 15 * 60 * 1000,
  ipMaxFails: 10,
  wsWindowMs: 60 * 60 * 1000,
  wsMaxFails: 30,
  createWindowMs: 60 * 60 * 1000,
  createMax: 5
};

function clientIp(request) {
  const h = request.headers;
  const direct = h.get('cf-connecting-ip');
  if (direct) return direct.trim();
  const fwd = (h.get('x-forwarded-for') || '').split(',')[0];
  return (fwd || 'unknown').trim();
}

async function ipHashFor(request) {
  return (await sha256Hex('ip:' + clientIp(request))).slice(0, 32);
}

function rateLimited(retryAfter) {
  return json({ error: 'rate_limited', retryAfter: retryAfter }, 429, { 'retry-after': String(retryAfter) });
}

function nowIso() { return new Date().toISOString(); }

async function pairRateStatus(env, ipHash, workspaceId, action) {
  if (action === 'create') {
    const since = new Date(Date.now() - RATE.createWindowMs).toISOString();
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n, MIN(ts) AS first FROM pair_attempts WHERE ip_hash = ?1 AND action = 'create' AND ts >= ?2"
    ).bind(ipHash, since).first();
    if (row && Number(row.n) >= RATE.createMax) {
      const until = new Date(row.first).getTime() + RATE.createWindowMs;
      return { blocked: true, retryAfter: Math.max(60, Math.ceil((until - Date.now()) / 1000)) };
    }
    return { blocked: false };
  }

  const ipSince = new Date(Date.now() - RATE.ipWindowMs).toISOString();
  const ipRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n, MIN(ts) AS first FROM pair_attempts WHERE ip_hash = ?1 AND action = 'join' AND ok = 0 AND ts >= ?2"
  ).bind(ipHash, ipSince).first();
  if (ipRow && Number(ipRow.n) >= RATE.ipMaxFails) {
    const until = new Date(ipRow.first).getTime() + RATE.ipWindowMs;
    return { blocked: true, retryAfter: Math.max(60, Math.ceil((until - Date.now()) / 1000)) };
  }

  if (workspaceId) {
    const wsSince = new Date(Date.now() - RATE.wsWindowMs).toISOString();
    const wsRow = await env.DB.prepare(
      "SELECT COUNT(*) AS n, MIN(ts) AS first FROM pair_attempts WHERE workspace_id = ?1 AND ok = 0 AND ts >= ?2"
    ).bind(workspaceId, wsSince).first();
    if (wsRow && Number(wsRow.n) >= RATE.wsMaxFails) {
      const until = new Date(wsRow.first).getTime() + RATE.wsWindowMs;
      return { blocked: true, retryAfter: Math.max(60, Math.ceil((until - Date.now()) / 1000)) };
    }
  }

  return { blocked: false };
}

async function recordPairAttempt(env, ipHash, workspaceId, action, ok) {
  const ts = nowIso();
  await env.DB.prepare(
    'INSERT INTO pair_attempts (ip_hash, workspace_id, action, ok, ts) VALUES (?1, ?2, ?3, ?4, ?5)'
  ).bind(ipHash, workspaceId || '', action, ok ? 1 : 0, ts).run();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare('DELETE FROM pair_attempts WHERE ts < ?1').bind(cutoff).run().catch(() => {});
}

function safeParse(value) {
  if (!value) return null;
  try { return JSON.parse(value); } catch (e) { return null; }
}

function randomPairCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function bearer(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function deviceFor(request, env) {
  const token = bearer(request);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT id, workspace_id, role, name FROM devices WHERE token_hash = ?1'
  ).bind(hash).first();
  if (!row) return null;
  const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await env.DB.prepare('UPDATE devices SET last_seen = ?1 WHERE id = ?2 AND (last_seen IS NULL OR last_seen < ?3)')
    .bind(nowIso(), row.id, stale).run().catch(() => {});
  return { id: row.id, workspaceId: row.workspace_id, role: row.role || 'member', name: row.name || '' };
}

function originAllowed(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const allowed = (env.APP_ORIGIN || '').replace(/\/$/, '');
  if (!allowed) return true;
  if (origin.replace(/\/$/, '') === allowed) return true;
  try {
    const url = new URL(origin);
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
  } catch (e) { /* ignore */ }
  return false;
}

function corsHeaders(request) {
  const origin = request.headers.get('origin') || '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-private-network': 'true',
    'access-control-max-age': '86400',
    'vary': 'origin'
  };
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch (e) { return null; }
}

async function cursorFor(env, workspaceId) {
  const row = await env.DB.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS cursor FROM ops WHERE workspace_id = ?1'
  ).bind(workspaceId).first();
  return row && row.cursor ? Number(row.cursor) : 0;
}

/* ---------------- pair ---------------- */
async function handlePair(request, env) {
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);

  const deviceName = String(body.deviceName || 'جهاز').slice(0, 60);
  const platform = String(body.platform || '').slice(0, 20);
  const code = String(body.code || '').replace(/\D/g, '');
  const requestedRole = String(body.role || '').slice(0, 20);

  const ipHash = await ipHashFor(request);
  let workspaceId = '';
  let pairCode = '';
  let role = 'member';

  if (!code) {
    const createRate = await pairRateStatus(env, ipHash, '', 'create');
    if (createRate.blocked) return rateLimited(createRate.retryAfter);
    workspaceId = crypto.randomUUID();
    let created = false;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      pairCode = randomPairCode();
      try {
        await env.DB.prepare('INSERT INTO workspaces (id, pair_code, created_at) VALUES (?1, ?2, ?3)')
          .bind(workspaceId, pairCode, nowIso()).run();
        created = true;
      } catch (e) { /* retry */ }
    }
    if (!created) return json({ error: 'pair_code_unavailable' }, 503);
    await recordPairAttempt(env, ipHash, workspaceId, 'create', true);
    role = 'admin'; // workspace creator is admin
  } else {
    const ws = await env.DB.prepare('SELECT id, created_at FROM workspaces WHERE pair_code = ?1').bind(code).first();
    const joinRate = await pairRateStatus(env, ipHash, ws ? ws.id : '', 'join');
    if (joinRate.blocked) return rateLimited(joinRate.retryAfter);
    if (!ws) {
      await recordPairAttempt(env, ipHash, '', 'join', false);
      return json({ error: 'invalid_code' }, 404);
    }
    const ageMs = Date.now() - new Date(ws.created_at).getTime();
    if (ageMs > 24 * 60 * 60 * 1000) {
      await recordPairAttempt(env, ipHash, ws.id, 'join', false);
      return json({ error: 'expired_code' }, 410);
    }
    workspaceId = ws.id;
    role = requestedRole === 'admin' ? 'member' : 'member'; // joining via code is member; admin promotion is explicit
    await recordPairAttempt(env, ipHash, ws.id, 'join', true);
  }

  const deviceId = crypto.randomUUID();
  const token = randomHex(32);
  await env.DB.prepare(
    'INSERT INTO devices (id, workspace_id, name, platform, role, token_hash, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
  ).bind(deviceId, workspaceId, deviceName, platform, role, await sha256Hex(token), nowIso(), nowIso()).run();

  return json({ workspaceId, deviceId, token, pairCode: pairCode || null, role });
}

async function handleNewCode(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  if (device.role !== 'admin') return json({ error: 'forbidden' }, 403);
  const code = randomPairCode();
  await env.DB.prepare('UPDATE workspaces SET pair_code = ?1, created_at = ?2 WHERE id = ?3')
    .bind(code, nowIso(), device.workspaceId).run();
  return json({ pairCode: code });
}

/* ---------------- ops ---------------- */
async function handlePush(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const ops = Array.isArray(body.ops) ? body.ops.slice(0, 500) : [];
  if (!ops.length) return json({ accepted: 0, cursor: await cursorFor(env, device.workspaceId) });

  const stmt = env.DB.prepare(
    'INSERT OR IGNORE INTO ops (op_id, workspace_id, device_id, device_role, ts, store, entity_id, kind, payload) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)'
  );
  const batch = [];
  for (const op of ops) {
    const opId = String(op.opId || '').slice(0, 120);
    const store = String(op.store || '').slice(0, 60);
    if (!opId || !store) continue;
    const payload = op.payload == null ? null : JSON.stringify(op.payload);
    if (payload && payload.length > 500000) return json({ error: 'payload_too_large', opId }, 413);
    batch.push(stmt.bind(
      opId,
      device.workspaceId,
      device.id,
      device.role || 'member',
      String(op.ts || nowIso()).slice(0, 40),
      store,
      String(op.entityId == null ? '' : op.entityId).slice(0, 120),
      String(op.kind || 'upsert').slice(0, 20),
      payload
    ));
  }
  let inserted = 0;
  if (batch.length) {
    const results = await env.DB.batch(batch);
    inserted = (results || []).reduce((sum, r) => sum + ((r && r.meta && r.meta.changes) ? Number(r.meta.changes) : 0), 0);
  }
  return json({ accepted: inserted, cursor: await cursorFor(env, device.workspaceId) });
}

async function handlePull(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const since = Number(url.searchParams.get('since') || 0) || 0;
  const limit = Math.min(Number(url.searchParams.get('limit') || 500) || 500, 1000);
  const { results } = await env.DB.prepare(
    'SELECT seq, op_id, device_id, device_role, ts, store, entity_id, kind, payload FROM ops WHERE workspace_id = ?1 AND seq > ?2 ORDER BY seq ASC LIMIT ?3'
  ).bind(device.workspaceId, since, limit).all();

  const ops = (results || []).map((row) => ({
    seq: Number(row.seq),
    opId: row.op_id,
    deviceId: row.device_id,
    deviceRole: row.device_role || 'member',
    ts: row.ts,
    store: row.store,
    entityId: row.entity_id,
    kind: row.kind,
    payload: safeParse(row.payload)
  }));
  return json({ cursor: ops.length ? ops[ops.length - 1].seq : since, deviceId: device.id, ops });
}

/* ---------------- state / devices ---------------- */
async function handleState(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const devices = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE workspace_id = ?1').bind(device.workspaceId).first();
  const ops = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(seq),0) AS cursor FROM ops WHERE workspace_id = ?1').bind(device.workspaceId).first();
  const snap = await env.DB.prepare('SELECT ts FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 1').bind(device.workspaceId).first();
  return json({
    deviceId: device.id,
    role: device.role,
    devices: devices ? Number(devices.n) : 0,
    ops: ops ? Number(ops.n) : 0,
    cursor: ops ? Number(ops.cursor) : 0,
    lastSnapshotAt: snap ? snap.ts : null
  });
}

async function handleDevices(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const { results } = await env.DB.prepare(
    'SELECT id, name, platform, role, created_at, last_seen FROM devices WHERE workspace_id = ?1 ORDER BY created_at ASC'
  ).bind(device.workspaceId).all();
  return json({ devices: (results || []).map(r => ({ id: r.id, name: r.name, platform: r.platform, role: r.role, createdAt: r.created_at, lastSeen: r.last_seen, isSelf: r.id === device.id })) });
}

async function handleDeleteDevice(request, env, deviceId) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (device.role !== 'admin') return json({ error: 'forbidden' }, 403);
  if (deviceId === device.id) return json({ error: 'cannot_delete_self' }, 400);
  await env.DB.prepare('DELETE FROM devices WHERE id = ?1 AND workspace_id = ?2').bind(deviceId, device.workspaceId).run();
  return json({ ok: true });
}

/* ---------------- snapshots ---------------- */
async function handleSnapshotPush(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const payload = body.payload == null ? null : JSON.stringify(body.payload);
  if (!payload) return json({ error: 'missing_payload' }, 400);
  if (payload.length > 5_000_000) return json({ error: 'payload_too_large' }, 413);
  const id = crypto.randomUUID();
  const ts = String(body.ts || nowIso()).slice(0, 40);
  const kind = String(body.kind || 'full').slice(0, 20);
  await env.DB.prepare(
    'INSERT INTO snapshots (id, workspace_id, device_id, ts, kind, payload) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
  ).bind(id, device.workspaceId, device.id, ts, kind, payload).run();
  // keep last 30 snapshots per workspace
  await env.DB.prepare(
    'DELETE FROM snapshots WHERE workspace_id = ?1 AND id NOT IN (SELECT id FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 30)'
  ).bind(device.workspaceId).run().catch(() => {});
  return json({ ok: true, id, ts });
}

async function handleSnapshotLatest(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const row = await env.DB.prepare(
    'SELECT id, device_id, ts, kind, payload FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 1'
  ).bind(device.workspaceId).first();
  if (!row) return json({ snapshot: null });
  return json({ snapshot: { id: row.id, deviceId: row.device_id, ts: row.ts, kind: row.kind, payload: safeParse(row.payload) } });
}

async function handleSnapshotList(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const { results } = await env.DB.prepare(
    'SELECT id, device_id, ts, kind, LENGTH(payload) AS bytes FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 30'
  ).bind(device.workspaceId).all();
  return json({ snapshots: (results || []).map(r => ({ id: r.id, deviceId: r.device_id, ts: r.ts, kind: r.kind, bytes: Number(r.bytes || 0) })) });
}

/* ---------------- dashboard ---------------- */
const DASHBOARD_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>لوحة التحكم - إدارة المبيعات</title>
<style>
:root{--bg:#0f172a;--card:#111827;--muted:#94a3b8;--text:#e5e7eb;--accent:#22c55e;--danger:#ef4444;--border:#1f2937}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,Segoe UI,Arial;background:var(--bg);color:var(--text)}
.wrap{max-width:1200px;margin:0 auto;padding:16px}.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:12px}
h1,h2{margin:0 0 10px}h1{font-size:1.3rem}h2{font-size:1rem;color:#cbd5e1}
input,select,textarea,button{font:inherit}input,select,textarea{width:100%;padding:10px;border-radius:8px;border:1px solid #334155;background:#0b1220;color:var(--text)}
textarea{min-height:180px;font-family:ui-monospace,monospace;font-size:12px}
button{padding:10px 14px;border-radius:8px;border:0;background:#2563eb;color:#fff;cursor:pointer}button.secondary{background:#334155}button.danger{background:var(--danger)}button:disabled{opacity:.5;cursor:not-allowed}
.row{display:flex;gap:8px;flex-wrap:wrap}.row>*{flex:1}.muted{color:var(--muted);font-size:.85rem}.ok{color:var(--accent)}.err{color:var(--danger)}
table{width:100%;border-collapse:collapse;font-size:.85rem}th,td{padding:8px;border-bottom:1px solid var(--border);text-align:right;vertical-align:top}th{color:#cbd5e1;position:sticky;top:0;background:var(--card)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}.stat{background:#0b1220;border:1px solid var(--border);border-radius:10px;padding:10px}.stat .v{font-size:1.3rem;font-weight:700}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:#1e293b;font-size:.75rem}.hidden{display:none}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}.toolbar button{width:auto}
.list{max-height:420px;overflow:auto;border:1px solid var(--border);border-radius:8px}
pre{white-space:pre-wrap;word-break:break-word;background:#0b1220;padding:10px;border-radius:8px;max-height:300px;overflow:auto}
</style>
</head>
<body><div class="wrap">
  <div class="card">
    <h1>لوحة التحكم السحابية — إدارة المبيعات</h1>
    <div class="muted">عرض/تحكم من أي جهاز عبر نفس مساحة المزامنة. التعديلات تُرسل كعمليات مزامنة للأجهزة.</div>
  </div>

  <div class="card" id="authCard">
    <h2>الاتصال</h2>
    <div class="row">
      <div><label class="muted">رابط السيرفر</label><input id="baseUrl" placeholder="https://your-worker.example.com"></div>
      <div><label class="muted">Token الجهاز/الإدارة</label><input id="token" placeholder="Bearer token"></div>
    </div>
    <div class="row" style="margin-top:8px">
      <div><label class="muted">أو كود اقتران (لإنشاء جهاز إدارة)</label><input id="pairCode" placeholder="6 أرقام" inputmode="numeric"></div>
      <div><label class="muted">اسم الجهاز</label><input id="deviceName" placeholder="لوحة الويب"></div>
    </div>
    <div class="toolbar" style="margin-top:10px">
      <button id="connectBtn">اتصال</button>
      <button id="pairBtn" class="secondary">ربط بكود</button>
      <button id="createBtn" class="secondary">إنشاء مساحة جديدة</button>
    </div>
    <div id="authMsg" class="muted"></div>
  </div>

  <div id="app" class="hidden">
    <div class="card">
      <div class="toolbar">
        <button id="refreshBtn">تحديث</button>
        <button id="pullOpsBtn" class="secondary">سحب العمليات</button>
        <button id="loadSnapBtn" class="secondary">تحميل آخر Snapshot</button>
        <button id="logoutBtn" class="danger">قطع الاتصال المحلي</button>
      </div>
      <div id="status" class="muted"></div>
      <div class="grid" id="stats" style="margin-top:10px"></div>
    </div>

    <div class="card">
      <h2>الأجهزة</h2>
      <div class="list"><table><thead><tr><th>الاسم</th><th>الدور</th><th>المنصة</th><th>آخر ظهور</th><th>إجراء</th></tr></thead><tbody id="devicesBody"></tbody></table></div>
    </div>

    <div class="card">
      <h2>البيانات (من آخر Snapshot)</h2>
      <div class="row">
        <div><label class="muted">المخزن</label><select id="storeSelect"></select></div>
        <div><label class="muted">بحث</label><input id="searchInput" placeholder="id / اسم / نص"></div>
      </div>
      <div class="toolbar" style="margin-top:10px">
        <button id="newRowBtn" class="secondary">سجل جديد</button>
        <button id="saveRowBtn">حفظ/إرسال كتعديل</button>
        <button id="deleteRowBtn" class="danger">حذف السجل</button>
      </div>
      <div class="row">
        <div><div class="muted">السجلات</div><div class="list"><table><thead><tr><th>id</th><th>ملخص</th><th>ts</th></tr></thead><tbody id="rowsBody"></tbody></table></div></div>
        <div><div class="muted">JSON السجل (عدل وأرسل)</div><textarea id="rowJson"></textarea></div>
      </div>
      <div id="dataMsg" class="muted" style="margin-top:8px"></div>
    </div>

    <div class="card">
      <h2>تشخيص</h2>
      <pre id="diag"></pre>
    </div>
  </div>
</div>
<script>
const $=id=>document.getElementById(id);
const LS={base:'sm_dash_base',token:'sm_dash_token'};
let state={base:'',token:'',snapshot:null,store:'',selectedId:null};
function msg(el,t,cls){el.className=cls||'muted';el.textContent=t||''}
function saveCfg(){localStorage.setItem(LS.base,state.base);localStorage.setItem(LS.token,state.token)}
function loadCfg(){state.base=localStorage.getItem(LS.base)||location.origin;state.token=localStorage.getItem(LS.token)||'';$('baseUrl').value=state.base;$('token').value=state.token}
async function api(path,opts={}){
  const res=await fetch(state.base.replace(/\\/+$/,'')+path,{...opts,headers:{'content-type':'application/json',...(state.token?{authorization:'Bearer '+state.token}:{}),...(opts.headers||{})}});
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw Object.assign(new Error(data.error||('HTTP '+res.status)),{status:res.status,data});
  return data;
}
function storesFromSnapshot(s){if(!s||!s.payload) return []; return Object.keys(s.payload).filter(k=>Array.isArray(s.payload[k])).sort()}
function summarize(row){for(const k of ['name','title','merchantName','customerName','desc','description','type']){if(row&&row[k]) return String(row[k]).slice(0,60)} return ''}
function renderStats(info){$('stats').innerHTML=[['الدور',info.role],['الأجهزة',info.devices],['العمليات',info.ops],['Cursor',info.cursor],['آخر Snapshot',info.lastSnapshotAt?new Date(info.lastSnapshotAt).toLocaleString('ar-EG-u-nu-latn'):'—']].map(([k,v])=>\`<div class="stat"><div class="muted">\${k}</div><div class="v">\${v}</div></div>\`).join('')}
async function refresh(){
  msg($('status'),'جارٍ التحديث...');
  const info=await api('/api/state');
  renderStats(info);
  const dev=await api('/api/devices');
  $('devicesBody').innerHTML=(dev.devices||[]).map(d=>\`<tr><td>\${d.name||''} \${d.isSelf?'<span class="pill">هذا الجهاز</span>':''}</td><td>\${d.role||''}</td><td>\${d.platform||''}</td><td class="muted">\${d.lastSeen?new Date(d.lastSeen).toLocaleString('ar-EG-u-nu-latn'):''}</td><td>\${(!d.isSelf&&info.role==='admin')?\`<button class="danger" data-del="\${d.id}">حذف</button>\`:''}</td></tr>\`).join('');
  $('devicesBody').querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{if(!confirm('حذف الجهاز؟'))return;await api('/api/devices/'+b.dataset.del,{method:'DELETE'});refresh()});
  msg($('status'),'متصل.','ok'); $('diag').textContent=JSON.stringify(info,null,2);
}
async function loadSnapshot(){const r=await api('/api/snapshot/latest'); state.snapshot=r.snapshot; renderStores(); msg($('dataMsg'), state.snapshot?'تم تحميل آخر Snapshot: '+state.snapshot.ts:'لا يوجد Snapshot بعد. ارفع نسخة من التطبيق.');}
function renderStores(){const stores=storesFromSnapshot(state.snapshot); const sel=$('storeSelect'); sel.innerHTML=stores.map(s=>\`<option value="\${s}">\${s}</option>\`).join(''); if(!stores.includes(state.store)) state.store=stores[0]||''; sel.value=state.store; renderRows();}
function renderRows(){const s=state.store; const q=($('searchInput').value||'').toLowerCase(); const arr=(state.snapshot&&state.snapshot.payload&&state.snapshot.payload[s])||[]; const filtered=arr.filter(r=>!q||JSON.stringify(r).toLowerCase().includes(q)).slice(0,500);
  $('rowsBody').innerHTML=filtered.map(r=>\`<tr data-id="\${String(r.id)}" style="cursor:pointer"><td>\${r.id}</td><td>\${summarize(r)}</td><td class="muted">\${r.__ts||r.ts||r.date||''}</td></tr>\`).join('');
  $('rowsBody').querySelectorAll('tr[data-id]').forEach(tr=>tr.onclick=()=>{state.selectedId=tr.dataset.id; const row=arr.find(x=>String(x.id)===String(state.selectedId)); $('rowJson').value=row?JSON.stringify(row,null,2):'';});
}
async function pushOp(op){await api('/api/ops',{method:'POST',body:JSON.stringify({ops:[op]})});}
function newOp(store,entityId,kind,payload){return {opId:'web-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10),store,entityId:String(entityId),kind,ts:new Date().toISOString(),payload};}
$('connectBtn').onclick=async()=>{try{state.base=$('baseUrl').value.trim();state.token=$('token').value.trim();saveCfg();await refresh();$('authCard').classList.add('hidden');$('app').classList.remove('hidden');await loadSnapshot().catch(()=>{});}catch(e){msg($('authMsg'),e.message,'err')}}
async function doPair(create){try{state.base=$('baseUrl').value.trim();saveCfg();const body={deviceName:$('deviceName').value.trim()||'لوحة الويب',platform:'web',role:'admin'}; if(!create) body.code=($('pairCode').value||'').replace(/\\D/g,''); const r=await api('/api/pair',{method:'POST',body:JSON.stringify(body)}); state.token=r.token; $('token').value=r.token; saveCfg(); msg($('authMsg'),'تم الربط. Token: '+r.token+(r.pairCode?' | كود pairing: '+r.pairCode:''),'ok'); $('connectBtn').click(); }catch(e){msg($('authMsg'),e.message,'err')}}
$('pairBtn').onclick=()=>doPair(false); $('createBtn').onclick=()=>doPair(true);
$('refreshBtn').onclick=()=>refresh().catch(e=>msg($('status'),e.message,'err'));
$('pullOpsBtn').onclick=()=>refresh().catch(e=>msg($('status'),e.message,'err'));
$('loadSnapBtn').onclick=()=>loadSnapshot().catch(e=>msg($('dataMsg'),e.message,'err'));
$('logoutBtn').onclick=()=>{state.token='';saveCfg();location.reload()};
$('storeSelect').onchange=e=>{state.store=e.target.value;state.selectedId=null;$('rowJson').value='';renderRows()};
$('searchInput').oninput=renderRows;
$('newRowBtn').onclick=()=>{state.selectedId=null;$('rowJson').value=JSON.stringify({id:Date.now()},null,2)};
$('saveRowBtn').onclick=async()=>{try{const s=state.store; if(!s) throw new Error('اختر مخزن'); const row=JSON.parse($('rowJson').value||'{}'); if(row.id==null) throw new Error('id مطلوب'); row.__ts=new Date().toISOString(); row.__dev='web-admin'; await pushOp(newOp(s,row.id,'upsert',row)); const arr=(state.snapshot&&state.snapshot.payload&&state.snapshot.payload[s])||[]; const idx=arr.findIndex(x=>String(x.id)===String(row.id)); if(idx>=0) arr[idx]=row; else arr.push(row); renderRows(); msg($('dataMsg'),'تم إرسال التعديل. سيصل للأجهزة عند المزامنة.','ok');}catch(e){msg($('dataMsg'),e.message,'err')}};
$('deleteRowBtn').onclick=async()=>{try{const s=state.store; const row=JSON.parse($('rowJson').value||'{}'); if(row.id==null) throw new Error('اختر سجل'); if(!confirm('حذف '+s+' #'+row.id+'؟')) return; await pushOp(newOp(s,row.id,'delete',null)); const arr=(state.snapshot&&state.snapshot.payload&&state.snapshot.payload[s])||[]; const idx=arr.findIndex(x=>String(x.id)===String(row.id)); if(idx>=0) arr.splice(idx,1); $('rowJson').value=''; renderRows(); msg($('dataMsg'),'تم إرسال الحذف.','ok');}catch(e){msg($('dataMsg'),e.message,'err')}};
loadCfg(); if(state.token){$('connectBtn').click();}
</script></body></html>`;

async function handleDashboard(request) {
  return new Response(DASHBOARD_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

/* ---------------- schema bootstrap ---------------- */
let schemaReady = null;
function ensureSchema(env) {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const ddl = [
      'CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, pair_code TEXT NOT NULL, created_at TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, platform TEXT, role TEXT NOT NULL DEFAULT \'member\', token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen TEXT)',
      'CREATE INDEX IF NOT EXISTS idx_devices_workspace ON devices(workspace_id)',
      'CREATE TABLE IF NOT EXISTS ops (seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, device_role TEXT NOT NULL DEFAULT \'member\', ts TEXT NOT NULL, store TEXT NOT NULL, entity_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT)',
      'CREATE INDEX IF NOT EXISTS idx_ops_workspace_seq ON ops(workspace_id, seq)',
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_code ON workspaces(pair_code)',
      'CREATE TABLE IF NOT EXISTS pair_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, ip_hash TEXT NOT NULL, workspace_id TEXT, action TEXT NOT NULL, ok INTEGER NOT NULL, ts TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS idx_pair_attempts_ip ON pair_attempts(ip_hash, action, ts)',
      'CREATE INDEX IF NOT EXISTS idx_pair_attempts_ws ON pair_attempts(workspace_id, ts)',
      'CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, ts TEXT NOT NULL, kind TEXT NOT NULL DEFAULT \'full\', payload TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS idx_snapshots_workspace_ts ON snapshots(workspace_id, ts DESC)'
    ];
    for (const sql of ddl) await env.DB.prepare(sql).run();
    // lightweight migrations for existing DBs
    try { await env.DB.prepare("ALTER TABLE devices ADD COLUMN role TEXT NOT NULL DEFAULT 'member'").run(); } catch (e) {}
    try { await env.DB.prepare("ALTER TABLE ops ADD COLUMN device_role TEXT NOT NULL DEFAULT 'member'").run(); } catch (e) {}
    return true;
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

/* ---------------- router ---------------- */
async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  await ensureSchema(env);

  if (method === 'GET' && (path === '/' || path === '/dashboard' || path === '/dashboard.html')) return handleDashboard(request);
  if (method === 'GET' && path === '/api/health') {
    const okDb = await env.DB.prepare('SELECT 1 AS ok').first().then(r => !!(r && r.ok)).catch(() => false);
    return json({ ok: true, db: okDb, time: nowIso() });
  }
  if (method === 'POST' && path === '/api/pair') return handlePair(request, env);
  if (method === 'POST' && path === '/api/pair/code') return handleNewCode(request, env);
  if (method === 'POST' && path === '/api/ops') return handlePush(request, env);
  if (method === 'GET' && path === '/api/ops') return handlePull(request, env);
  if (method === 'GET' && path === '/api/state') return handleState(request, env);
  if (method === 'GET' && path === '/api/devices') return handleDevices(request, env);
  if (method === 'DELETE' && path.startsWith('/api/devices/')) return handleDeleteDevice(request, env, decodeURIComponent(path.slice('/api/devices/'.length)));
  if (method === 'POST' && path === '/api/snapshot') return handleSnapshotPush(request, env);
  if (method === 'GET' && path === '/api/snapshot/latest') return handleSnapshotLatest(request, env);
  if (method === 'GET' && path === '/api/snapshot/list') return handleSnapshotList(request, env);

  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    if (request.method.toUpperCase() === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    try {
      const response = await route(request, env);
      const headers = new Headers(response.headers);
      const cors = corsHeaders(request);
      Object.keys(cors).forEach((key) => headers.set(key, cors[key]));
      return new Response(response.body, { status: response.status, headers: headers });
    } catch (e) {
      return json({ error: 'server_error', message: String(e && e.message || e) }, 500);
    }
  }
};
