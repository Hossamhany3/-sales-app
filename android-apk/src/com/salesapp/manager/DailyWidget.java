package com.salesapp.manager;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.util.Locale;

/**
 * وidget صغير على الشاشة الرئيسية يعرض ملخص السيولة والمتأخرين من بيانات الملخص
 * المحفوظة، مع احترام خيار إخفاء المبالغ. الضغط عليه يفتح التطبيق (بوابة PIN).
 */
public final class DailyWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        if (appWidgetIds == null) return;
        for (int id : appWidgetIds) updateOne(context, manager, id);
    }

    /** تحديث كل نسخ الحاجزة بعد حفظ الملخص. */
    static void refreshAll(Context context) {
        try {
            AppWidgetManager m = AppWidgetManager.getInstance(context);
            int[] ids = m.getAppWidgetIds(new ComponentName(context, DailyWidget.class));
            if (ids != null) for (int id : ids) updateOne(context, m, id);
        } catch (Throwable ignored) { }
    }

    private static void updateOne(Context context, AppWidgetManager manager, int id) {
        try {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_daily);
            JSONObject p = DailySummary.payload(context);
            String body;
            if (p == null) {
                body = "افتح التطبيق لعرض الملخص اليومي";
            } else if (p.optBoolean("hideAmounts", false)) {
                body = "الملخص جاهز — اضغط لفتح التطبيق";
            } else {
                double cash = p.optDouble("cash", Double.NaN);
                int late = p.optInt("lateCount", 0);
                String cashTxt = Double.isNaN(cash) ? "—" : String.format(Locale.US, "%,.2f", cash);
                body = "السيولة: " + cashTxt + " ج • متأخرون: " + late;
            }
            views.setTextViewText(R.id.widgetBody, body);

            Intent open = new Intent(context, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(context, 7905, open, flags);
            views.setOnClickPendingIntent(R.id.widgetRoot, pi);
            manager.updateAppWidget(id, views);
        } catch (Throwable ignored) { }
    }
}
