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

/* ---------------- security limits ---------------- */
// كود الاقتران صالح 30 دقيقة ويُستهلك بعد أول جهاز ينضم.
const PAIR_CODE_TTL_MS = 30 * 60 * 1000;
// الجهاز غير النشط كل هذه المدة يُطرد ويحتاج كود اقتران جديداً.
const TOKEN_IDLE_MS = 180 * 24 * 60 * 60 * 1000;
// حدود التخزين لكل مساحة عمل (حماية من استنزاف D1).
const MAX_OPS_PER_WORKSPACE = 250000;
const MAX_OP_PAYLOAD = 500000;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
// تقليم العمليات: عند تجاوز الحد اللين نحذف الأقدم ونُبقي آخر OPS_KEEP.
// لا يُحذف أي op لا يغطيه Snapshot أحدث منه (منع فقدان قابل للاسترجاع).
const DEFAULT_OPS_SOFT_LIMIT = 200000;
const DEFAULT_OPS_KEEP = 150000;

function opsSoftLimit(env) {
  const n = Number(env && env.OPS_SOFT_LIMIT);
  return isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_OPS_SOFT_LIMIT;
}

function opsKeep(env) {
  const soft = opsSoftLimit(env);
  const n = Number(env && env.OPS_KEEP);
  const keep = isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_OPS_KEEP;
  return Math.max(1, Math.min(keep, soft - 1));
}

// لا نقبل تواريخ من المستقبل (كانت تسمح بتثبيت سجل إلى الأبد).
const MAX_TS_SKEW_MS = 5 * 60 * 1000;

// المخازن التي يحق للعضو (غير المدير) الكتابة فيها.
const MEMBER_WRITABLE_STORES = new Set([
  'products', 'merchants', 'installments',
  'transactions', 'merchantSales', 'merchantPayments', 'merchantPurchases',
  'merchantPaymentsOut', 'stockMovements', 'arabonSales'
]);

// حقول مشتركة مسموحة لكل مخزن.
const COMMON_MEMBER_FIELDS = ['id', 'createdAt', 'updatedAt', 'notes'];

// الحقول المسموحة لكل مخزن للعضو (أي حقل خارج القائمة لا يُخزَّن).
const MEMBER_STORE_FIELDS = {
  products: [
    'name', 'barcode', 'sku', 'code', 'category', 'unit', 'sellPrice', 'costPrice',
    'price', 'cost', 'stock', 'quantity', 'minStock', 'minQuantity', 'expenses',
    'archived', 'description', 'image', 'imageUrl', 'tax', 'taxRate', 'supplierId',
    'expiry', 'expiryDate', 'openingStock', 'warehouse', 'active', 'imei', 'deviceName'
  ],
  merchants: [
    'name', 'phone', 'phone2', 'address', 'email', 'type', 'category',
    'openingBalance', 'creditLimit', 'taxNumber', 'archived', 'tags', 'whatsapp'
  ],
  installments: [
    'contractNo', 'merchantId', 'customerId', 'productId', 'deviceName', 'productName',
    'purchasePrice', 'paidUpfront', 'unitCost', 'totalAmount', 'downPayment',
    'paidAmount', 'remainingBalance', 'totalAfterInterest', 'interestRate',
    'interestAmount', 'numInstallments', 'monthlyAmount', 'firstDueDate',
    'startDate', 'schedule', 'payments', 'agreements', 'status', 'isPaid',
    'discount', 'date', 'employeeId', 'saleId', 'transactionId',
    'lastPaymentDate', 'penalty', 'graceDays'
  ],
  transactions: [
    'type', 'subType', 'amount', 'accountId', 'productId', 'productName',
    'merchantId', 'merchantName', 'employeeId', 'employeeName', 'category',
    'discount', 'tax', 'total', 'subtotal', 'sourceType', 'sourceId',
    'operationType', 'date', 'instId', 'installmentId', 'arabonId', 'partnerId',
    'toAccountId', 'fromAccountId', 'paymentSeq', 'slotIndex', 'receiptNo',
    'reversalOf', 'unitCost', 'cost', 'costPrice', 'price', 'unitPrice',
    'quantity', 'ref', 'reference', 'paid', 'paidAmount', 'remaining',
    'paymentMethod', 'method', 'checkNumber', 'bankName', 'dueDate', 'status',
    'currency', 'exchangeRate', 'transId', 'journalEntryId', 'description'
  ],
  stockMovements: [
    'productId', 'productName', 'type', 'qty', 'quantity', 'ref', 'sourceType',
    'sourceId', 'date', 'unitCost', 'cost', 'reason', 'reference', 'employeeId',
    'warehouse', 'balanceAfter'
  ],
  arabonSales: [
    'merchantId', 'customerId', 'productId', 'deviceName', 'productName', 'unitCost',
    'sellPrice', 'depositAmount', 'remainingAmount', 'remainingPaymentMethod',
    'accountId', 'dueDate', 'interestRate', 'numInstallments', 'monthlyAmount',
    'firstDueDate', 'schedule', 'isPaid', 'remainingBalance', 'date', 'amount',
    'deposit', 'total', 'status', 'convertedToSale', 'transactionId', 'employeeId',
    'refunded', 'refundAmount', 'sourceType', 'sourceId'
  ],
  merchantSales: [
    'merchantId', 'merchantName', 'productId', 'productName', 'quantity', 'qty',
    'price', 'unitPrice', 'costPrice', 'unitCost', 'total', 'discount', 'date',
    'status', 'paid', 'paidAmount', 'remaining', 'employeeId', 'transactionId',
    'transactionIds', 'commission', 'invoiceNo', 'deliveryDate', 'sourceType', 'sourceId'
  ],
  merchantPayments: [
    'merchantId', 'merchantName', 'amount', 'date', 'method', 'paymentMethod',
    'ref', 'transactionId', 'transactionIds', 'employeeId', 'accountId', 'status',
    'description', 'invoiceNo', 'cashAmount', 'bankAmount', 'sourceType', 'sourceId'
  ],
  merchantPurchases: [
    'merchantId', 'merchantName', 'productId', 'productName', 'quantity', 'qty',
    'costPrice', 'unitCost', 'total', 'amount', 'discount', 'date', 'method',
    'paymentMethod', 'ref', 'transactionId', 'transactionIds', 'employeeId',
    'accountId', 'status', 'description', 'invoiceNo', 'items', 'price',
    'sourceType', 'sourceId'
  ],
  merchantPaymentsOut: [
    'merchantId', 'merchantName', 'amount', 'date', 'method', 'paymentMethod',
    'ref', 'transactionId', 'transactionIds', 'employeeId', 'accountId', 'status',
    'description', 'invoiceNo', 'cashAmount', 'bankAmount', 'sourceType', 'sourceId'
  ]
};

