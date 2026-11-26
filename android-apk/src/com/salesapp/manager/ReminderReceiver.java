package com.salesapp.manager;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** يستقبل موعد التنبيه اليومي ثم يعيد جدولة اليوم التالي. */
public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            Reminders.notifyIfDue(context);
        } catch (Throwable ignored) { }
        try {
            Reminders.schedule(context);
        } catch (Throwable ignored) { }
    }
}
