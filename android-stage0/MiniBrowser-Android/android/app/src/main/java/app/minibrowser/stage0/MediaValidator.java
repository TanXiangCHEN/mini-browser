package app.minibrowser.stage0;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;

/** Minimal delivery gate, not a substitute for playback/audio-sync tests. */
public final class MediaValidator {
    private MediaValidator() {}
    public static boolean isPlausibleMp4(File file) {
        if (file == null || !file.isFile() || file.length() < 32) return false;
        byte[] header = new byte[16];
        try (InputStream input = new FileInputStream(file)) {
            int read = input.read(header);
            return read >= 12 && header[4] == 'f' && header[5] == 't' && header[6] == 'y' && header[7] == 'p';
        } catch (Exception error) { return false; }
    }
}
