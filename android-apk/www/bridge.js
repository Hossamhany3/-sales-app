/* =====================================================================
   Bridge shim — يعمل داخل تطبيق الأندرويد فقط.
   الهدف: تعويض القدرات التي لا يوفرها WebView (الطباعة، النوافذ المنبثقة،
   تنزيل الملفات، الإشعارات) دون تغيير كود التطبيق الأصلي.
   ===================================================================== */
(function () {
    'use strict';

    var A = window.AndroidBridge || null;

    /* -----------------------------------------------------------------
       0) خزنة رموز مشفّرة (syncToken / driveToken) — تُركّب أولاً حتى
       تعمل قراءات التطبيق اللاحقة، سواء على أندرويد أو في المتصفح.
       ----------------------------------------------------------------- */
    function installTokenVault() {
        var TOKEN_KEYS = { syncToken: 1, driveToken: 1 };
        var nativeApi = !!(A && typeof A.secretGet === 'function'
            && typeof A.secretSet === 'function' && typeof A.secretRemove === 'function');
        var cache = {};
        var queued = {};
        var readyDone = false;
        var readyResolve = null;
        var ready = new Promise(function (resolve) { readyResolve = resolve; });
        var rawGet = Storage.prototype.getItem;
        var rawSet = Storage.prototype.setItem;
        var rawRemove = Storage.prototype.removeItem;
        var dbPromise = null;
        var aesKey = null;

        function errText(e) { try { return e && e.message ? e.message : String(e); } catch (x) { return 'error'; } }
        function isToken(k) { return TOKEN_KEYS[String(k)] === 1; }
        function rawRead(k) { try { return rawGet.call(window.localStorage, k); } catch (e) { return null; } }
        function rawWrite(k, v) { try { rawSet.call(window.localStorage, k, v); return true; } catch (e) { return false; } }
        function rawErase(k) { try { rawRemove.call(window.localStorage, k); return true; } catch (e) { return false; } }

        function idbOpen() {
            if (dbPromise) return dbPromise;
            dbPromise = new Promise(function (resolve, reject) {
                try {
                    if (!window.indexedDB) { reject(new Error('no_indexeddb')); return; }
                    var req = indexedDB.open('salesapp_secure_v1', 1);
                    req.onupgradeneeded = function () {
                        var db = req.result;
                        if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
                        if (!db.objectStoreNames.contains('tokens')) db.createObjectStore('tokens');
                    };
                    req.onsuccess = function () { resolve(req.result); };
                    req.onerror = function () { reject(req.error || new Error('idb_open_failed')); };
                } catch (e) { reject(e); }
            });
            return dbPromise;
        }

        function idbRequest(store, mode, fn) {
            return idbOpen().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction(store, mode);
                    var req = fn(tx.objectStore(store));
                    req.onsuccess = function () { resolve(req.result); };
                    req.onerror = function () { reject(req.error || new Error('idb_request_failed')); };
                });
            });
        }

        function idbGet(store, key) { return idbRequest(store, 'readonly', function (s) { return s.get(key); }); }
        function idbPut(store, key, val) { return idbRequest(store, 'readwrite', function (s) { return s.put(val, key); }); }
        function idbDel(store, key) { return idbRequest(store, 'readwrite', function (s) { return s.delete(key); }); }

        function bytesToB64(bytes) {
            var s = '';
            for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
            return btoa(s);
        }
        function b64ToBytes(b64) {
            var s = atob(b64 || '');
            var out = new Uint8Array(s.length);
            for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
            return out;
        }

        function ensureKey() {
            if (aesKey) return Promise.resolve(aesKey);
            return idbGet('keys', 'aes').then(function (existing) {
                if (existing) { aesKey = existing; return aesKey; }
                return crypto.subtle.generateKey(
                    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
                ).then(function (key) {
                    return idbPut('keys', 'aes', key).then(function () { aesKey = key; return key; });
                });
            });
        }

        function encryptText(key, text) {
            var iv = crypto.getRandomValues(new Uint8Array(12));
            return crypto.subtle.encrypt(
                { name: 'AES-GCM', iv: iv }, key, new TextEncoder().encode(String(text))
            ).then(function (buf) {
                return { iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(buf)) };
            });
        }

        function decryptText(key, rec) {
            if (!rec || !rec.iv || !rec.data) return Promise.resolve(null);
            return crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: b64ToBytes(rec.iv) }, key, b64ToBytes(rec.data)
            ).then(function (buf) { return new TextDecoder().decode(buf); });
        }

        function persist(k, v) {
            if (nativeApi) {
                try {
                    if (A.secretSet(k, v) === true) { rawErase(k); return; }
                } catch (e) { /* fall through to plaintext */ }
                rawWrite(k, v);
                return;
            }
            if (!readyDone) { queued[k] = v; return; }
            ensureKey().then(function (key) {
                return encryptText(key, v).then(function (rec) {
                    return idbPut('tokens', k, rec);
                }).then(function () { rawErase(k); });
            }).catch(function (e) { /* keep plaintext if crypto/IDB unavailable */ });
        }

        function erase(k) {
            delete cache[k];
            if (nativeApi) {
                try { A.secretRemove(k); } catch (e) { }
                rawErase(k);
                return;
            }
            if (!readyDone) { queued[k] = null; return; }
            idbDel('tokens', k).catch(function () { }).then(function () { rawErase(k); });
        }

        function hydrateNative() {
            Object.keys(TOKEN_KEYS).forEach(function (k) {
                var value = null;
                try { value = A.secretGet(k); } catch (e) { }
                var legacy = rawRead(k);
                if ((value == null || value === '') && legacy != null && legacy !== '') {
                    try { if (A.secretSet(k, legacy) === true) value = legacy; } catch (e) { }
                }
                if (value != null && value !== '') {
                    cache[k] = String(value);
                    if (legacy != null) rawErase(k);
                } else if (legacy != null) {
                    // Keystore unavailable: keep working, but never hide the legacy value.
                    cache[k] = String(legacy);
                }
            });
            readyDone = true;
            readyResolve();
        }

        function hydrateWeb() {
            var keyPromise = ensureKey().catch(function () { return null; });
            return keyPromise.then(function (key) {
                return Promise.all(Object.keys(TOKEN_KEYS).map(function (k) {
                    var legacy = rawRead(k);
                    if (!key) {
                        if (legacy != null) cache[k] = String(legacy);
                        return null;
                    }
                    return idbGet('tokens', k).then(function (rec) {
                        if (rec) return decryptText(key, rec).then(function (plain) {
                            if (plain != null) cache[k] = plain;
                        });
                        if (legacy != null) {
                            cache[k] = String(legacy);
                            return encryptText(key, legacy).then(function (enc) {
                                return idbPut('tokens', k, enc);
                            });
                        }
                        return null;
                    }).catch(function () {
                        if (legacy != null) cache[k] = String(legacy);
                    });
                }));
            }).then(function () {
                Object.keys(queued).forEach(function (k) {
                    var v = queued[k];
                    delete queued[k];
                    if (v == null) { cache[k] = undefined; delete cache[k]; idbDel('tokens', k).catch(function () { }); }
                    else { cache[k] = v; persist(k, v); }
                });
                Object.keys(cache).forEach(function (k) { if (cache[k] != null) rawErase(k); });
                readyDone = true;
                readyResolve();
            }).catch(function () {
                readyDone = true;
                readyResolve();
            });
        }

        Object.defineProperty(Storage.prototype, 'getItem', {
            configurable: true, writable: true,
            value: function (key) {
                var k = String(key);
                if (!isToken(k) || this !== window.localStorage) return rawGet.call(this, key);
                return Object.prototype.hasOwnProperty.call(cache, k) && cache[k] != null ? cache[k] : null;
            }
        });

        Object.defineProperty(Storage.prototype, 'setItem', {
            configurable: true, writable: true,
            value: function (key, value) {
                var k = String(key);
                if (!isToken(k) || this !== window.localStorage) return rawSet.call(this, key, value);
                var v = value == null ? '' : String(value);
                if (!v) { erase(k); return; }
                cache[k] = v;
                persist(k, v);
            }
        });

        Object.defineProperty(Storage.prototype, 'removeItem', {
            configurable: true, writable: true,
            value: function (key) {
                var k = String(key);
                if (!isToken(k) || this !== window.localStorage) return rawRemove.call(this, key);
                erase(k);
            }
        });

        window.__secureToken = {
            get: function (k) {
                k = String(k);
                return isToken(k) && Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : null;
            },
            set: function (k, v) { window.localStorage.setItem(k, v); },
            remove: function (k) { window.localStorage.removeItem(k); },
            native: nativeApi,
            ready: ready
        };
        window.__secureTokenReady = ready;

        if (nativeApi) hydrateNative();
        else hydrateWeb();
    }

    if (A) installDbStorageShim();
    installTokenVault();
    if (!A) return;

    /* -----------------------------------------------------------------
       0) SQLite storage shim — يُركَّب قبل أي كود يقرأ localStorage.
       يوجّه getItem/setItem/... إلى قاعدة بيانات أصلية مع إبقاء نسخة
       localStorage قديمة كمسار تراجع. أي فشل ⇒ لا نفعّل الـ shim.
       ----------------------------------------------------------------- */
    function installDbStorageShim() {
        var MARKER = '__sqlite_migrated_v1__';
        var RECEIPT = '__sqlite_migration_receipt_v1__';
        var state = {
            ready: false,
            enabled: false,
            active: false,
            migrated: false,
            keyCount: 0,
            nativeKeyCount: 0,
            receipt: null,
            fallbackReason: 'not_started'
        };
        var nativeLS = null;
        var orig = null;
        var cache = {};
        var lengthDesc = null;

        function errText(e) {
            try { return e && e.message ? e.message : String(e); } catch (x) { return 'error'; }
        }

        function parseJson(raw, fallback) {
            if (raw == null || raw === '') return fallback;
            try { return JSON.parse(raw); } catch (e) { return fallback; }
        }

        function hasOwn(o, k) {
            return Object.prototype.hasOwnProperty.call(o, k);
        }

        window.__dbStorageStats = function () {
            var out = {
                active: state.active,
                enabled: state.enabled,
                ready: state.ready,
                migrated: state.migrated,
                keyCount: state.keyCount,
                nativeKeyCount: state.nativeKeyCount,
                fallbackReason: state.fallbackReason,
                receipt: state.receipt
            };
            try {
                var st = parseJson(A.dbStats(), {}) || {};
                out.dbReady = !!st.ready;
                out.dbEnabled = !!st.enabled;
                out.dbKeyCount = Number(st.keyCount) || 0;
                out.dbChecksum = Number(st.checksum) || 0;
                out.dbError = st.error || '';
            } catch (e) {
                out.dbReady = false;
                out.dbEnabled = false;
                out.dbKeyCount = 0;
                out.dbChecksum = 0;
                out.dbError = errText(e);
            }
            return out;
        };

        function fallback(reason) {
            state.active = false;
            state.fallbackReason = reason;
        }

        function feedByte(h, b) {
            return (Math.imul(h ^ (b & 0xff), 0x01000193) >>> 0);
        }

        /* FNV-1a over UTF-8 bytes. Matches StoreDb.hash() exactly. */
        function hashText(h, text) {
            var s = String(text);
            for (var i = 0; i < s.length; i++) {
                var c = s.charCodeAt(i);
                if (c < 0x80) {
                    h = feedByte(h, c);
                } else if (c < 0x800) {
                    h = feedByte(h, 0xc0 | (c >> 6));
                    h = feedByte(h, 0x80 | (c & 0x3f));
                } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
                    var d = s.charCodeAt(i + 1);
                    if (d >= 0xdc00 && d <= 0xdfff) {
                        var cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
                        h = feedByte(h, 0xf0 | (cp >> 18));
                        h = feedByte(h, 0x80 | ((cp >> 12) & 0x3f));
                        h = feedByte(h, 0x80 | ((cp >> 6) & 0x3f));
                        h = feedByte(h, 0x80 | (cp & 0x3f));
                        i++;
                    } else {
                        h = feedByte(h, 0x3f);
                    }
                } else {
                    h = feedByte(h, 0xe0 | (c >> 12));
                    h = feedByte(h, 0x80 | ((c >> 6) & 0x3f));
                    h = feedByte(h, 0x80 | (c & 0x3f));
                }
            }
            return h >>> 0;
        }

        function checksumMap(map) {
            var keys = Object.keys(map).sort();
            var h = 0x811c9dc5;
            for (var i = 0; i < keys.length; i++) {
                var k = keys[i];
                h = hashText(h, k);
                h = hashText(h, '\u0000');
                h = hashText(h, map[k]);
                h = hashText(h, '\u0001');
            }
            return h >>> 0;
        }

        function userMap(map) {
            var out = {};
            Object.keys(map || {}).forEach(function (k) {
                if (k !== MARKER && k !== RECEIPT) out[k] = String(map[k]);
            });
            return out;
        }

        // مفاتيح الشرائح الكبيرة لا تُخزَّن في كاش الـ shim ولا في مرآة
        // localStorage؛ القاعدة الأصلية هي المصدر، والذاكرة فيها المصفوفات.
        function isChunkKey(k) {
            return /(^|:)(__chunk:|__chunkmeta:)/.test(String(k || ''));
        }

        function readNativeAll() {
            var out = {};
            var keys = [];
            for (var i = 0; i < nativeLS.length; i++) {
                var k = nativeLS.key(i);
                if (k != null) keys.push(String(k));
            }
            for (var j = 0; j < keys.length; j++) {
                var v = nativeLS.getItem(keys[j]);
                if (v != null) out[keys[j]] = String(v);
            }
            return out;
        }

        function safeNativeSet(k, v) {
            try { orig.setItem.call(nativeLS, k, v); } catch (e) { /* quota: DB is authoritative */ }
        }

        function safeNativeRemove(k) {
            try { orig.removeItem.call(nativeLS, k); } catch (e) { /* ignore */ }
        }

        function flushCacheToNative() {
            Object.keys(cache).forEach(function (k) { safeNativeSet(k, cache[k]); });
        }

        function deactivate(reason) {
            if (!state.active) return;
            state.active = false;
            state.fallbackReason = reason;
            try { flushCacheToNative(); } catch (e) { /* best effort */ }
        }

        function dbCall(name) {
            var args = Array.prototype.slice.call(arguments, 1);
            return A[name].apply(A, args);
        }

        try {
            var required = ['dbReady', 'dbUseEnabled', 'dbGet', 'dbSet', 'dbRemove',
                'dbClear', 'dbKeys', 'dbGetAll', 'dbSetBatch', 'dbStats'];
            for (var r = 0; r < required.length; r++) {
                if (typeof A[required[r]] !== 'function') {
                    fallback('bridge_api_missing:' + required[r]);
                    return;
                }
            }

            try { state.enabled = !!A.dbUseEnabled(); } catch (e) { state.enabled = true; }
            if (!state.enabled) { fallback('kill_switch_disabled'); return; }

            try { state.ready = !!A.dbReady(); } catch (e) { state.ready = false; }
            if (!state.ready) { fallback('db_not_ready'); return; }

            if (typeof Storage === 'undefined' || !Storage.prototype ||
                    typeof Storage.prototype.getItem !== 'function' ||
                    typeof Storage.prototype.setItem !== 'function' ||
                    typeof Storage.prototype.removeItem !== 'function' ||
                    typeof Storage.prototype.key !== 'function' ||
                    typeof Storage.prototype.clear !== 'function') {
                fallback('storage_prototype_unavailable');
                return;
            }
            lengthDesc = Object.getOwnPropertyDescriptor(Storage.prototype, 'length');
            if (!lengthDesc || typeof lengthDesc.get !== 'function') {
                fallback('storage_length_unavailable');
                return;
            }

            nativeLS = window.localStorage;
            if (!nativeLS) { fallback('local_storage_unavailable'); return; }

            orig = {
                getItem: Storage.prototype.getItem,
                setItem: Storage.prototype.setItem,
                removeItem: Storage.prototype.removeItem,
                key: Storage.prototype.key,
                clear: Storage.prototype.clear,
                lengthGet: lengthDesc.get
            };

            var markerRaw = dbCall('dbGet', MARKER);
            if (!markerRaw) {
                var source = readNativeAll();
                state.nativeKeyCount = Object.keys(source).length;
                var user = userMap(source);
                var userChecksum = checksumMap(user);
                var receiptObj = {
                    v: 1,
                    keyCount: Object.keys(user).length,
                    userChecksum: userChecksum,
                    at: new Date().toISOString()
                };
                var receiptRaw = JSON.stringify(receiptObj);
                var payload = user;
                payload[MARKER] = '1';
                payload[RECEIPT] = receiptRaw;

                var res = parseJson(dbCall('dbSetBatch', JSON.stringify(payload)), null);
                if (!res || res.ok !== true) {
                    fallback('migration_failed:' + ((res && res.error) || 'unknown'));
                    return;
                }
                if (Number(res.keyCount) !== Object.keys(payload).length ||
                        Number(res.checksum) !== checksumMap(payload)) {
                    fallback('migration_mismatch');
                    return;
                }
                state.migrated = true;
                state.receipt = receiptObj;
                state.keyCount = receiptObj.keyCount;
                cache = user;
            } else {
                var receipt = parseJson(dbCall('dbGet', RECEIPT), null);
                if (!receipt || receipt.v !== 1) { fallback('receipt_missing'); return; }
                var keyList = parseJson(dbCall('dbKeys'), null);
                if (!keyList || !Object.prototype.toString.call(keyList).match(/Array/)) {
                    fallback('db_keys_failed');
                    return;
                }
                var all = {};
                for (var q = 0; q < keyList.length; q++) {
                    if (isChunkKey(keyList[q])) continue;
                    var stored = dbCall('dbGet', keyList[q]);
                    if (stored !== null && stored !== undefined) all[keyList[q]] = String(stored);
                }
                // The receipt certifies a completed migration; it is not a
                // live checksum. App writes (session, dates, backups, ...)
                // legitimately change the kv data after migration.
                var restored = userMap(all);
                var nativeAll = readNativeAll();
                state.nativeKeyCount = Object.keys(nativeAll).length;
                // A legacy value may be larger than the old Cursor window and
                // therefore missing from the DB. The mirrored localStorage is
                // the rollback copy: repair only keys absent from the DB.
                Object.keys(nativeAll).forEach(function (k) {
                    if (k === MARKER || k === RECEIPT || hasOwn(restored, k)) return;
                    try {
                        if (dbCall('dbSet', k, nativeAll[k]) === true) restored[k] = nativeAll[k];
                    } catch (e) { /* keep DB authoritative */ }
                });
                state.migrated = true;
                state.receipt = receipt;
                state.keyCount = Object.keys(restored).length;
                cache = restored;
            }

            Object.defineProperty(Storage.prototype, 'getItem', {
                configurable: true, writable: true,
                value: function (key) {
                    if (!state.active || this !== nativeLS) return orig.getItem.call(this, key);
                    var k = String(key);
                    if (k === MARKER || k === RECEIPT) return null;
                    if (!hasOwn(cache, k)) return orig.getItem.call(nativeLS, k);
                    try {
                        var v = dbCall('dbGet', k);
                        if (v === null || v === undefined) { delete cache[k]; return null; }
                        cache[k] = String(v);
                        return cache[k];
                    } catch (e) {
                        deactivate('db_get_failed:' + errText(e));
                        return orig.getItem.call(this, key);
                    }
                }
            });

            Object.defineProperty(Storage.prototype, 'setItem', {
                configurable: true, writable: true,
                value: function (key, value) {
                    if (!state.active || this !== nativeLS) return orig.setItem.call(this, key, value);
                    var k = String(key);
                    if (k === MARKER || k === RECEIPT) return;
                    var v = String(value);
                    cache[k] = v;
                    safeNativeSet(k, v);
                    try {
                        if (!dbCall('dbSet', k, v)) throw new Error('dbSet returned false');
                        state.keyCount = Object.keys(cache).length;
                    } catch (e) {
                        deactivate('db_set_failed:' + errText(e));
                    }
                }
            });

            Object.defineProperty(Storage.prototype, 'removeItem', {
                configurable: true, writable: true,
                value: function (key) {
                    if (!state.active || this !== nativeLS) return orig.removeItem.call(this, key);
                    var k = String(key);
                    if (k === MARKER || k === RECEIPT) return;
                    delete cache[k];
                    safeNativeRemove(k);
                    try {
                        if (!dbCall('dbRemove', k)) throw new Error('dbRemove returned false');
                        state.keyCount = Object.keys(cache).length;
                    } catch (e) {
                        deactivate('db_remove_failed:' + errText(e));
                    }
                }
            });

            Object.defineProperty(Storage.prototype, 'key', {
                configurable: true, writable: true,
                value: function (index) {
                    if (!state.active || this !== nativeLS) return orig.key.call(this, index);
                    var keys = Object.keys(cache).sort();
                    var i = Number(index);
                    return (i >= 0 && i < keys.length) ? keys[i] : null;
                }
            });

            Object.defineProperty(Storage.prototype, 'clear', {
                configurable: true, writable: true,
                value: function () {
                    if (!state.active || this !== nativeLS) return orig.clear.call(this);
                    cache = {};
                    state.keyCount = 0;
                    try { orig.clear.call(nativeLS); } catch (e) { /* ignore */ }
                    try {
                        if (!dbCall('dbClear')) throw new Error('dbClear returned false');
                    } catch (e) {
                        deactivate('db_clear_failed:' + errText(e));
                    }
                }
            });

            Object.defineProperty(Storage.prototype, 'length', {
                configurable: true,
                enumerable: lengthDesc.enumerable,
                get: function () {
                    if (!state.active || this !== nativeLS) return orig.lengthGet.call(this);
                    return Object.keys(cache).length;
                }
            });

            // حالة الجسر: false يعني أن التطبيق عاد لمسار localStorage/IDB.
            window.__storeActive = function () { return !!state.active; };

            // BATCH SAVE: writes many keys in one native transaction without
            // clearing the table. Returns true on commit, false on a real
            // failure, and null when the shim is not active (legacy path).
            window.__storeSetMany = function (map) {
                if (!state.active) return null;
                if (!map || typeof map !== 'object') return null;
                if (typeof A.dbSetMany !== 'function') return null;
                var keys = Object.keys(map);
                var payload = {};
                for (var i = 0; i < keys.length; i++) {
                    var k = String(keys[i]);
                    if (k === MARKER || k === RECEIPT) return null;
                    payload[k] = String(map[keys[i]]);
                }
                var res = null;
                try {
                    res = parseJson(dbCall('dbSetMany', JSON.stringify(payload)), null);
                } catch (e) {
                    return false;
                }
                if (!res || res.ok !== true) return false;
                // Only touch the cache/mirror after the native commit, so a
                // failed write never looks like a successful save. Chunk keys
                // are DB-only: mirroring them would duplicate the whole history
                // into localStorage and hit the WebView quota.
                for (var j = 0; j < keys.length; j++) {
                    var key = String(keys[j]);
                    if (isChunkKey(key)) continue;
                    cache[key] = payload[key];
                    safeNativeSet(key, payload[key]);
                }
                state.keyCount = Object.keys(cache).length;
                return true;
            };

            // BATCH REMOVE: حذف عدة مفاتيح فعلية من القاعدة والكاش والمرآة.
            // يُستخدم لتنظيف شرائح قديمة أو مفتاح كامل بعد ترحيله للشرائح.
            window.__storeRemoveMany = function (keys) {
                if (!state.active) return null;
                if (!keys || !keys.length) return true;
                for (var i = 0; i < keys.length; i++) {
                    var k = String(keys[i]);
                    if (k === MARKER || k === RECEIPT) continue;
                    try {
                        if (dbCall('dbRemove', k) !== true) return false;
                    } catch (e) {
                        return false;
                    }
                    delete cache[k];
                    if (!isChunkKey(k)) safeNativeRemove(k);
                }
                state.keyCount = Object.keys(cache).length;
                return true;
            };

            // إزالة نسخة المرآة القديمة من localStorage فقط (تبقى القاعدة الأصلية).
            window.__nativeMirrorRemove = function (k) {
                safeNativeRemove(String(k));
            };

            state.active = true;
            state.fallbackReason = '';
        } catch (e) {
            fallback('shim_install_failed:' + errText(e));
        }
    }

    /* -----------------------------------------------------------------
       1) إشعارات النظام — WebView لا يعرض إشعارات الويب، فنستخدم إشعارات أندرويد
       ----------------------------------------------------------------- */
    {
        function NativeNotification(title, options) {
            options = options || {};
            this.title = title == null ? '' : String(title);
            this.body = options.body == null ? '' : String(options.body);
            this.tag = options.tag == null ? '' : String(options.tag);
            this.icon = options.icon || '';
            this.data = options.data || null;
            this.onclick = null;
            this.onclose = null;
            this.onerror = null;
            this.onshow = null;
            try {
                A.showNotification(this.title, this.body, this.tag);
            } catch (e) { /* ignore */ }
        }
        NativeNotification.prototype.close = function () { };
        Object.defineProperty(NativeNotification, 'permission', {
            get: function () {
                try { return A.getNotificationPermission(); } catch (e) { return 'denied'; }
            }
        });
        window.__notifPermissionResolvers = [];
        window.__notifPermissionResult = function (granted) {
            var list = window.__notifPermissionResolvers || [];
            window.__notifPermissionResolvers = [];
            var state = granted ? 'granted' : 'denied';
            for (var i = 0; i < list.length; i++) {
                try { list[i](state); } catch (e) { }
            }
        };
        NativeNotification.requestPermission = function () {
            return new Promise(function (resolve) {
                try {
                    if (A.getNotificationPermission() === 'granted') { resolve('granted'); return; }
                    window.__notifPermissionResolvers.push(resolve);
                    A.requestNotificationPermission();
                } catch (e) { resolve('denied'); }
            });
        };
        window.Notification = NativeNotification;
    }

    /* -----------------------------------------------------------------
       2) الطباعة
       ----------------------------------------------------------------- */
    function printHtml(html, title) {
        try { A.printHtml(html || '', title || 'طباعة'); } catch (e) { }
    }

    window.print = function () {
        // DOCTYPE مطلوب حتى يرسم WebView نسخة الطباعة في الوضع القياسي
        printHtml('<!DOCTYPE html>\n' + document.documentElement.outerHTML, document.title || 'طباعة');
    };

    /* -----------------------------------------------------------------
       3) النوافذ المنبثقة (window.open) → نافذة داخلية قابلة للطباعة
       ----------------------------------------------------------------- */
    var virtualWindows = [];
    var lastPrinted = null;

    function closeVirtualWindow(api) {
        if (!api) return;
        try { if (api.host && api.host.parentNode) api.host.parentNode.removeChild(api.host); } catch (e) { }
        var i = virtualWindows.indexOf(api);
        if (i >= 0) virtualWindows.splice(i, 1);
    }

    /* -----------------------------------------------------------------
       2ب) طبقة طباعة موحّدة لكل التقارير (A4 / RTL / جداول / رأس متكرر)
       تُحقن في كل نافذة طباعة داخلية قبل إرسالها للطابعة الأصلية.
       ----------------------------------------------------------------- */
    var PRINT_LAYER_CSS = [
        '@import url("fonts/cairo.css");',
        ':root{--text-main:#0f172a;--text-muted:#64748b;--border:#e2e8f0;--border-strong:#cbd5e1;',
        '--card-bg:#ffffff;--background:#ffffff;--primary:#4f46e5;--primary-light:#eef2ff;',
        '--success:#059669;--success-light:#ecfdf5;--danger:#dc2626;--danger-light:#fef2f2;',
        '--accent:#d97706;--warning:#d97706;--secondary:#e2e8f0;}',
        'html,body{background:#fff!important;}',
        'body{font-family:"Cairo","Noto Sans Arabic","Noto Naskh Arabic","Droid Arabic Naskh","Segoe UI",Tahoma,Arial,sans-serif!important;',
        'color:#0f172a!important;direction:rtl;font-size:13px;line-height:1.55;',
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}',
        'table{width:100%!important;border-collapse:collapse!important;margin:8px 0 14px!important;font-size:12.5px!important;}',
        'th{white-space:nowrap!important;word-break:normal!important;}',
        'table.merchant-statement-table{min-width:480px!important;}',
        'th,td{padding:6px 8px!important;vertical-align:top;word-break:break-word;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;}',
        'img{max-width:100%!important;}',
        '.ltr,.num,[dir="ltr"]{direction:ltr;unicode-bidi:embed;text-align:left;}',
        /* أدوات مشتركة تُستخدم داخل تبويبات التقارير المنسوخة */
        '.flex-between{display:flex!important;justify-content:space-between!important;align-items:center!important;gap:10px;}',
        '.flex{display:flex!important;}',
        '.flex-wrap{flex-wrap:wrap!important;}',
        '.gap-2{gap:8px!important;}',
        '.mb-2{margin-bottom:8px!important;}',
        '.mb-4{margin-bottom:16px!important;}',
        '.mt-4{margin-top:16px!important;}',
        '.grid-2{display:grid!important;grid-template-columns:1fr 1fr!important;gap:12px!important;}',
        '.text-center{text-align:center!important;}',
        '.text-muted{color:#64748b!important;}',
        '.text-primary{color:#4f46e5!important;}',
        '.text-success{color:#059669!important;}',
        '.text-danger{color:#dc2626!important;}',
        '.text-accent{color:#d97706!important;}',
        '.stat-card-modern{flex:1;min-width:125px;background:#fff!important;border:1px solid #cbd5e1!important;',
        'border-radius:10px!important;padding:10px 12px!important;text-align:center;}',
        '.stat-card-modern .stat-label{display:block;font-size:0.76rem;color:#64748b;font-weight:600;margin-bottom:4px;}',
        '.stat-card-modern .stat-value{display:block;font-size:1rem;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums;}',
        '.stat-card-modern{flex:1;min-width:110px;background:#fff!important;border:1px solid #e2e8f0!important;border-top:3px solid #4f46e5!important;border-radius:12px!important;padding:10px 8px!important;text-align:center;}',
        '.stat-card-modern .stat-label{font-size:0.72rem!important;font-weight:700!important;color:#64748b!important;line-height:1.45!important;margin-bottom:4px!important;}',
        '.stat-card{flex:1;min-width:110px;background:#fff!important;border:1px solid #e2e8f0!important;border-top:3px solid #4f46e5!important;border-radius:12px!important;padding:10px 8px!important;text-align:center;}',
        /* ملخص كشف الحساب: مربعات أفقية (شبكة 4 أعمدة) داخل تقارير مطبوعة */
        '.statement-summary-grid{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:8px!important;margin:0 0 12px!important;}',
        '@media (min-width:700px){.statement-summary-grid{grid-template-columns:repeat(4,minmax(0,1fr))!important;}}',
        '@media print{.statement-summary-grid{grid-template-columns:repeat(4,minmax(0,1fr))!important;}}',
        '.statement-summary-grid .stat-card{flex:none!important;min-width:0!important;background:#fff!important;border:1px solid #cbd5e1!important;border-top:3px solid #4f46e5!important;border-radius:10px!important;padding:8px 6px!important;text-align:center!important;}',
        '.statement-summary-grid .stat-card .stat-label{display:block!important;font-size:0.68rem!important;font-weight:700!important;color:#64748b!important;line-height:1.4!important;margin:0 0 3px!important;white-space:normal!important;}',
        '.statement-summary-grid .stat-card .stat-value{display:block!important;font-size:0.92rem!important;font-weight:800!important;white-space:nowrap!important;font-variant-numeric:tabular-nums;}',
        '.statement-summary-grid .stat-value.primary{color:#4f46e5!important;}',
        '.statement-summary-grid .stat-value.danger{color:#dc2626!important;}',
        '.statement-summary-grid .stat-value.success{color:#059669!important;}',
        /* تصميم موحّد لمربعات الملخص في كل مستندات PDF */
        '.es-print-summary,.summary,.stat,.customer-statement-summary{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:10px!important;margin:0 0 18px!important;padding:0!important;}',
        '@media (min-width:700px){.es-print-summary,.summary,.stat,.customer-statement-summary{grid-template-columns:repeat(4,minmax(0,1fr))!important;}}',
        '@media print{.es-print-summary,.summary,.stat,.customer-statement-summary{grid-template-columns:repeat(4,minmax(0,1fr))!important;}}',
        '.es-psc,.summary>div,.stat>div,.customer-statement-summary .stat-card{background:#fff!important;border:1px solid #e2e8f0!important;border-top:3px solid #4f46e5!important;border-radius:12px!important;padding:10px 8px!important;text-align:center!important;min-width:0!important;flex:none!important;display:flex!important;flex-direction:column!important;justify-content:center!important;align-items:center!important;gap:4px!important;break-inside:avoid;page-break-inside:avoid;}',
        '.es-psc .l,.summary>div span,.stat .lbl,.customer-statement-summary .stat-label{font-size:0.72rem!important;font-weight:700!important;color:#64748b!important;line-height:1.45!important;margin:0!important;display:block!important;}',
        '.es-psc .v,.summary>div b,.stat .val,.customer-statement-summary .stat-value{font-size:1rem!important;font-weight:800!important;white-space:nowrap!important;font-variant-numeric:tabular-nums;}',
        '.customer-statement-summary .stat-value.primary{color:#4f46e5!important;}',
        '.customer-statement-summary .stat-value.danger{color:#dc2626!important;}',
        '.customer-statement-summary .stat-value.success{color:#059669!important;}',
        '.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;background:#eef2ff;color:#4f46e5;}',
        '@page{size:A4 portrait;margin:12mm 10mm 14mm 10mm;}',
        '@media print{',
        '  html,body{width:auto!important;margin:0!important;padding:0!important;background:#fff!important;}',
        '  .print-bar,.no-print,.printBtn,button,input,select,textarea,canvas{display:none!important;}',
        '  .content-wrap,.doc{padding:0!important;margin:0!important;max-width:none!important;}',
        '  h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid;color:#0f172a;}',
        '  table{page-break-inside:auto;break-inside:auto;}',
        '  thead{display:table-header-group!important;}',
        '  tfoot{display:table-footer-group!important;}',
        '  tr{page-break-inside:avoid!important;break-inside:avoid!important;}',
        '  th,td{border:1px solid #cbd5e1!important;}',
        '  th{background:#eef2ff!important;color:#1e293b!important;font-weight:700!important;}',
        '  .card,.stat,.stat-card,.stat-card-modern,.summary,.header,.flex-between{break-inside:avoid;page-break-inside:avoid;}',
        '  a{color:inherit!important;text-decoration:none!important;}',
        '}'
    ].join('\n');

    function applyPrintLayer(doc) {
        if (!doc || !doc.documentElement) return;
        try {
            if (doc.getElementById && doc.getElementById('esPrintLayer')) return;
            var st = doc.createElement('style');
            st.id = 'esPrintLayer';
            st.setAttribute('data-es-print-layer', 'v1');
            st.textContent = PRINT_LAYER_CSS;
            var head = doc.head || doc.getElementsByTagName('head')[0];
            if (head) head.appendChild(st);
            else doc.documentElement.insertBefore(st, doc.documentElement.firstChild);
            // الكشف العام يطلب صفحة أفقية: نضيف قاعدة @page لاحقة تتغلب على الافتراضية العمودية
            var win = null;
            try { win = doc.defaultView; } catch (e2) { win = null; }
            if (win && win.__esPrintLandscape) {
                var st2 = doc.createElement('style');
                st2.id = 'esPrintLandscape';
                st2.textContent = '@page{size:A4 landscape;margin:8mm 10mm;} .statement-summary-grid{grid-template-columns:repeat(4,minmax(0,1fr))!important;} .statement-summary-grid .stat-card .stat-value{font-size:1.05rem!important;}';
                if (head) head.appendChild(st2);
                else doc.documentElement.appendChild(st2);
            }
        } catch (e) { }
    }

    function printVirtualWindow(api) {
        if (!api) return false;
        var doc;
        try { doc = api.frame.contentDocument; } catch (e) { doc = null; }
        if (!doc || !doc.documentElement) return false;
        // بعض التقارير ترسم بعد آخر close؛ نضمن وجود الطبقة قبل التصدير.
        applyPrintLayer(doc);
        var html = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
        var title = '';
        try { title = doc.title || ''; } catch (e) { }
        if (!title) title = 'طباعة';
        try { api.titleEl.textContent = title; } catch (e) { }
        api.window.print = function () { printVirtualWindow(api); };
        printHtml(html, title);
        lastPrinted = api;
        return true;
    }

    function createVirtualWindow() {
        var host = document.createElement('div');
        host.className = 'native-popup-window';
        host.setAttribute('style', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;background:#e5e7eb;display:flex;flex-direction:column;');

        var bar = document.createElement('div');
        bar.setAttribute('style', 'flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:8px 10px;background:#0f172a;color:#fff;font-family:"Cairo",system-ui,-apple-system,sans-serif;font-size:13px;');

        var printBtn = document.createElement('button');
        printBtn.type = 'button';
        printBtn.textContent = '🖨️ طباعة / PDF';
        printBtn.setAttribute('style', 'flex:0 0 auto;background:#4f46e5;color:#fff;border:0;border-radius:8px;padding:8px 12px;font-size:13px;font-family:inherit;font-weight:700;');

        var titleEl = document.createElement('span');
        titleEl.setAttribute('style', 'flex:1 1 auto;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;');

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '✕ إغلاق';
        closeBtn.setAttribute('style', 'flex:0 0 auto;background:rgba(255,255,255,0.14);color:#fff;border:0;border-radius:8px;padding:8px 12px;font-size:13px;font-family:inherit;');

        bar.appendChild(closeBtn);
        bar.appendChild(titleEl);
        bar.appendChild(printBtn);

        var frame = document.createElement('iframe');
        frame.setAttribute('style', 'flex:1 1 auto;width:100%;height:100%;border:0;background:#fff;display:block;');

        host.appendChild(bar);
        host.appendChild(frame);
        (document.body || document.documentElement).appendChild(host);

        var w = frame.contentWindow;
        var api = { host: host, frame: frame, window: w, titleEl: titleEl };
        virtualWindows.push(api);

        // نضيف طبقة الطباعة عند إغلاق مستند النافذة (بعد اكتمال document.write)
        try {
            var vdoc = w.document;
            var originalClose = vdoc.close;
            vdoc.close = function () {
                try { applyPrintLayer(vdoc); } catch (e) { }
                try { return originalClose.apply(vdoc, arguments); } catch (e) { }
            };
        } catch (e) { }

        w.print = function () { printVirtualWindow(api); };
        try { w.focus(); } catch (e) { }

        printBtn.addEventListener('click', function () { printVirtualWindow(api); });
        closeBtn.addEventListener('click', function () { closeVirtualWindow(api); });

        return w;
    }

    window.__nativePrintDone = function () {
        var api = lastPrinted;
        lastPrinted = null;
        if (!api) return;
        try {
            if (typeof api.window.onafterprint === 'function') api.window.onafterprint();
        } catch (e) { }
        closeVirtualWindow(api);
    };

    var originalOpen = window.open;
    window.open = function (url, name, features) {
        var u = url == null ? '' : String(url).trim();
        if (u === '' || u === 'about:blank' || u.indexOf('javascript:') === 0) {
            return createVirtualWindow();
        }
        try { A.openExternal(u); } catch (e) { }
        return null;
    };

    /* -----------------------------------------------------------------
       4) تنزيل / تصدير الملفات (blob: و data:)
       ----------------------------------------------------------------- */
    function fileNameFrom(name, mime) {
        var n = (name || '').trim();
        if (!n) n = 'file';
        n = n.replace(/[\\/:*?"<>|\r\n\t]/g, '_');
        if (!/\.[a-z0-9]{1,6}$/i.test(n)) {
            if (/csv/i.test(mime)) n += '.csv';
            else if (/json/i.test(mime)) n += '.json';
            else if (/excel|spreadsheet/i.test(mime)) n += '.xls';
            else if (/pdf/i.test(mime)) n += '.pdf';
            else if (/text\/plain/i.test(mime)) n += '.txt';
        }
        return n;
    }

    function subFolderFor(name, mime) {
        var n = String(name || '').toLowerCase();
        var m = String(mime || '').toLowerCase();
        if (/نسخة|backup/.test(n)) return 'نسخ احتياطية';
        if (/مخزون|products/.test(n)) return 'مخزون';
        if (/حركات|transactions/.test(n)) return 'حركات';
        if (/تقرير|report|كشف|income|daily/.test(n)) return 'تقارير';
        if (/أقساط|installment/.test(n)) return 'أقساط';
        if (/csv/.test(m)) return 'تصديرات';
        if (/json/.test(m)) return 'نسخ احتياطية';
        return null;
    }

    function sendBase64(name, mime, dataUrl) {
        var comma = dataUrl.indexOf(',');
        if (comma < 0) return;
        var meta = dataUrl.substring(0, comma);
        var b64 = dataUrl.substring(comma + 1);
        if (/;base64/i.test(meta) === false) {
            b64 = btoa(unescape(encodeURIComponent(decodeURIComponent(b64))));
        }
        var finalName = fileNameFrom(name, mime);
        var sub = subFolderFor(finalName, mime);
        try {
            A.beginFile(finalName, mime || 'application/octet-stream', sub);
            var CHUNK = 256 * 1024;
            for (var i = 0; i < b64.length; i += CHUNK) {
                A.appendFileChunk(b64.substring(i, i + CHUNK));
            }
            A.endFile();
        } catch (e) {
            try { A.toast('تعذر حفظ الملف: ' + (e && e.message ? e.message : '')); } catch (e2) { }
        }
    }

    function saveUrl(href, name, mime) {
        var m = mime || '';
        if (/^data:/i.test(href)) {
            if (!m) {
                var match = /^data:([^;,]+)/i.exec(href);
                if (match) m = match[1];
            }
            sendBase64(name, m, href);
            return;
        }
        // ملفات blob: نقرأها من السجل المحلي (CSP يمنع fetch على blob:)
        var blob = blobRegistry[href];
        if (blob) {
            var type = m || blob.type || 'application/octet-stream';
            var reader = new FileReader();
            reader.onload = function () { sendBase64(name, type, String(reader.result || '')); };
            reader.onerror = function () { try { A.toast('تعذر قراءة الملف'); } catch (e) { } };
            reader.readAsDataURL(blob);
            return;
        }
        pendingBlobUrls[href] = true;
        if (typeof fetch === 'function') {
            fetch(href).then(function (res) { return res.blob(); }).then(function (fetched) {
                var type = m || fetched.type || 'application/octet-stream';
                var reader = new FileReader();
                reader.onload = function () { sendBase64(name, type, String(reader.result || '')); };
                reader.onerror = function () { try { A.toast('تعذر قراءة الملف'); } catch (e) { } };
                reader.readAsDataURL(fetched);
            }).catch(function () {
                try { A.toast('تعذر تنزيل الملف'); } catch (e) { }
            });
        }
    }

    // نسجّل كل Blob يُنشئ رابطاً حتى نستطيع قراءته لاحقاً عند التنزيل
    var blobRegistry = {};
    var originalCreateObjectURL = window.URL && URL.createObjectURL;
    if (originalCreateObjectURL) {
        URL.createObjectURL = function (obj) {
            var url = originalCreateObjectURL.call(URL, obj);
            try { blobRegistry[url] = obj; } catch (e) { }
            return url;
        };
    }

    // التطبيق يستدعي revokeObjectURL فوراً بعد الضغط — نؤجل الإلغاء حتى يُقرأ الملف
    var originalRevoke = window.URL && URL.revokeObjectURL;
    if (originalRevoke) {
        URL.revokeObjectURL = function (url) {
            if (blobRegistry[url]) {
                setTimeout(function () {
                    try { delete blobRegistry[url]; } catch (e) { }
                    try { originalRevoke.call(URL, url); } catch (e) { }
                }, 300000);
                return;
            }
            return originalRevoke.apply(URL, arguments);
        };
    }

    var originalClick = window.HTMLAnchorElement && HTMLAnchorElement.prototype.click;
    if (originalClick) {
        HTMLAnchorElement.prototype.click = function () {
            var href = this.getAttribute('href') || '';
            var isFile = this.hasAttribute('download') || /^(blob|data):/i.test(href);
            if (isFile) {
                saveUrl(href, this.getAttribute('download') || '', this.getAttribute('type') || '');
                return;
            }
            return originalClick.apply(this, arguments);
        };
    }

    /* -----------------------------------------------------------------
       5) لمسات خاصة بالتطبيق
       ----------------------------------------------------------------- */
    // زر "تثبيت التطبيق" خاص بـ PWA ولا معنى له داخل APK
    function hideInstallButton() {
        var btn = document.getElementById('installAppBtn');
        if (btn) btn.style.display = 'none';
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', hideInstallButton);
    } else {
        hideInstallButton();
    }
    var installWatch = setInterval(hideInstallButton, 1000);
    setTimeout(function () { clearInterval(installWatch); }, 20000);

    // زر الرجوع في الأندرويد
    window.__nativeBack = function () {
        var gate = document.getElementById('empStartupGate');
        if (gate && gate.style.display !== 'none') return true;
        var last = virtualWindows[virtualWindows.length - 1];
        if (last) { closeVirtualWindow(last); return true; }

        var sideNav = document.getElementById('sideNav');
        if (sideNav && sideNav.classList.contains('open')) {
            var closeNav = document.getElementById('closeNavBtn');
            if (closeNav) { closeNav.click(); return true; }
            sideNav.classList.remove('open');
            var ov = document.getElementById('overlay');
            if (ov) ov.classList.remove('active-overlay');
            return true;
        }

        var scanner = document.getElementById('scannerOverlay');
        if (scanner && scanner.style.display !== 'none') {
            if (typeof window.stopScanner === 'function') { window.stopScanner(); return true; }
        }

        var modal = document.getElementById('modalOverlay');
        if (modal && modal.style.display !== 'none' && modal.classList.contains('show')) {
            if (typeof window._closeModal === 'function') { window._closeModal(null); return true; }
            modal.classList.remove('show');
            return true;
        }

        var receipt = document.getElementById('receiptOverlay');
        if (receipt && receipt.classList.contains('show')) {
            if (typeof window.closeReceipt === 'function') { window.closeReceipt(); return true; }
            receipt.classList.remove('show');
            return true;
        }

        var report = document.getElementById('reportDetailOverlay');
        if (report && report.style.display !== 'none') {
            if (typeof window.closeReportDetail === 'function') { window.closeReportDetail(); return true; }
        }

        var activePage = document.querySelector('.page.active-page');
        if (activePage && activePage.id !== 'dashboard') {
            var btn = document.querySelector('.side-nav button[data-page="dashboard"]');
            if (btn) { btn.click(); return true; }
        }
        return false;
    };

    /* -----------------------------------------------------------------
       6) نسخ احتياطي تلقائي في مجلد التطبيق + إشعارات الأقساط (خلفية)
       ----------------------------------------------------------------- */
    (function autoFeatures() {
        var A = window.AndroidBridge;
        if (!A) return;

        function readJSON(key, fallback) {
            try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
            catch (e) { return fallback; }
        }

        function buildBackup() {
            return {
                version: 3,
                date: new Date().toISOString(),
                products: readJSON('products', []),
                merchants: readJSON('merchants', []),
                transactions: readJSON('transactions', []),
                installments: readJSON('installments', []),
                msgTemplates: readJSON('msgTemplates', {}),
                merchantSales: readJSON('merchantSales', []),
                merchantPayments: readJSON('merchantPayments', []),
                merchantPurchases: readJSON('merchantPurchases', []),
                merchantPaymentsOut: readJSON('merchantPaymentsOut', []),
                partners: readJSON('partners', []),
                accounts: readJSON('accounts', []),
                stockMovements: readJSON('stockMovements', []),
                arabonSales: readJSON('arabonSales', []),
                openingCapital: parseFloat(localStorage.getItem('openingCapital') || '0') || 0,
                employees: readJSON('employees', []),
                recurringExpenses: readJSON('recurringExpenses', []),
                expenseCategories: readJSON('expenseCategories', []),
                incomeCategories: readJSON('incomeCategories', []),
                auditLog: readJSON('auditLog', [])
            };
        }
        try { window.__buildBackup = buildBackup; } catch (e) { }

        var lastBackupJson = null;
        var backupTimer = null;
        function scheduleBackup() {
            if (backupTimer) clearTimeout(backupTimer);
            backupTimer = setTimeout(runBackup, 45000);
        }
        function runBackup() {
            backupTimer = null;
            try {
                var data = buildBackup();
                var hasData = (data.products.length || data.merchants.length || data.transactions.length
                    || data.installments.length || data.partners.length || data.accounts.length);
                if (!hasData) return;
                var json = JSON.stringify(data);
                if (json === lastBackupJson) return;
                lastBackupJson = json;
                if (A && A.saveAutoBackup) A.saveAutoBackup(json);
                try {
                    if (A && A.hasDriveFolder && A.hasDriveFolder()
                            && localStorage.getItem('driveSyncEnabled') !== '0'
                            && A.saveToDriveFolder) {
                        A.saveToDriveFolder(json, 'sales_app_sync.json');
                    }
                } catch (e) { }
            } catch (e) { }
        }

        // === حساب تنبيهات الأقساط (نفس منطق التطبيق) ===
        function instSchedule(inst) {
            if (inst && inst.schedule && inst.schedule.length === inst.numInstallments) {
                return inst.schedule;
            }
            if (!inst) return [];
            var totalPaid = (inst.totalAfterInterest || 0) - (inst.remainingBalance || 0);
            var start = inst.firstDueDate ? new Date(inst.firstDueDate) : new Date();
            var n = inst.numInstallments || 0;
            var monthly = inst.monthlyAmount || 0;
            var out = [];
            for (var i = 0; i < n; i++) {
                var d = new Date(start);
                d.setMonth(start.getMonth() + i);
                var slotPaid = 0;
                var cumulative = monthly * (i + 1);
                var prev = monthly * i;
                if (totalPaid >= cumulative) slotPaid = monthly;
                else if (totalPaid > prev) slotPaid = totalPaid - prev;
                out.push({ index: i + 1, dueDate: d.toISOString().split('T')[0],
                    isPaid: slotPaid >= monthly - 0.01 });
            }
            return out;
        }

        function agreementOf(inst, idx) {
            if (!inst || !inst.agreements) return null;
            var a = inst.agreements[String(idx)];
            return (a && a.until) ? a : null;
        }

        // اتفاق على قسط أسبق يمتد ليشمل الأقساط التالية التي يحل موعدها قبل الموعد المتفق عليه
        function coveredByAgreement(inst, slot, todayKey) {
            if (!inst || !inst.agreements || !slot || !slot.dueDate) return false;
            var hit = false;
            Object.keys(inst.agreements).forEach(function (k) {
                var a = inst.agreements[k];
                var from = parseInt(k, 10);
                if (!a || !a.until || a.until < todayKey) return;
                if (!isFinite(from) || slot.index < from) return;
                if (slot.dueDate > a.until) return;
                hit = true;
            });
            return hit;
        }

        function collectAlerts() {
            var insts = readJSON('installments', []);
            var merchants = readJSON('merchants', []);
            var byId = {};
            merchants.forEach(function (m) { if (m && m.id != null) byId[String(m.id)] = m; });
            var today = new Date(); today.setHours(0, 0, 0, 0);
            var todayKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
            var late = 0, todayCount = 0, soon = 0, items = [];
            insts.forEach(function (inst) {
                if (!inst || inst.isPaid) return;
                var m = byId[String(inst.merchantId)];
                var name = (m && m.name) || 'عميل';
                instSchedule(inst).forEach(function (s) {
                    if (s.isPaid) return;
                    var d = new Date(s.dueDate + 'T00:00:00');
                    if (isNaN(d.getTime())) return;
                    var diff = Math.round((d - today) / 86400000);
                    var agr = agreementOf(inst, s.index);
                    if (agr && agr.until >= todayKey) {
                        // اتفاق تأجيل سداد ساري: يُستبعد تماماً من إشعار أندرويد
                        // (لا صوت ولا ظهور على الشاشة) — يبقى فقط في التنبيهات الداخلية للتطبيق.
                        return;
                    }
                    if (coveredByAgreement(inst, s, todayKey)) {
                        // قسط داخل مدة اتفاق ساري على قسط أسبق: يُستبعد أيضاً
                        return;
                    }
                    if (agr && agr.until < todayKey) {
                        // انتهت مدة الاتفاق: تُستأنف المطالبة بالسداد
                        late++;
                        if (items.length < 6) items.push({ t: '📩 مطلوب سداد', b: name + ' — انتهى اتفاق القسط ' + s.index + ' (' + agr.until + ') ومطلوب السداد' });
                        return;
                    }
                    if (diff < 0) {
                        late++;
                        if (items.length < 6) items.push({ t: 'قسط متأخر', b: name + ' — القسط ' + s.index + ' متأخر ' + Math.abs(diff) + ' يوم' });
                    } else if (diff === 0) {
                        todayCount++;
                        if (items.length < 6) items.push({ t: 'قسط يستحق اليوم', b: name + ' — القسط ' + s.index });
                    } else if (diff <= 3) {
                        soon++;
                        if (items.length < 6) items.push({ t: 'قسط قريب', b: name + ' — القسط ' + s.index + ' بعد ' + diff + ' أيام' });
                    }
                });
            });
            return { late: late, today: todayCount, soon: soon, items: items };
        }

        function syncAlerts() {
            var enabled = localStorage.getItem('notifEnabled') === 'true';
            var hour = parseInt(localStorage.getItem('notifHour') || '9', 10);
            if (isNaN(hour) || hour < 0 || hour > 23) hour = 9;
            var payload;
            try { payload = collectAlerts(); }
            catch (e) { payload = { late: 0, today: 0, soon: 0, items: [] }; }
            try { if (A.setAlerts) A.setAlerts(JSON.stringify(payload), enabled, hour); } catch (e) { }
        }

        // ربط saveData (يعمل بعد تحميل التطبيق)
        function hookSave(attempt) {
            try {
                if (typeof window.saveData === 'function' && !window.__nativeSaveHooked) {
                    var orig = window.saveData;
                    window.saveData = function () {
                        var res = orig.apply(this, arguments);
                        try { scheduleBackup(); syncAlerts(); } catch (e) { }
                        return res;
                    };
                    window.__nativeSaveHooked = true;
                    return;
                }
            } catch (e) { }
            if ((attempt || 0) < 80) setTimeout(function () { hookSave((attempt || 0) + 1); }, 500);
        }
        hookSave(0);

        // دورة حياة
        setTimeout(function () {
            try { runBackup(); syncAlerts(); } catch (e) { }
        }, 10000);
        function checkNativeSyncApplied() {
            try {
                var at = localStorage.getItem('__nativeSyncAppliedAt');
                if (!at) return;
                var seen = sessionStorage.getItem('__nativeSyncAppliedSeen') || '';
                if (seen && seen === at) return;
                if (!seen) { sessionStorage.setItem('__nativeSyncAppliedSeen', at); return; }
                sessionStorage.setItem('__nativeSyncAppliedSeen', at);
                // Native background sync applied remote ops to DB; reload to pick them up.
                setTimeout(function () { try { location.reload(); } catch (e) {} }, 300);
            } catch (e) {}
        }
        setTimeout(checkNativeSyncApplied, 4000);
        try {
            document.addEventListener('visibilitychange', function () {
                if (document.hidden) { runBackup(); syncAlerts(); }
                else { checkNativeSyncApplied(); }
            });
            window.addEventListener('pagehide', function () { runBackup(); syncAlerts(); });
        } catch (e) { }

        // مزامنة دورية
        setInterval(function () { syncAlerts(); }, 5 * 60 * 1000);
    })();

    /* -----------------------------------------------------------------
       7) مجلد Google Drive عبر SAF (نسخ تلقائي + استرجاع)
       ----------------------------------------------------------------- */
    (function driveFolder() {
        var A = window.AndroidBridge;
        if (!A || !A.hasDriveFolder) return;

        function hasFolder() { try { return !!A.hasDriveFolder(); } catch (e) { return false; } }
        function folderName() { try { return A.getDriveFolderName() || ''; } catch (e) { return ''; } }

        function updateStatus() {
            try {
                var status = document.getElementById('driveStatus');
                if (status) {
                    if (hasFolder()) {
                        status.innerHTML = '✅ متصل بمجلد Google Drive: ' + (folderName() || 'مجلد');
                        status.style.color = 'var(--success)';
                    } else {
                        status.innerHTML = '⏹ غير متصل بمجلد Google Drive — اضغط 🔗 ربط مجلد';
                        status.style.color = 'var(--text-muted)';
                    }
                }
                var up = document.getElementById('driveUploadBtn');
                var dl = document.getElementById('driveDownloadBtn');
                if (up) up.disabled = !hasFolder();
                if (dl) dl.disabled = !hasFolder();
            } catch (e) { }
        }

        function wireButtons() {
            try {
                var loginBtn = document.getElementById('driveLoginBtn');
                if (loginBtn && !loginBtn.__safWired) {
                    loginBtn.__safWired = true;
                    loginBtn.textContent = '🔗 ربط مجلد Google Drive';
                    var clone = loginBtn.cloneNode(true);
                    loginBtn.parentNode.replaceChild(clone, loginBtn);
                    clone.__safWired = true;
                    clone.addEventListener('click', function () {
                        if (typeof requireAdmin === 'function' && !requireAdmin()) return;
                        try { A.pickDriveFolder(); } catch (e) { }
                    });
                }
                var logoutBtn = document.getElementById('driveLogoutBtn');
                if (logoutBtn && !logoutBtn.__safWired) {
                    logoutBtn.__safWired = true;
                    var clone = logoutBtn.cloneNode(true);
                    logoutBtn.parentNode.replaceChild(clone, logoutBtn);
                    clone.__safWired = true;
                    clone.addEventListener('click', function () {
                        try { A.clearDriveFolder(); } catch (e) { }
                        updateStatus();
                        showToast('تم قطع الاتصال بمجلد Google Drive');
                    });
                }
                var upBtn = document.getElementById('driveUploadBtn');
                if (upBtn && !upBtn.__safWired) {
                    upBtn.__safWired = true;
                    var clone = upBtn.cloneNode(true);
                    upBtn.parentNode.replaceChild(clone, upBtn);
                    clone.__safWired = true;
                    clone.addEventListener('click', async function () {
                        if (typeof requireAdmin === 'function' && !requireAdmin()) return;
                        if (!hasFolder()) { showToast('اربط مجلداً أولاً', 'error'); return; }
                        try {
                            clone.disabled = true;
                            clone.textContent = '⏳ جاري الرفع...';
                            var backup = (window.__buildBackup ? window.__buildBackup() : null);
                            if (!backup) throw new Error('لا توجد بيانات');
                            var json = JSON.stringify(backup, null, 2);
                            var ok = A.saveToDriveFolder(json, 'sales_app_sync.json');
                            if (ok) showToast('✅ تم رفع النسخة إلى Google Drive');
                            else showError('فشل الرفع', 'تعذر الكتابة في المجلد');
                        } catch (e) {
                            showError('فشل الرفع', e && e.message ? e.message : String(e));
                        } finally {
                            clone.disabled = false;
                            clone.textContent = '⬆️ رفع نسخة إلى Drive';
                        }
                    });
                }
                var dlBtn = document.getElementById('driveDownloadBtn');
                if (dlBtn && !dlBtn.__safWired) {
                    dlBtn.__safWired = true;
                    var clone = dlBtn.cloneNode(true);
                    dlBtn.parentNode.replaceChild(clone, dlBtn);
                    clone.__safWired = true;
                    clone.addEventListener('click', async function () {
                        if (typeof requireAdmin === 'function' && !requireAdmin()) return;
                        if (!hasFolder()) { showToast('اربط مجلداً أولاً', 'error'); return; }
                        try {
                            clone.disabled = true;
                            clone.textContent = '⏳ جاري التحميل...';
                            var okc = (typeof showConfirmModal === 'function')
                                ? await showConfirmModal('استرجاع النسخة من Drive سيحل محل جميع البيانات الحالية.\\nهل تريد المتابعة؟', '⚠️ تنبيه')
                                : true;
                            if (!okc) { clone.disabled = false; clone.textContent = '⬇️ استرجاع من Drive'; return; }
                            var json = A.readLatestFromDriveFolder();
                            if (!json) { showToast('لا توجد نسخة في Drive', 'error'); clone.disabled = false; clone.textContent = '⬇️ استرجاع من Drive'; return; }
                            var data = JSON.parse(json);
                            if (typeof applyBackupData === 'function') await applyBackupData(data);
                            showToast('✅ تم استرجاع البيانات من Google Drive');
                        } catch (e) {
                            showError('فشل الاسترجاع', e && e.message ? e.message : String(e));
                        } finally {
                            clone.disabled = false;
                            clone.textContent = '⬇️ استرجاع من Drive';
                        }
                    });
                }
            } catch (e) { }
        }

        window.__driveFolderChanged = function () {
            updateStatus();
            wireButtons();
        };

        // Try to wire after settings page renders
        function tryWire(attempt) {
            try {
                if (document.getElementById('driveStatus')) {
                    wireButtons();
                    updateStatus();
                    return;
                }
            } catch (e) { }
            if ((attempt || 0) < 40) setTimeout(function () { tryWire((attempt || 0) + 1); }, 500);
        }
        tryWire(0);


    })();

    /* -----------------------------------------------------------------
       8) جهات الاتصال (Contact Picker) — WebView لا يدعم navigator.contacts
       ----------------------------------------------------------------- */
    (function contactsShim() {
        var A = window.AndroidBridge;
        if (!A || !A.pickContact) return;

        var pending = null;
        window.__contactPicked = function (name, phonesJson) {
            if (!pending) return;
            var resolve = pending;
            pending = null;
            var phones = [];
            try { phones = JSON.parse(phonesJson); } catch (e) { phones = []; }
            if (!Array.isArray(phones)) phones = [];
            var data = [{ name: [name || ''], tel: phones }];
            try { resolve(data); } catch (e) { }
        };
        window.__contactCancelled = function () {
            if (!pending) return;
            var resolve = pending;
            pending = null;
            try { resolve([]); } catch (e) { }
        };

        window.__pickContactNative = function (formType) {
            return new Promise(function (resolve) {
                // إنهاء أي طلب سابق معلّق حتى لا تبقى وعود بلا رد
                if (pending) {
                    var old = pending;
                    pending = null;
                    try { old([]); } catch (e) { }
                }
                pending = resolve;
                try { A.pickContact(formType || 'none'); }
                catch (e) { pending = null; resolve([]); }
            });
        };

        // shim navigator.contacts — يستدعي منتقي جهات الاتصال الأصلي
        // ويعيد البيانات بنفس الشكل الذي يتوقعه كود التطبيق: [{ name:[], tel:[] }]
        var contactsObj = {
            getProperties: function () {
                return Promise.resolve(['name', 'tel']);
            },
            select: function (properties, options) {
                return window.__pickContactNative('none');
            }
        };

        // Helper for multi-phone selection modal
        window.__fillContactPhone = async function (fieldId, phonesJson) {
            var phones = [];
            try { phones = JSON.parse(phonesJson); } catch (e) { phones = []; }
            if (!Array.isArray(phones)) phones = [];
            var phone = '';
            if (phones.length === 1) phone = phones[0];
            else if (phones.length > 1 && typeof selectPhoneNumber === 'function') {
                try { phone = await selectPhoneNumber(phones); } catch (e) { phone = phones[0]; }
            } else if (phones.length > 1) phone = phones[0];
            var el = document.getElementById(fieldId);
            if (el) el.value = phone;
        };
        try {
            Object.defineProperty(navigator, 'contacts', { value: contactsObj, writable: true, configurable: true });
        } catch (e) {
            try { navigator.contacts = contactsObj; } catch (e2) { }
        }
        try {
            Object.defineProperty(window, 'ContactsManager', { value: function () { }, writable: true, configurable: true });
        } catch (e) {
            try { window.ContactsManager = function () { }; } catch (e2) { }
        }

        // Monkey-patch addEventListener to intercept contacts buttons
        // (runs before app's script, so app's handler is never attached)
        var origAddEventListener = (typeof Element !== 'undefined' && Element.prototype && Element.prototype.addEventListener)
            ? Element.prototype.addEventListener : null;
        if (origAddEventListener) {
            Element.prototype.addEventListener = function (type, listener, options) {
                if (type === 'click' && (this.id === 'instContactsBtn' || this.id === 'arabonContactsBtn')) {
                    var btn = this;
                    var isInst = (btn.id === 'instContactsBtn');
                    var nameFieldId = isInst ? 'instName' : 'arabonName';
                    var phoneFieldId = isInst ? 'instPhone' : 'arabonPhone';
                    var handler = async function (e) {
                        if (e) { try { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } catch (ex) { } }
                        try {
                            var contacts = await window.__pickContactNative(isInst ? 'inst' : 'arabon');
                            if (contacts && contacts.length > 0) {
                                var c = contacts[0];
                                var nameEl = document.getElementById(nameFieldId);
                                if (nameEl) nameEl.value = (Array.isArray(c.name) ? c.name.join(' ') : (c.name || '')) || '';
                                var tels = Array.isArray(c.tel) ? c.tel : [];
                                var phone = '';
                                if (tels.length === 1) phone = tels[0];
                                else if (tels.length > 1 && typeof selectPhoneNumber === 'function') {
                                    try { phone = await selectPhoneNumber(tels); } catch (ex) { phone = tels[0]; }
                                } else if (tels.length > 1) phone = tels[0];
                                var phoneEl = document.getElementById(phoneFieldId);
                                if (phoneEl) phoneEl.value = phone;
                            }
                        } catch (ex) {
                            try { A.toast('خطأ: ' + (ex && ex.message ? ex.message : String(ex))); } catch (e2) { }
                        }
                    };
                    return origAddEventListener.call(this, type, handler, options);
                }
                return origAddEventListener.call(this, type, listener, options);
            };
        }
    })();

    /* -----------------------------------------------------------------
       Income/expense depend on category only: hide the free-text name
       field and use the selected category as the name when submitting.
       ----------------------------------------------------------------- */
    (function nameFollowsCategory() {
        try {
            var forms = [
                { form: 'incomeForm', name: 'incomeName', cat: 'incomeCategory', amount: 'incomeAmount' },
                { form: 'expenseForm', name: 'expenseName', cat: 'expenseCategory', amount: 'expenseAmount' }
            ];

            function byForm(id) {
                for (var i = 0; i < forms.length; i++) if (forms[i].form === id) return forms[i];
                return null;
            }

            function byCat(id) {
                for (var i = 0; i < forms.length; i++) if (forms[i].cat === id) return forms[i];
                return null;
            }

            function apply(cfg) {
                var nameInput = document.getElementById(cfg.name);
                if (!nameInput || nameInput.getAttribute('data-cat-only') === '1') return false;
                nameInput.setAttribute('data-cat-only', '1');
                try { nameInput.removeAttribute('required'); } catch (e) { }
                var group = nameInput.parentNode;
                if (group && group.style) group.style.display = 'none';
                var amount = document.getElementById(cfg.amount);
                if (amount && amount.parentNode && amount.parentNode.style) {
                    amount.parentNode.style.gridColumn = '1 / -1';
                }
                return true;
            }

            function syncName(cfg) {
                var nameInput = document.getElementById(cfg.name);
                var cat = document.getElementById(cfg.cat);
                if (!nameInput || !cat) return;
                var v = (cat.value || '').trim();
                if (!v) v = 'أخرى';
                nameInput.value = v;
            }

            document.addEventListener('submit', function (e) {
                var cfg = e && e.target ? byForm(e.target.id) : null;
                if (!cfg) return;
                apply(cfg);
                syncName(cfg);
            }, true);

            document.addEventListener('change', function (e) {
                if (!e || !e.target) return;
                var cfg = byCat(e.target.id);
                if (cfg) syncName(cfg);
            }, true);

        function boot() {
                for (var i = 0; i < forms.length; i++) apply(forms[i]);
            }
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', boot);
            } else {
                boot();
            }
        } catch (e) { }
    })();


    /* -----------------------------------------------------------------
       Unified employee module — session + access + per-employee perms
       ----------------------------------------------------------------- */
    (function employeeModule() {
        var CATALOG = [
            { key: 'view', label: 'عرض الشاشات والتقارير', icon: '👁️' },
            { key: 'export', label: 'تصدير CSV والطباعة', icon: '📎' },
            { key: 'collect_payment', label: 'تحصيل الأقساط والعربون', icon: '💰' },
            { key: 'sell', label: 'البيع النقدي', icon: '💵' },
            { key: 'purchase', label: 'شراء المخزون', icon: '📦' },
            { key: 'expense_create', label: 'تسجيل المصروفات', icon: '📉' },
            { key: 'installment_create', label: 'إنشاء عقود التقسيط', icon: '📝' },
            { key: 'arabon_create', label: 'عقود العربون', icon: '🤝' },
            { key: 'merchant_create', label: 'مبيعات ومشتريات التجار', icon: '🏪' },
            { key: 'view_dashboard', label: 'عرض لوحة التحكم (الأرقام)', icon: '📊' },
            { key: 'view_profits', label: 'عرض الأرباح والهوامش', icon: '📈' },
            { key: 'view_bank', label: 'عرض الحسابات البنكية', icon: '🏦' },
            { key: 'view_reports', label: 'عرض التقارير', icon: '📑' },
            { key: 'view_transactions', label: 'عرض قائمة المعاملات', icon: '🧾' },
            { key: 'view_employees', label: 'عرض الموظفين والصلاحيات', icon: '🧑‍💼' },
            { key: 'manage_payroll', label: 'إدارة المرتبات والعمولات', icon: '💼' }
        ];
        var DEFAULTS = (function () {
            try {
                var saved = JSON.parse(localStorage.getItem('employeePermissions') || 'null');
                if (Array.isArray(saved)) {
                    return saved.filter(function (k) {
                        return CATALOG.some(function (c) { return c.key === k; });
                    });
                }
            } catch (e) { }
            return ['view', 'export', 'collect_payment'];
        })();
        var PERMS_KEY = 'employeePerms';
        var BIO_KEY = 'employeeBiometricsV2';
        try { localStorage.removeItem('employeeBiometrics'); } catch (e) { }
        var editingId = null;
        var bioEditingId = null;

        /* بصمة كل موظف: البيانات المشفّرة فقط تُحفظ في JS، والمفتاح في AndroidKeyStore */
        function bioMap() {
            var m = readJson(BIO_KEY, {});
            return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
        }
        function bioRecord(id) {
            var m = bioMap();
            var r = m[String(id)];
            return (r && r.iv && r.data) ? r : null;
        }
        function hasBio(id) { return !!bioRecord(id); }
        function saveBioRecord(id, iv, data) {
            var m = bioMap();
            m[String(id)] = { iv: iv, data: data, ts: new Date().toISOString() };
            localStorage.setItem(BIO_KEY, JSON.stringify(m));
        }
        function removeBioRecord(id) {
            var m = bioMap();
            delete m[String(id)];
            localStorage.setItem(BIO_KEY, JSON.stringify(m));
        }
        function bioBridge() {
            return (window.AndroidBridge && typeof window.AndroidBridge === 'object') ? window.AndroidBridge : null;
        }
        function bioSupported() {
            var b = bioBridge();
            return !!(b && typeof b.isBiometricAvailable === 'function' && b.isBiometricAvailable());
        }
        function bioEmployee(id) {
            var found = null;
            employeesList().forEach(function (e) { if (e && String(e.id) === String(id)) found = e; });
            return found;
        }
        function bioErrorText(code, msg) {
            var raw = String(msg || '').trim();
            if (raw) return raw;
            if (code === 'CANCELLED') return 'أُلغي طلب البصمة';
            if (code === 'NO_BIOMETRICS') return 'سجّل بصمة على الجهاز أولاً من الإعدادات';
            if (code === 'LOCKOUT') return 'البصمة مغلقة مؤقتاً — استخدم PIN أو حاول لاحقاً';
            if (code === 'REENROLL' || code === 'NOT_ENROLLED') return 'أعد تسجيل البصمة من صفحة الموظفين';
            if (code === 'UNSUPPORTED') return 'البصمة غير متاحة على هذا الجهاز';
            return 'تعذرت قراءة البصمة';
        }
        function setBioMessage(msg) {
            var el = document.getElementById('bioErr');
            if (!el) return;
            el.textContent = msg || '';
            el.style.display = msg ? 'block' : 'none';
        }
        function notify(msg, type) {
            try { if (window.showToast) window.showToast(msg, type || 'info'); } catch (e) { }
        }

        function escHtml(s) {
            return String(s == null ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;')
                .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }
        function readJson(key, fallback) {
            try {
                var v = JSON.parse(localStorage.getItem(key) || 'null');
                return v == null ? fallback : v;
            } catch (e) { return fallback; }
        }
        function employeesList() {
            var a = readJson('employees', []);
            return Array.isArray(a) ? a : [];
        }
        function permsMap() {
            var m = readJson(PERMS_KEY, {});
            return (m && typeof m === 'object') ? m : {};
        }
        function savePermsMap(m) {
            try { localStorage.setItem(PERMS_KEY, JSON.stringify(m)); } catch (e) { }
        }
        function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
        function permsFor(id) {
            var m = permsMap();
            var k = String(id);
            if (hasOwn(m, k) && Array.isArray(m[k])) return m[k];
            var list = employeesList();
            for (var i = 0; i < list.length; i++) {
                if (String(list[i].id) === k && Array.isArray(list[i].permissions)) return list[i].permissions;
            }
            return DEFAULTS.slice();
        }
        function currentSession() { return readJson('employeeSession', null); }
        function countLabel(n) {
            if (!n) return 'لا موظفين';
            if (n === 1) return 'موظف واحد';
            if (n === 2) return 'موظفان';
            if (n <= 10) return n + ' موظفين';
            return n + ' موظف';
        }
        function initials(name) {
            var p = String(name || '؟').trim().split(/\s+/);
            return (p[0] ? p[0].charAt(0) : '؟') + (p[1] ? p[1].charAt(0) : '');
        }
        function money(n) {
            var v = Number(n) || 0;
            return v.toLocaleString('ar-EG-u-nu-latn');
        }

        /* ---------------- data hydration + storage injection ---------------- */
        function hydrate() {
            var map = permsMap();
            var changed = false;
            employeesList().forEach(function (e) {
                if (!e || e.id === undefined) return;
                var k = String(e.id);
                if (!hasOwn(map, k) && Array.isArray(e.permissions)) {
                    map[k] = e.permissions.filter(function (p) {
                        return CATALOG.some(function (c) { return c.key === p; });
                    });
                    changed = true;
                }
            });
            if (changed) savePermsMap(map);
        }

        function injectEmployeePerms(obj) {
            try {
                if (!obj || obj.id === undefined) return;
                var map = permsMap();
                var k = String(obj.id);
                if (hasOwn(map, k)) obj.permissions = map[k];
                else if (!Array.isArray(obj.permissions)) obj.permissions = DEFAULTS.slice();
            } catch (e) { }
        }

        function patchStorage() {
            if (!window.__empLsPatched && typeof Storage !== 'undefined' && Storage.prototype.setItem) {
                window.__empLsPatched = true;
                var origSet = Storage.prototype.setItem;
                Storage.prototype.setItem = function (key, value) {
                    if (key === 'employees') {
                        try {
                            var arr = JSON.parse(value);
                            if (Array.isArray(arr)) {
                                arr.forEach(injectEmployeePerms);
                                value = JSON.stringify(arr);
                            }
                        } catch (e) { }
                    }
                    return origSet.call(this, key, value);
                };
            }
            if (!window.__empIdbPatched && typeof IDBObjectStore !== 'undefined' &&
                    IDBObjectStore.prototype && IDBObjectStore.prototype.put) {
                window.__empIdbPatched = true;
                var origPut = IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put = function (value, key) {
                    try {
                        if (this && this.name === 'employees') injectEmployeePerms(value);
                    } catch (e) { }
                    return (key === undefined) ? origPut.call(this, value) : origPut.call(this, value, key);
                };
            }
        }

        function patchPermissions() {
            if (window.__empPermPatched || typeof window.hasPermission !== 'function') return;
            window.__empPermPatched = true;
            var origHas = window.hasPermission;
            window.hasPermission = function (action) {
                try {
                    var s = currentSession();
                    if (!s || s.role === 'admin') return true;
                    var perms = permsFor(s.employeeId) || [];
                    var act = String(action);
                    for (var i = 0; i < perms.length; i++) {
                        var p = String(perms[i]);
                        if (p === '*' || p === act) return true;
                        if (p.slice(-2) === '.*' && act.indexOf(p.slice(0, -1)) === 0) return true;
                    }
                    return false;
                } catch (e) {
                    try { return origHas.call(window, action); } catch (e2) { return true; }
                }
            };
        }

        /* ---------------- styles ---------------- */
        function injectStyles() {
            if (document.getElementById('empModuleStyle')) return;
            var st = document.createElement('style');
            st.id = 'empModuleStyle';
            st.textContent = [
                '#empModuleCard{position:relative;overflow:hidden;}',
                '#empModuleCard::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,var(--primary),var(--accent));opacity:.9;}',
                '@keyframes empModalIn{from{opacity:0;transform:translateY(12px) scale(.985);}to{opacity:1;transform:none;}}',
                '.emp-overlay{animation:empOverlayIn .16s ease-out;}',
                '@keyframes empOverlayIn{from{opacity:0;}to{opacity:1;}}',
                '.emp-head{display:flex;align-items:center;gap:12px;margin-bottom:14px;}',
                '.emp-head-icon{width:44px;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:1.25rem;background:linear-gradient(135deg,var(--primary),var(--accent));box-shadow:0 6px 18px var(--primary-glow);flex-shrink:0;}',
                '.emp-head-title{font-size:1.02rem;font-weight:800;letter-spacing:.2px;line-height:1.2;}',
                '.emp-head-sub{font-size:.72rem;color:var(--text-muted);margin-top:2px;}',
                '.emp-count{font-size:.7rem;font-weight:800;padding:4px 10px;border-radius:999px;background:var(--primary-light);color:var(--primary);border:1px solid rgba(0,229,255,.25);white-space:nowrap;}',
                '.emp-banner{display:flex;align-items:center;gap:11px;padding:12px;border-radius:14px;margin-bottom:12px;}',
                '.emp-banner.admin{background:linear-gradient(135deg,rgba(0,229,255,.10),rgba(139,92,246,.10));border:1px solid rgba(0,229,255,.20);}',
                '.emp-banner.employee{background:linear-gradient(135deg,rgba(0,230,118,.09),rgba(139,92,246,.10));border:1px solid rgba(0,230,118,.22);}',
                '.emp-banner-icon{width:38px;height:38px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:1.1rem;flex-shrink:0;background:rgba(255,255,255,.06);}',
                '.emp-banner-main{flex:1;min-width:0;}',
                '.emp-banner-title{font-size:.88rem;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
                '.emp-banner-sub{font-size:.71rem;color:var(--text-muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
                '.emp-act{display:inline-flex;align-items:center;gap:6px;padding:8px 13px;border-radius:11px;font-size:.78rem;font-weight:800;cursor:pointer;border:1px solid transparent;transition:transform .12s ease,background .15s ease;white-space:nowrap;}',
                '.emp-act:active{transform:scale(.97);}',
                '.emp-act.primary{background:linear-gradient(135deg,var(--primary),#00B8D4);color:#04141a;box-shadow:0 4px 14px rgba(0,229,255,.28);}',
                '.emp-act.accent{background:linear-gradient(135deg,var(--accent),#6D28D9);color:#fff;box-shadow:0 4px 14px rgba(139,92,246,.3);}',
                '.emp-act.ghost{background:rgba(255,255,255,.04);border-color:var(--border-strong);color:var(--text-main);}',
                '.emp-act.danger{background:rgba(255,82,82,.12);border-color:rgba(255,82,82,.35);color:var(--danger);}',
                '.emp-avatar{width:40px;height:40px;border-radius:13px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:.82rem;flex-shrink:0;color:#04141a;letter-spacing:.3px;}',
                '.emp-avatar.admin{background:linear-gradient(135deg,#A78BFA,var(--primary));}',
                '.emp-avatar.employee{background:linear-gradient(135deg,var(--primary),var(--success));}',
                '.emp-icon-btn{height:31px;padding:0 9px;gap:4px;border-radius:10px;border:1px solid var(--border-strong);background:rgba(255,255,255,.035);color:var(--text-main);display:inline-flex;align-items:center;justify-content:center;font-size:.7rem;font-weight:700;cursor:pointer;transition:.15s;white-space:nowrap;flex-shrink:0;}',
                '.emp-icon-btn.del{flex:0 0 34px;width:34px;padding:0;font-size:.9rem;color:var(--danger);border-color:rgba(255,82,82,.28);background:rgba(255,82,82,.08);}',
                '.emp-icon-btn.del:hover{background:rgba(255,82,82,.16);border-color:rgba(255,82,82,.55);}',
                '.emp-field{display:block;margin-bottom:10px;}',
                '.emp-field>span{display:block;font-size:.74rem;font-weight:700;color:var(--text-muted);margin-bottom:5px;}',
                '.emp-field input,.emp-field select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:11px;border:1px solid var(--border-strong);background:rgba(255,255,255,.035);color:var(--text-main);font-size:.86rem;font-family:inherit;transition:.15s;}',
                '.emp-field input:focus,.emp-field select:focus{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-light);}',
                '.emp-err{display:none;font-size:.76rem;font-weight:700;color:var(--danger);background:var(--danger-light);border:1px solid rgba(255,82,82,.3);border-radius:10px;padding:8px 10px;margin:2px 0 8px;}',
                '.emp-hint{font-size:.7rem;color:var(--text-muted);line-height:1.6;}',
                '.emp-icon-btn:hover{background:var(--primary-light);border-color:rgba(0,229,255,.5);}',
                '.emp-icon-btn.danger:hover{background:var(--danger-light);border-color:var(--danger);}',
                '.emp-modal{max-width:470px;width:100%;max-height:92vh;animation:empModalIn .18s ease-out;display:flex;flex-direction:column;background:var(--card-bg-solid);border:1px solid var(--card-border);border-radius:20px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.65);}',
                '.emp-modal-head{display:flex;align-items:center;gap:11px;padding:16px;background:linear-gradient(135deg,var(--primary-light),var(--accent-light));border-bottom:1px solid var(--border);}',
                '.emp-modal-head .emp-icon-btn{flex:0 0 34px;width:34px;height:34px;padding:0;font-size:.9rem;}',
                '.emp-modal-body{padding:14px 16px;overflow:auto;flex:1;}',
                '.emp-modal-foot{padding:12px 16px;border-top:1px solid var(--border);display:flex;gap:8px;flex-wrap:wrap;background:rgba(0,0,0,.15);}',
                '#payrollCard{display:none;}',
                /* ===== تبويب المرتبات — التصميم الجديد (بطاقات + مؤشرات) ===== */
                '#empV2Payroll .pv3-top{display:flex;gap:8px;align-items:center;margin-bottom:10px;}',
                '#empV2Payroll .pv3-month{position:relative;flex:1;display:flex;align-items:center;min-height:46px;padding:0 12px;background:rgba(255,255,255,.035);border:1px solid var(--border-strong,var(--border));border-radius:12px;}',
                '#empV2Payroll .pv3-month select{appearance:none;-webkit-appearance:none;width:100%;background:transparent;border:0;outline:none;color:var(--text-main);font-family:inherit;font-size:.9rem;font-weight:800;direction:rtl;padding-left:16px;}',
                '#empV2Payroll .pv3-month .car{position:absolute;left:12px;color:var(--text-muted);pointer-events:none;font-size:.8rem;}',
                '#empV2Payroll .pv3-accrue{min-height:46px;padding:0 16px;border:0;border-radius:12px;background:linear-gradient(135deg,#a78bfa,#7c3aed);color:#fff;font-family:inherit;font-size:.82rem;font-weight:900;box-shadow:0 8px 20px rgba(124,58,237,.32);}',
                '#empV2Payroll .pv3-accrue:active{transform:scale(.985);}',
                '#empV2Payroll .pv3-banner{display:flex;flex-direction:column;gap:4px;width:100%;text-align:right;padding:13px 14px;border:0;border-radius:14px;margin-bottom:12px;background:linear-gradient(100deg,#67e8f9,#22d3ee 55%,#06b6d4);color:#04222b;font-family:inherit;cursor:pointer;}',
                '#empV2Payroll .pv3-banner .t{font-size:.85rem;font-weight:900;}',
                '#empV2Payroll .pv3-banner .t b{font-size:.98rem;}',
                '#empV2Payroll .pv3-banner .s{font-size:.66rem;font-weight:700;opacity:.78;}',
                '#empV2Payroll .pv3-kpis{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;}',
                '#empV2Payroll .pv3-kpi{position:relative;display:flex;flex-direction:column;gap:6px;padding:11px 13px;border-radius:12px;background:rgba(255,255,255,.035);border:1px solid var(--border);overflow:hidden;}',
                '#empV2Payroll .pv3-kpi::after{content:"";position:absolute;top:0;left:0;bottom:0;width:4px;}',
                '#empV2Payroll .pv3-kpi .l{font-size:.68rem;color:var(--text-muted);font-weight:700;}',
                '#empV2Payroll .pv3-kpi .v{font-size:1.02rem;font-weight:900;font-variant-numeric:tabular-nums;}',
                '#empV2Payroll .k-base::after{background:#22d3ee;}',
                '#empV2Payroll .k-allow::after{background:#34d399;}',
                '#empV2Payroll .k-comm::after{background:#a78bfa;}',
                '#empV2Payroll .k-net::after{background:#fbbf24;}',
                '#empV2Payroll .pv3-sec{font-size:.74rem;color:var(--text-muted);font-weight:700;margin:2px 0 8px;}',
                '#empV2Payroll .pv3-sec b{color:var(--text-main);}',
                '#empV2Payroll .pv3-list{display:flex;flex-direction:column;gap:8px;}',
                '#empV2Payroll .pv3-emp{border:1px solid var(--border);border-radius:14px;padding:11px 12px;background:rgba(255,255,255,.02);}',
                '#empV2Payroll .pv3-emp .r1{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
                '#empV2Payroll .pv3-emp .nm{font-size:.88rem;font-weight:800;}',
                '#empV2Payroll .pv3-emp .net{font-size:.98rem;font-weight:900;color:#22d3ee;font-variant-numeric:tabular-nums;}',
                '#empV2Payroll .pv3-emp .meta{font-size:.66rem;color:var(--text-muted);margin:7px 0 9px;line-height:1.9;}',
                '#empV2Payroll .pv3-emp .acts{display:flex;gap:8px;}',
                '#empV2Payroll .pv3-btn{min-height:38px;padding:0 16px;border-radius:11px;border:1px solid var(--border-strong,var(--border));background:rgba(255,255,255,.04);color:var(--text-main);font-family:inherit;font-size:.78rem;font-weight:800;cursor:pointer;}',
                '#empV2Payroll .pv3-btn.primary{border-color:transparent;background:linear-gradient(135deg,#22d3ee,#06b6d4);color:#04222b;}',
                /* ===== نافذة الصلاحيات بالتصميم الجديد ===== */
                '#empPermOverlay .pf-sum{font-size:.7rem;font-weight:700;color:var(--text-muted);text-align:left;margin:0 0 10px;}',
                '#empPermOverlay .pf-sum b{color:#67e8f9;font-size:.86rem;}',
                '#empPermOverlay .pf-mod{border:1px solid var(--border);border-radius:16px;margin-bottom:10px;overflow:hidden;background:rgba(255,255,255,.02);}',
                '#empPermOverlay .pf-mod-h{display:flex;align-items:center;gap:9px;padding:11px 12px;}',
                '#empPermOverlay .pf-icon{width:26px;height:26px;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;border-radius:9px;font-size:.8rem;background:rgba(34,211,238,.12);border:1px solid rgba(34,211,238,.28);}',
                '#empPermOverlay .pf-mod-t{flex:1;min-width:0;font-size:.84rem;font-weight:800;color:var(--text);}',
                '#empPermOverlay .pf-sw{flex:0 0 auto;width:46px;min-width:46px;min-height:44px !important;max-height:44px !important;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;background:transparent;cursor:pointer;}',
                '#empPermOverlay .pf-track{position:relative;display:block;width:46px;height:26px;border-radius:999px;border:1px solid var(--border);background:rgba(148,163,184,.18);transition:background .18s,border-color .18s;}',
                '#empPermOverlay .pf-sw.on .pf-track{background:linear-gradient(135deg,#0891b2,#22d3ee);border-color:#22d3ee;}',
                '#empPermOverlay .pf-sw .knob{position:absolute;top:2px;right:2px;width:20px;height:20px;border-radius:50%;background:#94a3b8;transition:transform .18s,background .18s;}',
                '#empPermOverlay .pf-sw.on .knob{transform:translateX(-20px);background:#e6feff;}',
                '#empPermOverlay .pf-bar{display:flex;align-items:center;gap:8px;width:100%;min-height:40px !important;max-height:40px !important;padding:0 12px;background:rgba(255,255,255,.015);border:0;border-top:1px solid var(--border);color:var(--text-muted);font-size:.73rem;font-weight:700;cursor:pointer;}',
                '#empPermOverlay .pf-bar-t{flex:1;text-align:right;}',
                '#empPermOverlay .pf-chev{font-size:.7rem;transition:transform .18s;display:inline-block;}',
                '#empPermOverlay .pf-chev.open{transform:rotate(180deg);}',
                '#empPermOverlay .pf-body{padding:9px 12px 11px;}',
                '#empPermOverlay .pf-tools{display:flex;align-items:center;gap:8px;margin-bottom:2px;}',
                '#empPermOverlay .pf-tools-l{display:flex;gap:7px;}',
                '#empPermOverlay .pf-chip{padding:5px 13px;min-height:34px !important;max-height:34px !important;border-radius:11px;border:1px solid var(--border);background:rgba(255,255,255,.03);color:var(--text);font-size:.72rem;font-weight:800;cursor:pointer;}',
                '#empPermOverlay .pf-chip:active{background:rgba(34,211,238,.16);}',
                '#empPermOverlay .pf-note{margin-inline-start:auto;font-size:.69rem;color:var(--text-muted);font-weight:700;}',
                '#empPermOverlay .pf-row{position:relative;display:flex;align-items:center;gap:9px;padding:9px 2px;border-top:1px dashed rgba(148,163,184,.28);cursor:pointer;}',
                '#empPermOverlay .pf-row input{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none;}',
                '#empPermOverlay .pf-fake{width:22px;height:22px;flex:0 0 auto;border-radius:6px;border:2px solid #94a3b8;background:transparent;display:inline-flex;align-items:center;justify-content:center;font-size:.78rem;color:#04222b;font-weight:900;}',
                '#empPermOverlay .pf-row input:checked ~ .pf-fake{background:#22d3ee;border-color:#22d3ee;}',
                '#empPermOverlay .pf-row input:checked ~ .pf-fake::after{content:"✓";}',
                '#empPermOverlay .pf-lbl{flex:1;min-width:0;font-size:.79rem;font-weight:600;color:var(--text);}',
                '#empPermOverlay .pf-badge{flex:0 0 auto;font-size:.63rem;font-weight:800;padding:2px 9px;border-radius:999px;color:#fbbf24;border:1px solid rgba(251,191,36,.5);background:rgba(251,191,36,.08);white-space:nowrap;}'
            ].join('');
            document.head.appendChild(st);
        }

        /* ---------------- UI ---------------- */
        function injectCard() {
            var page = document.getElementById('admin');
            if (!page || document.getElementById('empModuleCard')) return;
            injectStyles();
            var card = document.createElement('div');
            card.className = 'card';
            card.id = 'empModuleCard';
            card.innerHTML =
                '<div class="emp-head">' +
                    '<div class="emp-head-icon">👥</div>' +
                    '<div style="flex:1;min-width:0;">' +
                        '<div class="emp-head-title">إدارة الموظفين</div>' +
                        '<div class="emp-head-sub">الجلسة • الصلاحيات • الوصول</div>' +
                    '</div>' +
                    '<span class="emp-count" id="empCount"></span>' +
                '</div>' +
                '<div id="empSessionBar"></div>' +
                '<div id="empModuleList"></div>';
            var h2 = page.querySelector('h2');
            if (h2 && h2.nextSibling) page.insertBefore(card, h2.nextSibling);
            else page.insertBefore(card, page.firstChild);
        }

        function sessionBanner(s) {
            if (!s || s.role === 'admin') {
                return '<div class="emp-banner admin">' +
                    '<div class="emp-banner-icon">👑</div>' +
                    '<div class="emp-banner-main">' +
                        '<div class="emp-banner-title">وضع المدير</div>' +
                        '<div class="emp-banner-sub">كل الصلاحيات متاحة</div>' +
                    '</div>' +
                    '<button type="button" class="emp-act accent" onclick="empModuleLoginAny()">🔑 دخول موظف</button>' +
                '</div>';
            }
            var perms = permsFor(s.employeeId);
            return '<div class="emp-banner employee">' +
                '<div class="emp-banner-icon">🧑‍💼</div>' +
                '<div class="emp-banner-main">' +
                    '<div class="emp-banner-title">' + escHtml(s.name) + '</div>' +
                    '<div class="emp-banner-sub">' + escHtml(String(perms.length)) + ' من ' + CATALOG.length + ' صلاحية</div>' +
                '</div>' +
                '<button type="button" class="emp-act danger" onclick="empModuleLogout()">🚪 خروج</button>' +
            '</div>';
        }

        /* ================= v2 UI: shared helpers ================= */
        var STATUS_LABELS = { active: 'نشط', probation: 'تجربة', suspended: 'موقوف', terminated: 'منتهي' };
        var ROLE_LABELS = { collector: 'محصّل', viewer: 'مشاهد', employee: 'موظف', admin: 'مدير' };

        function injectV2Styles() {
            if (document.getElementById('empV2Styles')) return;
            var st = document.createElement('style');
            st.id = 'empV2Styles';
            st.textContent = [
                '#empModuleCard{padding:12px;}',
                '.ev2-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:12px;}',
                '.ev2-head h3{margin:0;font-size:1.05rem;font-weight:800;}',
                '.ev2-head .sub{font-size:.72rem;color:var(--text-muted);}',
                '.ev2-head .grow{flex:1;min-width:0;}',
                '.ev2-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:0 14px;border-radius:12px;border:1px solid var(--border-strong,var(--border));background:rgba(255,255,255,.04);color:var(--text-main);font-family:inherit;font-size:.85rem;font-weight:700;cursor:pointer;}',
                '.ev2-btn:active{transform:scale(.98);}',
                '.ev2-btn.primary{background:linear-gradient(135deg,var(--primary),#00a8bd);color:#04121a;border-color:transparent;}',
                '.ev2-btn.ghost{background:transparent;}',
                '.ev2-btn.danger{background:rgba(255,82,82,.14);border-color:rgba(255,82,82,.4);color:#ff8b8b;}',
                '.ev2-btn.sm{min-height:38px;padding:0 10px;font-size:.76rem;border-radius:10px;}',
                '.ev2-kpis{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px;}',
                '.ev2-kpi{background:rgba(17,24,39,.6);border:1px solid var(--border);border-radius:14px;padding:8px 10px;position:relative;overflow:hidden;}',
                '.ev2-kpi::after{content:"";position:absolute;inset-block:0;inset-inline-start:0;width:3px;background:var(--primary);opacity:.75;}',
                '.ev2-kpi.k2::after{background:var(--success);}',
                '.ev2-kpi.k3::after{background:var(--accent);}',
                '.ev2-kpi.k4::after{background:var(--warning);}',
                '.ev2-kpi .l{display:block;font-size:.68rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
                '.ev2-kpi .v{font-size:1.02rem;font-weight:800;white-space:nowrap;}',
                '.ev2-tabs{display:flex;gap:8px;margin-bottom:12px;}',
                '.ev2-tab{flex:1;min-height:46px;border-radius:12px;border:1px solid var(--border);background:rgba(255,255,255,.03);color:var(--text-muted);font-family:inherit;font-weight:800;font-size:.86rem;cursor:pointer;transition:.15s;}',
                '.ev2-tab.on{background:linear-gradient(135deg,rgba(34,211,238,.22),rgba(6,182,212,.12));border-color:rgba(34,211,238,.65);color:#67e8f9;box-shadow:0 0 0 1px rgba(34,211,238,.18) inset,0 6px 18px rgba(6,182,212,.18);}',
                '.ev2-toolbar{display:flex;gap:8px;margin-bottom:8px;}',
                '.ev2-search{position:relative;flex:1;min-width:0;}',
                '.ev2-search input{width:100%;min-height:44px;border-radius:12px;padding:0 12px;background:rgba(17,24,39,.6);border:1px solid var(--border);color:var(--text-main);font-family:inherit;font-size:.85rem;outline:none;}',
                '.ev2-search input:focus{border-color:var(--primary);}',
                '.ev2-sort{min-height:44px;border-radius:12px;padding:0 8px;max-width:42%;background:rgba(17,24,39,.6);border:1px solid var(--border);color:var(--text-main);font-family:inherit;font-size:.8rem;}',
                '.ev2-chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:8px;scrollbar-width:none;}',
                '.ev2-chips::-webkit-scrollbar{display:none;}',
                '.ev2-chip{flex:0 0 auto;min-height:40px;padding:0 12px;border-radius:999px;border:1px solid var(--border);background:rgba(255,255,255,.03);color:#b6c2d2;font-family:inherit;font-size:.76rem;cursor:pointer;white-space:nowrap;}',
                '.ev2-chip.on{background:rgba(0,229,255,.14);border-color:rgba(0,229,255,.5);color:var(--primary);font-weight:700;}',
                '.ev2-chip .c{opacity:.65;font-size:.7rem;margin-inline-start:4px;}',
                '.ev2-list{display:flex;flex-direction:column;gap:8px;}',
                '.ev2-card{position:relative;background:rgba(17,24,39,.62);border:1px solid var(--border);border-radius:16px;padding:10px 12px;}',
                '.ev2-card.st-suspended{opacity:.85;}',
                '.ev2-card.st-terminated{opacity:.6;}',
                '.ev2-top{display:flex;align-items:center;gap:9px;min-width:0;}',
                '.ev2-av{flex:0 0 auto;width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:1rem;color:#04121a;background:linear-gradient(135deg,var(--primary),#0098ab);}',
                '.ev2-card.st-probation .ev2-av{background:linear-gradient(135deg,var(--warning),#e6a700);color:#2a1e00;}',
                '.ev2-card.st-suspended .ev2-av{background:linear-gradient(135deg,#7b8798,#4a5566);color:#fff;}',
                '.ev2-card.st-terminated .ev2-av{background:linear-gradient(135deg,#5b6577,#2e3745);color:#c9d4e3;}',
                '.ev2-info{flex:1;min-width:0;}',
                '.ev2-name-row{display:flex;align-items:center;gap:6px;min-width:0;}',
                '.ev2-name{font-weight:800;font-size:.9rem;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
                '.ev2-badge{flex:0 0 auto;font-size:.62rem;font-weight:700;padding:1px 7px;border-radius:999px;border:1px solid currentColor;white-space:nowrap;}',
                '.st-active .ev2-badge{color:var(--success);}',
                '.st-probation .ev2-badge{color:var(--warning);}',
                '.st-suspended .ev2-badge{color:#9aa7b8;}',
                '.st-terminated .ev2-badge{color:#7b8798;}',
                '.ev2-meta{font-size:.72rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
                '.ev2-net{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:8px 0 7px;padding-top:7px;border-top:1px dashed var(--border);}',
                '.ev2-net .l{font-size:.7rem;color:var(--text-muted);}',
                '.ev2-net .v{font-weight:800;color:var(--primary);font-size:.95rem;}',
                '.ev2-actions{display:grid;grid-template-columns:1fr 1fr 44px;gap:7px;}',
                '.ev2-actions .ev2-btn{min-height:42px;font-size:.8rem;}',
                '.ev2-dots{min-height:42px;border-radius:11px;border:1px solid var(--border-strong,var(--border));background:rgba(255,255,255,.04);color:var(--text-main);font-size:1.05rem;cursor:pointer;}',
                '.ev2-menu{position:absolute;top:58px;inset-inline-end:10px;z-index:30;min-width:200px;padding:6px;border-radius:12px;background:#101827;border:1px solid var(--border-strong,var(--border));box-shadow:0 18px 40px -12px rgba(0,0,0,.9);}',
                '.ev2-menu[hidden]{display:none;}',
                '.ev2-menu button{display:flex;align-items:center;gap:8px;width:100%;min-height:42px;padding:0 10px;border:none;border-radius:9px;background:none;color:var(--text-main);font-family:inherit;font-size:.83rem;text-align:start;cursor:pointer;}',
                '.ev2-menu button:hover{background:rgba(255,255,255,.06);}',
                '.ev2-menu button.danger{color:#ff8b8b;}',
                '.ev2-menu .sep{height:1px;background:var(--border);margin:4px 2px;}',
                '.ev2-empty{text-align:center;padding:30px 16px;border:1px dashed var(--border-strong,var(--border));border-radius:16px;color:var(--text-muted);font-size:.84rem;}',
                '.ev2-empty .ico{font-size:2rem;margin-bottom:6px;}',
                '.ev2-sheet{width:100%;max-width:560px;max-height:92vh;overflow:auto;background:#0b1220;border:1px solid var(--border-strong,var(--border));border-radius:20px 20px 0 0;padding:14px;}',
                '.ev2-overlay{position:fixed;inset:0;z-index:99998;display:flex;align-items:flex-end;justify-content:center;background:rgba(2,6,12,.72);}',
                '.ev2-overlay[hidden]{display:none;}',
                '@media (min-width:640px){.ev2-overlay{align-items:center;}.ev2-sheet{border-radius:18px;}}',
                '.ev2-sec{border:1px solid var(--border);border-radius:14px;margin:0 0 10px;padding:10px 12px 12px;background:rgba(255,255,255,.015);}',
                '.ev2-sec > .t{font-size:.76rem;font-weight:800;color:var(--primary);margin-bottom:8px;}',
                '.ev2-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
                '.ev2-grid .full{grid-column:1/-1;}',
                '.ev2-field{display:flex;flex-direction:column;gap:3px;min-width:0;}',
                '.ev2-field > span{font-size:.7rem;color:#9fb0c4;font-weight:600;}',
                '.ev2-field input,.ev2-field select{min-height:44px;border-radius:10px;padding:0 10px;background:rgba(7,11,20,.7);border:1px solid var(--border-strong,var(--border));color:var(--text-main);font-family:inherit;font-size:.85rem;width:100%;outline:none;}',
                '.ev2-field input:focus,.ev2-field select:focus{border-color:var(--primary);}',
                '.ev2-field.err input,.ev2-field.err select{border-color:var(--danger);}',
                '.ev2-field .hint{font-size:.63rem;color:var(--text-muted);}',
                '.ev2-netprev{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;padding:9px 10px;border-radius:11px;background:linear-gradient(135deg,rgba(0,229,255,.1),rgba(139,92,246,.1));border:1px solid rgba(0,229,255,.22);}',
                '.ev2-netprev .l{font-size:.72rem;color:#a9bccd;}',
                '.ev2-netprev .v{font-size:1.02rem;font-weight:800;color:var(--primary);}',
                '.ev2-rates{display:flex;flex-direction:column;gap:6px;margin-top:6px;}',
                '.ev2-rate{display:grid;grid-template-columns:1.2fr .9fr .8fr 40px;gap:5px;align-items:center;}',
                '.ev2-rate select,.ev2-rate input{min-height:40px;border-radius:9px;padding:0 7px;background:rgba(7,11,20,.7);border:1px solid var(--border);color:var(--text-main);font-family:inherit;font-size:.78rem;width:100%;}',
                '.ev2-rate .del{width:40px;height:40px;border-radius:9px;border:1px solid rgba(255,82,82,.3);background:rgba(255,82,82,.1);color:#ff8b8b;cursor:pointer;}',
                '.ev2-bio{margin-top:8px;padding:9px;border:1px dashed var(--border-strong,var(--border));border-radius:12px;background:rgba(0,229,255,.04);}',
                '.ev2-bio .st{font-size:.76rem;font-weight:700;color:var(--text-muted);}',
                '.ev2-bio .st.on{color:var(--success);}',
                '.ev2-bio .acts{display:flex;flex-wrap:wrap;gap:7px;margin-top:7px;}',
                '.ev2-det-head{display:flex;align-items:center;gap:9px;margin-bottom:10px;}',
                '.ev2-det-head .ev2-av{width:50px;height:50px;font-size:1.1rem;}',
                '.ev2-stats{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:10px;}',
                '.ev2-stat{background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:11px;padding:7px 9px;}',
                '.ev2-stat span{display:block;font-size:.66rem;color:var(--text-muted);}',
                '.ev2-stat strong{font-size:.88rem;}',
                '.ev2-mrow{display:flex;justify-content:space-between;gap:8px;font-size:.78rem;padding:7px 9px;border-radius:9px;background:rgba(255,255,255,.025);border:1px solid var(--border);margin-bottom:5px;}',
                '.ev2-mrow .r{font-size:.68rem;color:var(--text-muted);}',
                '.ev2-mrow .amt{font-weight:700;white-space:nowrap;}',
                '.ev2-sub{font-size:.78rem;font-weight:800;color:#9fb0c4;margin:10px 0 5px;}',
                '.ev2-perm-group{font-size:.72rem;font-weight:800;color:var(--text-muted);margin:10px 0 4px;}'
            ].join('\n');
            document.head.appendChild(st);
        }

        function payrollStats() {
            try {
                if (typeof window.esPayrollStats === 'function') return window.esPayrollStats();
            } catch (e) { }
            return { month: '', list: [] };
        }

        function statsById(stats) {
            var map = {};
            (stats.list || []).forEach(function (s) { map[String(s.id)] = s; });
            return map;
        }

        function empNet(emp, byId) {
            var s = byId[String(emp.id)];
            if (s) return Number(s.net) || 0;
            return (Number(emp.baseSalary) || 0) + (Number(emp.allowance) || 0) - (Number(emp.deduction) || 0);
        }

        function empStatus(emp) {
            var st = emp.status || 'active';
            if (STATUS_LABELS[st] === undefined) st = 'active';
            return st;
        }

        function normAr(s) {
            return String(s == null ? '' : s).toLowerCase()
                .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
                .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
                .replace(/\s+/g, ' ').trim();
        }

        function monthTitle(month) {
            var m = String(month || '');
            var names = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
            var parts = m.split('-');
            var idx = parseInt(parts[1], 10) - 1;
            return (names[idx] || m) + ' ' + (parts[0] || '');
        }

        /* ============== v2 state ============== */
        var v2 = { tab: 'employees', q: '', status: 'all', sort: 'name', openMenu: null, payMonth: '' };

        window.empV2Tab = function (tab) {
            v2.tab = tab === 'payroll' ? 'payroll' : 'employees';
            renderModule();
        };
        window.empV2Search = function (val) { v2.q = String(val || ''); renderModule(); };
        window.empV2Sort = function (val) { v2.sort = String(val || 'name'); renderModule(); };
        window.empV2Status = function (val) { v2.status = String(val || 'all'); renderModule(); };
        window.empV2Menu = function (ev, id) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            var same = String(v2.openMenu) === String(id);
            v2.openMenu = same ? null : id;
            renderModule();
            if (!same) {
                var el = document.querySelector('.ev2-list .ev2-menu:not([hidden])');
                if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) { } }
            }
        };
        window.empV2MenuAction = function (act, id) {
            v2.openMenu = null;
            if (act === 'edit') { openForm(id); return; }
            if (act === 'pin') { openForm(id, 'pin'); return; }
            if (act === 'bio') { openBioModal(id); return; }
            if (act === 'perms') { openPermModal(id); return; }
            if (act === 'advance') { try { window.esPayrollAdvance(id); } catch (e) { notify('⚠️ تعذر فتح السلفة'); } return; }
            if (act === 'commission') {
                try {
                    if (typeof window.addCommissionAdjustment === 'function') window.addCommissionAdjustment();
                    else notify('ℹ️ عمولات الموظفين تُسجَّل من شاشة المبيعات');
                } catch (e) { notify('⚠️ تعذر فتح العمولة'); }
                return;
            }
            if (act === 'payslip') { try { window.sendPayslipWhatsApp(id); } catch (e) { } return; }
            if (act === 'salary') { try { window.viewSalaryHistory(id); } catch (e) { } return; }
            if (act === 'pay') { try { window.esPayrollPayOne(id); } catch (e) { notify('⚠️ تعذر الصرف'); } return; }
            if (act === 'remove') { window.empModuleDelete(id); return; }
        };

        function filteredEmps(byId) {
            var list = employeesList().slice();
            var q = normAr(v2.q);
            if (v2.status !== 'all') list = list.filter(function (e) { return empStatus(e) === v2.status; });
            if (q) {
                list = list.filter(function (e) {
                    return normAr(e.name).indexOf(q) !== -1
                        || String(e.phone || '').indexOf(v2.q.trim()) !== -1
                        || normAr(ROLE_LABELS[e.role] || '').indexOf(q) !== -1;
                });
            }
            if (v2.sort === 'net') list.sort(function (a, b) { return empNet(b, byId) - empNet(a, byId); });
            else if (v2.sort === 'hire') list.sort(function (a, b) { return String(b.hireDate || '').localeCompare(String(a.hireDate || '')); });
            else list.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'ar'); });
            return list;
        }

        function cardHtml(emp, byId, stats) {
            var st = empStatus(emp);
            var s = byId[String(emp.id)] || {};
            var net = empNet(emp, byId);
            var comm = emp.commissionType === 'percent' ? 'عمولة ' + (emp.commissionValue || 0) + '%'
                : emp.commissionType === 'fixed' ? 'عمولة ' + money(emp.commissionValue || 0) + '/عملية' : 'بدون عمولة';
            var paid = Number(s.paid) > 0;
            var open = String(v2.openMenu) === String(emp.id);
            return '<article class="ev2-card st-' + st + '" data-id="' + escHtml(String(emp.id)) + '">'
                + '<div class="ev2-top">'
                    + '<div class="ev2-av">' + escHtml(initials(emp.name)) + '</div>'
                    + '<div class="ev2-info">'
                        + '<div class="ev2-name-row"><span class="ev2-name" title="' + escHtml(emp.name) + '">' + escHtml(emp.name || '') + '</span>'
                        + '<span class="ev2-badge">' + (STATUS_LABELS[st] || st) + '</span></div>'
                        + '<div class="ev2-meta">' + escHtml(ROLE_LABELS[emp.role] || 'موظف') + (emp.phone ? ' · ' + escHtml(emp.phone) : '') + '</div>'
                        + '<div class="ev2-meta">' + comm
                        + (emp.pinHash ? ' · 🔐 PIN' : '') + (hasBio(emp.id) ? ' · 🔒 بصمة' : '') + '</div>'
                    + '</div>'
                + '</div>'
                + '<div class="ev2-net"><span class="l">صافي ' + monthTitle(stats.month) + (paid ? ' · مدفوع' : '') + '</span>'
                    + '<span class="v">' + money(net) + '</span></div>'
                + '<div class="ev2-actions">'
                    + '<button type="button" class="ev2-btn" onclick="window.empV2Details(\'' + escHtml(String(emp.id)) + '\')">تفاصيل</button>'
                    + '<button type="button" class="ev2-btn ' + (paid || st === 'terminated' ? '' : 'primary') + '" '
                        + (paid || st === 'terminated' ? 'disabled' : '') + ' onclick="window.empV2MenuAction(\'pay\',\'' + escHtml(String(emp.id)) + '\')">'
                        + (paid ? '✅ مدفوع' : 'صرف') + '</button>'
                    + '<button type="button" class="ev2-dots" aria-label="المزيد" onclick="window.empV2Menu(event,\'' + escHtml(String(emp.id)) + '\')">⋯</button>'
                + '</div>'
                + '<div class="ev2-menu" ' + (open ? '' : 'hidden') + '>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'edit\',\'' + escHtml(String(emp.id)) + '\')">✏️ تعديل البيانات</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'pin\',\'' + escHtml(String(emp.id)) + '\')">🔐 كود الدخول / PIN</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'bio\',\'' + escHtml(String(emp.id)) + '\')">🔒 ' + (hasBio(emp.id) ? 'إدارة البصمة' : 'تسجيل البصمة') + '</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'perms\',\'' + escHtml(String(emp.id)) + '\')">🛡️ الصلاحيات</button>'
                    + '<div class="sep"></div>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'advance\',\'' + escHtml(String(emp.id)) + '\')">💳 تسجيل سلفة</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'commission\',\'' + escHtml(String(emp.id)) + '\')">➕ تسجيل عمولة</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'payslip\',\'' + escHtml(String(emp.id)) + '\')">💬 كشف الراتب واتساب</button>'
                    + '<button type="button" onclick="window.empV2MenuAction(\'salary\',\'' + escHtml(String(emp.id)) + '\')">📄 تاريخ الراتب</button>'
                    + '<div class="sep"></div>'
                    + '<button type="button" class="danger" onclick="window.empV2MenuAction(\'remove\',\'' + escHtml(String(emp.id)) + '\')">🗑️ حذف الموظف</button>'
                + '</div>'
            + '</article>';
        }

        function kpiHtml(emps, byId, stats) {
            var active = emps.filter(function (e) { return empStatus(e) === 'active'; }).length;
            var total = 0, comm = 0, adv = 0;
            emps.forEach(function (e) {
                if (empStatus(e) === 'terminated') return;
                var s = byId[String(e.id)] || {};
                total += empNet(e, byId);
                comm += Number(s.commission) || 0;
                adv += Number(s.advance) || 0;
            });
            return '<div class="ev2-kpi k1"><span class="l">موظفون نشطون</span><div class="v">' + active + '</div></div>'
                + '<div class="ev2-kpi k2"><span class="l">صافي مرتبات ' + monthTitle(stats.month) + '</span><div class="v">' + money(total) + '</div></div>'
                + '<div class="ev2-kpi k3"><span class="l">عمولات الشهر</span><div class="v">' + money(comm) + '</div></div>'
                + '<div class="ev2-kpi k4"><span class="l">أقساط سلف هذا الشهر</span><div class="v">' + money(adv) + '</div></div>';
        }

        function chipsHtml(emps) {
            var c = { all: emps.length, active: 0, probation: 0, suspended: 0, terminated: 0 };
            emps.forEach(function (e) { var s = empStatus(e); if (c[s] !== undefined) c[s] += 1; });
            var items = [['all', 'الكل'], ['active', 'نشط'], ['probation', 'تجربة'], ['suspended', 'موقوف'], ['terminated', 'منتهي']];
            return items.map(function (it) {
                return '<button type="button" class="ev2-chip ' + (v2.status === it[0] ? 'on' : '') + '" onclick="window.empV2Status(\'' + it[0] + '\')">'
                    + it[1] + '<span class="c">' + (c[it[0]] || 0) + '</span></button>';
            }).join('');
        }

        /* ============== details modal ============== */
        function ensureDetailsModal() {
            if (document.getElementById('empV2Details')) return;
            injectV2Styles();
            var ov = document.createElement('div');
            ov.id = 'empV2Details';
            ov.className = 'ev2-overlay';
            ov.hidden = true;
            ov.innerHTML = '<div class="ev2-sheet" role="dialog" aria-modal="true">'
                + '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">'
                    + '<strong style="flex:1;font-size:1rem;">تفاصيل الموظف</strong>'
                    + '<button type="button" class="ev2-btn sm ghost" onclick="window.empV2CloseDetails()">✕</button>'
                + '</div><div id="empV2DetailsBody"></div></div>';
            document.body.appendChild(ov);
            ov.addEventListener('click', function (e) { if (e.target === ov) window.empV2CloseDetails(); });
        }

        window.empV2CloseDetails = function () {
            var ov = document.getElementById('empV2Details');
            if (ov) ov.hidden = true;
        };

        window.empV2Details = function (id) {
            var emp = null;
            employeesList().forEach(function (e) { if (String(e.id) === String(id)) emp = e; });
            if (!emp) return;
            ensureDetailsModal();
            var stats = payrollStats();
            var byId = statsById(stats);
            var s = byId[String(emp.id)] || {};
            var st = empStatus(emp);
            var hist = Array.isArray(emp.salaryHistory) ? emp.salaryHistory.slice().sort(function (a, b) { return new Date(b.from) - new Date(a.from); }).slice(0, 4) : [];
            var advRows = (Array.isArray(emp.advances) ? emp.advances : []).slice(-4).reverse().map(function (a) {
                return '<div class="ev2-mrow"><span>' + escHtml(a.note || 'سلفة') + '<div class="r">' + escHtml(String(a.date || '').slice(0, 10)) + '</div></span><span class="amt" style="color:#ff8b8b;">−' + money(a.amount || 0) + '</span></div>';
            }).join('');
            var histRows = hist.map(function (h) {
                return '<div class="ev2-mrow"><span>' + escHtml(String(h.from || '').slice(0, 10)) + '</span><span class="amt">' + money(h.baseSalary || 0) + '</span></div>';
            }).join('');
            document.getElementById('empV2DetailsBody').innerHTML =
                '<div class="ev2-det-head">'
                    + '<div class="ev2-av">' + escHtml(initials(emp.name)) + '</div>'
                    + '<div style="min-width:0;">'
                        + '<div style="font-weight:800;">' + escHtml(emp.name || '') + '</div>'
                        + '<div class="ev2-meta">' + (ROLE_LABELS[emp.role] || 'موظف') + ' · ' + (STATUS_LABELS[st] || st) + (emp.phone ? ' · ' + escHtml(emp.phone) : '') + '</div>'
                        + '<div class="ev2-meta">' + (emp.pinHash ? '🔐 PIN' : 'بلا PIN') + (hasBio(emp.id) ? ' · 🔒 بصمة' : ' · بلا بصمة') + '</div>'
                    + '</div>'
                + '</div>'
                + '<div class="ev2-stats">'
                    + '<div class="ev2-stat"><span>الأساسي</span><strong>' + money(s.base != null ? s.base : emp.baseSalary || 0) + '</strong></div>'
                    + '<div class="ev2-stat"><span>البدل</span><strong>' + money(s.allowance != null ? s.allowance : emp.allowance || 0) + '</strong></div>'
                    + '<div class="ev2-stat"><span>الخصم</span><strong>' + money(s.deduction != null ? s.deduction : emp.deduction || 0) + '</strong></div>'
                    + '<div class="ev2-stat"><span>صافي ' + monthTitle(stats.month) + '</span><strong style="color:var(--primary);">' + money(empNet(emp, byId)) + '</strong></div>'
                + '</div>'
                + '<div class="ev2-sub">📅 حركة ' + monthTitle(stats.month) + '</div>'
                + '<div class="ev2-mrow"><span>عمولة الشهر</span><span class="amt" style="color:var(--success);">+' + money(s.commission || 0) + '</span></div>'
                + '<div class="ev2-mrow"><span>قسط سلفة الشهر</span><span class="amt" style="color:#ff8b8b;">−' + money(s.advance || 0) + '</span></div>'
                + '<div class="ev2-mrow"><span>المستحق / المصروف</span><span class="amt">' + money(s.accrued || 0) + ' / ' + money(s.paid || 0) + '</span></div>'
                + '<div class="ev2-sub">🧾 آخر السلف</div>'
                + (advRows || '<div class="ev2-mrow"><span>لا توجد سلف مسجّلة</span></div>')
                + '<div class="ev2-sub">📄 تاريخ الراتب</div>'
                + (histRows || '<div class="ev2-mrow"><span>لا يوجد سجل تغييرات</span></div>')
                + '<div style="display:flex;gap:8px;margin-top:12px;">'
                    + '<button type="button" class="ev2-btn primary" style="flex:1;" onclick="window.empV2CloseDetails();window.empV2MenuAction(\'pay\',\'' + escHtml(String(emp.id)) + '\')">💵 صرف</button>'
                    + '<button type="button" class="ev2-btn" style="flex:1;" onclick="window.empV2CloseDetails();window.empV2MenuAction(\'edit\',\'' + escHtml(String(emp.id)) + '\')">✏️ تعديل</button>'
                + '</div>';
            document.getElementById('empV2Details').hidden = false;
        };

        document.addEventListener('click', function () {
            if (v2.openMenu !== null) { v2.openMenu = null; renderModule(); }
        });
        function injectCard() {
            var page = document.getElementById('admin');
            if (!page) return;
            injectV2Styles();
            var card = document.getElementById('empModuleCard');
            if (!card) {
                card = document.createElement('div');
                card.className = 'card';
                card.id = 'empModuleCard';
                card.innerHTML =
                    '<div class="ev2-head">' +
                        '<div style="flex:1;min-width:0;">' +
                            '<h3>🧑‍💼 الموظفون والعمولات</h3>' +
                            '<div class="sub" id="empV2HeadSub">—</div>' +
                        '</div>' +
                        '<span class="emp-count" id="empCount"></span>' +
                        '<button type="button" class="ev2-btn primary" onclick="window.empModuleAdd()">+ موظف جديد</button>' +
                    '</div>' +
                    '<div id="empSessionBar"></div>' +
                    '<div class="ev2-kpis" id="empV2Kpis"></div>' +
                    '<div class="ev2-tabs">' +
                        '<button type="button" class="ev2-tab on" id="empV2TabEmp" onclick="window.empV2Tab(\'employees\')">الموظفون</button>' +
                        '<button type="button" class="ev2-tab" id="empV2TabPay" onclick="window.empV2Tab(\'payroll\')">المرتبات</button>' +
                    '</div>' +
                    '<div id="empV2Employees">' +
                        '<div class="ev2-toolbar">' +
                            '<div class="ev2-search"><input type="search" id="empV2Search" placeholder="ابحث بالاسم أو الهاتف…" oninput="window.empV2Search(this.value)"></div>' +
                            '<select class="ev2-sort" id="empV2Sort" onchange="window.empV2Sort(this.value)" aria-label="ترتيب">' +
                                '<option value="name">الاسم (أ-ي)</option>' +
                                '<option value="net">الأعلى صافيًا</option>' +
                                '<option value="hire">الأحدث تعيينًا</option>' +
                            '</select>' +
                        '</div>' +
                        '<div class="ev2-chips" id="empV2Chips"></div>' +
                        '<div class="ev2-list" id="empV2List"></div>' +
                    '</div>' +
                    '<div id="empV2Payroll" hidden><div id="empPayView"></div></div>' +
                    '<div id="empModuleList" style="display:none;"></div>';
                var h2 = page.querySelector('h2');
                if (h2 && h2.nextSibling) page.insertBefore(card, h2.nextSibling);
                else page.insertBefore(card, page.firstChild);
            }
            return card;
        }

        var payRenderTimer = null;
        function schedulePayrollRender() {
            if (payRenderTimer) clearTimeout(payRenderTimer);
            payRenderTimer = setTimeout(function () {
                payRenderTimer = null;
                if (v2.tab !== 'payroll') return;
                try { window.esPayrollRender(); } catch (e) { }
            }, 80);
        }

        /* ================= تبويب المرتبات — التصميم الجديد ================= */
        function currentMonthKey() { return new Date().toISOString().slice(0, 7); }

        function payMonthOptions(sel) {
            var now = new Date();
            var out = [];
            for (var i = 11; i >= -1; i--) {
                var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                var key = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
                out.push('<option value="' + key + '"' + (key === sel ? ' selected' : '') + '>' + monthTitle(key) + '</option>');
            }
            return out.join('');
        }

        /* وحدة المرتبات تقرأ الشهر من #payrollMonth، فنُزامن حالتنا معه */
        function ensurePayMonth() {
            var inp = document.getElementById('payrollMonth');
            if (!inp && typeof window.esPayrollRender === 'function') {
                try { window.esPayrollRender(); } catch (e) { }
                inp = document.getElementById('payrollMonth');
            }
            if (!v2.payMonth) v2.payMonth = (inp && inp.value) || currentMonthKey();
            if (inp && inp.value !== v2.payMonth) inp.value = v2.payMonth;
            return v2.payMonth;
        }

        function payData() {
            var month = ensurePayMonth();
            var stats = payrollStats();
            var byId = {};
            (stats.list || []).forEach(function (s) { byId[String(s.id)] = s; });
            var start = month + '-01', end = month + '-31';
            var tot = { base: 0, allow: 0, ded: 0, comm: 0, adv: 0, net: 0, paid: 0, due: 0, paidCount: 0 };
            var rows = [];
            employeesList().forEach(function (emp) {
                var st = empStatus(emp);
                if (st === 'terminated') return;
                var h = String(emp.hireDate || '').slice(0, 10);
                var e = String(emp.endDate || '').slice(0, 10);
                if (h && h > end) return;
                if (e && e < start) return;
                var s = byId[String(emp.id)] || {};
                var r = {
                    emp: emp,
                    base: Number(s.base || 0), allow: Number(s.allowance || 0), ded: Number(s.deduction || 0),
                    comm: Number(s.commission || 0), adv: Number(s.advance || 0), net: Number(s.net || 0),
                    paid: Number(s.paid || 0)
                };
                tot.base += r.base; tot.allow += r.allow; tot.ded += r.ded; tot.comm += r.comm;
                tot.adv += r.adv; tot.net += r.net; tot.paid += r.paid;
                if (r.paid > 0.001) tot.paidCount++;
                rows.push(r);
            });
            tot.due = Math.max(Math.round((tot.net - tot.paid) * 100) / 100, 0);
            return { month: month, rows: rows, tot: tot };
        }

        function payKpi(label, value, cls) {
            return '<div class="pv3-kpi ' + cls + '"><span class="l">' + label + '</span><span class="v">' + money(value) + ' ج</span></div>';
        }

        function payEmpCard(r) {
            var id = escHtml(String(r.emp.id));
            return '<article class="pv3-emp">'
                + '<div class="r1"><span class="nm">' + escHtml(r.emp.name || '') + '</span><span class="net">' + money(r.net) + ' ج</span></div>'
                + '<div class="meta">اساسي ' + money(r.base) + ' ج · بدل ' + money(r.allow) + ' ج · خصم ' + money(r.ded)
                + ' ج · عمولة ' + money(r.comm) + ' ج · سلف ' + money(r.adv) + ' ج</div>'
                + '<div class="acts">'
                + '<button type="button" class="pv3-btn primary" onclick="window.empV2PayOne(\'' + id + '\')">💵 صرف</button>'
                + '<button type="button" class="pv3-btn" onclick="window.empV2Details(\'' + id + '\')">تفاصيل</button>'
                + '</div></article>';
        }

        function renderPayView() {
            var host = document.getElementById('empPayView');
            if (!host) return;
            var d = payData(), t = d.tot;
            var html = '<div class="pv3-top">'
                + '<label class="pv3-month"><select id="empPayMonth" onchange="window.empV2PayMonth(this.value)">' + payMonthOptions(d.month) + '</select><span class="car">▾</span></label>'
                + '<button type="button" class="pv3-accrue" onclick="window.empV2PayAccrue()">✨ احتساب</button>'
                + '</div>'
                + '<button type="button" class="pv3-banner" onclick="window.empV2PayAll()">'
                + '<span class="t">💼 صرف المرتبات والعمولات — مستحق <b>' + money(t.due) + ' ج</b></span>'
                + '<span class="s">صرف الصافي لكل موظف: الأساسي + البدل - الخصم + العمولات - السلف</span>'
                + '</button>'
                + '<div class="pv3-kpis">'
                + payKpi('الأساسي', t.base, 'k-base')
                + payKpi('البدلات', t.allow, 'k-allow')
                + payKpi('العمولات', t.comm, 'k-comm')
                + payKpi('صافي المستحق', t.net, 'k-net')
                + '</div>'
                + '<div class="pv3-sec">كشف <b>' + monthTitle(d.month) + '</b> — ' + d.rows.length + ' موظف • ' + t.paidCount + ' مدفوع</div>';
            if (!d.rows.length) {
                html += '<div class="ev2-empty"><div class="ico">💼</div>'
                    + '<div style="font-weight:700;color:var(--text-main);margin-bottom:4px;">لا يوجد موظفون في هذه الفترة</div>'
                    + '<div>أضف موظفًا أو اختر شهرًا آخر.</div></div>';
            } else {
                html += '<div class="pv3-list">' + d.rows.map(payEmpCard).join('') + '</div>';
            }
            host.innerHTML = html;
        }

        function afterPayrollAction(p) {
            Promise.resolve(p).then(function () {
                setTimeout(function () { if (v2.tab === 'payroll') renderPayView(); }, 350);
            }).catch(function () { });
        }
        window.empV2PayMonth = function (val) {
            v2.payMonth = String(val || '');
            ensurePayMonth();
            renderModule();
        };
        window.empV2PayAccrue = function () {
            ensurePayMonth();
            var p = null;
            try { p = window.esPayrollAccrueAll && window.esPayrollAccrueAll(); } catch (e) { }
            afterPayrollAction(p);
        };
        window.empV2PayAll = function () {
            ensurePayMonth();
            var p = null;
            try { p = window.esPayrollPayAll && window.esPayrollPayAll(); } catch (e) { }
            afterPayrollAction(p);
        };
        window.empV2PayOne = function (id) {
            ensurePayMonth();
            var p = null;
            try { p = window.esPayrollPayOne && window.esPayrollPayOne(id); } catch (e) { }
            afterPayrollAction(p);
        };

        function renderModule() {
            injectCard();
            var listEl = document.getElementById('empModuleList');
            if (!listEl) return;
            var emps = employeesList();
            var stats = payrollStats();
            var byId = statsById(stats);

            var bar = document.getElementById('empSessionBar');
            if (bar) bar.innerHTML = sessionBanner(currentSession());

            var countEl = document.getElementById('empCount');
            if (countEl) countEl.textContent = emps.length ? (emps.length + ' موظف') : 'لا موظفين';

            var sub = document.getElementById('empV2HeadSub');
            if (sub) {
                var activeCount = emps.filter(function (e) { return empStatus(e) === 'active'; }).length;
                sub.textContent = emps.length
                    ? (emps.length + ' موظف · ' + activeCount + ' نشط · مرتبات ' + monthTitle(stats.month))
                    : 'لا يوجد موظفون مسجلون';
            }

            var kp = document.getElementById('empV2Kpis');
            if (kp) kp.innerHTML = kpiHtml(emps, byId, stats);
            var ch = document.getElementById('empV2Chips');
            if (ch) ch.innerHTML = chipsHtml(emps);

            var listHost = document.getElementById('empV2List');
            if (listHost) {
                if (!emps.length) {
                    listHost.innerHTML = '<div class="ev2-empty"><div class="ico">🧑‍💼</div><div style="font-weight:700;color:var(--text-main);margin-bottom:4px;">لا يوجد موظفون بعد</div>'
                        + '<div>ابدأ بإضافة أول موظف وسجّل راتبه وعمولاته.</div>'
                        + '<div style="margin-top:10px;"><button type="button" class="ev2-btn primary" onclick="window.empModuleAdd()">+ إضافة موظف</button></div></div>';
                } else {
                    var filtered = filteredEmps(byId);
                    if (!filtered.length) {
                        listHost.innerHTML = '<div class="ev2-empty"><div class="ico">🔍</div><div style="font-weight:700;color:var(--text-main);margin-bottom:4px;">لا توجد نتائج مطابقة</div>'
                            + '<div>جرّب كلمة بحث أخرى أو أزل الفلتر.</div>'
                            + '<div style="margin-top:10px;"><button type="button" class="ev2-btn" onclick="window.empV2ResetFilters()">إزالة الفلاتر</button></div></div>';
                    } else {
                        listHost.innerHTML = filtered.map(function (emp) { return cardHtml(emp, byId, stats); }).join('');
                    }
                }
            }

            var tabEmp = document.getElementById('empV2TabEmp');
            var tabPay = document.getElementById('empV2TabPay');
            var viewEmp = document.getElementById('empV2Employees');
            var viewPay = document.getElementById('empV2Payroll');
            if (tabEmp) tabEmp.className = 'ev2-tab' + (v2.tab === 'employees' ? ' on' : '');
            if (tabPay) tabPay.className = 'ev2-tab' + (v2.tab === 'payroll' ? ' on' : '');
            if (viewEmp) viewEmp.hidden = v2.tab !== 'employees';
            if (viewPay) viewPay.hidden = v2.tab !== 'payroll';

            /* بطاقة وحدة المرتبات مخفية بـ CSS لأنها تحمل حقل الشهر
               الذي تقرأه دوال الاحتساب/الصرف، والعرض أصبح من تصميمنا. */
            if (v2.tab === 'payroll') renderPayView();
        }

        window.empV2ResetFilters = function () {
            v2.q = ''; v2.status = 'all';
            var inp = document.getElementById('empV2Search');
            if (inp) inp.value = '';
            renderModule();
        };
        function ensurePermModal() {
            if (document.getElementById('empPermOverlay')) return;
            injectStyles();
            var ov = document.createElement('div');
            ov.id = 'empPermOverlay';
            ov.className = 'emp-overlay';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(3,7,15,0.72);display:none;align-items:center;justify-content:center;padding:14px;z-index:99999;';
            ov.innerHTML =
                '<div class="emp-modal">' +
                    '<div class="emp-modal-head">' +
                        '<div class="emp-avatar employee" id="empPermAvatar">🔐</div>' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-size:.95rem;font-weight:800;">صلاحيات الموظف</div>' +
                            '<div id="empPermWho" style="font-size:.74rem;color:var(--text-muted);margin-top:2px;"></div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="emp-modal-body">' +
                        '<div id="empPermList"></div>' +
                    '</div>' +
                    '<div class="emp-modal-foot">' +
                        '<button type="button" id="empPermSave" class="emp-act primary" style="flex:1;justify-content:center;">💾 حفظ</button>' +
                        '<button type="button" id="empPermCancel" class="emp-act ghost" style="flex:1;justify-content:center;">إلغاء</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            document.getElementById('empPermCancel').onclick = closePermModal;
            document.getElementById('empPermSave').onclick = savePermModal;
            ov.addEventListener('click', function (e) { if (e.target === ov) closePermModal(); });
        }

        /* ================= الصلاحيات — التصميم الجديد (شاشات × وظائف) ================= */
        var permEmpId = null;
        var permDraft = null;      // كائن id → true
        var permOriginal = [];     // ما هو محفوظ الآن (لحفظ وظائف القراءة فقط كما هي)
        var permOpen = {};         // الشاشات المفتوحة

        function permData() {
            var pm = window.__modulePerms || {};
            var mods = Array.isArray(pm.catalog) ? pm.catalog : [];
            var funcs = Array.isArray(pm.funcs) ? pm.funcs : [];
            // وظائف القراءة فقط (r) مسموحة دائمًا ولا تُعرض
            funcs = funcs.filter(function (f) { return String(f.flags || "").indexOf("r") === -1; });
            return { mods: mods, funcs: funcs, ok: !!(mods.length && funcs.length) };
        }

        function permFuncsOf(modKey) {
            return permData().funcs.filter(function (f) { return f.module === modKey; });
        }

        function permAllowedCount(list) {
            var n = 0;
            list.forEach(function (f) { if (permDraft[f.id]) n++; });
            return n;
        }

        function openPermModal(id) {
            ensurePermModal();
            permEmpId = id;
            var emp = null;
            employeesList().forEach(function (e) { if (String(e.id) === String(id)) emp = e; });
            var who = document.getElementById("empPermWho");
            var av = document.getElementById("empPermAvatar");
            if (emp) {
                who.innerHTML = "🧑‍💼 <strong>" + escHtml(emp.name) + "</strong>" + (emp.role === "admin" ? " — 👑 مدير" : "");
                if (av) { av.textContent = initials(emp.name); av.className = "emp-avatar " + (emp.role === "admin" ? "admin" : "employee"); }
            } else { who.textContent = ""; if (av) av.textContent = "🔐"; }
            var pm = window.__modulePerms || {};
            permOriginal = [];
            permDraft = {};
            if (typeof pm.loadUse === "function") {
                try { permOriginal = pm.loadUse(String(id)) || []; } catch (e) { permOriginal = []; }
            }
            permOriginal.forEach(function (fid) { permDraft[String(fid)] = true; });
            permOpen = {};
            var d = permData();
            var firstOpen = "";
            d.mods.forEach(function (m) {
                var list = permFuncsOf(m.key);
                if (!list.length) return;
                if (!firstOpen && permAllowedCount(list) > 0) firstOpen = m.key;
            });
            if (firstOpen) permOpen[firstOpen] = true;
            else {
                var first = d.mods.filter(function (m) { return permFuncsOf(m.key).length; })[0];
                if (first) permOpen[first.key] = true;
            }
            renderPermList();
            document.getElementById("empPermOverlay").style.display = "flex";
        }

        function renderPermList() {
            var host = document.getElementById("empPermList");
            if (!host) return;
            var d = permData();
            if (!d.ok) {
                host.innerHTML = '<div class="ev2-empty"><div class="ico">🔒</div><div>كتالوج الصلاحيات غير متاح في هذا الإصدار</div></div>';
                return;
            }
            var total = d.funcs.length, allowedTotal = 0;
            d.funcs.forEach(function (f) { if (permDraft[f.id]) allowedTotal++; });
            var html = '<div class="pf-sum">مسموح <b>' + allowedTotal + '</b> من ' + total + ' وظيفة</div>';
            d.mods.forEach(function (m) {
                var list = permFuncsOf(m.key);
                if (!list.length) return;
                var allowed = permAllowedCount(list);
                var allOn = allowed === list.length;
                var isOpen = !!permOpen[m.key];
                html += '<section class="pf-mod" data-mod="' + m.key + '">'
                    + '<div class="pf-mod-h">'
                    + '<span class="pf-icon">🔐</span>'
                    + '<span class="pf-mod-t">' + m.label + '</span>'
                    + '<button type="button" class="pf-sw' + (allOn ? " on" : "") + '" onclick="empPermToggleAll(\'' + m.key + '\')" aria-label="كل وظائف الشاشة"><span class="pf-track"><span class="knob"></span></span></button>'
                    + '</div>'
                    + '<button type="button" class="pf-bar" onclick="empPermToggleMod(\'' + m.key + '\')">'
                    + '<span class="pf-bar-t">⚙️ ' + list.length + ' وظيفة</span>'
                    + '<span class="pf-chev' + (isOpen ? " open" : "") + '">▾</span>'
                    + '</button>'
                    + '<div class="pf-body"' + (isOpen ? "" : " hidden") + '>'
                    + '<div class="pf-tools">'
                    + '<div class="pf-tools-l">'
                    + '<button type="button" class="pf-chip" onclick="empPermModuleAll(\'' + m.key + '\',true)">الكل</button>'
                    + '<button type="button" class="pf-chip" onclick="empPermModuleAll(\'' + m.key + '\',false)">لا شيء</button>'
                    + '</div>'
                    + '<span class="pf-note" data-note="' + m.key + '">مسموح ' + allowed + ' من ' + list.length + '</span>'
                    + '</div>'
                    + list.map(function (f) {
                        var adminOnly = String(f.flags || "").indexOf("a") !== -1;
                        return '<label class="pf-row">'
                            + '<input type="checkbox" data-fid="' + f.id + '"' + (permDraft[f.id] ? " checked" : "") + ' onchange="empPermCheck(this)">'
                            + '<span class="pf-fake"></span>'
                            + '<span class="pf-lbl">' + f.label + '</span>'
                            + (adminOnly ? '<span class="pf-badge">مدير فقط</span>' : '')
                            + '</label>';
                    }).join('')
                    + '</div></section>';
            });
            host.innerHTML = html;
        }

        function permRefreshModule(modKey) {
            var list = permFuncsOf(modKey);
            var allowed = permAllowedCount(list);
            var sec = document.querySelector('#empPermList .pf-mod[data-mod="' + modKey + '"]');
            if (!sec) return;
            var sw = sec.querySelector(".pf-sw");
            if (sw) sw.className = "pf-sw" + (allowed === list.length && list.length ? " on" : "");
            var note = sec.querySelector("[data-note]");
            if (note) note.textContent = "مسموح " + allowed + " من " + list.length;
            var d = permData();
            var total = permAllowedCount(d.funcs);
            var sum = document.querySelector("#empPermList .pf-sum");
            if (sum) sum.innerHTML = "مسموح <b>" + total + "</b> من " + d.funcs.length + " وظيفة";
        }

        window.empPermCheck = function (el) {
            var fid = el.getAttribute("data-fid");
            if (el.checked) permDraft[fid] = true; else delete permDraft[fid];
            var mod = String(fid).split(".")[0];
            permRefreshModule(mod);
        };

        window.empPermToggleMod = function (modKey) {
            permOpen[modKey] = !permOpen[modKey];
            var sec = document.querySelector('#empPermList .pf-mod[data-mod="' + modKey + '"]');
            if (!sec) return;
            var body = sec.querySelector(".pf-body");
            var chev = sec.querySelector(".pf-chev");
            if (body) body.hidden = !permOpen[modKey];
            if (chev) chev.className = "pf-chev" + (permOpen[modKey] ? " open" : "");
        };

        window.empPermToggleAll = function (modKey) {
            var list = permFuncsOf(modKey);
            window.empPermModuleAll(modKey, permAllowedCount(list) !== list.length);
        };

        window.empPermModuleAll = function (modKey, on) {
            permFuncsOf(modKey).forEach(function (f) {
                if (on) permDraft[f.id] = true; else delete permDraft[f.id];
                var cb = document.querySelector('#empPermList input[data-fid="' + f.id + '"]');
                if (cb) cb.checked = !!on;
            });
            permRefreshModule(modKey);
        };

        function closePermModal() {
            var ov = document.getElementById("empPermOverlay");
            if (ov) ov.style.display = "none";
            permEmpId = null;
        }

        function savePermModal() {
            if (permEmpId === null) { closePermModal(); return; }
            var d = permData();
            var ids = [];
            // نحافظ على وظائف القراءة فقط المحفوظة سابقًا حتى لا تنكسر
            var visible = {};
            d.funcs.forEach(function (f) { visible[f.id] = true; });
            permOriginal.forEach(function (fid) {
                if (!visible[String(fid)]) ids.push(String(fid));
            });
            d.funcs.forEach(function (f) { if (permDraft[f.id]) ids.push(f.id); });
            var pm = window.__modulePerms || {};
            var ok = false;
            try { ok = !!(pm.saveUse && pm.saveUse(String(permEmpId), ids)); } catch (e) { ok = false; }
            if (!ok) { notify("⚠️ تعذر حفظ الصلاحيات"); return; }
            try { if (window.saveData) window.saveData(); } catch (e) { }
            var shown = d.funcs.filter(function (f) { return ids.indexOf(f.id) !== -1; }).length;
            notify("✅ تم حفظ الصلاحيات (" + shown + " من " + d.funcs.length + ")");
            closePermModal();
            renderModule();
        }
        /* ---------------- add / edit modal ---------------- */
        var formEditingId = null;

        /* ---------------- بصمة الموظف ---------------- */
        function ensureBioModal() {
            if (document.getElementById('empBioOverlay')) return;
            injectStyles();
            var ov = document.createElement('div');
            ov.id = 'empBioOverlay';
            ov.className = 'emp-overlay';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(3,7,15,.88);display:none;align-items:center;justify-content:center;padding:16px;z-index:100010;';
            ov.innerHTML =
                '<div class="emp-modal" style="max-width:420px;">' +
                    '<div class="emp-modal-head">' +
                        '<div class="emp-head-icon">🔒</div>' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-size:.95rem;font-weight:800;">بصمة الموظف</div>' +
                            '<div style="font-size:.72rem;color:var(--text-muted);margin-top:2px;" id="bioEmpName"></div>' +
                        '</div>' +
                        '<button type="button" class="emp-icon-btn" onclick="empModuleBioClose()" title="إغلاق">✕</button>' +
                    '</div>' +
                    '<div class="emp-modal-body">' +
                        '<label class="emp-field"><span>PIN الموظف (لتشفيره بالبصمة)</span>' +
                            '<input type="password" id="bioPin" maxlength="6" inputmode="numeric" pattern="[0-9]*" placeholder="4-6 أرقام" autocomplete="off"></label>' +
                        '<div class="emp-err" id="bioErr"></div>' +
                        '<div class="emp-hint">تُحفظ البصمة لهذا الموظف فقط، ويُستخدم PIN المشفّر لتسجيل الدخول باسمه.</div>' +
                    '</div>' +
                    '<div class="emp-modal-foot">' +
                        '<button type="button" id="bioSave" class="emp-act primary" style="flex:1;justify-content:center;">🔒 تسجيل البصمة</button>' +
                        '<button type="button" id="bioDelete" class="emp-act danger" style="display:none;flex:1;justify-content:center;">🗑️ إلغاء البصمة</button>' +
                        '<button type="button" class="emp-act ghost" onclick="empModuleBioClose()">إغلاق</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            document.getElementById('bioSave').onclick = submitBioEnrollment;
            document.getElementById('bioDelete').onclick = deleteBioEnrollment;
        }
        function closeBioModal() {
            var ov = document.getElementById('empBioOverlay');
            if (ov) ov.style.display = 'none';
            bioEditingId = null;
        }
        function openBioModal(id) {
            var emp = bioEmployee(id);
            if (!emp) { notify('⚠️ الموظف غير موجود', 'error'); return; }
            bioEditingId = emp.id;
            ensureBioModal();
            document.getElementById('bioEmpName').textContent = emp.name || '';
            document.getElementById('bioPin').value = '';
            document.getElementById('bioDelete').style.display = hasBio(emp.id) ? '' : 'none';
            setBioMessage(bioSupported() ? '' : 'ℹ️ البصمة غير متاحة على هذا الجهاز');
            document.getElementById('empBioOverlay').style.display = 'flex';
            setTimeout(function () {
                var p = document.getElementById('bioPin');
                if (p) p.focus();
            }, 90);
        }
        function submitBioEnrollment() {
            var emp = bioEmployee(bioEditingId);
            if (!emp) { setBioMessage('⚠️ اختر الموظف أولاً'); return; }
            var pinEl = document.getElementById('bioPin');
            var pin = pinEl ? String(pinEl.value || '').trim() : '';
            if (!/^\d{4,6}$/.test(pin)) { setBioMessage('⚠️ أدخل PIN من 4 إلى 6 أرقام'); return; }
            if (!emp.pinHash) { setBioMessage('⚠️ اضبط PIN للموظف أولاً ثم سجّل البصمة'); return; }
            var b = bioBridge();
            if (!b || typeof b.enrollBiometric !== 'function') { setBioMessage('⚠️ تسجيل البصمة غير متاح في هذا الإصدار'); return; }
            function start() {
                setBioMessage('جارٍ انتظار البصمة...');
                try { b.enrollBiometric(String(emp.id), pin); }
                catch (e) { setBioMessage('⚠️ تعذر بدء تسجيل البصمة'); }
            }
            if (typeof window.verifyPin === 'function') {
                Promise.resolve(window.verifyPin(pin, emp.pinHash)).then(function (res) {
                    if (!res || !res.ok) { setBioMessage('⚠️ PIN غير صحيح'); return; }
                    start();
                }).catch(function () { setBioMessage('⚠️ تعذر التحقق من PIN'); });
            } else {
                start();
            }
        }
        function deleteBioEnrollment() {
            var emp = bioEmployee(bioEditingId);
            if (!emp) return;
            var b = bioBridge();
            try { if (b && typeof b.deleteBiometric === 'function') b.deleteBiometric(String(emp.id)); } catch (e) { }
            removeBioRecord(emp.id);
            closeBioModal();
            renderModule();
            updateStartupBioButton();
            notify('✅ تم إلغاء بصمة الموظف');
        }


        var formRates = [];
        var formClearPin = false;

        function ensureFormModal() {
            if (document.getElementById('empFormOverlay')) return;
            injectV2Styles();
            var ov = document.createElement('div');
            ov.id = 'empFormOverlay';
            ov.className = 'ev2-overlay';
            ov.hidden = true;
            ov.innerHTML =
                '<div class="ev2-sheet" role="dialog" aria-modal="true">' +
                    '<div style="display:flex;align-items:center;gap:9px;margin-bottom:10px;">' +
                        '<div class="ev2-av" id="empFormAvatar" style="width:38px;height:38px;font-size:.95rem;">🧑‍💼</div>' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-size:.95rem;font-weight:800;" id="empFormTitle">موظف جديد</div>' +
                            '<div class="ev2-meta">البيانات • الراتب • العمولات • الدخول</div>' +
                        '</div>' +
                        '<button type="button" class="ev2-btn sm ghost" onclick="window.empModuleCloseForm()">✕</button>' +
                    '</div>' +

                    '<div class="ev2-sec">' +
                        '<div class="t">👤 البيانات الأساسية</div>' +
                        '<div class="ev2-grid">' +
                            '<label class="ev2-field full" id="empFFName"><span>اسم الموظف *</span><input type="text" id="empFormName" autocomplete="off" placeholder="مثال: أحمد محمود"></label>' +
                            '<label class="ev2-field" id="empFFPhone"><span>رقم الهاتف (واتساب)</span><input type="tel" id="empFormPhone" inputmode="tel" placeholder="01xxxxxxxxx"><em class="hint">يُستخدم لكشف الراتب</em></label>' +
                            '<label class="ev2-field"><span>الدور</span><select id="empFormRole">' +
                                '<option value="collector">💰 محصّل</option>' +
                                '<option value="viewer">👁️ مشاهد</option>' +
                                '<option value="employee">🧑‍💼 موظف</option>' +
                                '<option value="admin">👑 مدير</option>' +
                            '</select></label>' +
                            '<label class="ev2-field"><span>الحالة</span><select id="empFormStatus">' +
                                '<option value="active">نشط</option>' +
                                '<option value="probation">فترة تجربة</option>' +
                                '<option value="suspended">موقوف</option>' +
                                '<option value="terminated">منتهي الخدمة</option>' +
                            '</select></label>' +
                            '<label class="ev2-field"><span>تاريخ التعيين</span><input type="date" id="empFormHire"></label>' +
                            '<label class="ev2-field"><span>تاريخ انتهاء العقد</span><input type="date" id="empFormEnd"><em class="hint">اختياري</em></label>' +
                        '</div>' +
                    '</div>' +

                    '<div class="ev2-sec">' +
                        '<div class="t">💰 الراتب والبدلات (شهري)</div>' +
                        '<div class="ev2-grid">' +
                            '<label class="ev2-field"><span>الراتب الأساسي (ج)</span><input type="number" min="0" step="0.01" id="empFormBase" inputmode="decimal" placeholder="0"></label>' +
                            '<label class="ev2-field"><span>بدل شهري ثابت (ج)</span><input type="number" min="0" step="0.01" id="empFormAllow" inputmode="decimal" placeholder="0"></label>' +
                            '<label class="ev2-field"><span>خصم شهري ثابت (ج)</span><input type="number" min="0" step="0.01" id="empFormDeduct" inputmode="decimal" placeholder="0"></label>' +
                            '<label class="ev2-field"><span>يوم صرف الراتب (1-28)</span><input type="number" min="1" max="28" step="1" id="empFormPayDay" placeholder="1"></label>' +
                        '</div>' +
                        '<div class="ev2-netprev"><span class="l">الصافي الشهري (بدون عمولات)</span><span class="v" id="empFormNetPrev">0 ج</span></div>' +
                    '</div>' +

                    '<div class="ev2-sec">' +
                        '<div class="t">📊 العمولات</div>' +
                        '<div class="ev2-grid">' +
                            '<label class="ev2-field"><span>نوع العمولة</span><select id="empFormCommType" onchange="window.empFormCommTypeChanged()">' +
                                '<option value="none">بدون عمولة</option>' +
                                '<option value="percent">نسبة % من المبيعات</option>' +
                                '<option value="fixed">مبلغ ثابت لكل عملية</option>' +
                            '</select></label>' +
                            '<label class="ev2-field"><span>قيمة العمولة</span><input type="number" min="0" step="0.01" id="empFormCommValue" inputmode="decimal" placeholder="0"></label>' +
                            '<label class="ev2-field"><span>حد أدنى للمبيعات (ج)</span><input type="number" min="0" step="0.01" id="empFormThresh" inputmode="decimal" placeholder="0"></label>' +
                            '<label class="ev2-field"><span>سقف العمولة الشهري (ج)</span><input type="number" min="0" step="0.01" id="empFormCap" inputmode="decimal" placeholder="0"><em class="hint">0 = بدون سقف</em></label>' +
                        '</div>' +
                        '<div style="font-size:.72rem;font-weight:700;color:var(--text-muted);margin:9px 0 4px;">🎚️ شرائح عمولة حسب التصنيف</div>' +
                        '<div class="ev2-rates" id="empFormRates"></div>' +
                        '<textarea id="empFormRatesJson" style="display:none;"></textarea>' +
                        '<button type="button" class="ev2-btn sm ghost" style="margin-top:6px;" onclick="window.empFormAddRate()">+ إضافة شريحة</button>' +
                    '</div>' +

                    '<div class="ev2-sec">' +
                        '<div class="t">🔐 الدخول</div>' +
                        '<div class="ev2-grid">' +
                            '<label class="ev2-field full" id="empFFPin"><span>رمز الدخول PIN</span><input type="password" id="empFormPin" maxlength="6" inputmode="numeric" autocomplete="off" placeholder="4-6 أرقام"><em class="hint" id="empFormPinHint">اتركه فارغًا لعدم وضع كود</em></label>' +
                        '</div>' +
                        '<div style="display:flex;gap:7px;margin-top:7px;">' +
                            '<button type="button" class="ev2-btn sm danger" id="empFormPinClear" onclick="window.empFormClearPin()" hidden>إزالة PIN</button>' +
                        '</div>' +
                        '<div class="ev2-bio">' +
                            '<div class="st" id="empFormBioState">البصمة: تُسجّل بعد حفظ الموظف</div>' +
                            '<div class="acts">' +
                                '<button type="button" class="ev2-btn sm ghost" id="empFormBio" onclick="window.empModuleBioFromForm()">🔒 تسجيل البصمة</button>' +
                                '<button type="button" class="ev2-btn sm danger" id="empFormBioClear" onclick="window.empModuleBioClearFromForm()" hidden>إلغاء البصمة</button>' +
                            '</div>' +
                            '<div class="hint" style="font-size:.63rem;color:var(--text-muted);margin-top:6px;">يعمل داخل تطبيق الأندرويد فقط (بصمة مسجّلة على الجهاز).</div>' +
                        '</div>' +
                    '</div>' +

                    '<div class="emp-err" id="empFormErr"></div>' +
                    '<div style="display:flex;gap:8px;margin-top:6px;">' +
                        '<button type="button" id="empFormSave" class="ev2-btn primary" style="flex:1;">💾 حفظ الموظف</button>' +
                        '<button type="button" class="ev2-btn ghost" onclick="window.empModuleCloseForm()">إلغاء</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            ov.addEventListener('click', function (e) { if (e.target === ov) closeForm(); });
            document.getElementById('empFormSave').onclick = saveForm;
            ['empFormBase', 'empFormAllow', 'empFormDeduct'].forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.addEventListener('input', updateFormNet);
            });
            document.getElementById('empFormPin').addEventListener('input', updateFormBioState);
        }

        function updateFormNet() {
            var el = document.getElementById('empFormNetPrev');
            if (!el) return;
            var v = (Number(document.getElementById('empFormBase').value) || 0)
                + (Number(document.getElementById('empFormAllow').value) || 0)
                - (Number(document.getElementById('empFormDeduct').value) || 0);
            el.textContent = v.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ج';
        }

        window.empFormCommTypeChanged = function () {
            var t = document.getElementById('empFormCommType').value;
            var val = document.getElementById('empFormCommValue');
            if (val) val.disabled = (t === 'none');
        };

        function renderFormRates() {
            var host = document.getElementById('empFormRates');
            if (!host) return;
            if (!formRates.length) {
                host.innerHTML = '<div style="font-size:.74rem;color:var(--text-muted);">لا توجد شرائح — العمولة من القيمة أعلاه.</div>';
            } else {
                var cats = { accessories: 'إكسسوارات', phones: 'هواتف', devices: 'أجهزة', contracts: 'عقود', other: 'أخرى' };
                host.innerHTML = formRates.map(function (r, i) {
                    var opts = Object.keys(cats).map(function (k) {
                        return '<option value="' + k + '" ' + (r.category === k ? 'selected' : '') + '>' + cats[k] + '</option>';
                    }).join('');
                    return '<div class="ev2-rate">'
                        + '<select onchange="window.empFormRate(' + i + ',\'category\',this.value)">' + opts + '</select>'
                        + '<select onchange="window.empFormRate(' + i + ',\'type\',this.value)">'
                            + '<option value="percent" ' + (r.type === 'percent' ? 'selected' : '') + '>نسبة %</option>'
                            + '<option value="fixed" ' + (r.type === 'fixed' ? 'selected' : '') + '>ثابت ج</option>'
                        + '</select>'
                        + '<input type="number" min="0" step="0.01" value="' + (Number(r.value) || 0) + '" onchange="window.empFormRate(' + i + ',\'value\',this.value)">'
                        + '<button type="button" class="del" onclick="window.empFormDelRate(' + i + ')" aria-label="حذف">✕</button>'
                        + '</div>';
                }).join('');
            }
            var json = document.getElementById('empFormRatesJson');
            if (json) json.value = JSON.stringify(formRates);
        }

        window.empFormAddRate = function () {
            formRates.push({ category: 'accessories', type: 'percent', value: 5 });
            renderFormRates();
        };
        window.empFormRate = function (i, field, value) {
            if (!formRates[i]) return;
            formRates[i][field] = field === 'value' ? (Number(value) || 0) : value;
            renderFormRates();
        };
        window.empFormDelRate = function (i) {
            formRates.splice(i, 1);
            renderFormRates();
        };

        window.empFormClearPin = function () {
            formClearPin = true;
            var p = document.getElementById('empFormPin');
            if (p) p.value = '';
            var b = document.getElementById('empFormPinClear');
            if (b) { b.hidden = true; }
            var h = document.getElementById('empFormPinHint');
            if (h) h.textContent = 'سيُزال رمز الدخول عند الحفظ (والبصمة معه)';
        };

        function updateFormBioState() {
            var el = document.getElementById('empFormBioState');
            if (!el) return;
            var clearBtn = document.getElementById('empFormBioClear');
            var id = formEditingId;
            if (id === null || id === undefined) {
                el.className = 'st';
                el.textContent = 'البصمة: تُسجّل بعد حفظ الموظف';
                if (clearBtn) clearBtn.hidden = true;
                return;
            }
            if (hasBio(id)) {
                el.className = 'st on';
                el.textContent = 'البصمة: مسجّلة ✅';
                if (clearBtn) clearBtn.hidden = false;
            } else {
                el.className = 'st';
                el.textContent = 'البصمة: غير مسجّلة';
                if (clearBtn) clearBtn.hidden = true;
            }
        }

        window.empModuleBioFromForm = function () {
            if (formEditingId === null || formEditingId === undefined) { notify('ℹ️ احفظ الموظف أولًا ثم سجّل بصمته'); return; }
            openBioModal(formEditingId);
        };
        window.empModuleBioClearFromForm = function () {
            if (formEditingId === null || formEditingId === undefined) return;
            try {
                var bb = bioBridge();
                if (bb && typeof bb.deleteBiometric === 'function') bb.deleteBiometric(String(formEditingId));
            } catch (e) { }
            removeBioRecord(formEditingId);
            updateFormBioState();
            renderModule();
            notify('تم إلغاء بصمة الموظف');
        };

        function fillForm(emp) {
            var g = function (id) { return document.getElementById(id); };
            g('empFormTitle').textContent = emp ? 'تعديل موظف' : 'موظف جديد';
            g('empFormAvatar').textContent = emp ? initials(emp.name || '') : '🧑‍💼';
            g('empFormName').value = emp ? (emp.name || '') : '';
            g('empFormPhone').value = emp ? (emp.phone || '') : '';
            g('empFormRole').value = emp ? (emp.role || 'employee') : 'collector';
            g('empFormStatus').value = emp ? (emp.status || 'active') : 'active';
            g('empFormHire').value = emp && emp.hireDate ? String(emp.hireDate).slice(0, 10) : '';
            g('empFormEnd').value = emp && emp.endDate ? String(emp.endDate).slice(0, 10) : '';
            g('empFormBase').value = emp && emp.baseSalary != null ? emp.baseSalary : '';
            g('empFormAllow').value = emp && emp.allowance != null ? emp.allowance : '';
            g('empFormDeduct').value = emp && emp.deduction != null ? emp.deduction : '';
            g('empFormPayDay').value = emp && emp.payDay ? emp.payDay : 1;
            g('empFormCommType').value = emp ? (emp.commissionType || 'none') : 'none';
            g('empFormCommValue').value = emp && emp.commissionValue ? emp.commissionValue : '';
            g('empFormThresh').value = emp && emp.commissionThreshold ? emp.commissionThreshold : '';
            g('empFormCap').value = emp && emp.commissionCap ? emp.commissionCap : '';
            g('empFormPin').value = '';
            g('empFormPin').placeholder = (emp && emp.pinHash) ? 'محفوظ — اتركه فارغًا' : '4-6 أرقام';
            g('empFormPinHint').textContent = (emp && emp.pinHash) ? 'اتركه فارغًا للإبقاء على الرمز الحالي' : 'اتركه فارغًا لعدم وضع كود';
            formClearPin = false;
            var pc = g('empFormPinClear');
            if (pc) pc.hidden = !(emp && emp.pinHash);
            formRates = (emp && Array.isArray(emp.commissionRates)) ? emp.commissionRates.map(function (r) { return { category: r.category, type: r.type, value: r.value }; }) : [];
            renderFormRates();
            window.empFormCommTypeChanged();
            updateFormNet();
            updateFormBioState();
            setFormErr('');
        }

        function setFormErr(msg) {
            var el = document.getElementById('empFormErr');
            if (!el) return;
            el.textContent = msg || '';
            el.style.display = msg ? 'block' : 'none';
        }
        function openForm(id, focus) {
            ensureFormModal();
            var emp = null;
            if (id !== null && id !== undefined) {
                employeesList().forEach(function (e) { if (String(e.id) === String(id)) emp = e; });
            }
            formEditingId = emp ? emp.id : null;
            fillForm(emp);
            var ov = document.getElementById('empFormOverlay');
            if (ov) { ov.hidden = false; ov.style.display = 'flex'; }
            document.body.style.overflow = 'hidden';
            setTimeout(function () {
                var n = (focus === 'pin') ? document.getElementById('empFormPin') : document.getElementById('empFormName');
                if (n) n.focus();
            }, 90);
        }
        function closeForm() {
            var ov = document.getElementById('empFormOverlay');
            if (ov) { ov.style.display = 'none'; ov.hidden = true; }
            document.body.style.overflow = '';
            formEditingId = null;
        }
        function saveForm() {
            var g = function (id) { return document.getElementById(id); };
            var name = String(g('empFormName').value || '').trim();
            var phone = String(g('empFormPhone').value || '').trim();
            var pin = String(g('empFormPin').value || '').trim();
            var ctype = g('empFormCommType').value || 'none';
            var cval = Number(g('empFormCommValue').value) || 0;
            var hire = g('empFormHire').value || '';
            var end = g('empFormEnd').value || '';
            document.querySelectorAll('#empFormOverlay .ev2-field').forEach(function (f) { f.classList.remove('err'); });
            if (!name) { setFormErr('⚠️ أدخل اسم الموظف'); g('empFFName').classList.add('err'); return; }
            if (phone && !/^\+?\d{8,15}$/.test(phone.replace(/[\s-]/g, ''))) { setFormErr('⚠️ رقم الهاتف غير صحيح (8-15 رقم)'); g('empFFPhone').classList.add('err'); return; }
            if (pin && (pin.length < 4 || pin.length > 6 || !/^\d+$/.test(pin))) { setFormErr('⚠️ رمز PIN يجب أن يكون 4-6 أرقام'); g('empFFPin').classList.add('err'); return; }
            if (hire && end && end < hire) { setFormErr('⚠️ تاريخ انتهاء العقد يسبق تاريخ التعيين'); return; }
            if (ctype !== 'none' && !(cval > 0)) { setFormErr('⚠️ أدخل قيمة العمولة'); return; }

            var editId = (formEditingId !== null && formEditingId !== undefined) ? String(formEditingId) : '';
            var wasEdit = !!editId;
            if (wasEdit && pin && hasBio(editId)) {
                try {
                    var bb = bioBridge();
                    if (bb && typeof bb.deleteBiometric === 'function') bb.deleteBiometric(editId);
                } catch (e) { }
                removeBioRecord(editId);
                notify('ℹ️ تغيّر PIN — أعد تسجيل البصمة');
            }
            var clr = formClearPin && wasEdit;
            if (typeof window.esSaveEmployee !== 'function') { setFormErr('⚠️ تعذر الوصول إلى محرك حفظ الموظفين'); return; }
            var payload = {
                id: editId,
                name: name,
                phone: phone,
                pin: pin,
                clearPin: clr,
                commissionType: ctype,
                commissionValue: cval,
                baseSalary: Number(g('empFormBase').value) || 0,
                allowance: Number(g('empFormAllow').value) || 0,
                deduction: Number(g('empFormDeduct').value) || 0,
                payDay: Number(g('empFormPayDay').value) || 1,
                commissionThreshold: Number(g('empFormThresh').value) || 0,
                commissionCap: Number(g('empFormCap').value) || 0,
                hireDate: hire,
                endDate: end,
                role: g('empFormRole').value || 'employee',
                status: g('empFormStatus').value || 'active',
                commissionRates: formRates
            };
            var saveBtn = g('empFormSave');
            if (saveBtn) saveBtn.disabled = true;
            Promise.resolve(window.esSaveEmployee(payload)).then(function (res) {
                if (saveBtn) saveBtn.disabled = false;
                if (!res || res.ok !== true) {
                    setFormErr('⚠️ ' + ((res && res.error) || 'تعذر حفظ الموظف'));
                    return;
                }
                if (clr) notify('ℹ️ أُزيل رمز الدخول — أعد تسجيل البصمة إن لزم');
                closeForm();
                hydrate();
                renderModule();
            }).catch(function (err) {
                if (saveBtn) saveBtn.disabled = false;
                setFormErr('⚠️ ' + ((err && err.message) || 'تعذر حفظ الموظف'));
            });
        }
        window.empModuleCloseForm = closeForm;
        window.empModuleAdd = function () { openForm(null); };
        window.empModuleRefresh = function () {
            hydrate();
            renderModule();
            try { if (window.showToast) window.showToast('تم تحديث القائمة'); } catch (e) { }
        };
        window.empModuleEdit = function (id) { openForm(id); };
        window.empModuleDelete = function (id) {
            var before = employeesList().map(function (e) { return String(e && e.id); });
            try {
                if (window.deleteEmployee) window.deleteEmployee(id);
            } catch (e) { }
            /* الحذف يمرّ بنافذة تأكيد، فقد يتأخر عن أي مؤقت ثابت؛ ننتظر اختفاء الموظف فعليًا. */
            var tries = 0;
            var timer = setInterval(function () {
                tries++;
                var after = employeesList().map(function (e) { return String(e && e.id); });
                var gone = String(id) && after.indexOf(String(id)) === -1;
                if (!gone && after.length >= before.length && tries < 30) return;
                clearInterval(timer);
                before.forEach(function (oldId) {
                    if (after.indexOf(oldId) === -1 && hasBio(oldId)) {
                        try {
                            var bb = bioBridge();
                            if (bb && typeof bb.deleteBiometric === 'function') bb.deleteBiometric(oldId);
                        } catch (e) { }
                        removeBioRecord(oldId);
                    }
                });
                if (gone) { v2.openMenu = null; }
                renderModule();
                updateStartupBioButton();
            }, 400);
        };
        window.empModulePerms = function (id) { openPermModal(id); };
        window.empModuleBio = function (id) { openBioModal(id); };
        window.empModuleBioClose = closeBioModal;
        window.empModuleLoginAny = function () {
            try { if (window.openEmployeeLogin) window.openEmployeeLogin(); } catch (e) { }
        };
        window.empModuleLogout = function () {
            try { if (window.logoutEmployee) window.logoutEmployee(); } catch (e) { }
            setTimeout(renderModule, 60);
        };
        window.esHasPerm = function (key) {
            try {
                if (typeof isAdminSession === 'function' && isAdminSession()) return true;
                var sess = currentSession();
                if (!sess || !sess.employeeId) return true; // owner/no session -> allow
                var perms = permsFor(sess.employeeId);
                return Array.isArray(perms) && perms.indexOf(key) !== -1;
            } catch (e) { return true; }
        };
        window.empModuleLogin = function (id) {
            try {
                if (window.openEmployeeLogin) window.openEmployeeLogin();
                setTimeout(function () {
                    var sel = document.getElementById('empLoginSelect');
                    var pin = document.getElementById('empLoginPin');
                    if (sel) sel.value = String(id);
                    if (pin) pin.focus();
                }, 60);
            } catch (e) { }
        };

        function wrapGlobal(name) {
            var orig = window[name];
            if (typeof orig !== 'function' || orig.__empWrapped) return;
            var wrapped = function () {
                var r = orig.apply(this, arguments);
                var refresh = function () { setTimeout(function () { try { hydrate(); renderModule(); } catch (e) { } try { if (typeof window.esMaskDataPerms === 'function') window.esMaskDataPerms(); } catch (e) { } }, 0); };
                if (r && typeof r.then === 'function') { try { r.then(refresh, refresh); } catch (e) { refresh(); } }
                else refresh();
                return r;
            };
            wrapped.__empWrapped = true;
            window[name] = wrapped;
        }

        function hideLegacyPermissionsCard() {
            var ps = document.getElementById('permissionSettings');
            if (!ps) return;
            var card = ps.closest ? ps.closest('.card') : null;
            if (card) card.style.display = 'none';
        }

        function hideLegacyEmployeeCard() {
            var form = document.getElementById('employeeForm');
            if (!form || !form.closest) return;
            var card = form.closest('.card');
            if (card) card.style.display = 'none';
        }

        function hideSettingsSections() {
            var page = document.getElementById('settings');
            if (!page) return;
            var keys = ['الحماية والأمان', 'جلسة الموظفين'];
            var heads = page.querySelectorAll('h2');
            for (var i = 0; i < heads.length; i++) {
                var txt = heads[i].textContent || '';
                for (var k = 0; k < keys.length; k++) {
                    if (txt.indexOf(keys[k]) !== -1) {
                        heads[i].style.display = 'none';
                        var next = heads[i].nextElementSibling;
                        if (next && next.classList && next.classList.contains('card')) next.style.display = 'none';
                        break;
                    }
                }
            }
        }

        function updateAboutVersion() {
            try {
                var ver = '';
                if (window.AndroidBridge && typeof window.AndroidBridge.getAppVersion === 'function') {
                    ver = String(window.AndroidBridge.getAppVersion() || '').trim();
                }
                if (!ver) ver = '1.12.1';
                var heads = document.querySelectorAll('#settings h2');
                for (var i = 0; i < heads.length; i++) {
                    if ((heads[i].textContent || '').indexOf('حول التطبيق') === -1) continue;
                    var card = heads[i].nextElementSibling;
                    if (!card || !card.classList || !card.classList.contains('card')) continue;
                    var spans = card.querySelectorAll('span');
                    for (var j = 0; j < spans.length; j++) {
                        if ((spans[j].textContent || '').trim() === 'الإصدار' && spans[j].nextElementSibling) {
                            spans[j].nextElementSibling.textContent = 'v' + ver;
                            return;
                        }
                    }
                }
            } catch (e) { }
        }

        function patchAppLock() {
            if (window.__empAppLockPatched || typeof window.checkAppLock !== 'function') return;
            window.__empAppLockPatched = true;
            var orig = window.checkAppLock;
            function wrapped() {
                var r = orig.apply(this, arguments);
                try {
                    var gate = document.getElementById('empStartupGate');
                    if (gate && gate.style.display !== 'none') {
                        var app = document.getElementById('appContainer');
                        if (app) app.style.display = 'none';
                    }
                } catch (e) { }
                return r;
            }
            wrapped.__empWrapped = true;
            window.checkAppLock = wrapped;
        }

        /* ---------------- startup login gate + real exit ---------------- */
        function ensureStartupGate() {
            if (document.getElementById('empStartupGate')) return;
            injectStyles();
            var ov = document.createElement('div');
            ov.id = 'empStartupGate';
            ov.className = 'emp-overlay';
            ov.style.cssText = 'position:fixed;inset:0;background:radial-gradient(circle at 30% 20%,rgba(0,229,255,.12),transparent 45%),rgba(3,7,15,.97);display:none;align-items:center;justify-content:center;padding:16px;z-index:100000;';
            ov.innerHTML =
                '<div class="emp-modal" style="max-width:390px;">' +
                    '<div class="emp-modal-head">' +
                        '<div class="emp-head-icon">🔐</div>' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-size:1rem;font-weight:800;">تسجيل الدخول</div>' +
                            '<div style="font-size:.74rem;color:var(--text-muted);margin-top:2px;">أدخل رمز PIN للمتابعة</div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="emp-modal-body">' +
                        '<label class="emp-field" id="empStartupEmpRow"><span>الموظف</span><select id="empStartupEmp"></select></label>' +
                        '<label class="emp-field"><span>رمز PIN</span><input type="password" id="empStartupPin" maxlength="6" inputmode="numeric" placeholder="••••" autocomplete="off"></label>' +
                        '<div class="emp-err" id="empStartupErr"></div>' +
                        '<div class="emp-hint" id="empStartupHint"></div>' +
                    '</div>' +
                    '<div class="emp-modal-foot">' +
                        '<button type="button" id="empStartupLogin" class="emp-act primary" style="flex:1;justify-content:center;">🔑 دخول</button>' +
                        '<button type="button" id="empStartupBio" class="emp-act accent" style="display:none;flex:1;justify-content:center;">🔒 بصمة</button>' +
                        '<button type="button" id="empStartupAdmin" class="emp-act ghost" style="display:none;flex:1;justify-content:center;">🛠️ دخول المدير</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            document.getElementById('empStartupLogin').onclick = startupLogin;
            document.getElementById('empStartupBio').onclick = startupBioLogin;
            document.getElementById('empStartupAdmin').onclick = startupAdmin;
            var startupSel = document.getElementById('empStartupEmp');
            if (startupSel) startupSel.addEventListener('change', updateStartupBioButton);
        }

        function updateStartupBioButton() {
            var sel = document.getElementById('empStartupEmp');
            var btn = document.getElementById('empStartupBio');
            if (!sel || !btn) return;
            var row = document.getElementById('empStartupEmpRow');
            var rowVisible = !!row && row.style.display !== 'none';
            var enabled = rowVisible && hasBio(sel.value) && bioSupported();
            btn.style.display = enabled ? '' : 'none';
        }

        function closeStartupGate() {
            // لا يُغلق القفل إلا بعد فتح صريح (PIN / مدير / بصمة) — يمنع إغلاقه
            // بواسطة أي كود بدء تشغيل يغيّر الـ DOM قبل تسجيل الدخول.
            if (!window.__empGateUnlocked) return;
            var gate = document.getElementById('empStartupGate');
            if (gate) gate.style.display = 'none';
            var errEl = document.getElementById('empStartupErr');
            if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
            var app = document.getElementById('appContainer');
            var lock = document.getElementById('lockScreen');
            if (app && (!lock || lock.classList.contains('hidden'))) app.style.display = 'block';
            setTimeout(function () { try { renderModule(); } catch (e) { } }, 120);
        }

        function startupAdmin() {
            window.__empGateUnlocked = true;
            try { if (window.logoutEmployee) window.logoutEmployee(); } catch (e) { }
            closeStartupGate();
        }

        /* حدّ محاولات PIN دائم لكل موظف: 5 محاولات ثم قفل 15 دقيقة. */
        var PIN_MAX_ATTEMPTS = 5;
        var PIN_LOCK_MS = 15 * 60 * 1000;
        function pinAttemptKey(id) { return 'empPinAttempts:' + String(id); }
        function pinLockKey(id) { return 'empPinLockUntil:' + String(id); }
        function pinLockRemaining(id) {
            try {
                var until = parseInt(localStorage.getItem(pinLockKey(id)) || '0', 10) || 0;
                return Math.max(0, until - Date.now());
            } catch (e) { return 0; }
        }
        function pinRegisterFailure(id) {
            try {
                var n = (parseInt(localStorage.getItem(pinAttemptKey(id)) || '0', 10) || 0) + 1;
                if (n >= PIN_MAX_ATTEMPTS) {
                    localStorage.setItem(pinLockKey(id), String(Date.now() + PIN_LOCK_MS));
                    localStorage.removeItem(pinAttemptKey(id));
                    return PIN_MAX_ATTEMPTS;
                }
                localStorage.setItem(pinAttemptKey(id), String(n));
                return n;
            } catch (e) { return 1; }
        }
        function pinClearFailures(id) {
            try {
                localStorage.removeItem(pinAttemptKey(id));
                localStorage.removeItem(pinLockKey(id));
            } catch (e) { }
        }

        function loginWithPin(id, pin, err) {
            if (!id || !pin) {
                if (err) { err.textContent = '⚠️ اختر الموظف وأدخل رمز PIN'; err.style.display = 'block'; }
                return;
            }
            var lockLeft = pinLockRemaining(id);
            if (lockLeft > 0) {
                if (err) {
                    err.textContent = '⏳ محاولات كثيرة — حاول بعد ' + Math.ceil(lockLeft / 60000) + ' دقيقة';
                    err.style.display = 'block';
                }
                return;
            }
            if (err) err.style.display = 'none';
            try {
                if (window.openEmployeeLogin) window.openEmployeeLogin();
                var loginSel = document.getElementById('empLoginSelect');
                var loginPin = document.getElementById('empLoginPin');
                if (!loginSel || !loginPin) throw new Error('login form missing');
                loginSel.value = String(id);
                loginPin.value = pin;
                if (window._confirmModal) window._confirmModal();
            } catch (e) {
                if (err) { err.textContent = '⚠️ تعذر تسجيل الدخول'; err.style.display = 'block'; }
                return;
            }
            setTimeout(function () {
                var sess = readJson('employeeSession', null);
                if (sess && String(sess.employeeId) === String(id)) {
                    pinClearFailures(id);
                    window.__empGateUnlocked = true;
                    closeStartupGate();
                } else {
                    try { if (window._closeModal) window._closeModal(null); } catch (e2) { }
                    var failures = pinRegisterFailure(id);
                    if (err) {
                        var left = Math.max(0, PIN_MAX_ATTEMPTS - failures);
                        err.textContent = failures >= PIN_MAX_ATTEMPTS
                            ? '⛔ تم قفل الدخول 15 دقيقة بعد 5 محاولات فاشلة'
                            : '⚠️ رمز PIN غير صحيح — المحاولات المتبقية: ' + left;
                        err.style.display = 'block';
                    }
                    var pinEl = document.getElementById('empStartupPin');
                    if (pinEl) { pinEl.value = ''; pinEl.focus(); }
                }
            }, 1300);
        }

        function startupLogin() {
            var sel = document.getElementById('empStartupEmp');
            var pinEl = document.getElementById('empStartupPin');
            var err = document.getElementById('empStartupErr');
            loginWithPin(sel ? sel.value : '', pinEl ? String(pinEl.value || '').trim() : '', err);
        }

        function startupBioLogin() {
            var sel = document.getElementById('empStartupEmp');
            var id = sel ? sel.value : '';
            var rec = bioRecord(id);
            var err = document.getElementById('empStartupErr');
            if (!rec) {
                if (err) { err.textContent = '⚠️ لا توجد بصمة لهذا الموظف'; err.style.display = 'block'; }
                return;
            }
            var b = bioBridge();
            if (!b || typeof b.authBiometric !== 'function') {
                if (err) { err.textContent = '⚠️ الدخول بالبصمة غير متاح'; err.style.display = 'block'; }
                return;
            }
            if (err) err.style.display = 'none';
            window.__bioLoginId = String(id);
            try { b.authBiometric(String(id), rec.iv, rec.data); }
            catch (e) {
                if (err) { err.textContent = '⚠️ تعذر بدء قراءة البصمة'; err.style.display = 'block'; }
            }
        }

        function enforceStartupLogin() {
            window.__empGateUnlocked = false;
            try {
                var emps = employeesList().filter(function (e) { return e && e.pinHash; });
                try { if (window.logoutEmployee) window.logoutEmployee(); } catch (e) { }
                ensureStartupGate();
                var sel = document.getElementById('empStartupEmp');
                sel.innerHTML = emps.map(function (e) {
                    return '<option value="' + escHtml(e.id) + '">' + escHtml(e.name) + (e.role === 'admin' ? ' (👑 مدير)' : '') + '</option>';
                }).join('');
                var hasCreds = emps.length > 0;
                document.getElementById('empStartupEmpRow').style.display = hasCreds ? '' : 'none';
                document.getElementById('empStartupLogin').style.display = hasCreds ? '' : 'none';
                document.getElementById('empStartupAdmin').style.display = hasCreds ? 'none' : 'block';
                document.getElementById('empStartupHint').textContent = hasCreds
                    ? 'كل افتتاح للتطبيق يتطلب PIN أو بصمة موظف صالح.'
                    : 'لا يوجد موظفون برمز PIN بعد — ادخل كمدير لإضافة موظف وضبط رمز له.';
                document.getElementById('empStartupErr').style.display = 'none';
                document.getElementById('empStartupPin').value = '';
                document.getElementById('empStartupGate').style.display = 'flex';
                updateStartupBioButton();
                var app = document.getElementById('appContainer');
                if (app) app.style.display = 'none';
                setTimeout(function () {
                    var target = hasCreds ? document.getElementById('empStartupPin') : document.getElementById('empStartupAdmin');
                    if (target) target.focus();
                }, 180);
            } catch (e) {
                // never lock the user out because of an unexpected error
                closeStartupGate();
            }
        }

        function injectExitControls() {
            var nav = document.getElementById('sideNav');
            if (nav && !document.getElementById('empExitNavBtn')) {
                var b = document.createElement('button');
                b.id = 'empExitNavBtn';
                b.type = 'button';
                b.innerHTML = '🚪 خروج من التطبيق';
                b.onclick = function () { window.empExitApp(); };
                nav.appendChild(b);
            }
            var header = document.querySelector('.app-header');
            if (header && !document.getElementById('empExitHeaderBtn')) {
                var h = document.createElement('button');
                h.id = 'empExitHeaderBtn';
                h.className = 'menu-icon';
                h.type = 'button';
                h.title = 'خروج من التطبيق';
                h.innerHTML = '🚪';
                h.onclick = function () { window.empExitApp(); };
                header.appendChild(h);
            }
        }
        window.empExitApp = function () {
            try {
                if (window.AndroidBridge && typeof window.AndroidBridge.exitApp === 'function') {
                    window.AndroidBridge.exitApp();
                    return;
                }
            } catch (e) { }
            try { window.close(); } catch (e) { }
        };

        function boot() {
            if (typeof window.renderEmployees !== 'function' || typeof window.saveData !== 'function') {
                setTimeout(boot, 300);
                return;
            }
            if (boot.done) return;
            boot.done = true;
            hydrate();
            patchStorage();
            patchPermissions();
            ['renderEmployees', 'renderAdminPage', 'applyPermissions', 'switchPage', 'logoutEmployee', 'deleteEmployee'].forEach(wrapGlobal);
            hideLegacyPermissionsCard();
            hideLegacyEmployeeCard();
            hideSettingsSections();
            updateAboutVersion();
            injectCard();
            renderModule();
            injectExitControls();
            patchAppLock();
            enforceStartupLogin();
            setTimeout(function () {
                var gate = document.getElementById('empStartupGate');
                if (gate && gate.style.display !== 'none') {
                    var app = document.getElementById('appContainer');
                    if (app) app.style.display = 'none';
                }
            }, 1400);
        }

        /* دوال يستدعيها الجانب الأصلي: قفل تلقائي، تنقل سريع، نجاح البصمة */
        window.__bioEnrollOk = function (id, iv, data) {
            try {
                if (!id || !iv || !data) throw new Error('empty biometric payload');
                saveBioRecord(id, iv, data);
                closeBioModal();
                renderModule();
                updateStartupBioButton();
                notify('✅ تم تسجيل البصمة لهذا الموظف');
            } catch (e) {
                setBioMessage('⚠️ تعذر حفظ بيانات البصمة');
            }
        };

        window.__bioAuthOk = function (id, pin) {
            var sel = document.getElementById('empStartupEmp');
            var err = document.getElementById('empStartupErr');
            var employeeId = String(window.__bioLoginId || id || '');
            if (sel && employeeId) sel.value = employeeId;
            window.__bioLoginId = '';
            loginWithPin(employeeId, String(pin || ''), err);
        };

        window.__bioError = function (code, msg) {
            var text = bioErrorText(code, msg);
            setBioMessage(text);
            if ((code === 'NOT_ENROLLED' || code === 'REENROLL') && window.__bioLoginId) {
                try { removeBioRecord(window.__bioLoginId); } catch (e) { }
                renderModule();
                updateStartupBioButton();
            }
            window.__bioLoginId = '';
            var gate = document.getElementById('empStartupGate');
            if (gate && gate.style.display === 'flex') {
                var err = document.getElementById('empStartupErr');
                if (err) { err.textContent = '⚠️ ' + text; err.style.display = 'block'; }
            }
        };

        window.__lockNow = function () {
            try { enforceStartupLogin(); } catch (e) { }
        };
        window.__navigateTo = function (page) {
            try {
                if (!page) return;
                if (window.switchPage) window.switchPage(page);
                if (window.renderPageById) window.renderPageById(page);
            } catch (e) { }
        };
        if (document.readyState === 'complete') boot();
        else window.addEventListener('load', boot);
    })();



})();

