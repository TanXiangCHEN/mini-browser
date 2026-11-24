package app.minibrowser.stage0;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/** Pure Java FFmpeg argument planner; never concatenates media bytes. */
public final class MediaCommandPlanner {
    private MediaCommandPlanner() {}

    public static boolean canRemuxForBaselineAndroid(String videoCodec, String audioCodec) {
        String video = normalize(videoCodec);
        String audio = normalize(audioCodec);
        return (video.equals("h264") || video.equals("avc1")) && (audio.equals("aac") || audio.equals("mp4a"));
    }

    public static List<String> build(String videoPath, String audioPath, String outputPath,
                                     String videoCodec, String audioCodec, boolean allowTranscode) {
        requirePrivateMediaPath(videoPath);
        requirePrivateMediaPath(audioPath);
        requirePrivateMediaPath(outputPath);
        boolean remux = canRemuxForBaselineAndroid(videoCodec, audioCodec);
        if (!remux && !allowTranscode) throw new IllegalArgumentException("编码不兼容，需要用户确认转码");
        List<String> args = new ArrayList<>(Arrays.asList(
            "-nostdin", "-y", "-i", videoPath, "-i", audioPath,
            "-map", "0:v:0", "-map", "1:a:0"
        ));
        if (remux) {
            args.addAll(Arrays.asList("-c", "copy"));
        } else {
            // Requires an x264-enabled (normally GPL) FFmpeg variant; min LGPL is insufficient.
            args.addAll(Arrays.asList("-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-c:a", "aac", "-b:a", "192k"));
        }
        args.addAll(Arrays.asList("-movflags", "+faststart", outputPath));
        return args;
    }

    public static String quoteForFfmpegKit(String argument) {
        return "'" + argument.replace("'", "'\\''") + "'";
    }

    private static String normalize(String codec) {
        return codec == null ? "" : codec.trim().toLowerCase(Locale.ROOT);
    }

    private static void requirePrivateMediaPath(String path) {
        if (path == null || path.isEmpty() || path.indexOf('\0') >= 0 || path.contains("\n") || path.contains("\r")) {
            throw new IllegalArgumentException("媒体路径无效");
        }
    }
}
