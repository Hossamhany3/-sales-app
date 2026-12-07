package com.salesapp.manager;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.biometrics.BiometricPrompt;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.DocumentsContract;
import android.provider.ContactsContract;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.ByteArrayOutputStream;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {

    private static final String TAG = "SalesManager";
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + ASSET_HOST + "/index.html";
    private static final String CHANNEL_ID = "sales_alerts";

    private static final int REQ_FILE = 1001;
    private static final int REQ_CAMERA = 1002;
    private static final int REQ_NOTIFICATIONS = 1003;
    private static final int REQ_STORAGE = 1004;
    private static final int REQ_FOLDER = 1005;
    private static final int REQ_CONTACT = 1006;
    private static final int REQ_CONTACTS_PERM = 1007;
    private boolean pendingContactPick = false;

    private WebView webView;
    private FrameLayout printHost;
    private StoreDb storeDb;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Executor uiExecutor = new Executor() {
        @Override
        public void execute(Runnable command) {
            ui.post(command);
        }
    };
    private final List<WebView> printViews = new ArrayList<WebView>();

    /* بصمة لكل موظف: مفتاح منفصل في AndroidKeyStore + PIN مشفّر في JS */
    private CancellationSignal activeBioCancellation;

    private ValueCallback<Uri[]> pendingFileCallback;
    private PermissionRequest pendingPermissionRequest;
    private boolean printDialogOpen = false;
    private boolean backPending = false;
    private long lastBackPress = 0L;

    /* قفل تلقائي بعد فترة عدم استخدام + فتح صفحة من اختصار أو إشعار */
    private final Runnable autoLockRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing()) return;
            evaluateJs("window.__lockNow && window.__lockNow();");
        }
    };

    private void scheduleAutoLock() {
        ui.removeCallbacks(autoLockRunnable);
        try {
            int minutes = 0;
            org.json.JSONObject p = DailySummary.payload(this);
            if (p != null) minutes = p.optInt("autoLockMinutes", 0);
            if (minutes > 0) ui.postDelayed(autoLockRunnable, minutes * 60L * 1000L);
        } catch (Throwable ignored) { }
    }

    private void handleShortcutIntent(Intent intent) {
        if (intent == null) return;
        String page = intent.getStringExtra("shortcut_action");
        if (page == null || page.trim().isEmpty()) return;
        final String target = page.trim();
        intent.removeExtra("shortcut_action");
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                evaluateJs("window.__navigateTo && window.__navigateTo("
                        + org.json.JSONObject.quote(target) + ");");
            }
        }, 1400);
    }

    private final Object fileLock = new Object();
    private File pendingFile;
    private OutputStream pendingStream;
    private String pendingName;
    private String pendingMime;
    private String pendingSub;
    private File waitingFile;
    private String waitingName;
    private String waitingMime;

    private int notifCounter = 1000;
    private FrameLayout rootLayout;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // DEBUG: enable WebView inspection (remove before release)
        WebView.setWebContentsDebuggingEnabled(true);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(0xFF070B14);

        printHost = new FrameLayout(this);
        rootLayout.addView(printHost, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = createWebView();

        setContentView(rootLayout);
        handleShortcutIntent(getIntent());
        scheduleAutoLock();

        // طلب الأذونات (Android 6+): تُطلب وقت التشغيل (وليس عند التثبيت)
        // نؤجّلها قليلاً لضمان جاهزية Activity
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                requestAppPermissions();
            }
        }, 1500);

        // ضمان إنشاء مجلد التطبيق (حتى قبل أي تصدير)
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                ensureAppFolder();
            }
        }, 3000);
    }

    private void requestAppPermissions() {
        try {
            java.util.List<String> perms = new java.util.ArrayList<String>();
            if (checkSelfPermission(Manifest.permission.CAMERA)
                    != PackageManager.PERMISSION_GRANTED) {
                perms.add(Manifest.permission.CAMERA);
            }
            if (checkSelfPermission(Manifest.permission.READ_CONTACTS)
                    != PackageManager.PERMISSION_GRANTED) {
                perms.add(Manifest.permission.READ_CONTACTS);
            }
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                perms.add("android.permission.POST_NOTIFICATIONS");
            }
            if (!perms.isEmpty()) {
                requestPermissions(perms.toArray(new String[0]), 1008);
            }
        } catch (Throwable ignored) { }
    }

    private void ensureAppFolder() {
        try {
            debugLog("ensureAppFolder called");
            // هل يوجد أي ملف في مجلد التطبيق؟
            boolean empty = true;
            if (Build.VERSION.SDK_INT >= 29) {
                android.database.Cursor c = getContentResolver().query(
                        MediaStore.Files.getContentUri("external"),
                        new String[]{MediaStore.MediaColumns._ID},
                        MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                        new String[]{"%/" + EXPORT_FOLDER + "/%"}, null);
                if (c != null) { empty = !c.moveToFirst(); c.close(); }
            } else {
                File dir = new File(Environment.getExternalStorageDirectory(), EXPORT_FOLDER);
                empty = (!dir.exists() || dir.listFiles() == null || dir.listFiles().length == 0);
            }
            if (empty) {
                File tmp = new File(getCacheDir(), "readme.txt");
                java.io.FileOutputStream fos = new java.io.FileOutputStream(tmp);
                fos.write(("مجلد بيانات تطبيق إدارة المبيعات\\n"
                        + "يحتوي على: نسخ احتياطية، مخزون، حركات، تقارير، أقساط، تصديرات.\\n"
                        + "لا تحذف هذا المجلد إلا إذا كنت متأكدًا.").getBytes("UTF-8"));
                fos.close();
                saveToDownloads(tmp, "README.txt", "text/plain", null, false);
            } else {
            }
        } catch (Throwable t) {
            Log.e(TAG, "ensureAppFolder failed", t);
        }
    }

    private WebView createWebView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(0xFF070B14);
        configureWebView(view);
        rootLayout.addView(view, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.loadUrl(START_URL);
        return view;
    }

    private void recreateWebView() {
        try {
            if (webView != null) {
                rootLayout.removeView(webView);
                webView.destroy();
            }
        } catch (Throwable ignored) { }
        webView = createWebView();
    }

    private void configureWebView(final WebView webView) {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // لا حاجة لوصول file:// داخل WebView: كل الأصول تُخدم من نطاق داخلي.
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setLoadsImagesAutomatically(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        // منع أي محتوى غير مشفر داخل الصفحة (حماية التوكن وبيانات المزامنة).
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= 26) {
            s.setSafeBrowsingEnabled(true);
        }

        try {
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        } catch (Throwable ignored) { }

        storeDb = new StoreDb(this);
        webView.addJavascriptInterface(new NativeBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ASSET_HOST.equals(uri.getHost())) {
                    return serveAsset(uri);
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if (ASSET_HOST.equals(uri.getHost())) return false;
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
                if (scheme.equals("http") || scheme.equals("https") || scheme.equals("mailto")
                        || scheme.equals("tel") || scheme.equals("sms") || scheme.equals("whatsapp")
                        || scheme.equals("geo") || scheme.equals("intent") || scheme.equals("market")) {
                    openExternalUrl(uri.toString());
                    return true;
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                Log.e(TAG, "WebView renderer gone");
                if (view == webView) {
                    recreateWebView();
                } else {
                    try {
                        printHost.removeView(view);
                        view.destroy();
                    } catch (Throwable ignored) { }
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        handleWebPermissionRequest(request);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams params) {
                return openFileChooser(filePathCallback, params);
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("تنبيه")
                        .setMessage(message)
                        .setPositiveButton("حسناً", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.confirm();
                            }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("تأكيد")
                        .setMessage(message)
                        .setPositiveButton("موافق", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm();
                            }
                        })
                        .setNegativeButton("إلغاء", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.cancel();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.cancel();
                            }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message)
                        .setView(input)
                        .setPositiveButton("موافق", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm(input.getText().toString());
                            }
                        })
                        .setNegativeButton("إلغاء", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.cancel();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.cancel();
                            }
                        })
                        .show();
                return true;
            }

            @Override
            public void onConsoleMessage(String message, int lineNumber, String sourceID) {
                Log.d(TAG, message + " (" + sourceID + ":" + lineNumber + ")");
            }
        });

        webView.setDownloadListener(new android.webkit.DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                if (url == null) return;
                if (url.startsWith("blob:")) {
                    // تتولى طبقة الجسر (bridge.js) حفظ ملفات blob
                    return;
                }
                if (url.startsWith("data:")) {
                    saveDataUri(url, null);
                    return;
                }
                openExternalUrl(url);
            }
        });
    }

    /* ============================ الأصول ============================ */

    private WebResourceResponse serveAsset(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        if (path.contains("..")) return notFound();

        try {
            String assetPath = "www" + path;
            InputStream is = getAssets().open(assetPath);
            String mime = guessMime(path);
            boolean text = isText(mime);
            WebResourceResponse response = new WebResourceResponse(mime, text ? "utf-8" : null, is);
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-cache");
            response.setResponseHeaders(headers);

            if (Build.VERSION.SDK_INT >= 21) {
                response.setStatusCodeAndReasonPhrase(200, "OK");
            }
            return response;
        } catch (IOException e) {
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        WebResourceResponse response = new WebResourceResponse(
                "text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        response.setStatusCodeAndReasonPhrase(404, "Not Found");
        return response;
    }

    private String readAsset(String name) throws IOException {
        InputStream is = getAssets().open(name);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = is.read(buffer)) != -1) out.write(buffer, 0, read);
        is.close();
        return new String(out.toByteArray(), "UTF-8");
    }

    private static boolean isText(String mime) {
        return mime.startsWith("text/")
                || mime.contains("json")
                || mime.contains("javascript")
                || mime.contains("xml")
                || mime.contains("svg");
    }

    private static String guessMime(String path) {
        int dot = path.lastIndexOf('.');
        String ext = dot >= 0 ? path.substring(dot + 1).toLowerCase() : "";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (mime != null) return mime;
        if (ext.equals("woff2")) return "font/woff2";
        if (ext.equals("woff")) return "font/woff";
        if (ext.equals("ttf")) return "font/ttf";
        if (ext.equals("json")) return "application/json";
        if (ext.equals("webmanifest")) return "application/manifest+json";
        if (ext.equals("js")) return "application/javascript";
        if (ext.equals("css")) return "text/css";
        if (ext.equals("html")) return "text/html";
        if (ext.equals("svg")) return "image/svg+xml";
        if (ext.equals("png")) return "image/png";
        if (ext.equals("ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    /* ======================= الأذونات والكاميرا ======================= */

    private void handleWebPermissionRequest(PermissionRequest request) {
        boolean wantsCamera = false;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) wantsCamera = true;
        }
        if (!wantsCamera) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.getResources());
        } else {
            pendingPermissionRequest = request;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA) {
            if (pendingPermissionRequest != null) {
                boolean granted = grantResults.length > 0
                        && grantResults[0] == PackageManager.PERMISSION_GRANTED;
                try {
                    if (granted) pendingPermissionRequest.grant(pendingPermissionRequest.getResources());
                    else pendingPermissionRequest.deny();
                } catch (Throwable ignored) { }
                pendingPermissionRequest = null;
            }
        } else if (requestCode == REQ_NOTIFICATIONS) {
            boolean granted = notificationPermissionGranted();
            sendNotifPermissionResult(granted);
        } else if (requestCode == REQ_CONTACTS_PERM) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted && pendingContactPick) {
                pendingContactPick = false;
                String ft = pendingFormType;
                pendingFormType = null;
                pickContact(ft);
            } else {
                pendingContactPick = false;
                toast("لم يتم منح صلاحية جهات الاتصال");
                evaluateJs("if (window.__contactCancelled) window.__contactCancelled();");
            }
        } else if (requestCode == REQ_STORAGE) {
            if (waitingFile != null) {
                File f = waitingFile;
                String n = waitingName;
                String m = waitingMime;
                waitingFile = null;
                waitingName = null;
                waitingMime = null;
                waitingSub = null;
                boolean granted = grantResults.length > 0
                        && grantResults[0] == PackageManager.PERMISSION_GRANTED;
                if (granted) saveToDownloads(f, n, m, waitingSub, false);
                else {
                    toast("لم يتم منح إذن التخزين — تعذر حفظ الملف");
                    if (f != null) f.delete();
                }
            }
        }
    }

    /* ============================ الطباعة ============================ */

    private void printHtml(final String html, final String title) {
        if (html == null || html.trim().isEmpty()) {
            toast("لا يوجد محتوى للطباعة");
            return;
        }
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    final WebView pv = new WebView(MainActivity.this);
                    pv.setBackgroundColor(Color.WHITE);
                    WebSettings ps = pv.getSettings();
                    ps.setJavaScriptEnabled(true);
                    ps.setDomStorageEnabled(true);
                    ps.setAllowFileAccess(false);
                    ps.setLoadWithOverviewMode(false);
                    ps.setUseWideViewPort(false);

                    pv.setLayoutParams(new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                    printHost.addView(pv);
                    // خارج الشاشة لكنه مُقاس ومرسوم (شرط عمل الطباعة)
                    pv.setTranslationX(-30000f);
                    printViews.add(pv);

                    // نُبقي آخر نسختين فقط لتوفير الذاكرة
                    while (printViews.size() > 2) {
                        WebView old = printViews.remove(0);
                        try {
                            printHost.removeView(old);
                            old.destroy();
                        } catch (Throwable ignored) { }
                    }

                    pv.setWebViewClient(new WebViewClient() {
                        // نسمح لنسخة الطباعة بتحميل أصول التطبيق (خط Cairo، الصور، ...)
                        // وإلا فستفشل روابط appassets داخل WebView الطباعة المنفصل.
                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                            Uri uri = request.getUrl();
                            if (uri != null && ASSET_HOST.equals(uri.getHost())) return serveAsset(uri);
                            return null;
                        }

                        @Override
                        public void onPageFinished(WebView view, String url) {
                            view.postDelayed(new Runnable() {
                                @Override
                                public void run() {
                                    startPrintJob(pv, title);
                                }
                            }, 700);
                        }
                    });
                    pv.loadDataWithBaseURL(START_URL, html, "text/html", "UTF-8", null);
                } catch (Throwable t) {
                    Log.e(TAG, "printHtml failed", t);
                    toast("تعذر بدء الطباعة");
                }
            }
        });
    }

    private void startPrintJob(WebView view, String title) {
        try {
            String job = (title == null || title.trim().isEmpty()) ? "طباعة" : title.trim();
            PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(job);
            pm.print(job, adapter, new PrintAttributes.Builder().build());
            printDialogOpen = true;
        } catch (Throwable t) {
            Log.e(TAG, "startPrintJob failed", t);
            toast("تعذر بدء الطباعة");
        }
    }

    @Override
    public void onUserInteraction() {
        super.onUserInteraction();
        scheduleAutoLock();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShortcutIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        try { Reminders.schedule(this); } catch (Throwable ignored) { }
        try { DailySummary.schedule(this); } catch (Throwable ignored) { }
        try { SyncManager.schedule(this); } catch (Throwable ignored) { }
        handleShortcutIntent(getIntent());
        scheduleAutoLock();
        if (printDialogOpen) {
            printDialogOpen = false;
            ui.postDelayed(new Runnable() {
                @Override
                public void run() {
                    evaluateJs("window.__nativePrintDone && window.__nativePrintDone();");
                }
            }, 300);
        }
    }

    /* ============================ التنزيلات ============================ */

    private void saveDataUri(String dataUri, String name) {
        try {
            int comma = dataUri.indexOf(',');
            if (comma < 0) return;
            String meta = dataUri.substring(0, comma);
            String payload = dataUri.substring(comma + 1);
            String mime = "application/octet-stream";
            if (meta.startsWith("data:") && meta.length() > 5) {
                int semi = meta.indexOf(';', 5);
                mime = semi > 5 ? meta.substring(5, semi) : meta.substring(5);
            }
            byte[] bytes;
            if (meta.toLowerCase().contains(";base64")) {
                bytes = Base64.decode(payload, Base64.DEFAULT);
            } else {
                bytes = Uri.decode(payload).getBytes("UTF-8");
            }
            File tmp = new File(getCacheDir(), "dl_" + System.currentTimeMillis() + ".tmp");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(bytes);
            fos.close();
            saveToDownloads(tmp, name != null ? name : "file", mime,
                    subFolderFor(name, mime), false);
        } catch (Throwable t) {
            Log.e(TAG, "saveDataUri failed", t);
            toast("تعذر حفظ الملف");
        }
    }

    private static final String EXPORT_FOLDER = "إدارة المبيعات";

    private String waitingSub = null;

    private void saveToDownloads(final File src, final String name, final String mime) {
        saveToDownloads(src, name, mime, null, false);
    }

    private void saveToDownloads(final File src, final String name, final String mime,
                                 final String subFolder, final boolean silent) {
        if (src == null || !src.exists()) {
            if (!silent) toast("تعذر إنشاء الملف");
            return;
        }
        final String safeName = safeFileName(name, mime);
        final String safeMime = (mime == null || mime.trim().isEmpty())
                ? "application/octet-stream" : mime;
        // مجلد مستقل في جذر التخزين (خارج Download): Documents/إدارة المبيعات/...
        // (Documents دليل قياسي مدعوم على Android 10+؛ fallback إلى Download إن فشل)
        final String relSuffix = EXPORT_FOLDER
                + (subFolder == null || subFolder.trim().isEmpty() ? "" : "/" + subFolder.trim());
        final boolean useDocs = (Build.VERSION.SDK_INT >= 29);
        String relativePath = (useDocs ? "Documents/" : "") + relSuffix;
        final String shownPath = (useDocs ? "Documents/" : "") + relSuffix;

        try {
            if (Build.VERSION.SDK_INT >= 29) {
                deleteExistingDownload(relativePath, safeName);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = null;
                // attempt 1: with IS_PENDING
                try {
                    uri = getContentResolver().insert(MediaStore.Files.getContentUri("external"), values);
                } catch (Throwable t) {
                    debugLog("insert (IS_PENDING) threw: " + t);
                }
                debugLog("saveToDownloads attempt1 (IS_PENDING) uri=" + uri + " path=" + relativePath);
                // attempt 2: without IS_PENDING
                if (uri == null) {
                    ContentValues v2 = new ContentValues();
                    v2.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    v2.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    v2.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
                    try {
                        uri = getContentResolver().insert(MediaStore.Files.getContentUri("external"), v2);
                        debugLog("saveToDownloads attempt2 (no IS_PENDING) uri=" + uri);
                        if (uri != null) values = v2;
                    } catch (Throwable t) {
                        debugLog("insert (no IS_PENDING) threw: " + t);
                    }
                }
                // attempt 3: Download/ prefix
                if (uri == null) {
                    String fbPath = "Download/" + relSuffix;
                    ContentValues fb = new ContentValues();
                    fb.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    fb.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    fb.put(MediaStore.MediaColumns.RELATIVE_PATH, fbPath);
                    try {
                        uri = getContentResolver().insert(MediaStore.Files.getContentUri("external"), fb);
                        debugLog("saveToDownloads attempt3 (Download/) uri=" + uri);
                        if (uri != null) { values = fb; relativePath = fbPath; }
                    } catch (Throwable t) {
                        debugLog("insert (Download/) threw: " + t);
                    }
                }
                // attempt 4: MediaStore.Downloads collection
                if (uri == null) {
                    ContentValues dv = new ContentValues();
                    dv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    dv.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    dv.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/" + EXPORT_FOLDER + (subFolder == null || subFolder.trim().isEmpty() ? "" : "/" + subFolder.trim()));
                    try {
                        uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, dv);
                        debugLog("saveToDownloads attempt4 (Downloads coll) uri=" + uri);
                        if (uri != null) { values = dv; relativePath = "Download/" + EXPORT_FOLDER + (subFolder == null || subFolder.trim().isEmpty() ? "" : "/" + subFolder.trim()); }
                    } catch (Throwable t) {
                        debugLog("insert (Downloads coll) threw: " + t);
                    }
                }
                if (uri == null) {
                    if (!silent) toast("تعذر حفظ الملف — تحقق من الصلاحية/المساحة");
                    src.delete();
                    return;
                }
                OutputStream os = getContentResolver().openOutputStream(uri);
                copyFile(src, os);
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContentResolver().update(uri, values, null, null);
                if (!silent) {
                    toast("تم حفظ الملف في: " + relativePath + "/" + safeName);
                    notifyFileSaved(uri, safeName, safeMime);
                }
                src.delete();
            } else {
                if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
                    if (silent) { src.delete(); return; }
                    waitingFile = src;
                    waitingName = safeName;
                    waitingMime = safeMime;
                    waitingSub = subFolder;
                    requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
                    return;
                }
                File dir = new File(Environment.getExternalStorageDirectory(),
                        EXPORT_FOLDER + (subFolder == null || subFolder.trim().isEmpty()
                                ? "" : "/" + subFolder.trim()));
                if (!dir.exists()) dir.mkdirs();
                File dest = uniqueFile(dir, safeName);
                FileOutputStream fos = new FileOutputStream(dest);
                copyFile(src, fos);
                MediaScannerConnection.scanFile(this,
                        new String[]{dest.getAbsolutePath()}, new String[]{safeMime}, null);
                if (!silent) toast("تم حفظ الملف في: " + shownPath + "/" + dest.getName());
                src.delete();
            }
        } catch (Throwable t) {
            Log.e(TAG, "saveToDownloads failed", t);
            if (!silent) toast("تعذر حفظ الملف في التنزيلات");
            src.delete();
        }
    }

    private void deleteExistingDownload(String relativePath, String displayName) {
        try {
            String sel = MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ? AND "
                    + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
            getContentResolver().delete(MediaStore.Files.getContentUri("external"), sel,
                    new String[]{relativePath + "%", displayName});
        } catch (Throwable ignored) { }
    }

    private static void copyFile(File src, OutputStream os) throws IOException {
        InputStream is = new java.io.FileInputStream(src);
        byte[] buffer = new byte[16384];
        int read;
        while ((read = is.read(buffer)) != -1) os.write(buffer, 0, read);
        is.close();
        if (os != null) {
            os.flush();
            os.close();
        }
    }

    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        if (!file.exists()) return file;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        int i = 1;
        while (file.exists()) {
            file = new File(dir, base + " (" + i + ")" + ext);
            i++;
        }
        return file;
    }

    private static String subFolderFor(String name, String mime) {
        String n = (name == null ? "" : name).toLowerCase();
        String m = (mime == null ? "" : mime).toLowerCase();
        if (n.contains("نسخة") || n.contains("backup")) return "نسخ احتياطية";
        if (n.contains("مخزون") || n.contains("products")) return "مخزون";
        if (n.contains("حركات") || n.contains("transactions")) return "حركات";
        if (n.contains("تقرير") || n.contains("report") || n.contains("كشف") || n.contains("income") || n.contains("daily")) return "تقارير";
        if (n.contains("أقساط") || n.contains("installment")) return "أقساط";
        if (m.contains("csv")) return "تصديرات";
        if (m.contains("json")) return "نسخ احتياطية";
        return null;
    }

    private static String safeFileName(String name, String mime) {
        String n = name == null ? "" : name.trim();
        if (n.isEmpty()) n = "file";
        n = n.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]", "_");
        if (!n.matches(".*\\.[A-Za-z0-9]{1,6}$")) {
            String ext = "";
            if (mime != null) {
                String m = mime.toLowerCase();
                if (m.contains("csv")) ext = ".csv";
                else if (m.contains("json")) ext = ".json";
                else if (m.contains("excel") || m.contains("spreadsheet")) ext = ".xls";
                else if (m.contains("pdf")) ext = ".pdf";
                else if (m.contains("plain")) ext = ".txt";
            }
            n = n + ext;
        }
        if (n.length() > 120) {
            int dot = n.lastIndexOf('.');
            String ext = dot > 0 ? n.substring(dot) : "";
            n = n.substring(0, Math.min(100, n.length())) + ext;
        }
        return n;
    }

    /* ============================ الإشعارات ============================ */

    private boolean notificationPermissionGranted() {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            return nm == null || nm.areNotificationsEnabled();
        } catch (Throwable t) {
            return false;
        }
    }

    private String notificationPermissionState() {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                return "default";
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && !nm.areNotificationsEnabled()) return "denied";
            return "granted";
        } catch (Throwable t) {
            return "denied";
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFICATIONS);
        } else {
            sendNotifPermissionResult(notificationPermissionGranted());
        }
    }

    private void sendNotifPermissionResult(final boolean granted) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                evaluateJs("window.__notifPermissionResult && window.__notifPermissionResult(" + granted + ");");
            }
        });
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID, "تنبيهات الأقساط", NotificationManager.IMPORTANCE_HIGH);
                channel.setDescription("تنبيهات الأقساط المتأخرة والقريبة من الاستحقاق");
                channel.enableVibration(true);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void showNotification(String title, String body, String tag) {
        if (!notificationPermissionGranted()) return;
        try {
            ensureNotificationChannel();
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            Intent intent = new Intent(this, MainActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 0, intent, flags);

            Notification.Builder builder = new Notification.Builder(this)
                    .setSmallIcon(R.drawable.ic_stat_sales)
                    .setContentTitle(title == null ? "تنبيه" : title)
                    .setContentText(body == null ? "" : body)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body));
            if (Build.VERSION.SDK_INT >= 26) builder.setChannelId(CHANNEL_ID);
            if (Build.VERSION.SDK_INT >= 21) builder.setColor(0xFF00E5FF);

            int id = notifCounter++;
            String useTag = (tag == null || tag.trim().isEmpty()) ? null : tag;
            if (useTag == null) nm.notify(id, builder.build());
            else nm.notify(useTag, id, builder.build());
        } catch (Throwable t) {
            Log.e(TAG, "showNotification failed", t);
        }
    }

    /* ===================== النسخ الاحتياطي التلقائي ===================== */

    @JavascriptInterface
    public void saveAutoBackup(final String json) {
        if (json == null || json.trim().isEmpty() || json.length() > 20000000) return;
        try {
            java.text.SimpleDateFormat fmt =
                    new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US);
            String name = "backup-" + fmt.format(new java.util.Date()) + ".json";

            File dir = new File(getCacheDir(), "autobackup");
            if (!dir.exists()) dir.mkdirs();
            File tmp = new File(dir, name);
            java.io.FileOutputStream fos = new java.io.FileOutputStream(tmp);
            fos.write(json.getBytes("UTF-8"));
            fos.close();

            saveToDownloads(tmp, name, "application/json", "نسخ احتياطية", true);
            pruneOldBackups();
        } catch (Throwable t) {
            Log.e(TAG, "saveAutoBackup failed", t);
        }
    }

    private void pruneOldBackups() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                String relative = "%/" + EXPORT_FOLDER + "/نسخ احتياطية%";
                String[] projection = new String[]{
                        MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME};
                String sel = MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?";
                android.database.Cursor cursor = getContentResolver().query(
                        MediaStore.Files.getContentUri("external"), projection, sel,
                        new String[]{relative + "%"}, null);
                if (cursor == null) return;
                java.util.List<Long> toDelete = new java.util.ArrayList<Long>();
                java.util.List<String> names = new java.util.ArrayList<String>();
                while (cursor.moveToNext()) {
                    long id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID));
                    String n = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME));
                    toDelete.add(id);
                    names.add(n);
                }
                cursor.close();
                // keep newest 14 by name (dates sort lexicographically)
                java.util.List<Integer> idx = new java.util.ArrayList<Integer>();
                for (int i = 0; i < names.size(); i++) idx.add(i);
                java.util.Collections.sort(idx, new java.util.Comparator<Integer>() {
                    public int compare(Integer a, Integer b) {
                        return names.get(b).compareTo(names.get(a));
                    }
                });
                java.util.Set<Long> keep = new java.util.HashSet<Long>();
                for (int i = 0; i < Math.min(14, idx.size()); i++) keep.add(toDelete.get(idx.get(i)));
                for (int i = 0; i < toDelete.size(); i++) {
                    if (!keep.contains(toDelete.get(i))) {
                        try {
                            getContentResolver().delete(
                                    android.content.ContentUris.withAppendedId(
                                            MediaStore.Files.getContentUri("external"), toDelete.get(i)),
                                    null, null);
                        } catch (Throwable ignored) { }
                    }
                }
            } else {
                File dir = new File(Environment.getExternalStorageDirectory(),
                        EXPORT_FOLDER + "/نسخ احتياطية");
                if (!dir.exists() || !dir.isDirectory()) return;
                File[] files = dir.listFiles();
                if (files == null) return;
                java.util.Arrays.sort(files, new java.util.Comparator<File>() {
                    public int compare(File a, File b) {
                        return b.getName().compareTo(a.getName());
                    }
                });
                int keep = 0;
                for (File f : files) {
                    if (!f.getName().startsWith("backup-")) continue;
                    if (keep < 14) { keep++; continue; }
                    try { f.delete(); } catch (Throwable ignored) { }
                }
            }
        } catch (Throwable t) {
            Log.e(TAG, "pruneOldBackups failed", t);
        }
    }

    /* ===================== إشعار حفظ/تصدير ملف ===================== */

    private void notifyFileSaved(Uri uri, String name, String mime) {
        if (uri == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            ensureNotificationChannel();
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, (mime == null || mime.trim().isEmpty())
                    ? "application/octet-stream" : mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 0, view, flags);

            Notification.Builder builder = new Notification.Builder(this)
                    .setSmallIcon(R.drawable.ic_stat_sales)
                    .setContentTitle("تم حفظ الملف")
                    .setContentText(name == null ? "" : name)
                    .setStyle(new Notification.BigTextStyle().bigText(
                            "تم حفظ الملف في: إدارة المبيعات/" + (name == null ? "" : name)))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            if (Build.VERSION.SDK_INT >= 26) builder.setChannelId(CHANNEL_ID);
            if (Build.VERSION.SDK_INT >= 21) builder.setColor(0xFF00E5FF);

            int id = 9000 + (notifCounter++ % 1000);
            nm.notify("file_" + id, id, builder.build());
        } catch (Throwable t) {
            Log.e(TAG, "notifyFileSaved failed", t);
        }
    }

    /* ===================== تنبيهات الأقساط (خلفية) ===================== */

    @JavascriptInterface
    public void setAlerts(String json, boolean enabled, int hour) {
        try {
            getSharedPreferences(Reminders.PREFS, MODE_PRIVATE).edit()
                    .putString(Reminders.KEY_JSON, (json == null ? "" : json))
                    .putBoolean(Reminders.KEY_ENABLED, enabled)
                    .putInt(Reminders.KEY_HOUR, (hour >= 0 && hour <= 23) ? hour : 9)
                    .apply();
            Reminders.schedule(this);
        } catch (Throwable t) {
            Log.e(TAG, "setAlerts failed", t);
        }
    }

    /* ===================== مجلد Google Drive (SAF) ===================== */

    private android.content.SharedPreferences appPrefs() {
        return getSharedPreferences("salesapp", MODE_PRIVATE);
    }

    @JavascriptInterface
    public void pickDriveFolder() {
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(Intent.createChooser(intent, "اختر مجلداً في Google Drive"),
                            REQ_FOLDER);
                } catch (Throwable t) {
                    toast("تعذر فتح مدير الملفات");
                }
            }
        });
    }

    @JavascriptInterface
    public boolean hasDriveFolder() {
        try {
            String u = appPrefs().getString("drive_folder_uri", "");
            return u != null && !u.trim().isEmpty();
        } catch (Throwable t) { return false; }
    }

    @JavascriptInterface
    public String getDriveFolderName() {
        try {
            String u = appPrefs().getString("drive_folder_uri", "");
            if (u == null || u.trim().isEmpty()) return "";
            return Uri.parse(u).getLastPathSegment();
        } catch (Throwable t) { return ""; }
    }

    @JavascriptInterface
    public void clearDriveFolder() {
        try {
            String u = appPrefs().getString("drive_folder_uri", "");
            if (u != null && !u.trim().isEmpty()) {
                try {
                    getContentResolver().releasePersistableUriPermission(Uri.parse(u),
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } catch (Throwable ignored) { }
            }
            appPrefs().edit().remove("drive_folder_uri").apply();
        } catch (Throwable ignored) { }
    }

    @JavascriptInterface
    public boolean saveToDriveFolder(final String json, final String name) {
        if (json == null || json.trim().isEmpty()) return false;
        String uriStr = appPrefs().getString("drive_folder_uri", "");
        if (uriStr == null || uriStr.trim().isEmpty()) return false;
        try {
            Uri tree = Uri.parse(uriStr);
            Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree,
                    DocumentsContract.getTreeDocumentId(tree));

            String safeName = (name == null || name.trim().isEmpty()) ? "backup.json" : name.trim();
            deleteDriveChild(tree, safeName);

            Uri fileUri = DocumentsContract.createDocument(getContentResolver(), parent,
                    "application/json", safeName);
            if (fileUri == null) return false;
            OutputStream os = getContentResolver().openOutputStream(fileUri, "w");
            if (os == null) return false;
            os.write(json.getBytes("UTF-8"));
            os.flush();
            os.close();

            pruneDriveFolder(tree);
            return true;
        } catch (Throwable t) {
            Log.e(TAG, "saveToDriveFolder failed", t);
            return false;
        }
    }

    @JavascriptInterface
    public String readLatestFromDriveFolder() {
        String uriStr = appPrefs().getString("drive_folder_uri", "");
        if (uriStr == null || uriStr.trim().isEmpty()) return null;
        try {
            Uri tree = Uri.parse(uriStr);
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree,
                    DocumentsContract.getTreeDocumentId(tree));
            String[] cols = new String[]{
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME};
            android.database.Cursor c = getContentResolver().query(childrenUri, cols, null, null,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED + " DESC");
            if (c == null) return null;
            String latestName = null;
            while (c.moveToNext()) {
                String nm = c.getString(1);
                if (nm != null && nm.startsWith("backup-") && nm.endsWith(".json")
                        || (nm != null && nm.equals("sales_app_sync.json"))) {
                    latestName = nm;
                    break;
                }
            }
            c.close();
            if (latestName == null) return null;

            Uri fileUri = findDriveChild(tree, latestName);
            if (fileUri == null) return null;
            InputStream is = getContentResolver().openInputStream(fileUri);
            if (is == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int r;
            while ((r = is.read(buf)) != -1) out.write(buf, 0, r);
            is.close();
            return new String(out.toByteArray(), "UTF-8");
        } catch (Throwable t) {
            Log.e(TAG, "readLatestFromDriveFolder failed", t);
            return null;
        }
    }

    private void deleteDriveChild(Uri tree, String name) {
        try {
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree,
                    DocumentsContract.getTreeDocumentId(tree));
            String[] cols = new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME};
            android.database.Cursor c = getContentResolver().query(childrenUri, cols, null, null, null);
            if (c == null) return;
            while (c.moveToNext()) {
                if (name.equals(c.getString(1))) {
                    Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0));
                    DocumentsContract.deleteDocument(getContentResolver(), child);
                }
            }
            c.close();
        } catch (Throwable ignored) { }
    }

    private Uri findDriveChild(Uri tree, String name) {
        try {
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree,
                    DocumentsContract.getTreeDocumentId(tree));
            String[] cols = new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME};
            android.database.Cursor c = getContentResolver().query(childrenUri, cols, null, null, null);
            if (c == null) return null;
            Uri result = null;
            while (c.moveToNext()) {
                if (name.equals(c.getString(1))) {
                    result = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0));
                    break;
                }
            }
            c.close();
            return result;
        } catch (Throwable ignored) { return null; }
    }

    private void pruneDriveFolder(Uri tree) {
        try {
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree,
                    DocumentsContract.getTreeDocumentId(tree));
            String[] cols = new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME};
            android.database.Cursor c = getContentResolver().query(childrenUri, cols, null, null, null);
            if (c == null) return;
            java.util.List<String[]> rows = new java.util.ArrayList<String[]>();
            while (c.moveToNext()) {
                rows.add(new String[]{c.getString(0), c.getString(1)});
            }
            c.close();
            // keep newest 20 backup files
            java.util.List<String[]> backups = new java.util.ArrayList<String[]>();
            for (String[] r : rows) {
                if (r[1] != null && (r[1].startsWith("backup-") || r[1].equals("sales_app_sync.json"))) {
                    backups.add(r);
                }
            }
            if (backups.size() <= 20) return;
            java.util.Collections.sort(backups, new java.util.Comparator<String[]>() {
                public int compare(String[] a, String[] b) {
                    return (b[1] == null ? "" : b[1]).compareTo(a[1] == null ? "" : a[1]);
                }
            });
            for (int i = 20; i < backups.size(); i++) {
                try {
                    Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, backups.get(i)[0]);
                    DocumentsContract.deleteDocument(getContentResolver(), child);
                } catch (Throwable ignored) { }
            }
        } catch (Throwable ignored) { }
    }

    /* ===================== جهات الاتصال (Contact Picker) ===================== */

    private String pendingFormType = null;

    @JavascriptInterface
    public void pickContact(final String formType) {
        pendingFormType = (formType == null ? "none" : formType);
        debugLog("pickContact() called; formType=" + pendingFormType + " perm=" + (checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED));
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (checkSelfPermission(Manifest.permission.READ_CONTACTS)
                            != PackageManager.PERMISSION_GRANTED) {
                        debugLog("requesting READ_CONTACTS permission");
                        pendingContactPick = true;
                        requestPermissions(new String[]{Manifest.permission.READ_CONTACTS}, REQ_CONTACTS_PERM);
                        return;
                    }
                    // نختار من Phone.CONTENT_URI (أكثر موثوقية من Contacts.CONTENT_URI)
                    Intent intent = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
                    debugLog("startActivityForResult Phone.CONTENT_URI");
                    startActivityForResult(intent, REQ_CONTACT);
                } catch (Throwable t) {
                    Log.e(TAG, "pickContact failed", t);
                    debugLog("pickContact FAILED: " + t);
                    toast("تعذر فتح جهات الاتصال");
                    evaluateJs("if (window.__contactCancelled) window.__contactCancelled();");
                }
            }
        });
    }

    private void handleContactResult(int resultCode, Intent data) {
        debugLog("handleContactResult resultCode=" + resultCode + " data=" + data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            debugLog("cancelled or no data");
            evaluateJs("if (window.__contactCancelled) window.__contactCancelled();");
            return;
        }
        try {
            Uri contactUri = data.getData();
            debugLog("Contact picked URI: " + contactUri);

            String name = "";
            String contactId = null;
            java.util.List<String> phones = new java.util.ArrayList<String>();

            // Strategy 1: pick from Phone.CONTENT_URI — query the picked row directly
            try {
                android.database.Cursor c = getContentResolver().query(contactUri,
                        new String[]{ContactsContract.CommonDataKinds.Phone.NUMBER,
                                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME},
                        null, null, null);
                if (c != null) {
                    if (c.moveToFirst()) {
                        int numIdx = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                        int idIdx = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.CONTACT_ID);
                        int nameIdx = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                        if (numIdx >= 0) {
                            String num = c.getString(numIdx);
                            if (num != null && !num.trim().isEmpty()) phones.add(num.trim());
                        }
                        if (idIdx >= 0) contactId = c.getString(idIdx);
                        if (nameIdx >= 0) name = c.getString(nameIdx);
                    }
                    c.close();
                }
            } catch (Throwable t) {
                Log.e(TAG, "Strategy1 failed", t);
            }

            // Strategy 2: if no name, query Contacts by contactId
            if ((name == null || name.trim().isEmpty()) && contactId != null) {
                try {
                    android.database.Cursor cc = getContentResolver().query(
                            ContactsContract.Contacts.CONTENT_URI,
                            new String[]{ContactsContract.Contacts.DISPLAY_NAME},
                            ContactsContract.Contacts._ID + " = ?",
                            new String[]{contactId}, null);
                    if (cc != null && cc.moveToFirst()) {
                        int nIdx = cc.getColumnIndex(ContactsContract.Contacts.DISPLAY_NAME);
                        if (nIdx >= 0) name = cc.getString(nIdx);
                        cc.close();
                    }
                } catch (Throwable ignored) { }
            }

            // Strategy 3: if no phones, query all phones for this contact
            if (phones.isEmpty() && contactId != null) {
                try {
                    android.database.Cursor pc = getContentResolver().query(
                            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                            new String[]{ContactsContract.CommonDataKinds.Phone.NUMBER},
                            ContactsContract.CommonDataKinds.Phone.CONTACT_ID + " = ?",
                            new String[]{contactId}, null);
                    if (pc != null) {
                        int numIdx = pc.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                        while (pc.moveToNext()) {
                            if (numIdx >= 0) {
                                String num = pc.getString(numIdx);
                                if (num != null && !num.trim().isEmpty()) phones.add(num.trim());
                            }
                        }
                        pc.close();
                    }
                } catch (Throwable ignored) { }
            }

            // Strategy 4: if still no name/phones, query the picked URI as a contact
            if ((name == null || name.trim().isEmpty()) && phones.isEmpty()) {
                try {
                    android.database.Cursor c2 = getContentResolver().query(contactUri,
                            new String[]{ContactsContract.Contacts.DISPLAY_NAME,
                                    ContactsContract.Contacts._ID},
                            null, null, null);
                    if (c2 != null && c2.moveToFirst()) {
                        int nIdx = c2.getColumnIndex(ContactsContract.Contacts.DISPLAY_NAME);
                        int idIdx = c2.getColumnIndex(ContactsContract.Contacts._ID);
                        if (nIdx >= 0) name = c2.getString(nIdx);
                        if (idIdx >= 0 && contactId == null) contactId = c2.getString(idIdx);
                        c2.close();
                    }
                } catch (Throwable ignored) { }
            }

            if (name == null) name = "";

            debugLog("RESULT name=" + name + " phones=" + phones.size() + " contactId=" + contactId);

            // Strategy 5: if contactId known but no phones, try lookup URI
            if (phones.isEmpty() && contactId != null) {
                try {
                    Uri lookupUri = ContactsContract.Contacts.getLookupUri(
                            getContentResolver(), Uri.withAppendedPath(ContactsContract.Contacts.CONTENT_URI, contactId));
                    if (lookupUri != null) {
                        android.database.Cursor lc = getContentResolver().query(
                                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                                new String[]{ContactsContract.CommonDataKinds.Phone.NUMBER},
                                ContactsContract.CommonDataKinds.Phone.CONTACT_ID + " = ?",
                                new String[]{contactId}, null);
                        if (lc != null) {
                            int numIdx = lc.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                            while (lc.moveToNext()) {
                                if (numIdx >= 0) {
                                    String num = lc.getString(numIdx);
                                    if (num != null && !num.trim().isEmpty()) phones.add(num.trim());
                                }
                            }
                            lc.close();
                        }
                    }
                } catch (Throwable ignored) { }
            }

            // نملأ حقول النموذج مباشرة فقط عندما يأتي الطلب من زر نموذج معروف؛
            // أما طلبات navigator.contacts فتُعاد بياناتها لصفحة الويب لتتولى هي التعبئة.
            String ft = (pendingFormType == null ? "none" : pendingFormType);
            pendingFormType = null;
            if (ft.equals("inst") || ft.equals("arabon")) {
                String nameField = ft.equals("arabon") ? "arabonName" : "instName";
                String phoneField = ft.equals("arabon") ? "arabonPhone" : "instPhone";

                // Fill name
                evaluateJs("var _ne=document.getElementById('" + nameField + "'); if(_ne) _ne.value=" + org.json.JSONObject.quote(name == null ? "" : name) + ";");

                // Fill phone: if 1 phone, direct; if multiple, use JS modal
                if (phones.size() <= 1) {
                    String ph = phones.isEmpty() ? "" : phones.get(0);
                    evaluateJs("var _pe=document.getElementById('" + phoneField + "'); if(_pe) _pe.value=" + org.json.JSONObject.quote(ph) + ";");
                } else {
                    // Build JSON array of phones
                    org.json.JSONArray telArr = new org.json.JSONArray();
                    for (String p : phones) telArr.put(p);
                    evaluateJs("if (window.__fillContactPhone) window.__fillContactPhone('" + phoneField + "', " + org.json.JSONObject.quote(telArr.toString()) + ");");
                }
            }
            // build JSON
            org.json.JSONArray telArr = new org.json.JSONArray();
            for (String p : phones) telArr.put(p);
            // تمرير name و phones كوسائط منفصلة (تجنب JSON متداخل)
            String js = "if (window.__contactPicked) window.__contactPicked("
                    + org.json.JSONObject.quote(name == null ? "" : name) + ", "
                    + org.json.JSONObject.quote(telArr.toString()) + ");";
            evaluateJs(js);
        } catch (Throwable t) {
            Log.e(TAG, "handleContactResult failed", t);
            evaluateJs("if (window.__contactCancelled) window.__contactCancelled();");
        }
    }

    /* ========================== أدوات مساعدة ========================== */

    private void toast(final String message) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void debugLog(final String msg) {
        // Write to /sdcard so we can pull it (app folder may not exist yet)
        try {
            File f = new File(Environment.getExternalStorageDirectory(), "salesmanager_debug.log");
            java.io.FileWriter fw = new java.io.FileWriter(f, true);
            fw.write(new java.text.SimpleDateFormat("HH:mm:ss.SSS", java.util.Locale.US).format(new java.util.Date())
                    + " | " + msg + "\\n");
            fw.close();
        } catch (Throwable ignored) { }
        Log.d(TAG, msg);
    }

    private String safeShareName(String name, String mime) {
        String n = name == null ? "" : name.trim();
        n = n.replaceAll("[\\\\/:*?\"<>|\r\n\t]", "_");
        if (n.isEmpty()) n = "statement";
        boolean hasExt = n.matches("(?i).+\\.(png|jpg|jpeg|webp|pdf)$");
        if (!hasExt) {
            String ext = "png";
            if (mime != null) {
                if (mime.toLowerCase().contains("jpeg")) ext = "jpg";
                else if (mime.toLowerCase().contains("webp")) ext = "webp";
                else if (mime.toLowerCase().contains("pdf")) ext = "pdf";
            }
            n = n + "." + ext;
        }
        return n;
    }

    private void evaluateJs(String code) {
        if (webView == null) return;
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    webView.evaluateJavascript(code, null);
                } catch (Throwable ignored) { }
            }
        });
    }

    private void openExternalUrl(String url) {
        try {
            Uri parsed = url == null ? null : Uri.parse(url);
            String host = parsed == null || parsed.getHost() == null
                    ? "" : parsed.getHost().toLowerCase();
            if (host.endsWith("accounts.google.com")) {
                showDriveLimitation();
                return;
            }
            Intent intent;
            if (url != null && url.startsWith("intent:")) {
                intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
            } else {
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Throwable t) {
            toast("لا يوجد تطبيق لفتح هذا الرابط");
        }
    }

    private void showDriveLimitation() {
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    new AlertDialog.Builder(MainActivity.this)
                            .setTitle("الربط بحساب Google")
                            .setMessage("ربط Google Drive يعمل فقط عندما يكون التطبيق مستضافاً على نطاق إنترنت مسجَّل في Google Cloud.\n\n"
                                    + "داخل تطبيق الأندرويد استخدم:\n"
                                    + "• النسخة الاحتياطية المحلية (تصدير/استيراد ملف JSON)\n"
                                    + "• أو زر المشاركة لحفظ النسخة على Drive من تطبيق Google Drive\n\n"
                                    + "جميع بياناتك محفوظة على الجهاز ولا تتأثر.")
                            .setPositiveButton("حسناً", null)
                            .show();
                } catch (Throwable ignored) { }
            }
        });
    }

    private boolean openFileChooser(final ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(null);
        }
        pendingFileCallback = callback;
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            // نعرض كل الملفات حتى لا يختفي ملف النسخة الاحتياطية بسبب نوع MIME
            intent.setType("*/*");
            if (params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            startActivityForResult(Intent.createChooser(intent, "اختر ملفاً"), REQ_FILE);
            return true;
        } catch (Throwable t) {
            pendingFileCallback = null;
            toast("تعذر فتح مدير الملفات");
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_CONTACT) {
            handleContactResult(resultCode, data);
            return;
        }
        if (requestCode == REQ_FOLDER) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri uri = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    appPrefs().edit().putString("drive_folder_uri", uri.toString()).apply();
                    toast("تم ربط مجلد Google Drive بنجاح");
                    evaluateJs("if (window.__driveFolderChanged) window.__driveFolderChanged();");
                } catch (Throwable t) {
                    toast("تعذر حفظ صلاحية المجلد");
                }
            }
            return;
        }
        if (requestCode == REQ_FILE) {
            if (pendingFileCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            pendingFileCallback.onReceiveValue(results);
            pendingFileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        if (backPending) return;
        backPending = true;
        try {
            webView.evaluateJavascript(
                    "(function(){try{return !!(window.__nativeBack && window.__nativeBack());}catch(e){return false;}})()",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String value) {
                            backPending = false;
                            if (!"true".equals(value)) {
                                if (webView.canGoBack()) {
                                    webView.goBack();
                                } else {
                                    confirmExit();
                                }
                            }
                        }
                    });
        } catch (Throwable t) {
            backPending = false;
            confirmExit();
        }
    }

    private void confirmExit() {
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2200) {
            killApp();
        } else {
            lastBackPress = now;
            toast("اضغط زر الرجوع مرة أخرى للخروج");
        }
    }

    private void killApp() {
        try {
            finishAffinity();
        } catch (Throwable ignored) {
            try { finish(); } catch (Throwable ignored2) { }
        }
        try {
            android.os.Process.killProcess(android.os.Process.myPid());
        } catch (Throwable ignored) { }
        try {
            System.exit(0);
        } catch (Throwable ignored) { }
    }

    @Override
    protected void onDestroy() {
        for (WebView pv : printViews) {
            try {
                printHost.removeView(pv);
                pv.destroy();
            } catch (Throwable ignored) { }
        }
        printViews.clear();
        if (webView != null) {
            try {
                webView.loadUrl("about:blank");
                webView.destroy();
            } catch (Throwable ignored) { }
            webView = null;
        }
        super.onDestroy();
    }

    /* ================= بصمة الموظفين (مفتاح لكل موظف) ================= */

    private String bioAlias(String employeeId) {
        String id = String.valueOf(employeeId == null ? "" : employeeId).trim();
        id = id.replaceAll("[^A-Za-z0-9_-]", "_");
        if (id.length() > 64) id = Integer.toHexString(id.hashCode());
        return "sales_bio_" + id;
    }

    private String jsq(String s) {
        return org.json.JSONObject.quote(s == null ? "" : s);
    }

    private void bioCall(String fn, String a, String b, String c) {
        evaluateJs("window." + fn + " && window." + fn + "("
                + jsq(a) + "," + jsq(b) + "," + jsq(c) + ");");
    }

    private void bioError(String code, String message) {
        bioCall("__bioError", code, message, "");
    }

    private boolean bioHardwareAvailable() {
        try {
            PackageManager pm = getPackageManager();
            if (Build.VERSION.SDK_INT >= 28) {
                return pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)
                        || pm.hasSystemFeature("android.hardware.face")
                        || pm.hasSystemFeature("android.hardware.iris");
            }
            return pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT);
        } catch (Throwable t) {
            return false;
        }
    }

    private KeyStore bioKeyStore() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        return ks;
    }

    private void ensureBioKey(KeyStore ks, String alias) throws Exception {
        if (ks.containsAlias(alias)) return;
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationValidityDurationSeconds(-1)
                .setInvalidatedByBiometricEnrollment(true)
                .build();
        javax.crypto.KeyGenerator kg = javax.crypto.KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(spec);
        kg.generateKey();
    }

    private void deleteBioKey(String employeeId) {
        try {
            KeyStore ks = bioKeyStore();
            String alias = bioAlias(employeeId);
            if (ks.containsAlias(alias)) ks.deleteEntry(alias);
        } catch (Throwable ignored) { }
    }

    private Cipher bioCipher(int mode, KeyStore ks, String alias, String ivB64) throws Exception {
        Cipher c = Cipher.getInstance(KeyProperties.KEY_ALGORITHM_AES + "/"
                + KeyProperties.BLOCK_MODE_GCM + "/"
                + KeyProperties.ENCRYPTION_PADDING_NONE);
        SecretKey key = (SecretKey) ks.getKey(alias, null);
        if (key == null) throw new IllegalStateException("missing biometric key");
        if (mode == Cipher.DECRYPT_MODE) {
            byte[] iv = Base64.decode(ivB64 == null ? "" : ivB64, Base64.NO_WRAP);
            c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        } else {
            c.init(Cipher.ENCRYPT_MODE, key);
        }
        return c;
    }

    private String bioErrorText(int code, CharSequence fallback) {
        String raw = fallback == null ? "" : fallback.toString();
        if (code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED
                || code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED) return "أُلغي طلب البصمة";
        if (code == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT
                || code == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT)
            return "البصمة مغلقة مؤقتاً — جرّب PIN أو أعد المحاولة لاحقاً";
        if (code == BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS) return "لا توجد بصمة مسجّلة على الجهاز — سجّل بصمة من إعدادات الهاتف";
        if (code == BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT
                || code == BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE)
            return "حسّاس البصمة غير متاح على هذا الجهاز";
        if (code == BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT) return "انتهت مهلة البصمة — حاول مرة أخرى";
        return raw.isEmpty() ? "تعذرت قراءة البصمة" : raw;
    }

    private void runBioPrompt(String title, String subtitle, Cipher cipher, final String employeeId,
                              final String payload, final boolean enrolling) {
        if (activeBioCancellation != null) {
            try { activeBioCancellation.cancel(); } catch (Throwable ignored) { }
        }
        activeBioCancellation = new CancellationSignal();
        BiometricPrompt prompt = new BiometricPrompt.Builder(MainActivity.this)
                .setTitle(title)
                .setSubtitle(subtitle)
                .setDescription(enrolling
                        ? "سيُحفظ PIN الموظف مشفّراً داخل الجهاز."
                        : "أكّد البصمة لتسجيل الدخول باسم هذا الموظف.")
                .setNegativeButton("إلغاء", uiExecutor, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        bioError("CANCELLED", "أُلغي طلب البصمة");
                    }
                })
                .build();
        prompt.authenticate(new BiometricPrompt.CryptoObject(cipher), activeBioCancellation,
                uiExecutor, new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        activeBioCancellation = null;
                        try {
                            Cipher authCipher = cipher;
                            if (result != null && result.getCryptoObject() != null
                                    && result.getCryptoObject().getCipher() != null) {
                                authCipher = result.getCryptoObject().getCipher();
                            }
                            if (enrolling) {
                                byte[] encrypted = authCipher.doFinal(payload.getBytes("UTF-8"));
                                String iv = Base64.encodeToString(authCipher.getIV(), Base64.NO_WRAP);
                                String data = Base64.encodeToString(encrypted, Base64.NO_WRAP);
                                bioCall("__bioEnrollOk", employeeId, iv, data);
                            } else {
                                byte[] encrypted = Base64.decode(payload, Base64.NO_WRAP);
                                String pin = new String(authCipher.doFinal(encrypted), "UTF-8");
                                bioCall("__bioAuthOk", employeeId, pin, "");
                            }
                        } catch (Throwable t) {
                            Log.e(TAG, "biometric crypto failed", t);
                            bioError("REENROLL", "البصمة تغيّرت على الجهاز — أعد تسجيل البصمة للموظف");
                        }
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, CharSequence errString) {
                        activeBioCancellation = null;
                        String code = (errorCode == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT
                                || errorCode == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT) ? "LOCKOUT"
                                : (errorCode == BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS) ? "NO_BIOMETRICS"
                                : (errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED
                                    || errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED) ? "CANCELLED"
                                : "BIOMETRIC_ERROR";
                        bioError(code, bioErrorText(errorCode, errString));
                    }

                    @Override
                    public void onAuthenticationFailed() {
                        // لا نُبلغ فوراً: البصمة قد تُرفض مرة ثم تنجح في المحاولة التالية
                    }
                });
    }

    /* ============================ الجسر JS ============================ */

    private class NativeBridge {

        @JavascriptInterface
        public void printHtml(String html, String title) {
            MainActivity.this.printHtml(html, title);
        }

        @JavascriptInterface
        public void openExternal(String url) {
            if (url == null || url.trim().isEmpty()) return;
            openExternalUrl(url.trim());
        }

        /**
         * يشارك ملفاً (صورة كشف حساب) مع واتساب كمرفق.
         * الملصق base64 يُحفظ في cache/share ويُشارك عبر content:// ثم نفتح شات الرقم.
         */
        @JavascriptInterface
        public boolean shareFileToWhatsApp(String base64Data, String fileName, String mime, String phone, String caption) {
            try {
                if (base64Data == null || base64Data.trim().isEmpty()) return false;
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (bytes == null || bytes.length == 0) return false;
                String type = (mime == null || mime.trim().isEmpty()) ? "image/png" : mime.trim();
                File dir = ShareProvider.shareDir(MainActivity.this);
                if (!dir.exists() && !dir.mkdirs()) return false;
                // تنظيف النسخ القديمة حتى لا يتضخم الكاش
                File[] old = dir.listFiles();
                if (old != null) {
                    long now = System.currentTimeMillis();
                    for (File f : old) {
                        if (f.isFile() && now - f.lastModified() > 6L * 60 * 60 * 1000) f.delete();
                    }
                }
                String name = safeShareName(fileName, type);
                File out = new File(dir, name);
                FileOutputStream fos = new FileOutputStream(out);
                fos.write(bytes);
                fos.close();
                Uri uri = new Uri.Builder().scheme("content")
                        .authority(ShareProvider.AUTHORITY).appendPath(name).build();

                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(type);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                if (caption != null && !caption.trim().isEmpty()) {
                    send.putExtra(Intent.EXTRA_TEXT, caption.trim());
                }
                String digits = phone == null ? "" : phone.replaceAll("[^0-9]", "");
                if (!digits.isEmpty()) send.putExtra("jid", digits + "@s.whatsapp.net");
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                PackageManager pm = getPackageManager();
                Intent wa = new Intent(send);
                wa.setPackage("com.whatsapp");
                Intent business = new Intent(send);
                business.setPackage("com.whatsapp.w4b");
                final Intent target;
                if (pm.resolveActivity(wa, 0) != null) {
                    target = wa;
                } else if (pm.resolveActivity(business, 0) != null) {
                    target = business;
                } else {
                    target = Intent.createChooser(send, "مشاركة كشف الحساب");
                }
                target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            startActivity(target);
                        } catch (Throwable t) {
                            Log.e(TAG, "share startActivity failed", t);
                            toast("تعذر فتح واتساب لمشاركة الكشف");
                        }
                    }
                });
                return true;
            } catch (Throwable t) {
                Log.e(TAG, "shareFileToWhatsApp failed", t);
                return false;
            }
        }

        @JavascriptInterface
        public void toast(String message) {
            if (message != null) MainActivity.this.toast(message);
        }

        @JavascriptInterface
        public void beginFile(String name, String mime) {
            beginFile(name, mime, null);
        }

        @JavascriptInterface
        public void beginFile(String name, String mime, String subFolder) {
            synchronized (fileLock) {
                try {
                    if (pendingStream != null) {
                        try { pendingStream.close(); } catch (Throwable ignored) { }
                    }
                    pendingName = safeFileName(name, mime);
                    pendingMime = (mime == null || mime.trim().isEmpty())
                            ? "application/octet-stream" : mime;
                    pendingSub = (subFolder == null || subFolder.trim().isEmpty())
                            ? null : subFolder.trim();
                    pendingFile = new File(getCacheDir(), "export_" + System.currentTimeMillis() + ".tmp");
                    pendingStream = new FileOutputStream(pendingFile);
                } catch (Throwable t) {
                    Log.e(TAG, "beginFile failed", t);
                    pendingStream = null;
                    pendingSub = null;
                }
            }
        }

        @JavascriptInterface
        public void appendFileChunk(String base64Chunk) {
            synchronized (fileLock) {
                if (pendingStream == null || base64Chunk == null) return;
                try {
                    pendingStream.write(Base64.decode(base64Chunk, Base64.NO_WRAP));
                } catch (Throwable t) {
                    Log.e(TAG, "appendFileChunk failed", t);
                }
            }
        }

        @JavascriptInterface
        public void endFile() {
            File file;
            String name;
            String mime;
            String sub;
            synchronized (fileLock) {
                if (pendingStream == null || pendingFile == null) return;
                try {
                    pendingStream.flush();
                    pendingStream.close();
                } catch (Throwable ignored) { }
                file = pendingFile;
                name = pendingName;
                mime = pendingMime;
                sub = pendingSub;
                pendingStream = null;
                pendingFile = null;
                pendingName = null;
                pendingMime = null;
                pendingSub = null;
            }
            final File f = file;
            final String n = name;
            final String m = mime;
            final String s = sub;
            ui.post(new Runnable() {
                @Override
                public void run() {
                    saveToDownloads(f, n, m, s, false);
                }
            });
        }

        @JavascriptInterface
        public String getNotificationPermission() {
            return notificationPermissionState();
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    MainActivity.this.requestNotificationPermission();
                }
            });
        }

        @JavascriptInterface
        public void showNotification(String title, String body, String tag) {
            MainActivity.this.showNotification(title, body, tag);
        }

        @JavascriptInterface
        public void pickContact(String formType) {
            // يجب أن يكون هذا التابع على كائن الجسر نفسه (NativeBridge) حتى يراه
            // جافاسكربت كـ AndroidBridge.pickContact، وإلا تتعطّل طبقة جهات الاتصال.
            MainActivity.this.pickContact(formType);
        }

        @JavascriptInterface
        public void setSecureScreen(final boolean enabled) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    } catch (Throwable ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void exitApp() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    killApp();
                }
            });
        }

        /* ===== SQLite key/value — نسخة احتياطية من localStorage داخل قاعدة بيانات ===== */

        @JavascriptInterface
        public boolean dbReady() {
            return storeDb != null && storeDb.ready();
        }

        @JavascriptInterface
        public boolean dbUseEnabled() {
            return storeDb == null || storeDb.useEnabled();
        }

        @JavascriptInterface
        public boolean setDbUseEnabled(boolean enabled) {
            return storeDb != null && storeDb.setUseEnabled(enabled);
        }

        @JavascriptInterface
        public String dbGet(String key) {
            return storeDb == null ? null : storeDb.get(key);
        }

        @JavascriptInterface
        public boolean dbSet(String key, String value) {
            return storeDb != null && storeDb.set(key, value);
        }

        @JavascriptInterface
        public boolean dbRemove(String key) {
            return storeDb != null && storeDb.remove(key);
        }

        @JavascriptInterface
        public boolean dbClear() {
            return storeDb != null && storeDb.clear();
        }

        /* ===== خزنة أسرار مشفّرة — رموز المزامنة وDrive ===== */

        @JavascriptInterface
        public boolean secretReady() {
            return SecureStore.ready(MainActivity.this);
        }

        @JavascriptInterface
        public String secretGet(String name) {
            return SecureStore.get(MainActivity.this, name);
        }

        @JavascriptInterface
        public boolean secretSet(String name, String value) {
            return SecureStore.set(MainActivity.this, name, value);
        }

        @JavascriptInterface
        public boolean secretRemove(String name) {
            return SecureStore.remove(MainActivity.this, name);
        }

        @JavascriptInterface
        public String dbKeys() {
            return storeDb == null ? "[]" : storeDb.keys();
        }

        @JavascriptInterface
        public String dbGetAll() {
            return storeDb == null ? "{}" : storeDb.getAll();
        }

        @JavascriptInterface
        public String dbSetBatch(String json) {
            return storeDb == null
                    ? "{\"ok\":false,\"keyCount\":0,\"checksum\":0,\"error\":\"store_unavailable\"}"
                    : storeDb.setBatch(json);
        }

        @JavascriptInterface
        public String dbSetMany(String json) {
            return storeDb == null
                    ? "{\"ok\":false,\"keyCount\":0,\"checksum\":0,\"error\":\"store_unavailable\"}"
                    : storeDb.setMany(json);
        }

        @JavascriptInterface
        public String dbStats() {
            return storeDb == null
                    ? "{\"ready\":false,\"enabled\":false,\"keyCount\":0,\"checksum\":0,\"error\":\"store_unavailable\"}"
                    : storeDb.stats();
        }

        /* ===== الملخص اليومي التلقائي ===== */

        @JavascriptInterface
        public void setDailySummary(String json) {
            try {
                getSharedPreferences(DailySummary.PREFS, MODE_PRIVATE).edit()
                        .putString(DailySummary.KEY_JSON, json == null ? "" : json)
                        .apply();
                DailySummary.schedule(MainActivity.this);
                DailyWidget.refreshAll(MainActivity.this);
            } catch (Throwable t) {
                Log.e(TAG, "setDailySummary failed", t);
            }
        }

        @JavascriptInterface
        public void sendDailySummaryNow() {
            try {
                DailySummary.notifyNow(MainActivity.this);
            } catch (Throwable t) {
                Log.e(TAG, "sendDailySummaryNow failed", t);
            }
        }

        /** زر «فتح واتساب»: يفتح المحادثة مباشرة بدون إشعار. */
        @JavascriptInterface
        public void openWhatsAppNow() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        DailySummary.openWhatsAppNow(MainActivity.this);
                    } catch (Throwable t) {
                        Log.e(TAG, "openWhatsAppNow failed", t);
                    }
                }
            });
        }

        /* ===== بصمة خاصة بكل موظف (مثل PIN تماماً) ===== */

        @JavascriptInterface
        public boolean isBiometricAvailable() {
            return Build.VERSION.SDK_INT >= 28 && bioHardwareAvailable();
        }

        @JavascriptInterface
        public void enrollBiometric(final String employeeId, final String pin) {
            final String id = employeeId == null ? "" : employeeId.trim();
            final String p = pin == null ? "" : pin.trim();
            if (id.isEmpty() || !p.matches("\\d{4,6}")) {
                bioError("INVALID", "أدخل PIN صحيحاً من 4 إلى 6 أرقام قبل تسجيل البصمة");
                return;
            }
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT < 28 || !bioHardwareAvailable()) {
                            bioError("UNSUPPORTED", "البصمة غير متاحة على هذا الجهاز");
                            return;
                        }
                        KeyStore ks = bioKeyStore();
                        String alias = bioAlias(id);
                        if (ks.containsAlias(alias)) ks.deleteEntry(alias);
                        ensureBioKey(ks, alias);
                        Cipher c = bioCipher(Cipher.ENCRYPT_MODE, ks, alias, null);
                        runBioPrompt("تسجيل بصمة الموظف", "تأكيد البصمة لحفظ PIN مشفّراً", c, id, p, true);
                    } catch (KeyPermanentlyInvalidatedException e) {
                        bioError("REENROLL", "البصمة تغيّرت على الجهاز — أعد تسجيل البصمة");
                    } catch (Throwable t) {
                        Log.e(TAG, "enrollBiometric failed", t);
                        bioError("ENROLL_FAILED", "تعذر تسجيل البصمة — حاول مرة أخرى");
                    }
                }
            });
        }

        @JavascriptInterface
        public void authBiometric(final String employeeId, final String ivB64, final String dataB64) {
            final String id = employeeId == null ? "" : employeeId.trim();
            if (id.isEmpty() || ivB64 == null || dataB64 == null) {
                bioError("INVALID", "بيانات البصمة غير كاملة — أعد تسجيلها");
                return;
            }
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT < 28 || !bioHardwareAvailable()) {
                            bioError("UNSUPPORTED", "البصمة غير متاحة على هذا الجهاز");
                            return;
                        }
                        KeyStore ks = bioKeyStore();
                        String alias = bioAlias(id);
                        if (!ks.containsAlias(alias)) {
                            bioError("NOT_ENROLLED", "لا توجد بصمة مسجّلة لهذا الموظف");
                            return;
                        }
                        Cipher c = bioCipher(Cipher.DECRYPT_MODE, ks, alias, ivB64);
                        runBioPrompt("دخول الموظف بالبصمة", "أكّد البصمة لتسجيل الدخول", c, id, dataB64, false);
                    } catch (KeyPermanentlyInvalidatedException e) {
                        bioError("REENROLL", "البصمة تغيّرت على الجهاز — أعد تسجيل البصمة للموظف");
                    } catch (Throwable t) {
                        Log.e(TAG, "authBiometric failed", t);
                        bioError("REENROLL", "بيانات البصمة غير صالحة — أعد تسجيلها من الموظفين");
                    }
                }
            });
        }

        @JavascriptInterface
        public void deleteBiometric(String employeeId) {
            deleteBioKey(employeeId);
        }

        @JavascriptInterface
        public String getAppVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String getPlatform() {
            return "android";
        }
    }
}