const MEMBER_FIELD_SETS = {};
function memberFieldsFor(store) {
  if (!MEMBER_FIELD_SETS[store]) {
    const list = COMMON_MEMBER_FIELDS.concat(MEMBER_STORE_FIELDS[store] || []);
    MEMBER_FIELD_SETS[store] = new Set(list);
  }
  return MEMBER_FIELD_SETS[store];
}

// يجلب مالك كل سجل (من أنشأه) — استعلام واحد لكل حزمة من 40 زوجاً (حد D1 للمعاملات).
async function loadRecordOwners(env, workspaceId, pairs) {
  const owners = {};
  if (!pairs.length) return owners;
  for (let start = 0; start < pairs.length; start += 40) {
    const chunk = pairs.slice(start, start + 40);
    const params = [workspaceId];
    const conds = [];
    for (const pair of chunk) {
      params.push(pair.store, pair.entityId);
      conds.push('(store = ?' + (params.length - 1) + ' AND entity_id = ?' + params.length + ')');
    }
    const sql = 'SELECT store, entity_id, created_by_role FROM record_owner WHERE workspace_id = ?1 AND (' + conds.join(' OR ') + ')';
    const { results } = await env.DB.prepare(sql).bind(...params).all();
    for (const row of results || []) {
      owners[row.store + '\u0000' + row.entity_id] = row.created_by_role;
    }
  }
  return owners;
}

function clampTs(value) {
  const t = Date.parse(String(value == null ? '' : value));
  const now = Date.now();
  if (!isFinite(t)) return new Date(now).toISOString();
  const floor = Date.parse('2020-01-01T00:00:00Z');
  return new Date(Math.min(Math.max(t, floor), now + MAX_TS_SKEW_MS)).toISOString();
}

