package app.minibrowser.stage0;

import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Optional adapter for a verified FFmpeg Kit AAR supplied by the integrator.
 * Reflection keeps the base APK buildable without pretending the retired binary is bundled.
 */
public final class FfmpegKitReflectiveExecutor implements MediaExecutor {
    public static boolean isAvailable() {
        try { Class.forName("com.arthenica.ffmpegkit.FFmpegKit"); return true; }
        catch (Throwable unavailable) { return false; }
    }

    @Override
    public void execute(MergeRequest request, CancellationToken token, ProgressListener listener) throws Exception {
        Class<?> kit = Class.forName("com.arthenica.ffmpegkit.FFmpegKit");
        Class<?> callbackType = Class.forName("com.arthenica.ffmpegkit.FFmpegSessionCompleteCallback");
        CountDownLatch done = new CountDownLatch(1);
        Object callback = Proxy.newProxyInstance(callbackType.getClassLoader(), new Class<?>[]{callbackType},
            (proxy, method, args) -> {
                if (method.getName().equals("apply")) done.countDown();
                if (method.getReturnType().equals(boolean.class)) return false;
                if (method.getReturnType().equals(int.class)) return 0;
                return null;
            });
        List<String> args = MediaCommandPlanner.build(request.video.getAbsolutePath(), request.audio.getAbsolutePath(),
            request.temporaryOutput.getAbsolutePath(), request.videoCodec, request.audioCodec, request.allowTranscode);
        StringBuilder command = new StringBuilder();
        for (String arg : args) {
            if (command.length() > 0) command.append(' ');
            command.append(MediaCommandPlanner.quoteForFfmpegKit(arg));
        }
        listener.onProgress(10, "FFmpeg 正在处理");
        Method executeAsync = kit.getMethod("executeAsync", String.class, callbackType);
        Object session = executeAsync.invoke(null, command.toString(), callback);
        long sessionId = (long) session.getClass().getMethod("getSessionId").invoke(session);
        if (token instanceof MediaCancellation) {
            ((MediaCancellation) token).setCallback(() -> kit.getMethod("cancel", long.class).invoke(null, sessionId));
        }
        token.throwIfCancelled();
        if (!done.await(31, TimeUnit.MINUTES)) {
            kit.getMethod("cancel", long.class).invoke(null, sessionId);
            throw new InterruptedException("FFmpeg 任务超时");
        }
        token.throwIfCancelled();
        Object returnCode = session.getClass().getMethod("getReturnCode").invoke(session);
        Class<?> returnCodeType = Class.forName("com.arthenica.ffmpegkit.ReturnCode");
        boolean success = (boolean) returnCodeType.getMethod("isSuccess", returnCode.getClass()).invoke(null, returnCode);
        if (!success) throw new IllegalStateException("FFmpeg 返回失败，未生成交付文件");
        listener.onProgress(90, "FFmpeg 处理完成，正在校验");
    }
}
