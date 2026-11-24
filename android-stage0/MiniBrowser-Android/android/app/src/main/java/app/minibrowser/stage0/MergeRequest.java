package app.minibrowser.stage0;

import java.io.File;

public final class MergeRequest {
    public final File video;
    public final File audio;
    public final File temporaryOutput;
    public final String videoCodec;
    public final String audioCodec;
    public final boolean allowTranscode;

    public MergeRequest(File video, File audio, File temporaryOutput, String videoCodec,
                        String audioCodec, boolean allowTranscode) {
        this.video = video;
        this.audio = audio;
        this.temporaryOutput = temporaryOutput;
        this.videoCodec = videoCodec;
        this.audioCodec = audioCodec;
        this.allowTranscode = allowTranscode;
    }
}
