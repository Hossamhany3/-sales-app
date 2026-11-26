package com.salesapp.manager;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Build;

public class SyncJobService extends JobService {
    @Override
    public boolean onStartJob(final JobParameters params) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try { SyncManager.runInBackground(getApplicationContext()); } catch (Throwable ignored) {}
                try { jobFinished(params, false); } catch (Throwable ignored) {}
            }
        }, "sales-sync-job").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
