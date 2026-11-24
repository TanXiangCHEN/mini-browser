package app.minibrowser.stage0;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;

/**
 * 启动探针（0.1.7-bootprobe）。
 *
 * 这是一个纯 Android 系统控件界面，不创建 WebView、不启动 Capacitor Bridge、
 * 不加载前端脚本。它的唯一目的：在真机「点图标就回桌面」时，仍能把
 * CrashGuard 记录的上次崩溃堆栈直接显示出来，把问题从猜测变成证据。
 *
 * 用户点「启动主应用」才会进入真正的 MainActivity；即使那里立刻崩溃，
 * 本界面已经把堆栈展示并可以一键复制。
 */
public final class BootProbeActivity extends Activity {
    private TextView reportView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        CrashGuard.install(this);
        SharedPreferences prefs = getSharedPreferences("stage0", Context.MODE_PRIVATE);
        prefs.edit().putLong("probeLastBoot", System.currentTimeMillis()).apply();

        ScrollView scroll = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Math.round(14 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);
        scroll.addView(box, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = new TextView(this);
        title.setText("MiniBrowser 启动探针 0.1.7");
        title.setTextSize(20);
        title.setTextColor(0xff102a43);
        title.setPadding(0, 0, 0, pad);
        box.addView(title);

        TextView hint = new TextView(this);
        hint.setText("这个页面不加载网页，专门用来读取上次闪退的原因。\n"
            + "如果点下面「启动主应用」后回到桌面，请回到本页复制报告发回。");
        hint.setTextSize(14);
        hint.setTextColor(0xff334e68);
        hint.setPadding(0, 0, 0, pad);
        box.addView(hint);

        Button openMain = new Button(this);
        openMain.setText("启动主应用（可能闪退）");
        openMain.setOnClickListener(v -> {
            try {
                startActivity(new Intent(BootProbeActivity.this, MainActivity.class));
            } catch (Throwable t) {
                CrashGuard.record(this, "probe-start-main", t);
                refresh();
            }
        });
        box.addView(openMain);

        Button copy = new Button(this);
        copy.setText("复制诊断报告");
        copy.setOnClickListener(v -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("MiniBrowser 启动诊断", report()));
            } catch (Throwable ignored) { }
        });
        box.addView(copy);

        Button clear = new Button(this);
        clear.setText("清除崩溃记录并刷新");
        clear.setOnClickListener(v -> {
            CrashGuard.clear(this);
            File f = new File(getExternalFilesDir(null), "crash-last.txt");
            if (f.exists()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
            refresh();
        });
        box.addView(clear);

        reportView = new TextView(this);
        reportView.setTypeface(android.graphics.Typeface.MONOSPACE);
        reportView.setTextSize(12);
        reportView.setTextColor(0xff243b53);
        reportView.setPadding(0, pad, 0, 0);
        box.addView(reportView);

        setContentView(scroll);
        refresh();
    }

    private void refresh() {
        reportView.setText(report());
    }

    private String report() {
        StringBuilder b = new StringBuilder();
        b.append("=== MiniBrowser 启动诊断 ===\n");
        try {
            PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
            b.append("版本：").append(p.versionName).append(" (code ").append(p.versionCode).append(")\n");
        } catch (Throwable t) {
            b.append("版本读取失败：").append(t).append('\n');
        }
        b.append("手机：").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
        b.append("Android：").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                b.append("WebView：")
                    .append(WebView.getCurrentWebViewPackage() == null
                        ? "未知" : WebView.getCurrentWebViewPackage().versionName)
                    .append('\n');
            } catch (Throwable t) {
                b.append("WebView：读取失败 ").append(t).append('\n');
            }
        }
        SharedPreferences prefs = getSharedPreferences("stage0", Context.MODE_PRIVATE);
        long t = prefs.getLong("probeLastBoot", 0);
        b.append("探针打开时间：").append(t == 0 ? "首次" : new java.text.SimpleDateFormat(
            "yyyy-MM-dd HH:mm:ss", java.util.Locale.CHINA).format(new java.util.Date(t))).append('\n');

        b.append("\n--- 上次崩溃堆栈（SharedPreferences）---\n");
        String crash = CrashGuard.lastCrash(this);
        b.append(crash == null || crash.isEmpty() ? "（无记录）" : crash).append('\n');

        b.append("\n--- 上次崩溃堆栈（文件）---\n");
        File f = new File(getExternalFilesDir(null), "crash-last.txt");
        String fromFile = read(f);
        b.append(fromFile == null || fromFile.isEmpty() ? "（无文件，路径："
            + (f == null ? "不可用" : f.getAbsolutePath()) + "）" : fromFile).append('\n');

        b.append("\n说明：若上面两处都显示「无记录」，说明崩溃发生在 CrashGuard 安装之前"
            + "（例如 APK 安装/系统权限层），请把本页全部内容连同手机型号发回。\n");
        return b.toString();
    }

    private static String read(File f) {
        if (f == null || !f.exists()) return "";
        StringBuilder b = new StringBuilder();
        try (FileReader r = new FileReader(f); BufferedReader br = new BufferedReader(r)) {
            String line;
            while ((line = br.readLine()) != null) b.append(line).append('\n');
        } catch (Throwable ignored) { }
        return b.toString();
    }
}
