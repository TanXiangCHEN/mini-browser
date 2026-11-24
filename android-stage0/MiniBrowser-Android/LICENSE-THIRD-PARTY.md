# Third-party dependency review

- Capacitor 7.6.10: dependency resolved from npm; retain its license notices in downstream distributions.
- AndroidX / Android Gradle Plugin: resolved by Gradle from Google repositories.
- FFmpeg Kit: **not yet declared as a binary dependency**. Maven Central returned 404 for the tested `com.arthenica:ffmpeg-kit-{min,min-gpl,full-gpl}:6.0-2` candidates. The official v6.0.LTS release metadata was found, but this task did not assume that release assets or redistribution terms were cleared.

Before shipping an FFmpeg-enabled build:

1. Select an official, verifiable artifact and record its checksum/signature.
2. Review FFmpeg, FFmpeg Kit, codec, GPL/LGPL, source-offer, and patent obligations.
3. Prefer an ABI-specific minimal variant; measure each AAB/APK rather than assuming +20 MB.
4. Keep `MediaExecutor` replaceable so an unavailable dependency does not become a fake success path.
