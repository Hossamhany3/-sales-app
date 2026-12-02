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
                '.emp-toolbar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;}',
                '.emp-list{border:1px solid var(--border);border-radius:16px;overflow:hidden;background:rgba(255,255,255,.015);}',
                '.emp-row{display:flex;flex-wrap:wrap;align-items:flex-start;gap:11px;row-gap:9px;padding:12px;border-bottom:1px solid var(--border);}',
                '.emp-row:last-child{border-bottom:none;}',
                '.emp-row:hover{background:rgba(255,255,255,.025);}',
                '.emp-avatar{width:40px;height:40px;border-radius:13px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:.82rem;flex-shrink:0;color:#04141a;letter-spacing:.3px;}',
                '.emp-avatar.admin{background:linear-gradient(135deg,#A78BFA,var(--primary));}',
                '.emp-avatar.employee{background:linear-gradient(135deg,var(--primary),var(--success));}',
                '.emp-main{flex:1 1 130px;min-width:0;overflow:hidden;}',
                '.emp-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.9rem;font-weight:800;}',
                '.emp-chip{font-size:.63rem;font-weight:800;padding:2px 7px;border-radius:999px;white-space:nowrap;}',
                '.emp-chip.admin{background:var(--accent-light);color:#C4B5FD;border:1px solid rgba(139,92,246,.35);}',
                '.emp-chip.employee{background:var(--primary-light);color:var(--primary);border:1px solid rgba(0,229,255,.3);}',
                '.emp-chip.pin{background:var(--success-light);color:var(--success);}',
                '.emp-chip.bio{background:var(--primary-light);color:var(--primary);border:1px solid rgba(0,229,255,.35);}',
                '.emp-chip.nopin{background:var(--danger-light);color:var(--danger);}',
                '.emp-meta{font-size:.71rem;color:var(--text-muted);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
                '.emp-progress{display:flex;align-items:center;gap:7px;margin-top:6px;}',
                '.emp-track{flex:1;height:5px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden;max-width:150px;}',
                '.emp-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,var(--primary),var(--success));transition:width .3s ease;}',
                '.emp-pct{font-size:.64rem;color:var(--text-muted);font-weight:700;white-space:nowrap;}',
                '.emp-actions{display:flex;align-items:center;align-self:center;gap:5px;flex-shrink:0;flex-wrap:wrap;margin-inline-start:auto;}',
                '.emp-icon-btn{height:31px;padding:0 9px;gap:4px;border-radius:10px;border:1px solid var(--border-strong);background:rgba(255,255,255,.035);color:var(--text-main);display:inline-flex;align-items:center;justify-content:center;font-size:.7rem;font-weight:700;cursor:pointer;transition:.15s;white-space:nowrap;flex-shrink:0;}',
                '.emp-icon-btn.del{flex:0 0 34px;width:34px;padding:0;font-size:.9rem;color:var(--danger);border-color:rgba(255,82,82,.28);background:rgba(255,82,82,.08);}',
                '.emp-icon-btn.del:hover{background:rgba(255,82,82,.16);border-color:rgba(255,82,82,.55);}',
                '.emp-field{display:block;margin-bottom:10px;}',
                '.emp-field>span{display:block;font-size:.74rem;font-weight:700;color:var(--text-muted);margin-bottom:5px;}',
                '.emp-field input,.emp-field select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:11px;border:1px solid var(--border-strong);background:rgba(255,255,255,.035);color:var(--text-main);font-size:.86rem;font-family:inherit;transition:.15s;}',
                '.emp-field input:focus,.emp-field select:focus{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-light);}',
                '.emp-grid2{display:grid;grid-template-columns:1fr 1fr;gap:9px;}',
                '.emp-err{display:none;font-size:.76rem;font-weight:700;color:var(--danger);background:var(--danger-light);border:1px solid rgba(255,82,82,.3);border-radius:10px;padding:8px 10px;margin:2px 0 8px;}',
                '.emp-hint{font-size:.7rem;color:var(--text-muted);line-height:1.6;}',
                '.emp-btn-lbl{display:inline;}',
                '@media (max-width:430px){.emp-actions{flex:1 1 100%;width:100%;margin-inline-start:0;gap:6px;}.emp-actions .emp-icon-btn{flex:1 1 0;width:auto;height:36px;padding:0 4px;font-size:.72rem;gap:4px;}.emp-actions .emp-icon-btn.del{flex:0 0 38px;width:38px;padding:0;}.emp-grid2{grid-template-columns:1fr;}}',
                '.emp-icon-btn:hover{background:var(--primary-light);border-color:rgba(0,229,255,.5);}',
                '.emp-icon-btn.danger:hover{background:var(--danger-light);border-color:var(--danger);}',
                '.emp-empty{padding:22px 14px;text-align:center;color:var(--text-muted);font-size:.82rem;}',
                '.emp-note{font-size:.7rem;color:var(--text-muted);margin-top:10px;line-height:1.6;}',
                '.emp-modal{max-width:470px;width:100%;max-height:92vh;animation:empModalIn .18s ease-out;display:flex;flex-direction:column;background:var(--card-bg-solid);border:1px solid var(--card-border);border-radius:20px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.65);}',
                '.emp-modal-head{display:flex;align-items:center;gap:11px;padding:16px;background:linear-gradient(135deg,var(--primary-light),var(--accent-light));border-bottom:1px solid var(--border);}',
                '.emp-modal-head .emp-icon-btn{flex:0 0 34px;width:34px;height:34px;padding:0;font-size:.9rem;}',
                '.emp-modal-body{padding:14px 16px;overflow:auto;flex:1;}',
                '.emp-modal-foot{padding:12px 16px;border-top:1px solid var(--border);display:flex;gap:8px;flex-wrap:wrap;background:rgba(0,0,0,.15);}',
                '.emp-perm-tile{display:flex;align-items:center;gap:10px;padding:11px 12px;border:1px solid var(--border);border-radius:12px;cursor:pointer;background:rgba(255,255,255,.02);margin-bottom:7px;transition:.15s;user-select:none;}',
                '.emp-perm-tile:hover{border-color:var(--border-strong);}',
                '.emp-perm-tile.on{border-color:rgba(0,229,255,.45);background:rgba(0,229,255,.07);}',
                '.emp-perm-ico{width:26px;text-align:center;font-size:.95rem;flex-shrink:0;}',
                '.emp-perm-lbl{flex:1;font-size:.83rem;font-weight:600;}',
                '.emp-perm-tile input{display:none;}',
                '.emp-switch{width:36px;height:20px;border-radius:999px;background:rgba(255,255,255,.12);position:relative;flex-shrink:0;transition:.18s;}',
                '.emp-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#94A3B8;transition:.18s;}',
                '.emp-perm-tile.on .emp-switch{background:rgba(0,229,255,.35);}',
                '.emp-perm-tile.on .emp-switch::after{left:18px;background:var(--primary);}',
                '.emp-mini{font-size:.7rem;font-weight:800;padding:5px 10px;border-radius:999px;border:1px solid var(--border-strong);background:rgba(255,255,255,.03);color:var(--text-main);cursor:pointer;}'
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

        function employeeRow(emp) {
            var isAdmin = (emp.role === 'admin');
            var perms = isAdmin ? CATALOG.map(function (c) { return c.key; }) : permsFor(emp.id);
            var pct = Math.round((perms.length / CATALOG.length) * 100);
            var comm = emp.commissionType === 'percent' ? money(emp.commissionValue) + '% مبيعات'
                : emp.commissionType === 'fixed' ? money(emp.commissionValue) + ' ج/عملية'
                : 'بدون عمولة';
            var meta = [];
            if (emp.phone) meta.push(escHtml(emp.phone));
            meta.push(escHtml(comm));
            return '<div class="emp-row">' +
                '<div class="emp-avatar ' + (isAdmin ? 'admin' : 'employee') + '">' + escHtml(initials(emp.name)) + '</div>' +
                '<div class="emp-main">' +
                    '<div class="emp-name">' + escHtml(emp.name) +
                        ' <span class="emp-chip ' + (isAdmin ? 'admin' : 'employee') + '">' + (isAdmin ? '👑 مدير' : '🧑‍💼 موظف') + '</span>' +
                        (emp.pinHash ? '<span class="emp-chip pin">🔑 PIN</span>' : '<span class="emp-chip nopin">بدون PIN</span>') +
                        (hasBio(emp.id) ? '<span class="emp-chip bio">🔒 بصمة</span>' : '') +
                    '</div>' +
                    '<div class="emp-meta">' + meta.join(' · ') + '</div>' +
                    '<div class="emp-progress">' +
                        '<div class="emp-track"><div class="emp-fill" style="width:' + pct + '%"></div></div>' +
                        '<span class="emp-pct">' + escHtml(String(perms.length)) + '/' + CATALOG.length + '</span>' +
                    '</div>' +
                '</div>' +
                '<div class="emp-actions">' +
                    '<button type="button" class="emp-icon-btn" title="الصلاحيات" onclick="empModulePerms(\'' + escHtml(emp.id) + '\')">🔐 <span class="emp-btn-lbl">صلاحيات</span></button>' +
                    '<button type="button" class="emp-icon-btn" title="تعديل" onclick="empModuleEdit(\'' + escHtml(emp.id) + '\')">✏️ <span class="emp-btn-lbl">تعديل</span></button>' +
                    (emp.pinHash ? '<button type="button" class="emp-icon-btn" title="دخول" onclick="empModuleLogin(\'' + escHtml(emp.id) + '\')">🚪 <span class="emp-btn-lbl">دخول</span></button>' : '') +
                    '<button type="button" class="emp-icon-btn" title="تسجيل البصمة" onclick="empModuleBio(\'' + escHtml(emp.id) + '\')">🔒 <span class="emp-btn-lbl">بصمة</span></button>' +
                    '<button type="button" class="emp-icon-btn" title="صرف مرتب" onclick="window.esPayrollPayOne(\'' + escHtml(emp.id) + '\')">💸 <span class="emp-btn-lbl">صرف</span></button>' +
                    '<button type="button" class="emp-icon-btn del" title="حذف الموظف" onclick="empModuleDelete(\'' + escHtml(emp.id) + '\')">🗑️</button>' +
                '</div>' +
            '</div>';
        }

        function renderModule() {
            injectCard();
            var bar = document.getElementById('empSessionBar');
            var listEl = document.getElementById('empModuleList');
            var countEl = document.getElementById('empCount');
            if (!bar || !listEl) return;

            var emps = employeesList();
            if (countEl) countEl.textContent = countLabel(emps.length);
            bar.innerHTML = sessionBanner(currentSession());

            var html = '<div class="emp-toolbar">' +
                '<button type="button" class="emp-act primary" onclick="empModuleAdd()">➕ إضافة موظف</button>' +
                '<button type="button" class="emp-act ghost" onclick="empModuleRefresh()">🔄 تحديث</button>' +
            '</div>';

            if (!emps.length) {
                html += '<div class="emp-list"><div class="emp-empty">👤 لا يوجد موظفون بعد<br><span style="font-size:.72rem;">اضغط «إضافة موظف» للبدء</span></div></div>';
            } else {
                html += '<div class="emp-list">' + emps.map(employeeRow).join('') + '</div>';
            }
            html += '<div class="emp-note">الصلاحيات تُطبَّق عند تسجيل دخول الموظف • حساب «مدير» يملك كل الصلاحيات تلقائياً.</div>';
            listEl.innerHTML = html;
        }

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
                        '<div style="display:flex;gap:7px;margin-bottom:11px;">' +
                            '<button type="button" class="emp-mini" onclick="empPermSetAll(true)">تحديد الكل</button>' +
                            '<button type="button" class="emp-mini" onclick="empPermSetAll(false)">مسح الكل</button>' +
                        '</div>' +
                        '<div id="empPermList"></div>' +
                    '</div>' +
                    '<div class="emp-modal-foot">' +
                        '<button type="button" id="empPermSave" class="emp-act primary" style="flex:1;justify-content:center;">💾 حفظ</button>' +
                        '<button type="button" id="empPermCancel" class="emp-act ghost" style="flex:1;justify-content:center;">إلغاء</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            document.getElementById('empPermCancel').onclick = closePermModal;
            document.getElementById('empPermSave').onclick = function () {
                if (editingId === null) { closePermModal(); return; }
                var picked = [];
                CATALOG.forEach(function (c) {
                    var cb = document.getElementById('empPerm_' + c.key);
                    if (cb && cb.checked) picked.push(c.key);
                });
                var map = permsMap();
                map[String(editingId)] = picked;
                savePermsMap(map);
                try { if (window.saveData) window.saveData(); } catch (e) { }
                try { if (window.showToast) window.showToast('✅ تم حفظ الصلاحيات (' + picked.length + ' من ' + CATALOG.length + ')'); } catch (e) { }
                closePermModal();
                renderModule();
            };
            ov.addEventListener('click', function (e) { if (e.target === ov) closePermModal(); });
        }

        function openPermModal(id) {
            ensurePermModal();
            editingId = id;
            var emp = null;
            employeesList().forEach(function (e) { if (String(e.id) === String(id)) emp = e; });
            var who = document.getElementById('empPermWho');
            var av = document.getElementById('empPermAvatar');
            if (emp) {
                who.innerHTML = '🧑‍💼 <strong>' + escHtml(emp.name) + '</strong>' + (emp.role === 'admin' ? ' — 👑 مدير' : '');
                if (av) { av.textContent = initials(emp.name); av.className = 'emp-avatar ' + (emp.role === 'admin' ? 'admin' : 'employee'); }
            } else { who.textContent = ''; if (av) av.textContent = '🔐'; }
            var perms = permsFor(id);
            document.getElementById('empPermList').innerHTML = CATALOG.map(function (c) {
                var on = perms.indexOf(c.key) !== -1 || (emp && emp.role === 'admin');
                return '<label class="emp-perm-tile' + (on ? ' on' : '') + '">' +
                    '<span class="emp-perm-ico">' + c.icon + '</span>' +
                    '<span class="emp-perm-lbl">' + c.label + '</span>' +
                    '<input type="checkbox" id="empPerm_' + c.key + '" data-perm="' + c.key + '" ' + (on ? 'checked' : '') +
                        ' onchange="this.closest(\'.emp-perm-tile\').classList.toggle(\'on\', this.checked)">' +
                    '<span class="emp-switch"></span>' +
                '</label>';
            }).join('');
            document.getElementById('empPermOverlay').style.display = 'flex';
        }
        function closePermModal() {
            var ov = document.getElementById('empPermOverlay');
            if (ov) ov.style.display = 'none';
            editingId = null;
        }

        window.empPermSetAll = function (on) {
            CATALOG.forEach(function (c) {
                var cb = document.getElementById('empPerm_' + c.key);
                if (cb) {
                    cb.checked = !!on;
                    var tile = cb.closest('.emp-perm-tile');
                    if (tile) tile.classList.toggle('on', !!on);
                }
            });
        };
        /* ---------------- add / edit modal ---------------- */
        var formEditingId = null;

        function ensureFormModal() {
            if (document.getElementById('empFormOverlay')) return;
            injectStyles();
            var ov = document.createElement('div');
            ov.id = 'empFormOverlay';
            ov.className = 'emp-overlay';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(3,7,15,0.78);display:none;align-items:center;justify-content:center;padding:14px;z-index:99999;';
            ov.innerHTML =
                '<div class="emp-modal">' +
                    '<div class="emp-modal-head">' +
                        '<div class="emp-head-icon" id="empFormAvatar" style="width:38px;height:38px;border-radius:12px;font-size:1rem;">🧑‍💼</div>' +
                        '<div style="flex:1;min-width:0;">' +
                            '<div style="font-size:.95rem;font-weight:800;" id="empFormTitle">إضافة موظف</div>' +
                            '<div style="font-size:.72rem;color:var(--text-muted);margin-top:2px;">بيانات الموظف وحساب الدخول</div>' +
                        '</div>' +
                        '<button type="button" class="emp-icon-btn" onclick="empModuleCloseForm()" title="إغلاق">✕</button>' +
                    '</div>' +
                    '<div class="emp-modal-body">' +
                        '<label class="emp-field"><span>اسم الموظف</span><input type="text" id="empFormName" placeholder="مثال: أحمد محمود"></label>' +
                        '<label class="emp-field"><span>رقم الهاتف (واتساب)</span><input type="tel" id="empFormPhone" inputmode="tel" placeholder="01xxxxxxxxx"></label>' +
                        '<div class="emp-grid2">' +
                            '<label class="emp-field"><span>الدور</span><select id="empFormRole"><option value="employee">🧑‍💼 موظف</option><option value="admin">👑 مدير</option></select></label>' +
                            '<label class="emp-field"><span>رمز الدخول PIN</span><input type="password" id="empFormPin" maxlength="6" inputmode="numeric" placeholder="4-6 أرقام"></label>' +
                        '</div>' +
                        '<div class="emp-grid2">' +
                            '<label class="emp-field"><span>نوع العمولة</span><select id="empFormCommType"><option value="none">بدون عمولة</option><option value="percent">نسبة % من المبيعات</option><option value="fixed">مبلغ ثابت لكل عملية</option></select></label>' +
                            '<label class="emp-field"><span>قيمة العمولة</span><input type="number" step="any" id="empFormCommValue" inputmode="decimal" placeholder="0"></label>' +
                        '</div>' +
                        '<div class="emp-err" id="empFormErr"></div>' +
                        '<div class="emp-hint">🔑 عند التعديل: اترك الـ PIN فارغًا للإبقاء على الرمز الحالي.</div>' +
                    '</div>' +
                    '<div class="emp-modal-foot">' +
                        '<button type="button" id="empFormSave" class="emp-act primary" style="flex:1;justify-content:center;">💾 حفظ</button>' +
                        '<button type="button" id="empFormBio" class="emp-act ghost" style="display:none;">🔒 بصمة</button>' +
                        '<button type="button" class="emp-act ghost" onclick="empModuleCloseForm()" style="flex:1;justify-content:center;">إلغاء</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(ov);
            document.getElementById('empFormSave').onclick = saveForm;
            document.getElementById('empFormBio').onclick = function () {
                var id = formEditingId;
                closeForm();
                if (id !== null && id !== undefined) openBioModal(id);
            };
            ov.addEventListener('click', function (e) { if (e.target === ov) closeForm(); });
        }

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

        function fillForm(emp) {
            document.getElementById('empFormTitle').textContent = emp ? 'تعديل بيانات الموظف' : 'إضافة موظف';
            document.getElementById('empFormAvatar').textContent = emp ? initials(emp.name) : '🧑‍💼';
            document.getElementById('empFormName').value = emp ? (emp.name || '') : '';
            document.getElementById('empFormPhone').value = emp ? (emp.phone || '') : '';
            document.getElementById('empFormRole').value = emp ? (emp.role || 'employee') : 'employee';
            document.getElementById('empFormCommType').value = emp ? (emp.commissionType || 'none') : 'none';
            document.getElementById('empFormCommValue').value = emp ? (emp.commissionValue || '') : '';
            document.getElementById('empFormPin').value = '';
            document.getElementById('empFormPin').placeholder = (emp && emp.pinHash) ? 'محفوظ — اتركه فارغًا' : '4-6 أرقام';
            var bioBtn = document.getElementById('empFormBio');
            if (bioBtn) bioBtn.style.display = emp ? '' : 'none';
            setFormErr('');
        }
        function setFormErr(msg) {
            var el = document.getElementById('empFormErr');
            if (!el) return;
            el.textContent = msg || '';
            el.style.display = msg ? 'block' : 'none';
        }
        function openForm(id) {
            ensureFormModal();
            var emp = null;
            if (id !== null && id !== undefined) {
                employeesList().forEach(function (e) { if (String(e.id) === String(id)) emp = e; });
            }
            formEditingId = emp ? emp.id : null;
            fillForm(emp);
            document.getElementById('empFormOverlay').style.display = 'flex';
            setTimeout(function () {
                var n = document.getElementById('empFormName');
                if (n) n.focus();
            }, 90);
        }
        function closeForm() {
            var ov = document.getElementById('empFormOverlay');
            if (ov) ov.style.display = 'none';
            formEditingId = null;
        }
        function saveForm() {
            var name = String(document.getElementById('empFormName').value || '').trim();
            var phone = String(document.getElementById('empFormPhone').value || '').trim();
            var role = document.getElementById('empFormRole').value || 'employee';
            var pin = String(document.getElementById('empFormPin').value || '').trim();
            var ctype = document.getElementById('empFormCommType').value || 'none';
            var cval = document.getElementById('empFormCommValue').value || '0';
            if (!name) { setFormErr('⚠️ أدخل اسم الموظف'); return; }
            if (pin && (pin.length < 4 || pin.length > 6 || !/^\d+$/.test(pin))) {
                setFormErr('⚠️ رمز PIN يجب أن يكون 4-6 أرقام');
                return;
            }
            var form = document.getElementById('employeeForm');
            if (!form || !document.getElementById('empName')) {
                setFormErr('⚠️ تعذر الوصول إلى نموذج الحفظ');
                return;
            }
            var editId = (formEditingId !== null && formEditingId !== undefined) ? String(formEditingId) : '';
            var wasEdit = !!editId;
            if (wasEdit && pin && hasBio(editId)) {
                try {
                    var bb = bioBridge();
                    if (bb && typeof bb.deleteBiometric === 'function') bb.deleteBiometric(editId);
                } catch (e) { }
                removeBioRecord(editId);
                notify('ℹ️ تغيّر PIN — أعد تسجيل البصمة للموظف');
            }
            document.getElementById('empId').value = editId;
            document.getElementById('empName').value = name;
            document.getElementById('empPhone').value = phone;
            document.getElementById('empCommissionType').value = ctype;
            document.getElementById('empCommissionValue').value = cval;
            document.getElementById('empRole').value = role;
            document.getElementById('empPin').value = pin;
            closeForm();
            try {
                form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            } catch (e) {
                try { form.dispatchEvent(new Event('submit')); } catch (e2) { }
            }
            setTimeout(function () {
                hydrate();
                renderModule();
                if (!wasEdit) {
                    var rows = document.querySelectorAll('.emp-row');
                    var last = rows[rows.length - 1];
                    if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
            }, 450);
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
            setTimeout(function () {
                var after = employeesList().map(function (e) { return String(e && e.id); });
                before.forEach(function (oldId) {
                    if (after.indexOf(oldId) === -1 && hasBio(oldId)) {
                        try {
                            var bb = bioBridge();
                            if (bb && typeof bb.deleteBiometric === 'function') bb.deleteBiometric(oldId);
                        } catch (e) { }
                        removeBioRecord(oldId);
                    }
                });
                renderModule();
                updateStartupBioButton();
            }, 520);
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
                            : '⚠️ رمز PIN غير صحيح — تبقّى ' + left + ' محاولات';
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
