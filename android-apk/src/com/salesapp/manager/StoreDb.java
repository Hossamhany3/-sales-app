package com.salesapp.manager;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * SQLite-backed key/value store used by the WebView localStorage shim.
 *
 * The first migration is intentionally a single kv table: app_fixed.html is
 * untouched and keeps calling localStorage, while bridge.js routes those
 * calls here.  Legacy WebView localStorage values are kept as a rollback
 * fallback and are never deleted by this class.
 */
final class StoreDb {
    private static final String TAG = "SalesManager";
    private static final String DB_NAME = "sales_store.db";
    private static final int DB_VERSION = 2;
    private static final String TABLE = "kv";
    private static final String CHUNK_TABLE = "kv_chunks";
    private static final String CHUNK_PREFIX = "__chunked_v1__:";
    private static final int CHUNK_LIMIT = 200000;
    private static final String PREFS = "salesapp";
    private static final String PREF_ENABLED = "dbUseEnabled";
    private static final String MARKER = "__sqlite_migrated_v1__";
    private static final String RECEIPT = "__sqlite_migration_receipt_v1__";

    private final Context context;
    private final Object lock = new Object();
    private final OpenHelper helper;
    private String initError;

    StoreDb(Context context) {
        this.context = context == null ? null : context.getApplicationContext();
        OpenHelper h = null;
        try {
            h = new OpenHelper(this.context);
            // Force table creation now. PRAGMAs are intentionally omitted:
            // execSQL() rejects statements that return rows, and the default
            // rollback journal is sufficient for this single kv table.
            h.getWritableDatabase();
        } catch (Throwable t) {
            initError = msg(t);
            Log.e(TAG, "StoreDb init failed: " + initError, t);
        }
        this.helper = h;
    }

    boolean ready() {
        synchronized (lock) {
            return helper != null && initError == null;
        }
    }

    boolean useEnabled() {
        try {
            if (context == null) return true;
            return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .getBoolean(PREF_ENABLED, true);
        } catch (Throwable t) {
            // Default remains enabled; an unreadable preference must not
            // silently switch the app back to stale WebView storage.
            return true;
        }
    }

    boolean setUseEnabled(boolean enabled) {
        try {
            if (context == null) return false;
            return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putBoolean(PREF_ENABLED, enabled).commit();
        } catch (Throwable t) {
            Log.e(TAG, "StoreDb.setUseEnabled failed", t);
            return false;
        }
    }

    String get(String key) {
        synchronized (lock) {
            if (!readyInternal()) return null;
            try {
                return value(helper.getReadableDatabase(), key == null ? "" : key);
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.get failed", t);
                return null;
            }
        }
    }

    boolean set(String key, String value) {
        synchronized (lock) {
            if (!readyInternal()) return false;
            try {
                putInternal(helper.getWritableDatabase(), key == null ? "" : key,
                        value == null ? "" : value, System.currentTimeMillis());
                return true;
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.set failed", t);
                return false;
            }
        }
    }

    boolean remove(String key) {
        synchronized (lock) {
            if (!readyInternal()) return false;
            try {
                String k = key == null ? "" : key;
                SQLiteDatabase db = helper.getWritableDatabase();
                db.delete(CHUNK_TABLE, "key=?", new String[]{k});
                db.delete(TABLE, "key=?", new String[]{k});
                return true;
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.remove failed", t);
                return false;
            }
        }
    }

    /** Clears user keys but keeps the migration marker and receipt. */
    boolean clear() {
        synchronized (lock) {
            if (!readyInternal()) return false;
            try {
                SQLiteDatabase db = helper.getWritableDatabase();
                db.delete(CHUNK_TABLE, "key NOT IN (?,?)", new String[]{MARKER, RECEIPT});
                db.delete(TABLE, "key NOT IN (?,?)", new String[]{MARKER, RECEIPT});
                return true;
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.clear failed", t);
                return false;
            }
        }
    }

    String keys() {
        synchronized (lock) {
            JSONArray out = new JSONArray();
            if (!readyInternal()) return out.toString();
            try {
                List<String> list = keyList(helper.getReadableDatabase(), true);
                for (String k : list) out.put(k);
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.keys failed", t);
            }
            return out.toString();
        }
    }

    String getAll() {
        synchronized (lock) {
            JSONObject out = new JSONObject();
            if (!readyInternal()) return out.toString();
            try {
                SQLiteDatabase db = helper.getReadableDatabase();
                // Read values one row at a time: a single rawQuery holding all
                // large JSON blobs can exceed the Cursor window and truncate.
                for (String k : keyList(db, true)) {
                    String v = value(db, k);
                    if (v != null) out.put(k, v);
                }
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.getAll failed", t);
            }
            return out.toString();
        }
    }

