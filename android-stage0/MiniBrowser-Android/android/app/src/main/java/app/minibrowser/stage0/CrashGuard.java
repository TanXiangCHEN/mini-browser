package app.minibrowser.stage0;

import android.content.Context;
import java.io.File;
import java.io.FileWriter;

/**
 * 0.1.5 启动闪退取证：安装全局未捕获异常处理器，把崩溃堆栈同时写入
 * 外部文件（用户可用文件管理器取回）与 SharedPreferences（诊断面板可读）。
 * 捕获后仍调用原始 handler，保持系统默认崩溃行为不变。
 */
public final class CrashGuard {
    private static boolean installed = false;

    private CrashGuard() {}

    public static void install(Context ctx) {
        if (installed) return;
        installed = true;
        final Context app = ctx.getApplicationContext();
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, ex) -> {
            String stack = ex == null ? "null" : android.util.Log.getStackTraceString(ex);
            String body = "thread=" + thread.getName() + "\n" + stack;
            try {
                File dir = app.getExternalFilesDir(null);
                if (dir != null) {
                    File f = new File(dir, "crash-last.txt");
                    FileWriter w = new FileWriter(f, false);
                    w.write(body);
                    w.close();
                }
                app.getSharedPreferences("stage0", Context.MODE_PRIVATE)
                    .edit().putString("lastCrash", body).apply();
            } catch (Throwable ignored) {
                // 取证失败绝不能掩盖原始崩溃
            }
            if (prev != null) prev.uncaughtException(thread, ex);
            else android.os.Process.killProcess(android.os.Process.myPid());
        });
    }

    /** 主动记录一段异常（启动探针用），格式与未捕获异常保持一致。 */
    public static void record(Context ctx, String phase, Throwable ex) {
        String stack = "phase=" + phase + "\n" + (ex == null ? "null" : android.util.Log.getStackTraceString(ex));
        try {
            Context app = ctx.getApplicationContext();
            File dir = app.getExternalFilesDir(null);
            if (dir != null) {
                FileWriter w = new FileWriter(new File(dir, "crash-last.txt"), false);
                w.write(stack);
                w.close();
            }
            app.getSharedPreferences("stage0", Context.MODE_PRIVATE)
                .edit().putString("lastCrash", stack).apply();
        } catch (Throwable ignored) {
            // 取证失败绝不能掩盖原始问题
        }
    }

    /** 读取上次崩溃堆栈（供诊断报告显示）；无崩溃返回空串。 */
    public static String lastCrash(Context ctx) {
        try {
            return ctx.getSharedPreferences("stage0", Context.MODE_PRIVATE)
                .getString("lastCrash", "");
        } catch (Throwable t) {
            return "";
        }
    }

    public static void clear(Context ctx) {
        try {
            ctx.getSharedPreferences("stage0", Context.MODE_PRIVATE)
                .edit().remove("lastCrash").apply();
        } catch (Throwable ignored) {}
    }
}
