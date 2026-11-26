package com.salesapp.manager;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class SyncReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null) return;
        try { SyncManager.runInBackground(context.getApplicationContext()); } catch (Throwable ignored) {}
    }
}
