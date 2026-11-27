// WebGL renderer: camera frame -> censor boxes -> VHS degradation -> OSD overlay.
// Everything runs on the phone's GPU; nothing leaves the device.

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

export const MAX_BOXES = 8;

const FRAG = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_video;
uniform sampler2D u_osd;
uniform vec2  u_res;
uniform float u_time;
uniform float u_wear;
uniform float u_mirror;
uniform float u_glitch;
uniform vec4  u_fit;            // xy = scale, zw unused
uniform vec4  u_boxes[${MAX_BOXES}];
uniform int   u_boxCount;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float hash1(float n) { return fract(sin(n) * 43758.5453); }
float vnoise(float x) {
  float i = floor(x); float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash1(i), hash1(i + 1.0), f);
}

vec3 rgb2yiq(vec3 c) {
  return vec3(dot(c, vec3(0.299, 0.587, 0.114)),
              dot(c, vec3(0.596, -0.274, -0.322)),
              dot(c, vec3(0.211, -0.523, 0.312)));
}
vec3 yiq2rgb(vec3 c) {
  return vec3(c.x + 0.956 * c.y + 0.621 * c.z,
              c.x - 0.272 * c.y - 0.647 * c.z,
              c.x - 1.106 * c.y + 1.703 * c.z);
}

// Sample the camera with letterboxing, mirroring and the censor boxes burned in,
// so the boxes get smeared by the tape effects exactly like the picture does.
vec3 src(vec2 uv) {
  vec2 s = (uv - 0.5) / u_fit.xy + 0.5;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0) return vec3(0.0);
  s.x = mix(s.x, 1.0 - s.x, u_mirror);
  vec3 c = texture2D(u_video, s).rgb;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= u_boxCount) break;
    vec4 b = u_boxes[i];
    if (s.x > b.x && s.x < b.z && s.y > b.y && s.y < b.w) c = vec3(0.0);
  }
  return c;
}

void main() {
  vec2 uv = v_uv;
  float t = u_time;
  float lines = 480.0;
  float ln = floor(uv.y * lines);
  float fr = floor(t * 30.0);

  // --- horizontal timing errors ---
  float jitter = (hash(vec2(ln, fr)) - 0.5) * 0.0016 * (0.35 + u_wear);
  float wob = (vnoise(uv.y * 5.0 + t * 1.1) - 0.5) * 0.006 * u_wear;

  // rolling tracking band
  float bandPos = fract(t * 0.06 + vnoise(t * 0.13) * 0.35) * 1.5 - 0.25;
  float bandW = 0.025 + 0.06 * u_wear;
  float band = smoothstep(bandW, 0.0, abs(uv.y - bandPos)) * (0.15 + 0.85 * u_wear);
  band *= 0.55 + 0.45 * vnoise(t * 1.7);
  float bandShift = band * (hash(vec2(ln, floor(t * 60.0))) - 0.35) * 0.035;

  // glitch bursts (record start/stop, camera flip)
  float gRow = step(0.55, hash(vec2(floor(uv.y * 36.0), floor(t * 24.0))));
  float gShift = u_glitch * gRow * (hash(vec2(ln, fr)) - 0.5) * 0.12;

  // head-switching noise at the bottom of the frame
  float hs = smoothstep(0.958, 0.99, uv.y);
  float hsShift = hs * (0.015 + 0.035 * hash(vec2(ln, fr)));

  vec2 u2 = vec2(uv.x + jitter + wob + bandShift + gShift + hsShift, uv.y);

  // --- luma: soft, slightly sharpened (VHS ~250 lines of resolution) ---
  float px = 1.0 / u_res.x;
  float Y = rgb2yiq(src(u2)).x * 0.5
          + rgb2yiq(src(u2 + vec2(-1.5 * px, 0.0))).x * 0.25
          + rgb2yiq(src(u2 + vec2( 1.5 * px, 0.0))).x * 0.25;
  float Yr = rgb2yiq(src(u2 + vec2(4.0 * px, 0.0))).x;
  Y += (Y - Yr) * 0.35;  // ringing / edge halo

  // --- chroma: low bandwidth, delayed to the right ---
  vec2 iq = vec2(0.0);
  float cShift = (3.0 + 3.0 * u_wear) * px;
  for (int k = 0; k < 6; k++) {
    float o = (float(k) - 2.5) * 2.6 * px - cShift;
    iq += rgb2yiq(src(u2 + vec2(o, 0.0))).yz;
  }
  iq /= 6.0;
  iq *= 0.88;
  iq += (vec2(hash(vec2(ln, fr + 3.0)), hash(vec2(ln + 7.0, fr))) - 0.5) * 0.05 * u_wear;

  // --- tone ---
  Y = Y * 0.9 + 0.045;
  Y = mix(Y, smoothstep(0.0, 1.0, Y), 0.25);

  // grain
  float grain = hash(uv * u_res + fract(t * 7.13) * 100.0) - 0.5;
  Y += grain * (0.05 + 0.09 * u_wear);

  // noise streaks inside the tracking band
  float streak = step(0.82, hash(vec2(floor(uv.x * u_res.x / 3.0), ln + floor(t * 60.0))));
  Y += band * streak * 0.55;

  // random dropout lines
  float drop = step(0.9975 - 0.004 * u_wear, hash(vec2(ln, floor(t * 15.0))));
  Y += drop * step(0.45, vnoise(uv.x * 25.0 + t * 80.0)) * 0.6;

  // glitch snow
  Y += u_glitch * gRow * (hash(uv * u_res + t) - 0.5) * 0.6;

  // head switching area
  Y = mix(Y, Y * 0.5 + (hash(uv * u_res + t) * 0.35), hs);
  iq *= 1.0 - hs * 0.6;

  vec3 col = yiq2rgb(vec3(Y, iq));
  col *= vec3(1.04, 1.0, 0.93);

  // scanlines + vignette
  col *= 0.94 + 0.06 * sin(uv.y * lines * 3.14159);
  float vig = smoothstep(0.95, 0.35, length((uv - 0.5) * vec2(1.0, 1.08)));
  col *= mix(0.7, 1.0, vig);

  // --- on-screen display (camcorder text) ---
  vec2 ouv = vec2(uv.x + jitter * 0.6 + hsShift * 0.3, uv.y);
  vec4 o = texture2D(u_osd, ouv);
  float fringe = texture2D(u_osd, ouv + vec2(-2.5 * px, 0.0)).a;
  col = mix(col, o.rgb * (0.92 + 0.08 * grain), o.a * 0.95);
  col.r += fringe * (1.0 - o.a) * 0.18;
  col.b += fringe * (1.0 - o.a) * 0.06;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

function makeTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  return tex;
}

