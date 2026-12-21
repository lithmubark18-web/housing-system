package com.ycs.housing;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * جسر أصلي لتطبيق نظام السكن.
 *
 * يوفّر للواجهة (JavaScript) ثلاث خدمات أساسية:
 * 1) الطباعة: window.HousingApp.printHtml(name, html) يطبع مستند HTML عبر PrintManager.
 * 2) فتح الملفات: window.HousingApp.openFile(name, mime, base64) يحفظ الملف في cacheDir ويفتحه بتطبيق خارجي.
 * 3) المشاركة: window.HousingApp.shareText(subject, text) يشارك نصًا عبر تطبيقات الجهاز.
 */
public class MainActivity extends BridgeActivity {

    private static final int SMS_PERMISSION_REQUEST = 5501;
    private static final String SMS_SENT_ACTION = "com.ycs.housing.SMS_SENT";

    private int smsRequestCode = 1000;
    /** callbackId -> [عدد الأجزاء, ما وصل منها, ما فشل منها] */
    private final Map<String, int[]> smsPending = new ConcurrentHashMap<>();
    private BroadcastReceiver smsSentReceiver;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // منع التقاط الشاشة وتسريب البيانات الحساسة عبر معاينة التطبيقات الحديثة.
        getWindow().setFlags(
                android.view.WindowManager.LayoutParams.FLAG_SECURE,
                android.view.WindowManager.LayoutParams.FLAG_SECURE);
        smsSentReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String callbackId = intent.getStringExtra("callbackId");
                if (callbackId == null) return;
                boolean ok = getResultCode() == Activity.RESULT_OK;
                int[] progress = smsPending.get(callbackId);
                if (progress == null) return;
                synchronized (progress) {
                    progress[1] += 1;
                    if (!ok) progress[2] += 1;
                    if (progress[1] >= progress[0]) {
                        smsPending.remove(callbackId);
                        notifySmsResult(callbackId, progress[2] == 0,
                                progress[2] == 0 ? "" : "فشل إرسال " + progress[2] + " جزء من الرسالة");
                    }
                }
            }
        };
        ContextCompat.registerReceiver(
                this, smsSentReceiver, new IntentFilter(SMS_SENT_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED);
        WebView webView = this.bridge.getWebView();
        if (webView != null) {
            boolean debuggable = (getApplicationInfo().flags
                    & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            if (!debuggable) {
                // لا تصحيح WebView في نسخة الإصدار.
                WebView.setWebContentsDebuggingEnabled(false);
            }
            webView.requestFocus();
            webView.addJavascriptInterface(new NativeBridge(), "HousingApp");
        }
    }

    @Override
    public void onDestroy() {
        if (smsSentReceiver != null) {
            try {
                unregisterReceiver(smsSentReceiver);
            } catch (Throwable ignored) {
                // قد يكون مسجلاً مسبقاً
            }
            smsSentReceiver = null;
        }
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != SMS_PERMISSION_REQUEST) return;
        boolean send = false;
        boolean phone = false;
        for (int i = 0; i < permissions.length; i++) {
            boolean granted = i < grantResults.length && grantResults[i] == PackageManager.PERMISSION_GRANTED;
            if (Manifest.permission.SEND_SMS.equals(permissions[i])) send = granted;
            if (Manifest.permission.READ_PHONE_STATE.equals(permissions[i])) phone = granted;
        }
        evaluateJs("window.__housingSmsPermission && window.__housingSmsPermission(" + send + "," + phone + ")");
    }

    private void evaluateJs(final String script) {
        final WebView webView = this.bridge.getWebView();
        if (webView == null) return;
        runOnUiThread(() -> webView.evaluateJavascript(script, null));
    }

    private void notifySmsResult(final String callbackId, final boolean ok, final String error) {
        evaluateJs(
                "window.__housingSmsResult && window.__housingSmsResult("
                        + JSONObject.quote(callbackId == null ? "" : callbackId) + ","
                        + ok + ","
                        + JSONObject.quote(error == null ? "" : error) + ")");
    }

    private class NativeBridge {

        @JavascriptInterface
        public boolean canPrint() {
            return true;
        }

        /** طباعة مستند HTML (مثل كشف السكن أو تقرير الإشغال) عبر نافذة الطباعة في أندرويد. */
        @JavascriptInterface
        public void printHtml(final String jobName, final String html) {
            final String title = (jobName == null || jobName.trim().isEmpty()) ? "تقرير" : jobName.trim();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        print(title, html == null ? "" : html);
                    } catch (Throwable t) {
                        toast("تعذر بدء الطباعة: " + t.getMessage());
                    }
                }
            });
        }

        /** حفظ ملف مُصدَّر (Excel/PDF) في ذاكرة مؤقتة ثم فتحه بتطبيق مناسب. */
        @JavascriptInterface
        public void openFile(final String fileName, final String mime, final String base64) {
            final String name = safeName(fileName);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        File dir = new File(getCacheDir(), "exports");
                        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("mkdir failed");
                        File out = new File(dir, name);
                        byte[] data;
                        try {
                            data = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
                        } catch (IllegalArgumentException e) {
                            data = new byte[0];
                        }
                        OutputStream os = new FileOutputStream(out);
                        try {
                            os.write(data);
                        } finally {
                            os.close();
                        }
                        openWithExternalApp(out, mime);
                    } catch (Throwable t) {
                        toast("تعذر فتح الملف: " + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void shareText(final String subject, final String text) {
            final String body = text == null ? "" : text;
            final String title = subject == null ? "" : subject;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_SUBJECT, title);
                        send.putExtra(Intent.EXTRA_TEXT, body);
                        startActivity(Intent.createChooser(send, title.isEmpty() ? "مشاركة" : title));
                    } catch (Throwable t) {
                        toast("تعذرت المشاركة: " + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void notify(final String message) {
            final String msg = message == null ? "" : message;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    toast(msg);
                }
            });
        }

        @JavascriptInterface
        public boolean smsSupported() {
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY);
        }

        /** حالة الأذونات كـJSON: {"send":bool,"phone":bool} */
        @JavascriptInterface
        public String smsPermission() {
            boolean send = checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED;
            boolean phone = checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED;
            return "{\"send\":" + send + ",\"phone\":" + phone + "}";
        }

        @JavascriptInterface
        public void requestSmsPermission() {
            runOnUiThread(() -> ActivityCompat.requestPermissions(
                    MainActivity.this,
                    new String[]{Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE},
                    SMS_PERMISSION_REQUEST));
        }

        /** قائمة الشرائح النشطة كـJSON. تتطلب إذن قراءة حالة الهاتف لاسم المشغّل. */
        @JavascriptInterface
        public String listSims() {
            JSONArray items = new JSONArray();
            try {
                SubscriptionManager manager =
                        (SubscriptionManager) getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
                List<SubscriptionInfo> infos = manager == null ? null : manager.getActiveSubscriptionInfoList();
                if (infos != null) {
                    for (SubscriptionInfo info : infos) {
                        JSONObject row = new JSONObject();
                        row.put("subscriptionId", info.getSubscriptionId());
                        row.put("slotIndex", info.getSimSlotIndex());
                        String carrier = "";
                        String display = "";
                        try {
                            carrier = info.getCarrierName() == null ? "" : info.getCarrierName().toString();
                        } catch (Throwable ignored) {
                            // صلاحية ناقصة
                        }
                        try {
                            display = info.getDisplayName() == null ? "" : info.getDisplayName().toString();
                        } catch (Throwable ignored) {
                            // صلاحية ناقصة
                        }
                        row.put("carrierName", carrier);
                        row.put("displayName", display);
                        items.put(row);
                    }
                }
            } catch (Throwable ignored) {
                // بلا صلاحية أو جهاز بلا شريحة
            }
            return items.toString();
        }

        /**
         * إرسال رسالة نصية من الشريحة المحددة.
         * subscriptionId = -1 يعني الشريحة الافتراضية.
         * تُبلَّغ النتيجة عبر window.__housingSmsResult(callbackId, ok, error).
         */
        @JavascriptInterface
        public void sendSms(final int subscriptionId, final String phoneRaw, final String message, final String callbackId) {
            final String phone = phoneRaw == null ? "" : phoneRaw.trim();
            final String callback = callbackId == null ? "" : callbackId;
            if (checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
                notifySmsResult(callback, false, "لم يُمنح إذن إرسال الرسائل النصية");
                return;
            }
            if (phone.isEmpty()) {
                notifySmsResult(callback, false, "رقم المستلم فارغ");
                return;
            }
            try {
                SmsManager manager;
                if (subscriptionId >= 0) {
                    if (Build.VERSION.SDK_INT >= 31) {
                        manager = SmsManager.getDefault().createForSubscriptionId(subscriptionId);
                    } else {
                        manager = SmsManager.getSmsManagerForSubscriptionId(subscriptionId);
                    }
                } else {
                    manager = SmsManager.getDefault();
                }
                ArrayList<String> parts = manager.divideMessage(message == null ? "" : message);
                if (parts.isEmpty()) {
                    notifySmsResult(callback, false, "الرسالة فارغة");
                    return;
                }
                int total = parts.size();
                smsPending.put(callback, new int[]{total, 0, 0});
                ArrayList<PendingIntent> sentIntents = new ArrayList<>();
                for (int i = 0; i < total; i++) {
                    Intent sent = new Intent(SMS_SENT_ACTION);
                    sent.setPackage(getPackageName());
                    sent.putExtra("callbackId", callback);
                    sent.putExtra("index", i);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                    sentIntents.add(PendingIntent.getBroadcast(MainActivity.this, smsRequestCode++, sent, flags));
                }
                manager.sendMultipartTextMessage(phone, null, parts, sentIntents, null);
            } catch (Throwable t) {
                smsPending.remove(callback);
                notifySmsResult(callback, false, String.valueOf(t.getMessage()));
            }
        }
    }

    /** نافذة طباعة مخفية تحمّل HTML ثم تسلّمه إلى PrintManager. */
    private void print(String jobName, String html) {
        final PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        if (pm == null) {
            toast("خدمة الطباعة غير متاحة");
            return;
        }
        ViewGroup root = (ViewGroup) findViewById(android.R.id.content);
        final WebView printer = new WebView(this);
        printer.setLayoutParams(new ViewGroup.LayoutParams(1, 1));
        printer.setVisibility(View.INVISIBLE);
        printer.getSettings().setJavaScriptEnabled(false);
        root.addView(printer);

        printer.setWebViewClient(new WebViewClient() {
            private boolean done = false;

            @Override
            public void onPageFinished(WebView view, String url) {
                if (done) return;
                done = true;
                printer.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                    .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                    .build();
                            pm.print(jobName, printer.createPrintDocumentAdapter(jobName), attrs);
                        } catch (Throwable t) {
                            toast("تعذر بدء الطباعة: " + t.getMessage());
                        }
                        releasePrinter(printer);
                    }
                }, 400);
            }
        });
        printer.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private void releasePrinter(WebView printer) {
        try {
            printer.postDelayed(new Runnable() {
                @Override
                public void run() {
                    ViewGroup root = (ViewGroup) findViewById(android.R.id.content);
                    if (root != null) root.removeView(printer);
                    printer.destroy();
                }
            }, 60000);
        } catch (Throwable ignored) {
            // تجاهل: قد تكون النافذة أُغلقت مسبقًا
        }
    }

    private void openWithExternalApp(File file, String mime) {
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (view.resolveActivity(getPackageManager()) != null) {
                startActivity(view);
                return;
            }
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/octet-stream");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (send.resolveActivity(getPackageManager()) != null) {
                startActivity(Intent.createChooser(send, "فتح بواسطة"));
                return;
            }
            toast("لا يوجد تطبيق لفتح الملف: " + file.getAbsolutePath());
        } catch (Throwable t) {
            toast("تعذر فتح الملف: " + t.getMessage());
        }
    }

    private static String safeName(String fileName) {
        String base = (fileName == null || fileName.trim().isEmpty()) ? "report" : fileName.trim();
        base = base.replaceAll("[\\\\/:*?\"<>|]", "_");
        return base.length() > 80 ? base.substring(0, 80) : base;
    }

    private void toast(String message) {
        if (message == null || message.isEmpty()) return;
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }
}