/* -----------------------------------------------------------------
   Data-level permission masking (profit/bank numbers)
   ----------------------------------------------------------------- */
(function dataPermMask() {
    var profitIds = ['ccNetProfit','ccRevenue','repRevenue','repDiscounts','repCOGS','repGrossProfit','repGrossMargin','repExpenses','repStocktake','repExpenseBreakdown','repCommissions','repDrawings','repOperatingProfit','repInterest','repNetProfit','repNetMargin'];
    var bankIds = ['ccCash','balBank','transCapital','transNet','transTotal'];
    function mask() {
        try {
            var hasProfits = (typeof window.esHasPerm === 'function') ? window.esHasPerm('view_profits') : true;
            var hasBank = (typeof window.esHasPerm === 'function') ? window.esHasPerm('view_bank') : true;
            if (!hasProfits) {
                profitIds.forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = '\u{1F512}'; });
            }
            if (!hasBank) {
                bankIds.forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = '\u{1F512}'; });
            }
        } catch (e) { }
    }
    window.esMaskDataPerms = mask;
    // initial + debounced observer
    setTimeout(mask, 600);
    try {
        var obs = new MutationObserver(function () {
            try { mask(); } catch (e) { }
        });
        if (document.body) obs.observe(document.body, { childList: true, subtree: true });
    } catch (e) { }
})();