function cleanDeviceName(value) {
  const text = String(value == null ? '' : value)
    .replace(/[<>&"'`\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return text || 'جهاز';
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function clientIp(request) {
  // cf-connecting-ip only: x-forwarded-for is client-controlled and would let an
  // attacker bypass every pairing rate limit by rotating a spoofed header.
  const direct = request.headers.get('cf-connecting-ip');
  if (direct) return direct.trim();
  return 'untrusted';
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
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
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
    'SELECT id, workspace_id, role, name, created_at, last_seen FROM devices WHERE token_hash = ?1'
  ).bind(hash).first();
  if (!row) return null;
  // انتهاء صلاحية الجهاز الخامل: التوكن لم يعد صالحاً بعد هذه المدة.
  const idleRef = row.last_seen || row.created_at;
  const idleAge = Date.now() - new Date(idleRef).getTime();
  if (isFinite(idleAge) && idleAge > TOKEN_IDLE_MS) return null;
  const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await env.DB.prepare('UPDATE devices SET last_seen = ?1 WHERE id = ?2 AND (last_seen IS NULL OR last_seen < ?3)')
    .bind(nowIso(), row.id, stale).run().catch(() => {});
  return { id: row.id, workspaceId: row.workspace_id, role: row.role || 'member', name: row.name || '' };
}

function ownOrigin(request) {
  try { return new URL(request.url).origin.replace(/\/$/, ''); } catch (e) { return ''; }
}

function originAllowed(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // التطبيقات الأصلية لا ترسل Origin
  const normalized = origin.replace(/\/$/, '');
  // نفس أصل العامل (لوحة التحكم والصفحات المخدومة منه) مسموح دائماً.
  const own = ownOrigin(request);
  if (own && normalized === own) return true;
  const allowed = (env.APP_ORIGIN || '').replace(/\/$/, '');
  if (allowed && normalized === allowed) return true;
  try {
    const url = new URL(normalized);
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
  } catch (e) { /* ignore */ }
  // بدون APP_ORIGIN لم يعد يُقبل أي أصل عشوائي.
  return false;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  const base = {
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-private-network': 'true',
    'access-control-max-age': '86400',
    'vary': 'origin'
  };
  // لا نعكس أي أصل عشوائي: فقط الأصل المسموح (أو طلب بلا Origin من تطبيق أصلي).
  if (!origin) base['access-control-allow-origin'] = '*';
  else if (originAllowed(request, env)) base['access-control-allow-origin'] = origin;
  return base;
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

/* ---------------- pruning ---------------- */
async function opsCountFor(env, workspaceId) {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM ops WHERE workspace_id = ?1'
  ).bind(workspaceId).first();
  return row ? Number(row.n) || 0 : 0;
}

// أعلى seq تم تقليمه لهذه المساحة (0 = لا تقليم).
async function prunedThroughFor(env, workspaceId) {
  const row = await env.DB.prepare(
    'SELECT pruned_through FROM workspace_prune WHERE workspace_id = ?1'
  ).bind(workspaceId).first();
  return row && row.pruned_through ? Number(row.pruned_through) : 0;
}

// يحذف أقدم العمليات فقط إذا وُجد Snapshot يغطيها زمنياً.
// يعيد { pruned, through } أو سبب عدم التقليم.
async function maybePruneOps(env, workspaceId) {
  const soft = opsSoftLimit(env);
  const keep = opsKeep(env);
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM ops WHERE workspace_id = ?1'
  ).bind(workspaceId).first();
  const count = countRow ? Number(countRow.n) : 0;
  if (count <= soft) return { pruned: 0, reason: 'below_limit' };

  // لا تقليم بلا نسخة كاملة: العمليات المحذوفة يجب أن تكون قابلة للاستعادة.
  const snap = await env.DB.prepare(
    'SELECT id, ts FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 1'
  ).bind(workspaceId).first();
  if (!snap || !snap.ts) return { pruned: 0, reason: 'no_snapshot' };

  const offset = Math.max(0, count - keep);
  const cutRow = await env.DB.prepare(
    'SELECT seq FROM ops WHERE workspace_id = ?1 ORDER BY seq ASC LIMIT 1 OFFSET ?2'
  ).bind(workspaceId, offset).first();
  if (!cutRow) return { pruned: 0, reason: 'no_cutoff' };
  const cutSeq = Number(cutRow.seq) || 0;
  if (!cutSeq) return { pruned: 0, reason: 'no_cutoff' };

  // نلتزم بتغطية النسخة: لا نحذف عملية أحدث من أحدث Snapshot.
  const span = await env.DB.prepare(
    'SELECT COUNT(*) AS n, COALESCE(MAX(seq), 0) AS max_seq FROM ops WHERE workspace_id = ?1 AND seq < ?2 AND ts <= ?3'
  ).bind(workspaceId, cutSeq, snap.ts).first();
  const n = span ? Number(span.n) : 0;
  if (!n) return { pruned: 0, reason: 'snapshot_too_old' };
  const through = Number(span.max_seq) || 0;
  if (!through) return { pruned: 0, reason: 'no_cutoff' };

  await env.DB.prepare(
    'DELETE FROM ops WHERE workspace_id = ?1 AND seq <= ?2 AND ts <= ?3'
  ).bind(workspaceId, through, snap.ts).run();

  await env.DB.prepare(
    'INSERT INTO workspace_prune (workspace_id, pruned_through, pruned_at, deleted_ops, snapshot_id) VALUES (?1, ?2, ?3, ?4, ?5) ' +
    'ON CONFLICT(workspace_id) DO UPDATE SET ' +
    'pruned_through = MAX(workspace_prune.pruned_through, excluded.pruned_through), ' +
    'pruned_at = excluded.pruned_at, ' +
    'deleted_ops = workspace_prune.deleted_ops + excluded.deleted_ops, ' +
    'snapshot_id = excluded.snapshot_id'
  ).bind(workspaceId, through, nowIso(), n, snap.id || null).run();

  return { pruned: n, through };
}

/* ---------------- pair ---------------- */
async function handlePair(request, env) {
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);

  // اسم الجهاز يُنقّى من أي وسوم/اقتباسات: يُعرض في لوحة التحكم.
  const deviceName = cleanDeviceName(body.deviceName);
  const platform = String(body.platform || '').slice(0, 20);
  const code = String(body.code || '').replace(/\D/g, '');

  const ipHash = await ipHashFor(request);
  let workspaceId = '';
  let pairCode = '';
  let role = 'member';
  let consumedCode = null;

  if (!code) {
    const createRate = await pairRateStatus(env, ipHash, '', 'create');
    if (createRate.blocked) return rateLimited(createRate.retryAfter);
    workspaceId = crypto.randomUUID();
    let created = false;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      pairCode = randomPairCode();
      try {
        await env.DB.prepare('INSERT INTO workspaces (id, pair_code, created_at, pair_code_at, pair_code_used) VALUES (?1, ?2, ?3, ?3, 0)')
          .bind(workspaceId, pairCode, nowIso()).run();
        created = true;
      } catch (e) { /* retry */ }
    }
    if (!created) return json({ error: 'pair_code_unavailable' }, 503);
    await recordPairAttempt(env, ipHash, workspaceId, 'create', true);
    role = 'admin'; // workspace creator is admin
  } else {
    const ws = await env.DB.prepare(
      'SELECT id, created_at, pair_code_at, pair_code_used FROM workspaces WHERE pair_code = ?1'
    ).bind(code).first();
    const joinRate = await pairRateStatus(env, ipHash, ws ? ws.id : '', 'join');
    if (joinRate.blocked) return rateLimited(joinRate.retryAfter);
    if (!ws) {
      await recordPairAttempt(env, ipHash, '', 'join', false);
      return json({ error: 'invalid_code' }, 404);
    }
    // الكود يُستخدم مرة واحدة فقط.
    if (Number(ws.pair_code_used) === 1) {
      await recordPairAttempt(env, ipHash, ws.id, 'join', false);
      return json({ error: 'code_used', ttlMinutes: Math.round(PAIR_CODE_TTL_MS / 60000) }, 410);
    }
    const issuedAt = ws.pair_code_at || ws.created_at;
    const ageMs = Date.now() - new Date(issuedAt).getTime();
    if (!isFinite(ageMs) || ageMs < 0 || ageMs > PAIR_CODE_TTL_MS) {
      await recordPairAttempt(env, ipHash, ws.id, 'join', false);
      return json({ error: 'expired_code', ttlMinutes: Math.round(PAIR_CODE_TTL_MS / 60000) }, 410);
    }
    workspaceId = ws.id;
    role = 'member'; // joining via code is member; admin promotion is explicit
    consumedCode = ws.id;
  }

  const deviceId = crypto.randomUUID();
  const token = randomHex(32);
  await env.DB.prepare(
    'INSERT INTO devices (id, workspace_id, name, platform, role, token_hash, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
  ).bind(deviceId, workspaceId, deviceName, platform, role, await sha256Hex(token), nowIso(), nowIso()).run();

  // استهلاك الكود بعد نجاح إضافة الجهاز (فشل الإدخال لا يُهدر الكود).
  if (consumedCode) {
    await env.DB.prepare('UPDATE workspaces SET pair_code_used = 1 WHERE id = ?1').bind(consumedCode).run();
  }

  return json({ workspaceId, deviceId, token, pairCode: pairCode || null, role });
}