export class VHSRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL is not available on this device.');
    this.gl = gl;

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Shader link failed: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    this.prog = prog;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const names = ['u_video', 'u_osd', 'u_res', 'u_time', 'u_wear', 'u_mirror', 'u_glitch', 'u_fit', 'u_boxes', 'u_boxCount'];
    this.u = {};
    for (const n of names) this.u[n] = gl.getUniformLocation(prog, n);

    this.videoTex = makeTexture(gl);
    this.osdTex = makeTexture(gl);
    gl.uniform1i(this.u.u_video, 0);
    gl.uniform1i(this.u.u_osd, 1);
    this.boxData = new Float32Array(MAX_BOXES * 4);
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  uploadOSD(osdCanvas) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.osdTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, osdCanvas);
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {{time:number, wear:number, mirror:boolean, glitch:number, boxes:Array<{x0:number,y0:number,x1:number,y1:number}>}} p
   */
  draw(video, p) {
    const gl = this.gl;
    const w = this.canvas.width, h = this.canvas.height;
    gl.viewport(0, 0, w, h);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    if (video.readyState >= 2 && video.videoWidth) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    }

    // contain-fit the camera inside the canvas (only differs if the phone rotates mid-recording)
    let sx = 1, sy = 1;
    if (video.videoWidth && video.videoHeight) {
      const va = video.videoWidth / video.videoHeight, ca = w / h;
      if (va > ca) sy = ca / va; else sx = va / ca;
    }

    const n = Math.min(p.boxes.length, MAX_BOXES);
    for (let i = 0; i < n; i++) {
      const b = p.boxes[i];
      this.boxData.set([b.x0, b.y0, b.x1, b.y1], i * 4);
    }

    gl.uniform2f(this.u.u_res, w, h);
    gl.uniform1f(this.u.u_time, p.time);
    gl.uniform1f(this.u.u_wear, p.wear);
    gl.uniform1f(this.u.u_mirror, p.mirror ? 1 : 0);
    gl.uniform1f(this.u.u_glitch, p.glitch);
    gl.uniform4f(this.u.u_fit, sx, sy, 0, 0);
    gl.uniform4fv(this.u.u_boxes, this.boxData);
    gl.uniform1i(this.u.u_boxCount, n);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
