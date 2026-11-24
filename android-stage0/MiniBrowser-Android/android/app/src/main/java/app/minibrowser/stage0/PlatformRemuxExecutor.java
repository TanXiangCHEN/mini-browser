package app.minibrowser.stage0;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import java.io.File;
import java.nio.ByteBuffer;

/** Android framework fallback for compatible H.264/AAC elementary MP4 tracks; no transcoding. */
public final class PlatformRemuxExecutor implements MediaExecutor {
    @Override
    public void execute(MergeRequest request, CancellationToken token, ProgressListener listener) throws Exception {
        if (!MediaCommandPlanner.canRemuxForBaselineAndroid(request.videoCodec, request.audioCodec)) {
            throw new IllegalArgumentException("平台执行器只能重封装 H.264/AAC；不兼容编码需要 FFmpeg 转码");
        }
        token.throwIfCancelled();
        MediaExtractor video = new MediaExtractor();
        MediaExtractor audio = new MediaExtractor();
        MediaMuxer muxer = null;
        boolean started = false;
        try {
            video.setDataSource(request.video.getAbsolutePath());
            audio.setDataSource(request.audio.getAbsolutePath());
            Track videoTrack = selectTrack(video, "video/avc");
            Track audioTrack = selectTrack(audio, "audio/mp4a-latm");
            muxer = new MediaMuxer(request.temporaryOutput.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int videoIndex = muxer.addTrack(videoTrack.format);
            int audioIndex = muxer.addTrack(audioTrack.format);
            muxer.start();
            started = true;
            listener.onProgress(20, "正在重封装视频轨");
            copySamples(video, videoTrack.index, videoIndex, muxer, token);
            listener.onProgress(65, "正在重封装音频轨");
            copySamples(audio, audioTrack.index, audioIndex, muxer, token);
            token.throwIfCancelled();
            listener.onProgress(90, "重封装完成，正在校验");
        } finally {
            video.release();
            audio.release();
            if (muxer != null) {
                if (started) try { muxer.stop(); } catch (IllegalStateException ignored) {}
                muxer.release();
            }
        }
    }

    private static Track selectTrack(MediaExtractor extractor, String prefix) {
        for (int i = 0; i < extractor.getTrackCount(); i++) {
            MediaFormat format = extractor.getTrackFormat(i);
            String mime = format.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith(prefix)) return new Track(i, format);
        }
        throw new IllegalArgumentException("输入文件缺少所需的 " + prefix + " 轨");
    }

    private static void copySamples(MediaExtractor extractor, int sourceTrack, int outputTrack,
                                    MediaMuxer muxer, CancellationToken token) throws Exception {
        extractor.selectTrack(sourceTrack);
        ByteBuffer buffer = ByteBuffer.allocateDirect(4 * 1024 * 1024);
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        int samples = 0;
        while (true) {
            if ((samples++ & 63) == 0) token.throwIfCancelled();
            info.offset = 0;
            info.size = extractor.readSampleData(buffer, 0);
            if (info.size < 0) break;
            if (info.size > buffer.capacity()) throw new IllegalStateException("媒体样本超过阶段0缓冲上限");
            info.presentationTimeUs = extractor.getSampleTime();
            info.flags = extractor.getSampleFlags();
            muxer.writeSampleData(outputTrack, buffer, info);
            extractor.advance();
        }
        extractor.unselectTrack(sourceTrack);
    }

    private static final class Track {
        final int index; final MediaFormat format;
        Track(int index, MediaFormat format) { this.index = index; this.format = format; }
    }
}
