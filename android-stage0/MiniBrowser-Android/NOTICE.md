# Scope notice

This repository is an independently created stage-0 Android implementation fixture.

It does **not** contain Mini Browser's original `app.js`, `index.html`, `app.css`,
`electron/grabber/`, or `src/`, because those sources were not available in the
session. The fixture is not a claim that the original frontend or Bilibili media
capture has already run on Android.

FFmpeg execution is isolated behind `MediaExecutor`. No FFmpeg binary or license
cleared FFmpeg dependency is bundled until the official artifact source, variant,
ABI size, and licenses are verified.
