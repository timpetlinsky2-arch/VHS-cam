// On-device face detection (MediaPipe BlazeFace, vendored) + a small tracker
// that smooths boxes and holds them briefly when detection drops a frame.

const HOLD_MS = 450;        // keep a box this long after the face is lost
const DETECT_EVERY_MS = 60; // ~16 detections per second is plenty

// Some hosts (claude.ai pages) only serve common web file types, so the model
// may also be published with a .wasm extension. The bytes are identical.
const MODEL_URLS = ['../models/blaze_face_short_range.tflite', '../models/blaze_face_short_range.tflite.wasm'];

async function loadModel() {
  for (const path of MODEL_URLS) {
    try {
      const res = await fetch(new URL(path, import.meta.url));
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {}
  }
  throw new Error('Face model not found');
}

export class FaceCensor {
  constructor() {
    this.detector = null;
    this.loading = null;
    this.tracks = [];
    this.lastDetect = 0;
    this.lastTs = 0;
    this.failed = false;
  }

  get ready() { return !!this.detector; }

  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const base = new URL('../vendor/mediapipe/', import.meta.url);
      const { FaceDetector } = await import(new URL('vision_bundle.mjs', base).href);
      const fileset = {
        wasmLoaderPath: new URL('wasm/vision_wasm_internal.js', base).href,
        wasmBinaryPath: new URL('wasm/vision_wasm_internal.wasm', base).href,
      };
      const modelAssetBuffer = await loadModel();
      const make = (delegate) => FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer, delegate },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.4,
        minSuppressionThreshold: 0.3,
      });
      try {
        this.detector = await make('GPU');
      } catch (e) {
        console.warn('GPU face detector failed, using CPU', e);
        this.detector = await make('CPU');
      }
    })().catch((e) => {
      this.failed = true;
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  reset() { this.tracks = []; }

  /** Run detection if it is time, then advance the smoothing. Returns boxes in video UV space. */
  update(video, now, dt) {
    if (this.detector && video.readyState >= 2 && video.videoWidth && now - this.lastDetect >= DETECT_EVERY_MS) {
      this.lastDetect = now;
      const ts = Math.max(now, this.lastTs + 1);
      this.lastTs = ts;
      try {
        const res = this.detector.detectForVideo(video, ts);
        this.ingest(res.detections || [], video.videoWidth, video.videoHeight, now);
      } catch (e) {
        console.warn('face detection error', e);
      }
    }

    // ease current boxes toward their targets (fast, so a moving head stays covered)
    const k = 1 - Math.pow(0.0005, Math.min(dt, 0.1));
    this.tracks = this.tracks.filter((t) => now - t.seen < HOLD_MS);
    for (const t of this.tracks) {
      for (const key of ['x0', 'y0', 'x1', 'y1']) t.box[key] += (t.target[key] - t.box[key]) * k;
    }
    return this.tracks.map((t) => t.box);
  }

  ingest(dets, vw, vh, now) {
    const boxes = dets.map((d) => {
      const bb = d.boundingBox;
      const x = bb.originX / vw, y = bb.originY / vh, w = bb.width / vw, h = bb.height / vh;
      // BlazeFace boxes stop at the eyebrows; extend up over the forehead/hair and pad the sides.
      return {
        x0: Math.max(0, x - w * 0.22),
        x1: Math.min(1, x + w * 1.22),
        y0: Math.max(0, y - h * 0.5),
        y1: Math.min(1, y + h * 1.3),
      };
    });

    const used = new Set();
    for (const b of boxes) {
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      const size = Math.max(b.x1 - b.x0, b.y1 - b.y0);
      let best = null, bestD = Infinity;
      for (const t of this.tracks) {
        if (used.has(t)) continue;
        const tx = (t.target.x0 + t.target.x1) / 2, ty = (t.target.y0 + t.target.y1) / 2;
        const d = Math.hypot(cx - tx, cy - ty);
        if (d < size * 0.9 && d < bestD) { best = t; bestD = d; }
      }
      if (best) {
        best.target = b;
        best.seen = now;
        used.add(best);
      } else {
        const t = { box: { ...b }, target: b, seen: now };
        this.tracks.push(t);
        used.add(t);
      }
    }
  }
}
