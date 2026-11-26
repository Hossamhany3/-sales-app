package com.salesapp.manager;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

/**
 * جدولة تنبيهات الأقساط لتعمل حتى لو كان التطبيق مغلقًا.
 * تعتمد على AlarmManager (بدون صلاحيات خاصة) + خدمة إشعارات النظام.
 */
public final class Reminders {

    static final String PREFS = "sales_reminders";
    static final String KEY_JSON = "alerts_json";
    static final String KEY_ENABLED = "alerts_enabled";
    static final String KEY_HOUR = "alerts_hour";

    static final String CHANNEL_ID = "sales_alerts";
    static final int ALARM_ID = 7801;
    static final int NOTIFICATION_ID = 7802;

    private Reminders() { }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static PendingIntent alarmIntent(Context context) {
        Intent intent = new Intent(context, ReminderReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, ALARM_ID, intent, flags);
    }

    /** يضبط موعد التنبيه القادم (يوميًا في الساعة المحددة) أو يلغيه. */
    static void schedule(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = alarmIntent(context);

            if (!prefs(context).getBoolean(KEY_ENABLED, false)) {
                am.cancel(pi);
                return;
            }

            int hour = prefs(context).getInt(KEY_HOUR, 9);
            if (hour < 0 || hour > 23) hour = 9;

            Calendar cal = Calendar.getInstance();
            cal.set(Calendar.HOUR_OF_DAY, hour);
            cal.set(Calendar.MINUTE, 0);
            cal.set(Calendar.SECOND, 0);
            cal.set(Calendar.MILLISECOND, 0);
            if (cal.getTimeInMillis() <= System.currentTimeMillis() + 5000L) {
                cal.add(Calendar.DAY_OF_YEAR, 1);
            }

            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), pi);
            } catch (Throwable t) {
                am.set(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), pi);
            }
        } catch (Throwable ignored) { }
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || nm.getNotificationChannel(CHANNEL_ID) != null) return;
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "تنبيهات الأقساط", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("تنبيهات الأقساط المتأخرة والقريبة من الاستحقاق");
            channel.enableVibration(true);
            nm.createNotificationChannel(channel);
        } catch (Throwable ignored) { }
    }

    static boolean notificationsAllowed(Context context) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && context.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm == null || nm.areNotificationsEnabled();
        } catch (Throwable t) {
            return false;
        }
    }

    private static PendingIntent openAppIntent(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, 0, intent, flags);
    }

    /** زر سريع يفتح صفحة الخزينة والمعاملات لتسجيل مصروف جديد. */
    private static PendingIntent openExpenseIntent(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("shortcut_action", "transactions");
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, 7904, intent, flags);
    }

    /** ينشر إشعارًا إذا كانت هناك أقساط متأخرة أو مستحقة اليوم/قريبًا. */
    static void notifyIfDue(Context context) {
        try {
            if (!prefs(context).getBoolean(KEY_ENABLED, false)) return;
            if (!notificationsAllowed(context)) return;

            String raw = prefs(context).getString(KEY_JSON, "");
            if (raw == null || raw.trim().isEmpty()) return;

            JSONObject payload = new JSONObject(raw);
            int late = payload.optInt("late", 0);
            int today = payload.optInt("today", 0);
            int soon = payload.optInt("soon", 0);
            if (late + today + soon <= 0) return;

            StringBuilder summary = new StringBuilder();
            if (late > 0) summary.append(late).append(" قسط متأخر");
            if (today > 0) {
                if (summary.length() > 0) summary.append(" • ");
                summary.append(today).append(" يستحق اليوم");
            }
            if (soon > 0) {
                if (summary.length() > 0) summary.append(" • ");
                summary.append(soon).append(" خلال 3 أيام");
            }

            StringBuilder body = new StringBuilder();
            JSONArray items = payload.optJSONArray("items");
            if (items != null) {
                for (int i = 0; i < items.length() && i < 6; i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    String t = item.optString("t", "");
                    String b = item.optString("b", "");
                    body.append("• ").append(t);
                    if (!b.isEmpty()) body.append(": ").append(b);
                    body.append('\n');
                }
            }
            if (body.length() == 0) body.append(summary);

            ensureChannel(context);
            PendingIntent pi = openAppIntent(context);
            Notification.Builder builder = new Notification.Builder(context)
                    .setSmallIcon(R.drawable.ic_stat_sales)
                    .setContentTitle("تنبيهات إدارة المشروع")
                    .setContentText(summary)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            if (Build.VERSION.SDK_INT >= 26) builder.setChannelId(CHANNEL_ID);
            if (Build.VERSION.SDK_INT >= 21) builder.setColor(0xFF00E5FF);
            builder.addAction(android.R.drawable.ic_menu_add, "➕ مصروف", openExpenseIntent(context));

            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFICATION_ID, builder.build());
        } catch (Throwable ignored) { }
    }
}
