package com.salesapp.manager;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** يعيد جدولة التنبيهات بعد إعادة تشغيل الجهاز أو تحديث التطبيق. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            Reminders.schedule(context);
        } catch (Throwable ignored) { }
        try {
            DailySummary.schedule(context);
        } catch (Throwable ignored) { }
        try {
            SyncManager.schedule(context);
        } catch (Throwable ignored) { }
    }
}