/* -----------------------------------------------------------------
   Page-level permission gating (deferred)
   ----------------------------------------------------------------- */
(function pagePermGate() {
// Also re-wire when settings page is opened
        var PAGE_PERM = { dashboard: 'view_dashboard', accounts: 'view_bank', reports: 'view_reports', transactions: 'view_transactions', admin: 'view_employees', products: ['purchase','sell'], merchantPage: 'merchant_create', settings: 'view_employees', installments: 'installment_create', partners: 'view', arabonSales: 'arabon_create', merchantSales: 'merchant_create' };

        function applyPageGate(pageId) {
            try {
                var req = pageId ? PAGE_PERM[pageId] : null;
                if (!req) return false;
                var allowed = false;
                if (Array.isArray(req)) {
                    allowed = req.some(function (k) { return window.esHasPerm(k); });
                } else {
                    allowed = window.esHasPerm(req);
                }
                if (allowed) return false;
                var page = document.getElementById(pageId);
                if (page) page.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-muted);"><div style="font-size:2rem;margin-bottom:8px;">🔒</div><div style="font-weight:700;">لا تملك صلاحية عرض هذه الصفحة</div><div style="font-size:0.85rem;margin-top:6px;">اطلب من المدير منحك الصلاحية المطلوبة</div></div>';
                return true;
            } catch (e) { }
            return false;
        }

        function wrapAll() {
            // Wrap renderPageById
            if (typeof window.renderPageById === 'function' && !window.renderPageById.__permWrapped) {
                var origRP = window.renderPageById;
                var wrappedRP = function (pageId) {
                    if (applyPageGate(pageId)) return;
                    return origRP.apply(this, arguments);
                };
                wrappedRP.__permWrapped = true;
                window.renderPageById = wrappedRP;
            }
            // Wrap switchPage
            if (typeof window.switchPage === 'function' && !window.switchPage.__permWrapped) {
                var origSW = window.switchPage;
                var wrappedSW = function (pageId) {
                    var r = origSW.apply(this, arguments);
                    try { setTimeout(function () { applyPageGate(pageId); }, 60); } catch (e) { }
                    // data-level masking
                    try { setTimeout(function () { if (typeof window.esMaskDataPerms === 'function') window.esMaskDataPerms(); }, 80); } catch (e) { }
                    try { setTimeout(function () { if (typeof window.esApplyNavPerms === 'function') window.esApplyNavPerms(); }, 90); } catch (e) { }
                    return r;
                };
                wrappedSW.__permWrapped = true;
                window.switchPage = wrappedSW;
            }
        }
        // Defer until bundle defines them
        function tryWrap(attempt) {
            window.__tryWrapAttempts = (window.__tryWrapAttempts||0)+1;
            wrapAll();
            if (!(window.renderPageById && window.renderPageById.__permWrapped) || !(window.switchPage && window.switchPage.__permWrapped)) {
                if ((attempt || 0) < 60) setTimeout(function () { tryWrap((attempt || 0) + 1); }, 200);
            }
        }
tryWrap(0);
(function(){
  var map = {
    'dashboard': 'view_dashboard',
    'products': ['purchase','sell'],
    'transactions': 'view_transactions',
    'installments': 'installment_create',
    'arabonSales': 'arabon_create',
    'merchantSales': 'merchant_create',
    'partners': 'view',
    'accounts': 'view_bank',
    'reports': 'view_reports',
    'admin': 'view_employees',
    'settings': 'view_employees'
  };
  function has(page){
    var req = map[page];
    if (Array.isArray(req)) return req.some(function(k){ return window.esHasPerm && window.esHasPerm(k); });
    return window.esHasPerm ? window.esHasPerm(req) : true;
  }
  function apply(){
    try {
      var btns = document.querySelectorAll('.side-nav button[data-page]');
      btns.forEach(function(btn){
        var pg = btn.getAttribute('data-page');
        if (!(pg in map)) return;
        btn.style.display = has(pg) ? '' : 'none';
      });
    } catch(e){}
  }
  window.esApplyNavPerms = apply;
  // run now and retry until side-nav exists
  function retry(n){
    apply();
    if ((n||0) < 60) setTimeout(function(){ retry((n||0)+1); }, 500);
    else setInterval(apply, 1000);
  }
  retry(0);
  // re-apply on session changes
  try { var orig = window.empModuleLogin; if (typeof orig === 'function') { window.empModuleLogin = function(){ var r = orig.apply(this, arguments); setTimeout(apply, 50); return r; }; } } catch(e){}
  try { var orig2 = window.empModuleLogout; if (typeof orig2 === 'function') { window.empModuleLogout = function(){ var r = orig2.apply(this, arguments); setTimeout(apply, 50); return r; }; } } catch(e){}
})();

})();
