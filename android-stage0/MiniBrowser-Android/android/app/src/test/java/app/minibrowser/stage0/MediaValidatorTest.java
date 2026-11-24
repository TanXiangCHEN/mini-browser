package app.minibrowser.stage0;

import static org.junit.Assert.*;
import java.io.File;
import java.io.FileOutputStream;
import org.junit.Test;

public class MediaValidatorTest {
    @Test public void rejectsEmptyOrNonMp4Outputs() throws Exception {
        File file = File.createTempFile("mini-invalid", ".mp4");
        assertFalse(MediaValidator.isPlausibleMp4(file));
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(new byte[64]); }
        assertFalse(MediaValidator.isPlausibleMp4(file));
        file.delete();
    }
    @Test public void acceptsOnlyBasicFtypShapeNotPlaybackClaims() throws Exception {
        File file = File.createTempFile("mini-valid", ".mp4");
        byte[] data = new byte[64]; data[4]='f'; data[5]='t'; data[6]='y'; data[7]='p';
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); }
        assertTrue(MediaValidator.isPlausibleMp4(file));
        file.delete();
    }
}