    /**
     * Replaces the whole kv table in one transaction. Used once by the JS
     * migration so a failed attempt leaves the previous state untouched.
     */
    String setBatch(String json) {
        synchronized (lock) {
            if (!readyInternal()) return batchResult(false, 0, 0, initError);
            SQLiteDatabase db = null;
            boolean inTx = false;
            try {
                JSONObject payload = new JSONObject(json == null ? "{}" : json);
                db = helper.getWritableDatabase();
                db.beginTransaction();
                inTx = true;
                db.execSQL("DELETE FROM " + TABLE);
                db.execSQL("DELETE FROM " + CHUNK_TABLE);
                long now = System.currentTimeMillis();
                Iterator<String> it = payload.keys();
                while (it.hasNext()) {
                    String key = it.next();
                    Object value = payload.get(key);
                    if (key == null) throw new IllegalArgumentException("null key");
                    if (value == null || value == JSONObject.NULL) {
                        throw new IllegalArgumentException("null value for " + key);
                    }
                    putInternal(db, key, String.valueOf(value), now);
                }
                db.setTransactionSuccessful();
                long checksum = checksum(db);
                int count = count(db);
                return batchResult(true, count, checksum, null);
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.setBatch failed", t);
                return batchResult(false, 0, 0, msg(t));
            } finally {
                if (db != null && inTx) {
                    try { db.endTransaction(); } catch (Throwable ignored) { }
                }
            }
        }
    }

    /**
     * Writes only the given keys in one transaction. Unlike setBatch it never
     * clears the table, so untouched keys stay intact. Returns the same
     * {ok,keyCount,checksum,error} shape as setBatch (checksum is 0 because
     * the caller does not need a full-table scan for a partial write).
     */
    String setMany(String json) {
        synchronized (lock) {
            if (!readyInternal()) return batchResult(false, 0, 0, initError);
            SQLiteDatabase db = null;
            boolean inTx = false;
            try {
                JSONObject payload = new JSONObject(json == null ? "{}" : json);
                db = helper.getWritableDatabase();
                db.beginTransaction();
                inTx = true;
                long now = System.currentTimeMillis();
                Iterator<String> it = payload.keys();
                int written = 0;
                while (it.hasNext()) {
                    String key = it.next();
                    Object value = payload.get(key);
                    if (key == null) throw new IllegalArgumentException("null key");
                    if (value == null || value == JSONObject.NULL) {
                        throw new IllegalArgumentException("null value for " + key);
                    }
                    putInternal(db, key, String.valueOf(value), now);
                    written++;
                }
                db.setTransactionSuccessful();
                return batchResult(true, written, 0, null);
            } catch (Throwable t) {
                Log.e(TAG, "StoreDb.setMany failed", t);
                return batchResult(false, 0, 0, msg(t));
            } finally {
                if (db != null && inTx) {
                    try { db.endTransaction(); } catch (Throwable ignored) { }
                }
            }
        }
    }

    String stats() {
        synchronized (lock) {
            JSONObject out = new JSONObject();
            boolean ok = readyInternal();
            try {
                out.put("ready", ok);
                out.put("enabled", useEnabled());
                if (ok) {
                    SQLiteDatabase db = helper.getReadableDatabase();
                    out.put("keyCount", count(db));
                    // Full checksum scans all values and can block WebView for seconds; skip in routine stats.
                    out.put("checksum", 0);
                } else {
                    out.put("keyCount", 0);
                    out.put("checksum", 0);
                }
                out.put("error", ok || initError == null ? JSONObject.NULL : initError);
            } catch (Throwable t) {
                try {
                    out.put("ready", false);
                    out.put("enabled", useEnabled());
                    out.put("keyCount", 0);
                    out.put("checksum", 0);
                    out.put("error", msg(t));
                } catch (Throwable ignored) { }
            }
            return out.toString();
        }
    }

    private boolean readyInternal() {
        return helper != null && initError == null;
    }