async function handleNewCode(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  if (device.role !== 'admin') return json({ error: 'forbidden' }, 403);
  const code = randomPairCode();
  const issuedAt = nowIso();
  await env.DB.prepare('UPDATE workspaces SET pair_code = ?1, pair_code_at = ?2, pair_code_used = 0 WHERE id = ?3')
    .bind(code, issuedAt, device.workspaceId).run();
  return json({
    pairCode: code,
    expiresAt: new Date(Date.now() + PAIR_CODE_TTL_MS).toISOString(),
    ttlMinutes: Math.round(PAIR_CODE_TTL_MS / 60000)
  });
}

/* ---------------- ops ---------------- */
async function handlePush(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const ops = Array.isArray(body.ops) ? body.ops.slice(0, 500) : [];
  if (!ops.length) return json({ accepted: 0, rejected: [], cursor: await cursorFor(env, device.workspaceId) });

  // حماية من استنزاف التخزين: تقليم الأقدم عند الحد اللين ثم حد أقصى صارم.
  const soft = opsSoftLimit(env);
  let countNow = await opsCountFor(env, device.workspaceId);
  let pruned = 0;
  let prunedThrough = 0;
  if (countNow >= soft) {
    try {
      const p = await maybePruneOps(env, device.workspaceId);
      pruned = p && p.pruned ? p.pruned : 0;
      prunedThrough = p && p.through ? p.through : 0;
      if (pruned) countNow = await opsCountFor(env, device.workspaceId);
    } catch (e) { /* pruning must never fail the push */ }
  }
  if (countNow >= MAX_OPS_PER_WORKSPACE) {
    return json({ error: 'workspace_full', limit: MAX_OPS_PER_WORKSPACE }, 507);
  }

  const isAdmin = device.role === 'admin';
  const stmt = env.DB.prepare(
    'INSERT OR IGNORE INTO ops (op_id, workspace_id, device_id, device_role, ts, store, entity_id, kind, payload) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)'
  );
  const candidates = [];
  const rejected = [];
  const strippedReport = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const opId = String(op.opId || '').slice(0, 120);
    const store = String(op.store || '').slice(0, 60);
    const kind = String(op.kind || 'upsert').slice(0, 20);
    if (!opId || !store) continue;
    const entityId = String(op.entityId == null ? '' : op.entityId).slice(0, 120);

    // فصل الصلاحيات: العضو لا يعدّل مخازن الإدارة ولا يحذف سجلات مالية.
    if (!isAdmin) {
      if (kind !== 'upsert' && kind !== 'delete') { rejected.push({ opId, reason: 'unsupported_kind' }); continue; }
      if (!MEMBER_WRITABLE_STORES.has(store)) { rejected.push({ opId, reason: 'forbidden_store', store }); continue; }
      // الحذف قرار إداري: عضو مخترق لا يستطيع محو بيانات المساحة.
      if (kind === 'delete') { rejected.push({ opId, reason: 'admin_only_delete', store }); continue; }
    }

    let payload = null;
    if (kind !== 'delete' && op.payload != null) {
      if (typeof op.payload !== 'object' || Array.isArray(op.payload)) { rejected.push({ opId, reason: 'bad_payload' }); continue; }
      let row = Object.assign({}, op.payload);
      if (!isAdmin) {
        // معرّف السجل يجب أن يطابق المعرّف المعلن.
        if (row.id == null || String(row.id) !== entityId) { rejected.push({ opId, reason: 'id_mismatch' }); continue; }
        // حقول هذا المخزن المسموحة فقط هي التي تُخزَّن.
        const allowed = memberFieldsFor(store);
        const clean = {};
        const stripped = [];
        for (const key of Object.keys(row)) {
          if (allowed.has(key)) clean[key] = row[key];
          else if (key.indexOf('__') !== 0) stripped.push(key);
        }
        if (stripped.length) strippedReport.push({ opId, store, fields: stripped.slice(0, 10) });
        row = clean;
      }
      try { payload = JSON.stringify(row); } catch (e) { rejected.push({ opId, reason: 'bad_payload' }); continue; }
      if (payload.length > MAX_OP_PAYLOAD) { rejected.push({ opId, reason: 'payload_too_large' }); continue; }
    }

    candidates.push({ opId, store, kind, ts: clampTs(op.ts), entityId, payload });
  }

  // العضو لا يعدّل سجلاً أنشأه المدير.
  if (!isAdmin && candidates.length) {
    const pairs = [];
    const seenKeys = new Set();
    for (const c of candidates) {
      const key = c.store + '\u0000' + c.entityId;
      if (c.kind === 'delete' || seenKeys.has(key)) continue;
      seenKeys.add(key);
      pairs.push({ store: c.store, entityId: c.entityId });
    }
    const owners = await loadRecordOwners(env, device.workspaceId, pairs);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const c = candidates[i];
      if (owners[c.store + '\u0000' + c.entityId] === 'admin') {
        rejected.push({ opId: c.opId, reason: 'admin_record', store: c.store });
        candidates.splice(i, 1);
      }
    }
  }

  const batch = [];
  const opSlots = [];
  const rememberOwner = env.DB.prepare(
    'INSERT OR IGNORE INTO record_owner (workspace_id, store, entity_id, created_by_role, created_by_device, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
  );
  const forgetOwner = env.DB.prepare(
    'DELETE FROM record_owner WHERE workspace_id = ?1 AND store = ?2 AND entity_id = ?3'
  );
  for (const c of candidates) {
    opSlots.push(batch.length);
    batch.push(stmt.bind(c.opId, device.workspaceId, device.id, device.role || 'member', c.ts, c.store, c.entityId, c.kind, c.payload));
    if (c.kind === 'delete') batch.push(forgetOwner.bind(device.workspaceId, c.store, c.entityId));
    else batch.push(rememberOwner.bind(device.workspaceId, c.store, c.entityId, device.role || 'member', device.id, c.ts));
  }
  let inserted = 0;
  if (batch.length) {
    const results = await env.DB.batch(batch);
    inserted = opSlots.reduce((sum, idx) => {
      const r = results && results[idx];
      return sum + ((r && r.meta && r.meta.changes) ? Number(r.meta.changes) : 0);
    }, 0);
  }
  return json({
    accepted: inserted,
    rejected: rejected.slice(0, 100),
    rejectedCount: rejected.length,
    strippedFields: strippedReport.slice(0, 50),
    pruned: pruned,
    prunedThrough: prunedThrough,
    cursor: await cursorFor(env, device.workspaceId)
  });
}

