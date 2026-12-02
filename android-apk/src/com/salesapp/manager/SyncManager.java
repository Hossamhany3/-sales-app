package com.salesapp.manager;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Native background sync. Runs when app is closed via JobScheduler/AlarmManager.
 * Pushes outbox, pulls remote ops, applies simple array-store ops, uploads snapshots.
 */
public final class SyncManager {
    private static final String TAG = "SalesManager";
    public static final String ACTION_SYNC = "com.salesapp.manager.SYNC_NOW";
    private static final int JOB_ID = 9201;
    private static final int ALARM_REQ = 9202;
    private static final String OUTBOX_KEY = "syncOutbox";
    private static final String SNAPSHOT_KEY = "__lastSnapshotPushAtNative";
    private static final long SNAPSHOT_MIN_MS = 15 * 60 * 1000L;

    private static final Set<String> APPEND_ONLY = new HashSet<>();
    static {
        APPEND_ONLY.add("transactions");
        APPEND_ONLY.add("merchantSales");
        APPEND_ONLY.add("merchantPayments");
        APPEND_ONLY.add("merchantPurchases");
        APPEND_ONLY.add("merchantPaymentsOut");
        APPEND_ONLY.add("stockMovements");
        APPEND_ONLY.add("arabonSales");
    }

    private SyncManager() {}

    public static void schedule(Context ctx) {
        if (ctx == null) return;
        try { scheduleJob(ctx.getApplicationContext()); } catch (Throwable t) { Log.w(TAG, "scheduleJob failed", t); }
        try { scheduleAlarm(ctx.getApplicationContext()); } catch (Throwable t) { Log.w(TAG, "scheduleAlarm failed", t); }
    }