    private static int count(SQLiteDatabase db) {
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT COUNT(*) FROM " + TABLE, null);
            return c.moveToFirst() ? c.getInt(0) : 0;
        } catch (Throwable t) {
            return 0;
        } finally {
            close(c);
        }
    }

    /** Keys only, sorted; values are read separately to avoid Cursor limits. */
    private static List<String> keyList(SQLiteDatabase db, boolean userOnly) {
        List<String> out = new ArrayList<String>();
        Cursor c = null;
        try {
            if (userOnly) {
                c = db.rawQuery("SELECT key FROM " + TABLE
                        + " WHERE key NOT IN (?,?) ORDER BY key ASC",
                        new String[]{MARKER, RECEIPT});
            } else {
                c = db.rawQuery("SELECT key FROM " + TABLE + " ORDER BY key ASC", null);
            }
            while (c.moveToNext()) out.add(c.getString(0));
        } catch (Throwable t) {
            Log.e(TAG, "StoreDb.keyList failed", t);
        } finally {
            close(c);
        }
        return out;
    }

    private static String value(SQLiteDatabase db, String key) {
        String raw = rawValue(db, key);
        if (raw == null) return null;
        if (!raw.startsWith(CHUNK_PREFIX)) return raw;
        try {
            int count = Integer.parseInt(raw.substring(CHUNK_PREFIX.length()));
            if (count < 0 || count > 1000000) return null;
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < count; i++) {
                String part = chunk(db, key, i);
                if (part == null) return null;
                sb.append(part);
            }
            return sb.toString();
        } catch (Throwable t) {
            Log.e(TAG, "StoreDb.value chunks failed", t);
            return null;
        }
    }

    private static String rawValue(SQLiteDatabase db, String key) {
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT value FROM " + TABLE + " WHERE key=? LIMIT 1",
                    new String[]{key == null ? "" : key});
            return c.moveToFirst() ? c.getString(0) : null;
        } catch (Throwable t) {
            // Legacy unchunked rows larger than the Cursor window fail here.
            return null;
        } finally {
            close(c);
        }
    }

    private static String chunk(SQLiteDatabase db, String key, int index) {
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT chunk FROM " + CHUNK_TABLE
                            + " WHERE key=? AND idx=? LIMIT 1",
                    new String[]{key, String.valueOf(index)});
            return c.moveToFirst() ? c.getString(0) : null;
        } catch (Throwable t) {
            Log.e(TAG, "StoreDb.chunk failed", t);
            return null;
        } finally {
            close(c);
        }
    }

    /** Stores a value directly when small, or as bounded chunks when large. */
    private static void putInternal(SQLiteDatabase db, String key, String value, long now) {
        SQLiteStatement kvStmt = null;
        SQLiteStatement chunkStmt = null;
        try {
            db.delete(CHUNK_TABLE, "key=?", new String[]{key});
            kvStmt = db.compileStatement("INSERT OR REPLACE INTO " + TABLE
                    + "(key,value,updated_at) VALUES(?,?,?)");
            if (value.length() <= CHUNK_LIMIT) {
                kvStmt.bindString(1, key);
                kvStmt.bindString(2, value);
                kvStmt.bindLong(3, now);
                kvStmt.executeInsert();
                return;
            }
            int count = (value.length() + CHUNK_LIMIT - 1) / CHUNK_LIMIT;
            kvStmt.bindString(1, key);
            kvStmt.bindString(2, CHUNK_PREFIX + count);
            kvStmt.bindLong(3, now);
            kvStmt.executeInsert();

            chunkStmt = db.compileStatement("INSERT INTO " + CHUNK_TABLE
                    + "(key,idx,chunk) VALUES(?,?,?)");
            for (int i = 0; i < count; i++) {
                int from = i * CHUNK_LIMIT;
                int to = Math.min(from + CHUNK_LIMIT, value.length());
                chunkStmt.bindString(1, key);
                chunkStmt.bindLong(2, i);
                chunkStmt.bindString(3, value.substring(from, to));
                chunkStmt.executeInsert();
                chunkStmt.clearBindings();
            }
        } finally {
            close(kvStmt);
            close(chunkStmt);
        }
    }

    /** 32-bit FNV-1a over sorted key\0value\1 pairs; matches the JS shim. */
    private static long checksum(SQLiteDatabase db) {
        long h = 0x811c9dc5L;
        for (String key : keyList(db, false)) {
            String v = value(db, key);
            if (v == null) v = "";
            h = hash(h, key);
            h = hash(h, "\u0000");
            h = hash(h, v);
            h = hash(h, "\u0001");
        }
        return h & 0xffffffffL;
    }

    private static long hash(long h, String s) {
        byte[] bytes;
        try {
            bytes = s.getBytes("UTF-8");
        } catch (Throwable t) {
            bytes = s.getBytes();
        }
        for (byte b : bytes) {
            h = ((h ^ (b & 0xff)) * 0x01000193L) & 0xffffffffL;
        }
        return h;
    }

    private static String batchResult(boolean ok, int keyCount, long checksum, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", ok);
            o.put("keyCount", keyCount);
            o.put("checksum", checksum);
            o.put("error", error == null ? JSONObject.NULL : error);
            return o.toString();
        } catch (Throwable t) {
            return "{\"ok\":false,\"keyCount\":0,\"checksum\":0,\"error\":\"json_failed\"}";
        }
    }

    private static String msg(Throwable t) {
        if (t == null) return "";
        String m = t.getMessage();
        return (m == null || m.trim().isEmpty()) ? t.getClass().getSimpleName() : m;
    }

    private static void close(Cursor c) {
        if (c != null) {
            try { c.close(); } catch (Throwable ignored) { }
        }
    }

    private static void close(SQLiteStatement st) {
        if (st != null) {
            try { st.close(); } catch (Throwable ignored) { }
        }
    }

    public void close() {
        synchronized (lock) {
            if (helper != null) {
                try { helper.close(); } catch (Throwable ignored) { }
            }
        }
    }

    private static final class OpenHelper extends SQLiteOpenHelper {
        OpenHelper(Context context) {
            super(context, DB_NAME, null, DB_VERSION);
        }

        @Override
        public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE IF NOT EXISTS " + TABLE + " ("
                    + "key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
            createChunkTable(db);
        }

        @Override
        public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            if (oldVersion < 1) {
                onCreate(db);
            } else if (oldVersion < 2) {
                createChunkTable(db);
            }
        }

        private static void createChunkTable(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE IF NOT EXISTS " + CHUNK_TABLE + " ("
                    + "key TEXT NOT NULL, idx INTEGER NOT NULL, chunk TEXT NOT NULL, "
                    + "PRIMARY KEY(key, idx))");
        }
    }
}