async function handlePull(request, env) {
  const device = await deviceFor(request, env);
  if (!device) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const since = Number(url.searchParams.get('since') || 0) || 0;
  const limit = Math.min(Number(url.searchParams.get('limit') || 500) || 500, 1000);

  // إذا قُلّمت عمليات أقدم من مؤشر الجهاز، لا يمكنه الاستمرار من cursor قديم:
  // نطلب منه استعادة أحدث Snapshot كامل ثم المتابعة من prunedThrough.
  const prunedThrough = await prunedThroughFor(env, device.workspaceId);
  if (since < prunedThrough) {
    const snap = await env.DB.prepare(
      'SELECT id, ts FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 1'
    ).bind(device.workspaceId).first();
    return json({
      resyncRequired: true,
      prunedThrough: prunedThrough,
      cursor: prunedThrough,
      snapshot: snap ? { id: snap.id, ts: snap.ts } : null,
      deviceId: device.id,
      ops: []
    });
  }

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
  // النسخة الكاملة تُعرض في لوحة التحكم: جهاز عضو لا يحق له كتابتها.
  if (device.role !== 'admin') return json({ error: 'forbidden', reason: 'admin_only' }, 403);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  if (body.payload == null || typeof body.payload !== 'object') return json({ error: 'missing_payload' }, 400);
  const payload = JSON.stringify(body.payload);
  if (payload.length > MAX_SNAPSHOT_BYTES) return json({ error: 'payload_too_large', limit: MAX_SNAPSHOT_BYTES }, 413);
  const id = crypto.randomUUID();
  const ts = clampTs(body.ts);
  const kind = String(body.kind || 'full').slice(0, 20);
  await env.DB.prepare(
    'INSERT INTO snapshots (id, workspace_id, device_id, ts, kind, payload) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
  ).bind(id, device.workspaceId, device.id, ts, kind, payload).run();
  // keep last 30 snapshots per workspace
  await env.DB.prepare(
    'DELETE FROM snapshots WHERE workspace_id = ?1 AND id NOT IN (SELECT id FROM snapshots WHERE workspace_id = ?1 ORDER BY ts DESC LIMIT 30)'
  ).bind(device.workspaceId).run().catch(() => {});
  let pruned = 0;
  let prunedThrough = 0;
  try {
    const p = await maybePruneOps(env, device.workspaceId);
    pruned = p && p.pruned ? p.pruned : 0;
    prunedThrough = p && p.through ? p.through : 0;
  } catch (e) { /* pruning must never fail the snapshot */ }
  return json({ ok: true, id, ts, pruned, prunedThrough });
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
<script nonce="__CSP_NONCE__">
const $=id=>document.getElementById(id);
function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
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
function renderStats(info){$('stats').innerHTML=[['الدور',info.role],['الأجهزة',info.devices],['العمليات',info.ops],['Cursor',info.cursor],['آخر Snapshot',info.lastSnapshotAt?new Date(info.lastSnapshotAt).toLocaleString('ar-EG-u-nu-latn'):'—']].map(([k,v])=>\`<div class="stat"><div class="muted">\${esc(k)}</div><div class="v">\${esc(v)}</div></div>\`).join('')}
async function refresh(){
  msg($('status'),'جارٍ التحديث...');
  const info=await api('/api/state');
  renderStats(info);
  const dev=await api('/api/devices');
  $('devicesBody').innerHTML=(dev.devices||[]).map(d=>\`<tr><td>\${esc(d.name||'')} \${d.isSelf?'<span class="pill">هذا الجهاز</span>':''}</td><td>\${esc(d.role||'')}</td><td>\${esc(d.platform||'')}</td><td class="muted">\${esc(d.lastSeen?new Date(d.lastSeen).toLocaleString('ar-EG-u-nu-latn'):'')}</td><td>\${(!d.isSelf&&info.role==='admin')?\`<button class="danger" data-del="\${esc(d.id)}">حذف</button>\`:''}</td></tr>\`).join('');
  $('devicesBody').querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{if(!confirm('حذف الجهاز؟'))return;await api('/api/devices/'+b.dataset.del,{method:'DELETE'});refresh()});
  msg($('status'),'متصل.','ok'); $('diag').textContent=JSON.stringify(info,null,2);
}
async function loadSnapshot(){const r=await api('/api/snapshot/latest'); state.snapshot=r.snapshot; renderStores(); msg($('dataMsg'), state.snapshot?'تم تحميل آخر Snapshot: '+state.snapshot.ts:'لا يوجد Snapshot بعد. ارفع نسخة من التطبيق.');}
function renderStores(){const stores=storesFromSnapshot(state.snapshot); const sel=$('storeSelect'); sel.innerHTML=stores.map(s=>\`<option value="\${esc(s)}">\${esc(s)}</option>\`).join(''); if(!stores.includes(state.store)) state.store=stores[0]||''; sel.value=state.store; renderRows();}
function renderRows(){const s=state.store; const q=($('searchInput').value||'').toLowerCase(); const arr=(state.snapshot&&state.snapshot.payload&&state.snapshot.payload[s])||[]; const filtered=arr.filter(r=>!q||JSON.stringify(r).toLowerCase().includes(q)).slice(0,500);
  $('rowsBody').innerHTML=filtered.map(r=>\`<tr data-id="\${esc(String(r.id))}" style="cursor:pointer"><td>\${esc(r.id)}</td><td>\${esc(summarize(r))}</td><td class="muted">\${esc(r.__ts||r.ts||r.date||'')}</td></tr>\`).join('');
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
  // nonce لكل طلب: يمنع أي سكربت مُحقون من التنفيذ حتى لو تسللت وسوم HTML.
  const nonce = randomHex(16);
  const html = DASHBOARD_HTML.split('__CSP_NONCE__').join(nonce);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self' https:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer'
    }
  });
}

/* ---------------- schema bootstrap ---------------- */
let schemaReady = null;
function ensureSchema(env) {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const ddl = [
      'CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, pair_code TEXT NOT NULL, created_at TEXT NOT NULL, pair_code_at TEXT, pair_code_used INTEGER NOT NULL DEFAULT 0)',
      'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, platform TEXT, role TEXT NOT NULL DEFAULT \'member\', token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen TEXT)',
      'CREATE INDEX IF NOT EXISTS idx_devices_workspace ON devices(workspace_id)',
      'CREATE TABLE IF NOT EXISTS ops (seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, device_role TEXT NOT NULL DEFAULT \'member\', ts TEXT NOT NULL, store TEXT NOT NULL, entity_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT)',
      'CREATE INDEX IF NOT EXISTS idx_ops_workspace_seq ON ops(workspace_id, seq)',
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_code ON workspaces(pair_code)',
      'CREATE TABLE IF NOT EXISTS pair_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, ip_hash TEXT NOT NULL, workspace_id TEXT, action TEXT NOT NULL, ok INTEGER NOT NULL, ts TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS idx_pair_attempts_ip ON pair_attempts(ip_hash, action, ts)',
      'CREATE INDEX IF NOT EXISTS idx_pair_attempts_ws ON pair_attempts(workspace_id, ts)',
      'CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, ts TEXT NOT NULL, kind TEXT NOT NULL DEFAULT \'full\', payload TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS idx_snapshots_workspace_ts ON snapshots(workspace_id, ts DESC)',
      'CREATE TABLE IF NOT EXISTS record_owner (workspace_id TEXT NOT NULL, store TEXT NOT NULL, entity_id TEXT NOT NULL, created_by_role TEXT NOT NULL, created_by_device TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, store, entity_id))',
      'CREATE INDEX IF NOT EXISTS idx_ops_workspace_entity ON ops(workspace_id, store, entity_id, seq)',
      'CREATE TABLE IF NOT EXISTS workspace_prune (workspace_id TEXT PRIMARY KEY, pruned_through INTEGER NOT NULL DEFAULT 0, pruned_at TEXT, deleted_ops INTEGER NOT NULL DEFAULT 0, snapshot_id TEXT)',
      'CREATE TABLE IF NOT EXISTS licenses (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, plan TEXT NOT NULL, max_devices INTEGER NOT NULL DEFAULT 1, expires_at TEXT, status TEXT NOT NULL DEFAULT \'active\', created_at TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS license_devices (license_id TEXT NOT NULL, workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, bound_at TEXT NOT NULL, PRIMARY KEY (license_id, device_id))',
      'CREATE INDEX IF NOT EXISTS idx_license_devices_ws ON license_devices(workspace_id, device_id)'
    ];
    for (const sql of ddl) await env.DB.prepare(sql).run();
    // lightweight migrations for existing DBs
    try { await env.DB.prepare("ALTER TABLE devices ADD COLUMN role TEXT NOT NULL DEFAULT 'member'").run(); } catch (e) {}
    try { await env.DB.prepare('ALTER TABLE workspaces ADD COLUMN pair_code_at TEXT').run(); } catch (e) {}
    try { await env.DB.prepare('ALTER TABLE workspaces ADD COLUMN pair_code_used INTEGER NOT NULL DEFAULT 0').run(); } catch (e) {}
    try { await env.DB.prepare("ALTER TABLE ops ADD COLUMN device_role TEXT NOT NULL DEFAULT 'member'").run(); } catch (e) {}
    // تهيئة ملكية السجلات من سجل العمليات القائم (مرة واحدة لكل قاعدة).
    try {
      const { results } = await env.DB.prepare('SELECT COUNT(*) AS n FROM record_owner').all();
      const n = results && results[0] ? Number(results[0].n) : 0;
      if (!n) {
        await env.DB.prepare(
          'INSERT OR IGNORE INTO record_owner (workspace_id, store, entity_id, created_by_role, created_by_device, created_at) ' +
          "SELECT o.workspace_id, o.store, o.entity_id, o.device_role, o.device_id, o.ts FROM ops o " +
          "JOIN (SELECT workspace_id, store, entity_id, MIN(seq) AS first_seq FROM ops WHERE kind <> 'delete' GROUP BY workspace_id, store, entity_id) f ON f.first_seq = o.seq"
        ).run();
      }
    } catch (e) {}
    return true;
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

/* ---------------- licenses (معطّل افتراضياً) ---------------- */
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

/* ---------------- router ---------------- */
async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // إلزام HTTPS: التوكن وكلمات المرور لا تُرسل عبر قناة غير مشفرة.
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') {
    return json({ error: 'https_required' }, 403);
  }
  // كل المسارات تحميها سياسة الأصل، وليس فقط مسارات الكتابة.
  if (!originAllowed(request, env)) return json({ error: 'origin' }, 403);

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
  if (method === 'GET' && path === '/api/license/status') return handleLicenseStatus(request, env);
  if (method === 'POST' && path === '/api/license/activate') return handleLicenseActivate(request, env);
  if (method === 'POST' && path === '/api/license/issue') return handleLicenseIssue(request, env);

  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    if (request.method.toUpperCase() === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    try {
      const response = await route(request, env);
      const headers = new Headers(response.headers);
      const cors = corsHeaders(request, env);
      Object.keys(cors).forEach((key) => headers.set(key, cors[key]));
      headers.set('x-content-type-options', 'nosniff');
      if (new URL(request.url).protocol === 'https:') {
        headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
      }
      return new Response(response.body, { status: response.status, headers: headers });
    } catch (e) {
      // لا نكشف تفاصيل داخلية للعميل (قد تحتوي أسماء جداول أو مسارات).
      try { console.error('sync_error', (e && e.stack) || e); } catch (err) { /* ignore */ }
      const body = { error: 'server_error' };
      if (env && String(env.DEBUG) === '1') body.message = String((e && e.message) || e);
      return json(body, 500);
    }
  }
};
