package com.salesapp.manager;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** يستقبل موعد الملخص اليومي، ينشر الإشعار ثم يعيد جدولة اليوم التالي. */
public class DailySummaryReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            DailySummary.notifyNow(context);
        } catch (Throwable ignored) { }
        try {
            DailySummary.schedule(context);
        } catch (Throwable ignored) { }
    }
}
