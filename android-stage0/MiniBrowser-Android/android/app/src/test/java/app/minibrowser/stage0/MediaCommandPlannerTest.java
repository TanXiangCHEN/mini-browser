package app.minibrowser.stage0;

import static org.junit.Assert.*;
import java.util.List;
import org.junit.Test;

public class MediaCommandPlannerTest {
    @Test public void compatibleTracksUseStreamCopyAndFaststart() {
        List<String> args = MediaCommandPlanner.build("/a/video.mp4", "/a/audio.m4a", "/a/out.mp4", "h264", "aac", false);
        assertTrue(args.contains("-c")); assertTrue(args.contains("copy"));
        assertTrue(args.contains("+faststart")); assertFalse(args.contains("libx264"));
    }
    @Test public void incompatibleTracksRequireExplicitTranscodeConsent() {
        assertThrows(IllegalArgumentException.class, () -> MediaCommandPlanner.build("/a/v", "/a/a", "/a/o", "av1", "opus", false));
        List<String> args = MediaCommandPlanner.build("/a/v", "/a/a", "/a/o", "av1", "opus", true);
        assertTrue(args.contains("libx264")); assertTrue(args.contains("aac"));
    }
    @Test public void commandArgumentsAreQuotedNotShellExecuted() {
        assertEquals("'a'\\''b'", MediaCommandPlanner.quoteForFfmpegKit("a'b"));
    }
}
