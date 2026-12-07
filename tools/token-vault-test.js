/*
 * Behavioural test for the web token vault in android-apk/www/bridge.js.
 * Runs the bridge in a vm with a fake Storage + IndexedDB + WebCrypto:
 *   1) legacy plaintext tokens are encrypted and removed from localStorage
 *   2) reload decrypts them back from IndexedDB
 *   3) updates/removals keep the storage and vault in sync
 *   4) without WebCrypto the legacy token is kept (never silently lost)
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const nodeCrypto = require('crypto').webcrypto;

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'android-apk', 'www', 'bridge.js'), 'utf8');
const DB_NAME = 'salesapp_secure_v1';

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function makeStorage(initial) {
  const data = Object.assign({}, initial || {});
  class Storage {
    getItem(k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; }
    setItem(k, v) { data[String(k)] = String(v); }
    removeItem(k) { delete data[String(k)]; }
    key(i) { const keys = Object.keys(data); return i >= 0 && i < keys.length ? keys[i] : null; }
    get length() { return Object.keys(data).length; }
  }
  return { storage: new Storage(), data: data, Storage: Storage };
}

function makeIndexedDB() {
  const dbs = new Map();
  function storeMap(dbName, storeName, create) {
    let db = dbs.get(dbName);
    if (!db) {
      if (!create) return null;
      db = new Map();
      dbs.set(dbName, db);
    }
    let store = db.get(storeName);
    if (!store) {
      if (!create) return null;
      store = new Map();
      db.set(storeName, store);
    }
    return store;
  }
  function makeDb(name) {
    return {
      objectStoreNames: { contains(n) { return !!storeMap(name, n, false); } },
      createObjectStore(n) { storeMap(name, n, true); return {}; },
      transaction(storeName) {
        const store = storeMap(name, storeName, true);
        return {
          objectStore() {
            return {
              get(key) {
                const req = {};
                queueMicrotask(() => { req.result = store.get(key); if (req.onsuccess) req.onsuccess(); });
                return req;
              },
              put(val, key) {
                store.set(key, val);
                const req = {};
                queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
                return req;
              },
              delete(key) {
                store.delete(key);
                const req = {};
                queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
                return req;
              }
            };
          }
        };
      }
    };
  }
  return {
    _dbs: dbs,
    dump(db, store) {
      const s = storeMap(db, store, false);
      return s ? new Map(s) : new Map();
    },
    open(name) {
      const req = {};
      queueMicrotask(() => {
        const isNew = !dbs.has(name);
        const db = isNew ? makeDb(name) : makeDb(name);
        if (isNew) dbs.set(name, new Map());
        req.result = db;
        if (isNew && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };
}

function runBridge(storage, idb, withCrypto) {
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Promise,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    TextEncoder,
    TextDecoder,
    Storage: storage.Storage,
    indexedDB: idb,
    crypto: withCrypto ? {
      getRandomValues: (a) => nodeCrypto.getRandomValues(a),
      subtle: nodeCrypto.subtle
    } : undefined
  };
  ctx.window = ctx;
  ctx.localStorage = storage.storage;
  vm.runInNewContext(SRC, ctx, { filename: 'bridge.js' });
  if (!ctx.window.__secureTokenReady) throw new Error('secure token vault did not install');
  return ctx;
}

(async () => {
  /* ---- 1) migration from legacy plaintext ---- */
  const s1 = makeStorage({ syncToken: 'legacy-sync', driveToken: 'legacy-drive', other: 'keep' });
  const idb = makeIndexedDB();
  const ctx1 = runBridge(s1, idb, true);
  await ctx1.window.__secureTokenReady;

  check('legacy token readable through the vault', ctx1.localStorage.getItem('syncToken') === 'legacy-sync');
  check('legacy plaintext removed from raw storage',
    s1.data.syncToken === undefined && s1.data.driveToken === undefined,
    JSON.stringify(Object.keys(s1.data)));
  check('non-token keys are untouched', ctx1.localStorage.getItem('other') === 'keep');
  const records1 = idb.dump(DB_NAME, 'tokens');
  check('both tokens persisted as ciphertext',
    records1.has('syncToken') && records1.has('driveToken')
    && !JSON.stringify(records1.get('syncToken')).includes('legacy-sync'),
    'records=' + [...records1.keys()].join(','));
  check('AES key stored non-extractable', (() => {
    const keys = idb.dump(DB_NAME, 'keys');
    const key = keys.get('aes');
    return !!key && key.extractable === false && key.type === 'secret';
  })());

  /* ---- 2) update is persisted encrypted, no plaintext ---- */
  ctx1.localStorage.setItem('syncToken', 'rotated-secret');
  await sleep(30);
  check('updated token stays in vault cache', ctx1.localStorage.getItem('syncToken') === 'rotated-secret');
  check('updated token not written as plaintext', s1.data.syncToken === undefined);
  const rotatedRec = idb.dump(DB_NAME, 'tokens').get('syncToken');
  check('updated token re-encrypted in IndexedDB',
    !!rotatedRec && !JSON.stringify(rotatedRec).includes('rotated-secret'));

  /* ---- 3) reload decrypts from IndexedDB only ---- */
  const s2 = makeStorage({}); // localStorage lost; IndexedDB survives
  const ctx2 = runBridge(s2, idb, true);
  await ctx2.window.__secureTokenReady;
  check('reload restores token from encrypted IndexedDB',
    ctx2.localStorage.getItem('syncToken') === 'rotated-secret'
    && ctx2.localStorage.getItem('driveToken') === 'legacy-drive');
  check('reload leaves no plaintext behind', s2.data.syncToken === undefined);

  /* ---- 4) removal clears both vault and ciphertext ---- */
  ctx2.localStorage.removeItem('syncToken');
  await sleep(30);
  check('removed token is gone from the vault', ctx2.localStorage.getItem('syncToken') === null);
  check('removed token is gone from IndexedDB', !idb.dump(DB_NAME, 'tokens').has('syncToken'));

  /* ---- 5) no WebCrypto: keep plaintext instead of losing the token ---- */
  const s3 = makeStorage({ syncToken: 'plain-fallback' });
  const ctx3 = runBridge(s3, makeIndexedDB(), false);
  await ctx3.window.__secureTokenReady;
  check('without WebCrypto the token still works',
    ctx3.localStorage.getItem('syncToken') === 'plain-fallback');
  check('without WebCrypto plaintext is not erased', s3.data.syncToken === 'plain-fallback');

  console.log('\n' + pass + '/' + (pass + fail) + ' token-vault checks passed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
