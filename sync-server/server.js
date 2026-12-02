// Local dev server for sync-server/worker.js using Node 24 built-in sqlite.
// Usage: node --experimental-sqlite server.js
// Env: PORT=8787 DB_PATH=./data.db APP_ORIGIN=http://localhost:8787
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from './worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');

function wrapStmt(sql) {
  const st = db.prepare(sql);
  return {
    bind(...args) {
      return {
        async first() { return st.get(...args) || null; },
        async all() { return { results: st.all(...args) }; },
        async run() {
          const info = st.run(...args);
          return { meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
        }
      };
    },
    async first() { return st.get() || null; },
    async all() { return { results: st.all() }; },
    async run() { const info = st.run(); return { meta: { changes: Number(info.changes || 0) } }; }
  };
}

const env = {
  APP_ORIGIN: process.env.APP_ORIGIN || '',
  DEBUG: process.env.DEBUG || '',
  OPS_SOFT_LIMIT: process.env.OPS_SOFT_LIMIT || '',
  OPS_KEEP: process.env.OPS_KEEP || '',
  DB: {
    prepare(sql) { return wrapStmt(sql); },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
      return out;
    }
  }
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    // The worker only trusts cf-connecting-ip (x-forwarded-for is spoofable).
    // Locally the socket address plays that role so rate limits still work.
    const headers = Object.assign({}, req.headers);
    if (!headers['cf-connecting-ip']) {
      headers['cf-connecting-ip'] = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
    }
    const request = new Request(url.toString(), {
      method: req.method,
      headers: headers,
      body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body
    });
    const response = await worker.fetch(request, env);
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    const ab = await response.arrayBuffer();
    res.end(Buffer.from(ab));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'server_error', message: String(e && e.message || e) }));
  }
});

server.listen(PORT, () => console.log(`Sync server listening on http://localhost:${PORT}`));
