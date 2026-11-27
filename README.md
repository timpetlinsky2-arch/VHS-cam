# VHS-CAM

A found-footage VHS camcorder that runs in your phone's browser. Everything happens on the device: no server, no account, no uploads.

## Features

- **Live VHS look:** tracking errors, color bleed, grain, dropouts, head-switching noise at the bottom of the frame, and scanlines. Rendered on the GPU at 30 fps.
- **Face censor:** a black box follows each face. Detection runs on-device with MediaPipe BlazeFace. Toggle it any time; whatever is on screen while recording is what gets recorded.
- **Tape audio:** the mic goes through a band-limited, saturated chain with wow and flutter, plus tape hiss, mains hum and occasional dropouts. The sound only goes into the recording, never out of the speaker, so there's no feedback.
- **Settable timestamp:** use the real time, or set the camcorder clock to any date and it keeps ticking from there. Presets include Halloween '94, Y2K eve and 3 AM tonight. You can choose the date and time style and toggle seconds.
- **Overlay text:** `REC` / `STBY`, a camera label (`CAM 03`), a tape counter, and a case line (use `//` to split it over two lines).
- **Album:** tapes are saved on the phone (IndexedDB). You can play, save/share to your camera roll, or delete them.
- **Works offline** after the first visit, and can be installed to the home screen.

## Open it

**https://timpetlinsky2-arch.github.io/VHS-cam/**

Open the link in Safari (iPhone) or Chrome (Android), tap **PLAY** and allow the camera and microphone. Then use **Share > Add to Home Screen** so it opens like an app. Installing it also stops Safari from clearing the album after a week of not using it.

The site is served by GitHub Pages straight from this repo; there is no build step.

**Local testing on a computer:** phone browsers only allow the camera on `https://` pages or `localhost`.

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Notes

- Recordings are MP4 on iPhone and on recent Chrome. Some older Android browsers record WebM, which some gallery apps won't play.
- The face detector can miss faces that are side-on, far away (over about 2 m), or in very low light. It's for the look, not real anonymization.
- Long recordings are held in memory until you stop, so keep clips to a few minutes on older phones.

## Files

| Path | What it is |
|---|---|
| `index.html`, `style.css` | UI |
| `js/app.js` | Camera, recording, album, settings |
| `js/renderer.js` | WebGL VHS shader (censor boxes are burned in before the tape effects) |
| `js/faces.js` | Face detection and box smoothing |
| `js/audio.js` | Tape audio chain (Web Audio) |
| `js/osd.js` | Camcorder text overlay and date/time formats |
| `js/db.js` | Album storage |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and home-screen install |
| `.nojekyll` | Tells GitHub Pages to serve the files as-is |
| `vendor/mediapipe/`, `models/` | MediaPipe Tasks Vision 0.10.14 and the BlazeFace model (Apache 2.0, see `NOTICE.txt`) |