    private static void scheduleJob(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        ComponentName cn = new ComponentName(ctx, SyncJobService.class);
        JobInfo.Builder b = new JobInfo.Builder(JOB_ID, cn)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) b.setPeriodic(15 * 60 * 1000L, 5 * 60 * 1000L);
        else b.setPeriodic(15 * 60 * 1000L);
        js.schedule(b.build());
    }

    private static void scheduleAlarm(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(ctx, SyncReceiver.class).setAction(ACTION_SYNC);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, ALARM_REQ, i, flags);
        long interval = 15 * 60 * 1000L;
        long trigger = System.currentTimeMillis() + interval;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pi);
            else am.set(AlarmManager.RTC_WAKEUP, trigger, pi);
        } catch (Throwable t) { Log.w(TAG, "scheduleAlarm failed", t); }
    }

    public static void runInBackground(Context ctx) {
        if (ctx == null) return;
        final Context app = ctx.getApplicationContext();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try { syncOnce(app); } catch (Throwable t) { Log.w(TAG, "syncOnce failed", t); }
                try { schedule(app); } catch (Throwable ignored) {}
            }
        }, "sales-sync").start();
    }

    private static synchronized void syncOnce(Context ctx) throws Exception {
        StoreDb db = new StoreDb(ctx);
        try {
            if (!db.ready()) return;
            String enabled = db.get("syncEnabled");
            // الرمز يُقرأ من الخزنة المشفّرة أولاً. النسخة النصية القديمة
            // تُنقل مرة واحدة ثم تُمحى من قاعدة kv.
            String token = SecureStore.get(ctx, "syncToken");
            if (isEmpty(token)) {
                String legacyToken = db.get("syncToken");
                if (!isEmpty(legacyToken)) {
                    if (SecureStore.set(ctx, "syncToken", legacyToken)) db.remove("syncToken");
                    token = legacyToken;
                }
            }
            String baseUrl = db.get("syncUrl");
            if (!"1".equals(enabled) || isEmpty(token)) return;
            if (isEmpty(baseUrl)) baseUrl = "https://sales-manager-sync.hossamhany2842002.workers.dev";
            baseUrl = trimSlash(baseUrl);
            String deviceId = nz(db.get("syncDeviceId"));
            String role = nz(db.get("syncRole"), "member");
            int cursor = parseInt(db.get("syncCursor"), 0);

            // phase2: push and pull cursors are separate. The push response
            // carries a workspace-wide MAX(seq), not a per-device applied cursor.
            pushOutbox(db, baseUrl, token);
            cursor = pullAll(db, baseUrl, token, deviceId, role, cursor);
            db.set("syncCursor", String.valueOf(cursor));
            db.set("syncLastAt", nowIso());
            maybePushSnapshot(db, baseUrl, token, deviceId, role);
        } finally {
            try { db.close(); } catch (Throwable ignored) {}
        }
    }

    private static void pushOutbox(StoreDb db, String base, String token) throws Exception {
        JSONArray outbox = parseArray(db.get(OUTBOX_KEY));
        int guard = 0;
        while (outbox.length() > 0 && guard++ < 80) {
            int n = Math.min(100, outbox.length());
            JSONArray batch = new JSONArray();
            for (int i = 0; i < n; i++) {
                JSONObject op = outbox.optJSONObject(i);
                if (op == null) continue;
                JSONObject s = new JSONObject();
                s.put("opId", op.optString("opId"));
                s.put("store", op.optString("store"));
                s.put("entityId", op.optString("entityId"));
                s.put("kind", op.optString("kind", "upsert"));
                s.put("ts", op.optString("ts"));
                if (op.has("payload") && !op.isNull("payload")) s.put("payload", op.opt("payload"));
                else s.put("payload", JSONObject.NULL);
                batch.put(s);
            }
            JSONObject body = new JSONObject();
            body.put("ops", batch);
            JSONObject res = httpJson(base + "/api/ops", "POST", token, body);
            // phase2: only remove operations the server explicitly accepted.
            // The worker deduplicates by opId, so keeping a batch for retry is safe.
            int accepted = res.has("accepted") && !res.isNull("accepted") ? res.optInt("accepted", -1) : -1;
            // The server permanently rejects ops a member may not write (admin-only
            // stores, deleting financial records). Drop those instead of retrying
            // them forever; keep the rest of the batch for a retry.
            Set<String> rejectedIds = new HashSet<>();
            JSONArray rejectedList = res.optJSONArray("rejected");
            if (rejectedList != null) {
                for (int i = 0; i < rejectedList.length(); i++) {
                    JSONObject r = rejectedList.optJSONObject(i);
                    if (r != null) rejectedIds.add(r.optString("opId"));
                }
            }
            if (accepted != n) {
                int dropped = 0;
                JSONArray kept = new JSONArray();
                for (int i = 0; i < outbox.length(); i++) {
                    JSONObject op = outbox.optJSONObject(i);
                    String opId = op == null ? "" : op.optString("opId");
                    if (i < n && rejectedIds.contains(opId)) {
                        dropped++;
                        continue;
                    }
                    if (i < n && op != null) op.put("__phase2Attempts", op.optInt("__phase2Attempts", 0) + 1);
                    kept.put(op);
                }
                recordSyncFailure(db, "partial_accept", n, accepted);
                outbox = kept;
                db.set(OUTBOX_KEY, outbox.toString());
                if (dropped == 0) break;
                continue;
            }
            JSONArray remaining = new JSONArray();
            for (int i = n; i < outbox.length(); i++) remaining.put(outbox.opt(i));
            outbox = remaining;
            db.set(OUTBOX_KEY, outbox.toString());
        }
    }

    private static void recordSyncFailure(StoreDb db, String reason, int sent, int accepted) {
        try {
            JSONArray list = parseArray(db.get("syncFailures"));
            JSONObject item = new JSONObject();
            item.put("at", nowIso());
            item.put("reason", String.valueOf(reason));
            item.put("sent", sent);
            item.put("accepted", accepted);
            list.put(item);
            if (list.length() > 100) {
                JSONArray trimmed = new JSONArray();
                for (int i = list.length() - 100; i < list.length(); i++) trimmed.put(list.opt(i));
                list = trimmed;
            }
            db.set("syncFailures", list.toString());
        } catch (Throwable ignored) { }
    }

    private static int pullAll(StoreDb db, String base, String token, String deviceId, String role, int cursor) throws Exception {
        int guard = 0;
        boolean changed = false;
        while (guard++ < 80) {
            JSONObject page = httpJson(base + "/api/ops?since=" + cursor + "&limit=500", "GET", token, null);
            JSONArray ops = page.optJSONArray("ops");
            if (ops == null || ops.length() == 0) {
                cursor = page.optInt("cursor", cursor);
                break;
            }
            if (applyRemoteOps(db, ops, deviceId)) changed = true;
            cursor = page.optInt("cursor", cursor);
            if (ops.length() < 500) break;
        }
        if (changed) db.set("__nativeSyncAppliedAt", nowIso());
        return cursor;
    }

    private static boolean applyRemoteOps(StoreDb db, JSONArray ops, String selfDeviceId) {
        boolean any = false;
        for (int i = 0; i < ops.length(); i++) {
            JSONObject op = ops.optJSONObject(i);
            if (op == null) continue;
            String opDevice = op.optString("deviceId", "");
            if (!selfDeviceId.isEmpty() && selfDeviceId.equals(opDevice)) continue;
            String store = op.optString("store", "");
            if (store.isEmpty()) continue;
            // Only the role the server assigned counts; a payload flag must never
            // promote a device to admin.
            boolean admin = "admin".equals(op.optString("deviceRole", ""));
            String kind = op.optString("kind", "upsert");
            String entityId = String.valueOf(op.opt("entityId"));
            String ts = op.optString("ts", nowIso());

            String raw = db.get(store);
            if (raw == null) continue;
            raw = raw.trim();
            try {
                if (raw.startsWith("[")) {
                    JSONArray arr = new JSONArray(raw);
                    int idx = findIndexById(arr, entityId);
                    if ("delete".equals(kind)) {
                        if (idx < 0) continue;
                        if (APPEND_ONLY.contains(store) && !admin) continue;
                        JSONObject cur = arr.optJSONObject(idx);
                        if (!admin && cur != null && "admin".equals(cur.optString("__role", ""))) continue;
                        if (!admin && cur != null && tsCompare(cur.optString("__ts", ""), ts) > 0) continue;
                        arr = removeAt(arr, idx);
                        db.set(store, arr.toString());
                        any = true;
                    } else {
                        Object payloadObj = op.opt("payload");
                        if (!(payloadObj instanceof JSONObject)) continue;
                        JSONObject incoming = new JSONObject(((JSONObject) payloadObj).toString());
                        incoming.put("__ts", ts);
                        incoming.put("__dev", opDevice);
                        incoming.put("__role", admin ? "admin" : "member");
                        if (idx >= 0) {
                            JSONObject cur = arr.optJSONObject(idx);
                            if (APPEND_ONLY.contains(store) && !admin) continue;
                            if (!admin && cur != null && "admin".equals(cur.optString("__role", ""))) continue;
                            if (!admin && cur != null && tsCompare(cur.optString("__ts", ""), ts) > 0) continue;
                            arr.put(idx, incoming);
                        } else {
                            arr.put(incoming);
                        }
                        db.set(store, arr.toString());
                        any = true;
                    }
                } else if (raw.startsWith("{") && "__object__".equals(entityId)) {
                    JSONObject obj = new JSONObject(raw);
                    if ("upsert".equals(kind) && op.opt("payload") instanceof JSONObject) {
                        JSONObject incoming = (JSONObject) op.opt("payload");
                        String curTs = obj.optString("__ts", "");
                        if (!admin && "admin".equals(obj.optString("__role", ""))) continue;
                        if (!admin && tsCompare(curTs, ts) > 0) continue;
                        Iterator<String> it = incoming.keys();
                        while (it.hasNext()) { String k = it.next(); obj.put(k, incoming.opt(k)); }
                        obj.put("__ts", ts); obj.put("__dev", opDevice); obj.put("__role", admin ? "admin" : "member");
                        db.set(store, obj.toString());
                        any = true;
                    }
                }
            } catch (Throwable t) { Log.w(TAG, "apply op failed for " + store, t); }
        }
        return any;
    }

    private static void maybePushSnapshot(StoreDb db, String base, String token, String deviceId, String role) {
        try {
            // Full snapshots are an admin action: the dashboard shows them as data.
            if (!"admin".equals(role)) return;
            long last = parseLong(db.get(SNAPSHOT_KEY), 0L);
            if (System.currentTimeMillis() - last < SNAPSHOT_MIN_MS) return;
            JSONObject payload = new JSONObject();
            String[] stores = {"products","merchants","transactions","installments","msgTemplates","merchantSales","merchantPayments","merchantPurchases","merchantPaymentsOut","partners","accounts","stockMovements","arabonSales","employees","recurringExpenses","auditLog","expenseCategories","incomeCategories"};
            for (String s : stores) {
                String raw = db.get(s);
                if (raw == null) { payload.put(s, new JSONArray()); continue; }
                raw = raw.trim();
                if (raw.startsWith("[")) payload.put(s, new JSONArray(raw));
                else if (raw.startsWith("{")) payload.put(s, new JSONObject(raw));
                else payload.put(s, new JSONArray());
            }
            String oc = db.get("openingCapital");
            payload.put("openingCapital", oc == null ? 0 : parseDouble(oc, 0));
            payload.put("periodLockDate", db.get("periodLockDate"));
            JSONObject meta = new JSONObject();
            meta.put("at", nowIso()); meta.put("deviceId", deviceId); meta.put("role", role); meta.put("native", true);
            payload.put("__meta", meta);
            JSONObject body = new JSONObject();
            body.put("ts", nowIso()); body.put("kind", "full"); body.put("payload", payload);
            httpJson(base + "/api/snapshot", "POST", token, body);
            db.set(SNAPSHOT_KEY, String.valueOf(System.currentTimeMillis()));
        } catch (Throwable t) { Log.w(TAG, "snapshot upload failed", t); }
    }

    private static JSONObject httpJson(String urlStr, String method, String token, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestProperty("Accept", "application/json");
        if (!isEmpty(token)) c.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream os = c.getOutputStream();
            try { os.write(bytes); } finally { os.close(); }
        }
        int code = c.getResponseCode();
        InputStream is = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        String text = readAll(is);
        if (code < 200 || code >= 300) throw new RuntimeException("HTTP " + code + ": " + text);
        return isEmpty(text) ? new JSONObject() : new JSONObject(text);
    }

    private static String readAll(InputStream is) throws Exception {
        if (is == null) return "";
        BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line; while ((line = br.readLine()) != null) sb.append(line);
        br.close();
        return sb.toString();
    }

    private static JSONArray parseArray(String raw) {
        if (isEmpty(raw)) return new JSONArray();
        try { JSONArray a = new JSONArray(raw); return a; } catch (Throwable t) { return new JSONArray(); }
    }

    private static int findIndexById(JSONArray arr, String entityId) {
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            if (entityId.equals(String.valueOf(o.opt("id")))) return i;
        }
        return -1;
    }

    private static JSONArray removeAt(JSONArray arr, int idx) {
        JSONArray out = new JSONArray();
        for (int i = 0; i < arr.length(); i++) if (i != idx) out.put(arr.opt(i));
        return out;
    }

    private static int tsCompare(String a, String b) {
        if (a == null) a = ""; if (b == null) b = "";
        return a.compareTo(b);
    }

    private static boolean isEmpty(String s) { return s == null || s.trim().isEmpty() || "null".equals(s); }
    private static String nz(String s) { return s == null ? "" : s; }
    private static String nz(String s, String d) { return isEmpty(s) ? d : s; }
    private static String trimSlash(String s) { while (s.endsWith("/")) s = s.substring(0, s.length()-1); return s; }
    private static int parseInt(String s, int d) { try { return Integer.parseInt(String.valueOf(s).trim()); } catch (Throwable t) { return d; } }
    private static long parseLong(String s, long d) { try { return Long.parseLong(String.valueOf(s).trim()); } catch (Throwable t) { return d; } }
    private static double parseDouble(String s, double d) { try { return Double.parseDouble(String.valueOf(s).trim()); } catch (Throwable t) { return d; } }
    private static String nowIso() {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US);
        f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        return f.format(new java.util.Date());
    }
}
