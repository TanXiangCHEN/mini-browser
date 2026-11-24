package app.minibrowser.stage0;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.provider.MediaStore;
import androidx.core.app.NotificationCompat;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Single-worker foreground media pipeline with private temp files and atomic MediaStore delivery. */
public final class MediaTaskService extends Service {
    public static final String ACTION_MERGE = "app.minibrowser.stage0.MERGE";
    public static final String ACTION_CANCEL = "app.minibrowser.stage0.CANCEL";
    public static final String EXTRA_JOB_ID = "jobId";
    public static volatile String lastState = "idle";
    public static volatile String lastMessage = "尚未运行媒体任务";

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean running = new AtomicBoolean();
    private volatile String activeJob;
    private volatile MediaCancellation activeCancellation;

    public static Intent mergeIntent(Context context, String video, String audio, String videoCodec,
                                     String audioCodec, boolean allowTranscode) {
        if (video.isEmpty() || audio.isEmpty()) throw new IllegalArgumentException("缺少视频轨或音频轨");
        Intent intent = new Intent(context, MediaTaskService.class);
        intent.setAction(ACTION_MERGE);
        intent.putExtra(EXTRA_JOB_ID, UUID.randomUUID().toString());
        intent.putExtra("video", video);
        intent.putExtra("audio", audio);
        intent.putExtra("videoCodec", videoCodec);
        intent.putExtra("audioCodec", audioCodec);
        intent.putExtra("allowTranscode", allowTranscode);
        return intent;
    }

    @Override public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel("media", "媒体处理", NotificationManager.IMPORTANCE_LOW));
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String job = intent.getStringExtra(EXTRA_JOB_ID);
        if (ACTION_CANCEL.equals(intent.getAction())) {
            if (job != null && job.equals(activeJob) && activeCancellation != null) activeCancellation.cancel();
            return START_NOT_STICKY;
        }
        if (!ACTION_MERGE.equals(intent.getAction())) return START_NOT_STICKY;
        startForeground(notification("准备媒体任务"));
        if (!running.compareAndSet(false, true)) {
            lastState = "rejected"; lastMessage = "已有媒体任务运行，未启动并发任务";
            stopForeground(true); stopSelf(); return START_NOT_STICKY;
        }
        activeJob = job;
        lastState = "running"; lastMessage = "媒体任务运行中";
        worker.submit(() -> runJob(intent, job));
        return START_NOT_STICKY;
    }

    private void runJob(Intent intent, String job) {
        MediaCancellation cancellation = new MediaCancellation();
        activeCancellation = cancellation;
        File output = null;
        ScheduledFuture<?> timeout = scheduler.schedule(cancellation::cancel, 30, TimeUnit.MINUTES);
        try {
            File video = requireInboxFile(intent.getStringExtra("video"));
            File audio = requireInboxFile(intent.getStringExtra("audio"));
            long required = video.length() + audio.length() + 64L * 1024L * 1024L;
            File work = new File(getFilesDir(), "media/work");
            if (!work.isDirectory() && !work.mkdirs()) throw new IOException("无法创建媒体工作目录");
            if (work.getUsableSpace() < required) throw new IOException("剩余空间不足，至少需要输入体积加64MiB");
            output = new File(work, job + ".partial.mp4");
            MergeRequest request = new MergeRequest(video, audio, output, intent.getStringExtra("videoCodec"),
                intent.getStringExtra("audioCodec"), intent.getBooleanExtra("allowTranscode", false));
            MediaExecutor executor = FfmpegKitReflectiveExecutor.isAvailable()
                ? new FfmpegKitReflectiveExecutor() : new PlatformRemuxExecutor();
            executor.execute(request, cancellation, (percent, message) -> {
                lastMessage = message;
                NotificationManager manager = getSystemService(NotificationManager.class);
                manager.notify(7001, notification(percent + "% · " + message));
            });
            cancellation.throwIfCancelled();
            if (!MediaValidator.isPlausibleMp4(output)) throw new IOException("MP4 基础校验失败，不交付假完成文件");
            Uri published = publish(output, job);
            video.delete(); audio.delete();
            if (!output.delete()) output.deleteOnExit();
            lastState = "completed"; lastMessage = "已交付单个 MP4：" + published;
            notifyCompletion("Mini Browser 媒体任务完成", "单个 MP4 已保存到 Movies/MiniBrowser");
        } catch (Exception error) {
            if (output != null && output.exists()) output.delete();
            lastState = cancellation.isCancelled() ? "cancelled" : "failed";
            lastMessage = cancellation.isCancelled() ? "媒体任务已取消或超时" : error.getMessage();
            notifyCompletion("Mini Browser 媒体任务未完成", lastMessage == null ? "处理失败" : lastMessage);
        } finally {
            timeout.cancel(false);
            activeCancellation = null; activeJob = null; running.set(false);
            stopForeground(true); stopSelf();
        }
    }

    private File requireInboxFile(String value) throws IOException {
        File inbox = new File(getFilesDir(), "media/inbox").getCanonicalFile();
        File input = new File(value).getCanonicalFile();
        if (!input.getPath().startsWith(inbox.getPath() + File.separator) || !input.isFile()) {
            throw new IOException("媒体输入必须位于应用私有 media/inbox 目录");
        }
        return input;
    }

    private Uri publish(File output, String job) throws IOException {
        if (Build.VERSION.SDK_INT < 29) throw new IOException("阶段0媒体交付要求 Android 10 或更高版本");
        ContentResolver resolver = getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Video.Media.DISPLAY_NAME, "MiniBrowser-" + job + ".mp4");
        values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        values.put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/MiniBrowser");
        values.put(MediaStore.Video.Media.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("无法创建 MediaStore 输出");
        try (InputStream input = new FileInputStream(output); OutputStream target = resolver.openOutputStream(uri, "w")) {
            if (target == null) throw new IOException("无法打开媒体输出流");
            byte[] buffer = new byte[256 * 1024]; int count;
            while ((count = input.read(buffer)) >= 0) target.write(buffer, 0, count);
            target.flush();
            values.clear(); values.put(MediaStore.Video.Media.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri;
        } catch (Exception error) {
            resolver.delete(uri, null, null);
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException("媒体交付失败", error);
        }
    }

    private Notification notification(String text) {
        return new NotificationCompat.Builder(this, "media").setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Mini Browser 媒体处理").setContentText(text).setOngoing(true)
            .setOnlyAlertOnce(true).setPriority(NotificationCompat.PRIORITY_LOW).build();
    }

    private void startForeground(Notification notification) {
        if (Build.VERSION.SDK_INT >= 35) startForeground(7001, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING);
        else startForeground(7001, notification);
    }

    private void notifyCompletion(String title, String text) {
        Notification notification = new NotificationCompat.Builder(this, "media").setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(title).setContentText(text).setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_LOW).build();
        getSystemService(NotificationManager.class).notify(7002, notification);
    }

    @Override public void onDestroy() { worker.shutdownNow(); scheduler.shutdownNow(); super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}
