package com.salesapp.manager;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.net.URLEncoder;
import java.util.Calendar;

/**
 * ملخص يومي تلقائي: يُجدول تنبيهاً يومياً وينشر إشعاراً كاملاً بالنص المحفوظ،
 * مع زر يفتح واتساب والنص جاهز. يعمل حتى لو كان التطبيق مغلقاً.
 */
public final class DailySummary {

    static final String PREFS = "sales_daily_summary";
    static final String KEY_JSON = "summary_json";
    static final String CHANNEL_ID = "sales_daily_summary";
    static final int ALARM_ID = 7901;
    static final int NOTIFICATION_ID = 7902;
    static final int WA_REQUEST = 7903;

    private static final String TAG = "SalesManager";

    private DailySummary() { }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static JSONObject payload(Context context) {
        try {
            String raw = prefs(context).getString(KEY_JSON, "");
            if (raw == null || raw.trim().isEmpty()) return null;
            return new JSONObject(raw);
        } catch (Throwable t) {
            return null;
        }
    }

    /** يضبط موعد الملخص القادم (يومياً في الساعة المحددة) أو يلغيه. */
    static void schedule(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            Intent intent = new Intent(context, DailySummaryReceiver.class);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(context, ALARM_ID, intent, flags);

            JSONObject p = payload(context);
            if (p == null || !p.optBoolean("enabled", false)) {
                am.cancel(pi);
                return;
            }

            int hour = p.optInt("hour", 21);
            if (hour < 0 || hour > 23) hour = 21;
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
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "الملخص اليومي", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("ملخص مبيعات وتدفقات اليوم — إرسال تلقائي بدون تدخل");
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        } catch (Throwable ignored) { }
    }

    /** ينشر إشعار الملخص فوراً بالنص المخزَّن أثناء آخر مزامنة من التطبيق. */
    static void notifyNow(Context context) {
        try {
            JSONObject p = payload(context);
            if (p == null) return;
            DailyWidget.refreshAll(context);
            String text = p.optString("text", "");
            if (text == null || text.trim().isEmpty()) return;
            if (!Reminders.notificationsAllowed(context)) return;
            boolean hide = p.optBoolean("hideAmounts", false);
            if (hide) text = maskAmounts(text);

            ensureChannel(context);
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            String title = p.optString("title", "");
            if (title == null || title.trim().isEmpty()) {
                title = "الملخص اليومي — إدارة المشروع";
            }

            Intent open = new Intent(context, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent openPi = PendingIntent.getActivity(context, 0, open, flags);

            Notification.Builder b = new Notification.Builder(context)
                    .setSmallIcon(R.drawable.ic_stat_sales)
                    .setContentTitle(title)
                    .setContentText(headline(p, text, hide))
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setAutoCancel(true)
                    .setContentIntent(openPi);
            if (Build.VERSION.SDK_INT >= 26) b.setChannelId(CHANNEL_ID);
            if (Build.VERSION.SDK_INT >= 21) b.setColor(0xFF00E5FF);

            PendingIntent wa = whatsAppIntent(context, text, p.optString("recipient", ""));
            if (wa != null) {
                b.addAction(android.R.drawable.ic_menu_share, "📲 واتساب", wa);
            }
            b.addAction(android.R.drawable.ic_menu_view, "فتح التطبيق", openPi);

            nm.notify(NOTIFICATION_ID, b.build());
        } catch (Throwable t) {
            Log.e(TAG, "DailySummary.notifyNow failed", t);
        }
    }

    /** يفتح واتساب مباشرة بالنص المُعدّ — بدون إشعار (زر «إرسال ملخص الآن»). */
    static void openWhatsAppNow(Context context) {
        try {
            JSONObject p = payload(context);
            if (p == null) return;
            String text = p.optString("text", "");
            if (text == null || text.trim().isEmpty()) return;
            Intent wa = buildWhatsAppIntent(context, text, p.optString("recipient", ""));
            if (wa == null) return;
            wa.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(wa);
        } catch (Throwable t) {
            Log.e(TAG, "DailySummary.openWhatsAppNow failed", t);
        }
    }

    /** سطر الإشعار المطوي: أهم أرقام الملخص بدل تكرار العنوان. */
    private static String maskAmounts(String text) {
        try {
            // نُخفي أرقام المبالغ فقط (اللي بعدها «ج») ونترك التواريخ والعدادات مقروءة.
            return text.replaceAll("[0-9][0-9,.]*(?=\\s*ج)", "••••");
        } catch (Throwable t) {
            return text;
        }
    }

    private static String headline(JSONObject p, String text, boolean hide) {
        try {
            if (hide) return "الملخص اليومي جاهز — اضغط للعرض داخل التطبيق";
            double cash = p.optDouble("cash", Double.NaN);
            int late = p.optInt("lateCount", -1);
            if (!Double.isNaN(cash) && late >= 0) {
                java.text.NumberFormat nf = java.text.NumberFormat.getNumberInstance(java.util.Locale.US);
                nf.setMinimumFractionDigits(2);
                nf.setMaximumFractionDigits(2);
                return "السيولة: " + nf.format(cash) + " ج | متأخرون: " + late;
            }
        } catch (Throwable ignored) { }
        return firstLine(text);
    }

    private static String firstLine(String text) {
        try {
            String[] lines = text.split("\\r?\\n");
            for (String l : lines) {
                if (l != null && l.trim().length() > 0) return l.trim();
            }
        } catch (Throwable ignored) { }
        return text;
    }

    /**
     * يبني PendingIntent يفتح واتساب والنص جاهزاً. لا يمكن إتمام الإرسال داخل واتساب
     * آلياً من تطبيق طرف ثالث (سياسة واتساب)، لذلك نُجهّز الرسالة بالكامل ونترك
     * ضغطة الإرسال الأخيرة داخل واتساب.
     */
    private static PendingIntent whatsAppIntent(Context c, String text, String recipient) {
        try {
            Intent wa = buildWhatsAppIntent(c, text, recipient);
            if (wa == null) return null;
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            return PendingIntent.getActivity(c, WA_REQUEST, wa, flags);
        } catch (Throwable t) {
            return null;
        }
    }

    /**
     * يوحّد رقم واتساب: أرقام عربية → لاتينية، إضافة كود الدولة تلقائياً (مصر افتراضياً)،
     * وحذف صفر البداية، حتى يفتح واتساب المحادثة الصحيحة. يُرجع "" إذا كان الرقم غير صالح.
     */
    private static String normalizeWaNumber(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char ch = raw.charAt(i);
            if (ch >= '\u0660' && ch <= '\u0669') sb.append((char) ('0' + (ch - '\u0660')));
            else if (ch >= '\u06F0' && ch <= '\u06F9') sb.append((char) ('0' + (ch - '\u06F0')));
            else if (ch >= '0' && ch <= '9') sb.append(ch);
        }
        String d = sb.toString();
        if (d.length() == 0) return "";
        if (d.startsWith("00")) d = d.substring(2);
        if (d.length() == 0) return "";
        if (d.startsWith("0")) {
            String local = d.replaceFirst("^0+", "");
            if (local.length() == 0) return "";
            if (local.matches("1[0125]\\d{8}")) return "20" + local;
            if (local.matches("5\\d{8}")) return "966" + local;
            if (local.matches("[2-9]\\d{7,9}")) return "20" + local;
            return "";
        }
        if (d.matches("(20\\d{10}|966\\d{9}|971\\d{9}|965\\d{8}|968\\d{8}|974\\d{8}|973\\d{8}"
                + "|962\\d{9}|961\\d{7,8}|964\\d{10}|963\\d{9}|967\\d{9}|970\\d{9}|218\\d{9}"
                + "|216\\d{8}|213\\d{9}|212\\d{9}|249\\d{9}|222\\d{8}|90\\d{10}|44\\d{10}"
                + "|1\\d{10}|49\\d{10,11}|33\\d{9}|39\\d{9,10}|34\\d{9}|7\\d{10}|92\\d{10}"
                + "|91\\d{10}|60\\d{9,10}|62\\d{9,11}|234\\d{10}|254\\d{9})")) return d;
        if (d.matches("1[0125]\\d{8}")) return "20" + d;
        if (d.matches("5\\d{8}")) return "966" + d;
        if (d.length() >= 11 && d.length() <= 15) return d;
        if (d.length() >= 8 && d.length() <= 10) return "20" + d;
        return "";
    }

    /** يبني نية واتساب بالنص جاهزاً — تُستخدم للإشعار وللفتح المباشر. */
    private static Intent buildWhatsAppIntent(Context c, String text, String recipient) {
        try {
            String digits = normalizeWaNumber(recipient);
            Intent wa;
            if (digits.length() > 0) {
                String url = "https://wa.me/" + digits + "?text="
                        + URLEncoder.encode(text, "UTF-8").replace("+", "%20");
                wa = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            } else {
                wa = new Intent(Intent.ACTION_SEND);
                wa.setType("text/plain");
                wa.putExtra(Intent.EXTRA_TEXT, text);
                wa.putExtra(Intent.EXTRA_SUBJECT, "الملخص اليومي");
            }

            String pkg = null;
            try {
                c.getPackageManager().getPackageInfo("com.whatsapp", 0);
                pkg = "com.whatsapp";
            } catch (Throwable ignored) { }
            if (pkg == null) {
                try {
                    c.getPackageManager().getPackageInfo("com.whatsapp.w4b", 0);
                    pkg = "com.whatsapp.w4b";
                } catch (Throwable ignored2) { }
            }
            if (pkg != null) wa.setPackage(pkg);
            return wa;
        } catch (Throwable t) {
            return null;
        }
    }
}
