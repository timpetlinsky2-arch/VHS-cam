import { VHSRenderer } from './renderer.js';
import { FaceCensor } from './faces.js';
import { TapeAudio } from './audio.js';
import { OSD, DATE_FORMATS, TIME_FORMATS, formatDate, formatTime, formatCounter } from './osd.js';
import { loadSettings, saveSettings } from './settings.js';
import * as db from './db.js';

const $ = (sel) => document.querySelector(sel);
const settings = loadSettings();
const persist = () => saveSettings(settings);

const el = {
  cam: $('#cam'), view: $('#view'), hud: $('#hud'), splash: $('#splash'),
  start: $('#btn-start'), startErr: $('#start-error'),
  censor: $('#btn-censor'), audio: $('#btn-audio'), settingsBtn: $('#btn-settings'),
  rec: $('#btn-rec'), flip: $('#btn-flip'),
  albumBtn: $('#btn-album'), albumThumb: $('#album-thumb'), albumIcon: $('#album-icon'), albumCount: $('#album-count'),
  album: $('#album'), grid: $('#tape-grid'), albumEmpty: $('#album-empty'), storage: $('#storage-info'),
  player: $('#player'), pTitle: $('#player-title'), pVideo: $('#player-video'), pMeta: $('#player-meta'),
  save: $('#btn-save'), del: $('#btn-delete'), confirm: $('#confirm-delete'), confirmText: $('#confirm-text'),
  delYes: $('#btn-delete-yes'), delNo: $('#btn-delete-no'),
  settings: $('#settings'), toast: $('#toast'),
};

let renderer = null;
const osd = new OSD();
const faces = new FaceCensor();
let audioCtx = null, tape = null;
let videoStream = null, micStream = null, canvasStream = null;

let recording = false, recorder = null, recChunks = [], recStart = 0, recMime = '';
let thumbPromise = null;
let glitchStart = 0, glitchUntil = 0;
let wakeLock = null;
let switching = false;

// ---------------------------------------------------------------- helpers
let toastTimer = 0;
function toast(msg, ms = 2600) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), ms);
}
const pad3 = (n) => String(n).padStart(3, '0');
function fmtBytes(b) {
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}
function glitch(ms = 380) {
  glitchStart = performance.now();
  glitchUntil = glitchStart + ms;
}
function tapeNow() {
  return new Date(Date.now() + (settings.clockMode === 'custom' ? settings.clockOffset : 0));
}
function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------- camera
function videoConstraints(facing) {
  const big = settings.quality === '720';
  return {
    facingMode: { ideal: facing },
    width: { ideal: big ? 1280 : 960 },
    height: { ideal: big ? 720 : 540 },
    frameRate: { ideal: 30 },
  };
}
const audioConstraints = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };

async function attachVideo(stream) {
  videoStream = stream;
  el.cam.srcObject = stream;
  try { await el.cam.play(); } catch {}
  faces.reset();
}

async function openCamera(facing) {
  // Phones often can't open two cameras at once, so release the old one first.
  if (videoStream) videoStream.getTracks().forEach((t) => t.stop());
  videoStream = null;
  const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(facing) });
  await attachVideo(s);
}

async function start() {
  el.startErr.hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    showStartError('This browser can’t reach the camera here. Open the app over https:// in Safari or Chrome.');
    return;
  }
  el.start.disabled = true;
  el.start.textContent = 'LOADING…';

  // Audio must be created inside the tap on iOS.
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    audioCtx.resume().catch(() => {});
    tape = new TapeAudio(audioCtx);
    tape.setWear(settings.wear / 100);
    tape.setEnabled(settings.tapeAudio);
  } catch (e) {
    console.warn('audio unavailable', e);
    tape = null;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(settings.facing), audio: audioConstraints });
  } catch (e) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(settings.facing) });
      toast('No microphone access. Tapes will have hiss but no sound.', 3800);
    } catch (e2) {
      el.start.disabled = false;
      el.start.innerHTML = '&#9654; PLAY';
      const denied = e2.name === 'NotAllowedError' || e2.name === 'SecurityError';
      showStartError(denied
        ? 'Camera access was blocked. Allow the camera for this site in your browser settings, then tap PLAY again.'
        : `The camera couldn’t start (${e2.name || 'error'}). Close other apps using the camera and try again.`);
      return;
    }
  }

  const audioTracks = stream.getAudioTracks();
  micStream = audioTracks.length ? new MediaStream(audioTracks) : null;
  if (tape) tape.setSource(micStream);
  await attachVideo(new MediaStream(stream.getVideoTracks()));

  try {
    renderer = new VHSRenderer(el.view);
  } catch (e) {
    showStartError(e.message);
    el.start.disabled = false;
    el.start.innerHTML = '&#9654; PLAY';
    return;
  }

  try { await Promise.race([document.fonts.load('40px "VT323"'), new Promise((r) => setTimeout(r, 1500))]); } catch {}
  osd.key = '';

  el.splash.hidden = true;
  el.hud.hidden = false;
  glitch(700);
  requestAnimationFrame(loop);

  navigator.storage?.persist?.().catch(() => {});
  if (settings.censor) setCensor(true);
  refreshAlbumButton();
}

function showStartError(msg) {
  el.startErr.textContent = msg;
  el.startErr.hidden = false;
}

// ---------------------------------------------------------------- render loop
let lastFrame = 0;
function sizeCanvas() {
  const v = el.cam;
  if (!v.videoWidth || !v.videoHeight) return;
  const long = settings.quality === '720' ? 1280 : 854;
  let w, h;
  if (v.videoWidth >= v.videoHeight) { w = long; h = Math.round(long * v.videoHeight / v.videoWidth); }
  else { h = long; w = Math.round(long * v.videoWidth / v.videoHeight); }
  renderer.resize(w & ~1, h & ~1);
}

function loop(now) {
  requestAnimationFrame(loop);
  if (now - lastFrame < 1000 / 30 - 4) return; // 30 fps, like the real thing
  const dt = Math.min(0.2, (now - lastFrame) / 1000);
  lastFrame = now;

  // don't burn battery behind the album/settings screens
  const covered = !el.album.hidden || !el.player.hidden || !el.settings.hidden;
  if (covered && !recording) return;

  if (!recording) sizeCanvas();
  const v = el.cam;
  const boxes = settings.censor && faces.ready ? faces.update(v, now, dt) : [];
  const elapsed = recording ? (now - recStart) / 1000 : 0;

  if (osd.render(el.view.width, el.view.height, { recording, elapsed }, settings)) renderer.uploadOSD(osd.canvas);

  const g = now < glitchUntil ? 1 - (now - glitchStart) / (glitchUntil - glitchStart) : 0;
  renderer.draw(v, {
    time: (now / 1000) % 1000,
    wear: settings.wear / 100,
    mirror: settings.facing === 'user',
    glitch: switching ? 1 : g,
    boxes,
  });

  // grab a thumbnail right after drawing, while the frame is still in the buffer
  if (recording && !thumbPromise && elapsed > 0.6) thumbPromise = grabThumb();
}

function grabThumb() {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = Math.round(320 * el.view.height / el.view.width);
  c.getContext('2d').drawImage(el.view, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/jpeg', 0.78));
}

// ---------------------------------------------------------------- recording
function pickMime() {
  if (!window.MediaRecorder) return null;
  const options = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return options.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? '';
}

function startRecording() {
  const mime = pickMime();
  if (mime === null) { toast('This browser can’t record video.'); return; }
  if (!canvasStream) canvasStream = el.view.captureStream(30);

  const tracks = [...canvasStream.getVideoTracks()];
  if (tape) tracks.push(...tape.stream.getAudioTracks());
  const opts = { videoBitsPerSecond: settings.quality === '720' ? 4_000_000 : 2_500_000, audioBitsPerSecond: 128_000 };
  if (mime) opts.mimeType = mime;

  try {
    recorder = new MediaRecorder(new MediaStream(tracks), opts);
  } catch (e) {
    try { recorder = new MediaRecorder(new MediaStream(tracks)); }
    catch (e2) { toast('Recording failed to start.'); console.error(e2); return; }
  }
  recMime = recorder.mimeType || mime || 'video/webm';
  recChunks = [];
  thumbPromise = null;
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = finishRecording;
  recorder.start(1000);

  audioCtx?.resume().catch(() => {});
  recording = true;
  recStart = performance.now();
  glitch(420);
  el.rec.classList.add('on');
  el.rec.setAttribute('aria-label', 'Stop recording');
  el.albumBtn.disabled = true;
  el.settingsBtn.disabled = true;
  requestWakeLock();
}

function stopRecording() {
  if (!recording) return;
  recording = false;
  glitch(420);
  el.rec.classList.remove('on');
  el.rec.setAttribute('aria-label', 'Start recording');
  el.albumBtn.disabled = false;
  el.settingsBtn.disabled = false;
  releaseWakeLock();
  try { recorder.stop(); } catch (e) { console.error(e); }
}

async function finishRecording() {
  const duration = (performance.now() - recStart) / 1000;
  const type = recMime.split(';')[0] || 'video/webm';
  const blob = new Blob(recChunks, { type });
  recChunks = [];
  if (!blob.size || duration < 0.5) { toast('Too short. Hold for at least a second.'); return; }

  let thumb = null;
  try { thumb = await (thumbPromise || grabThumb()); } catch {}

  settings.tapeCount = (settings.tapeCount || 0) + 1;
  persist();
  const now = tapeNow();
  const meta = {
    created: Date.now(),
    duration,
    mime: type,
    size: blob.size,
    thumb,
    label: `TAPE ${pad3(settings.tapeCount)}`,
    stamp: `${formatDate(now, settings.dateFormat)} ${formatTime(now, settings.timeFormat, false)}`,
  };
  try {
    await db.addTape(meta, blob);
    toast(`Saved to album as ${meta.label}`);
  } catch (e) {
    console.error(e);
    toast(e?.name === 'QuotaExceededError'
      ? 'Phone storage is full. Delete some tapes and try again.'
      : 'Couldn’t save the tape to the album.', 4000);
  }
  refreshAlbumButton();
}

async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch {}
  wakeLock = null;
}

// ---------------------------------------------------------------- toggles
function syncChips() {
  el.censor.setAttribute('aria-pressed', String(!!settings.censor));
  el.audio.setAttribute('aria-pressed', String(!!settings.tapeAudio));
}

async function setCensor(on) {
  settings.censor = on;
  persist();
  syncChips();
  if (!on) { faces.reset(); return; }
  if (faces.ready) return;
  const label = el.censor.querySelector('.chip-text');
  el.censor.classList.add('loading');
  label.textContent = 'LOADING…';
  try {
    await faces.load();
  } catch (e) {
    console.error(e);
    settings.censor = false;
    persist();
    syncChips();
    toast('Face censor couldn’t load on this device.', 3500);
  } finally {
    el.censor.classList.remove('loading');
    label.textContent = 'FACE CENSOR';
  }
}

el.censor.addEventListener('click', () => setCensor(!settings.censor));
el.audio.addEventListener('click', () => {
  settings.tapeAudio = !settings.tapeAudio;
  persist();
  syncChips();
  tape?.setEnabled(settings.tapeAudio);
  toast(settings.tapeAudio ? 'Tape audio on' : 'Clean audio', 1400);
});

el.rec.addEventListener('click', () => (recording ? stopRecording() : startRecording()));

el.flip.addEventListener('click', async () => {
  if (switching) return;
  switching = true;
  el.flip.disabled = true;
  const next = settings.facing === 'user' ? 'environment' : 'user';
  try {
    await openCamera(next);
    settings.facing = next;
    persist();
  } catch (e) {
    console.error(e);
    toast('Couldn’t switch cameras.');
    try { await openCamera(settings.facing); } catch {}
  } finally {
    switching = false;
    el.flip.disabled = false;
    glitch(300);
  }
});

el.start.addEventListener('click', start);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopRecording();
  } else {
    audioCtx?.resume().catch(() => {});
    // iOS sometimes ends the camera track while the app is in the background
    if (renderer && videoStream && videoStream.getVideoTracks().every((t) => t.readyState === 'ended')) {
      openCamera(settings.facing).catch(() => toast('Tap the flip button to restart the camera.'));
    }
  }
});

// ---------------------------------------------------------------- album
const thumbUrls = [];
function clearThumbUrls() { while (thumbUrls.length) URL.revokeObjectURL(thumbUrls.pop()); }
let albumThumbUrl = null;

async function refreshAlbumButton() {
  try {
    const tapes = await db.listTapes();
    if (albumThumbUrl) { URL.revokeObjectURL(albumThumbUrl); albumThumbUrl = null; }
    if (tapes[0]?.thumb) {
      albumThumbUrl = URL.createObjectURL(tapes[0].thumb);
      el.albumThumb.src = albumThumbUrl;
      el.albumThumb.hidden = false;
      el.albumIcon.hidden = true;
    } else {
      el.albumThumb.hidden = true;
      el.albumIcon.hidden = false;
    }
    el.albumCount.hidden = !tapes.length;
    el.albumCount.textContent = String(tapes.length);
  } catch (e) { console.warn(e); }
}

function openSheet(sheet) { sheet.hidden = false; }
function closeSheet(sheet) {
  sheet.hidden = true;
  if (sheet === el.player) closePlayer();
}
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => closeSheet(document.getElementById(b.dataset.close))));

el.albumBtn.addEventListener('click', async () => {
  openSheet(el.album);
  await renderAlbum();
});

async function renderAlbum() {
  let tapes = [];
  try { tapes = await db.listTapes(); } catch (e) { toast('Couldn’t open the album.'); }
  clearThumbUrls();
  el.grid.replaceChildren(...tapes.map(tapeCard));
  el.albumEmpty.hidden = tapes.length > 0;
  const total = tapes.reduce((s, t) => s + (t.size || 0), 0);
  el.storage.textContent = tapes.length ? `${tapes.length} tape${tapes.length === 1 ? '' : 's'} · ${fmtBytes(total)}` : '';
}

function tapeCard(t) {
  const card = document.createElement('div');
  card.className = 'tape';

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'tape-open';
  open.setAttribute('aria-label', `Play ${t.label}`);
  const img = document.createElement('img');
  img.className = 'tape-thumb';
  img.alt = '';
  if (t.thumb) { const u = URL.createObjectURL(t.thumb); thumbUrls.push(u); img.src = u; }
  const sticker = document.createElement('div');
  sticker.className = 'tape-sticker';
  const name = document.createElement('span');
  name.className = 'tape-name';
  name.textContent = t.label;
  const date = document.createElement('span');
  date.className = 'tape-date';
  date.textContent = t.stamp || new Date(t.created).toLocaleString();
  sticker.append(name, date);
  open.append(img, sticker);
  open.addEventListener('click', () => openPlayer(t));

  const dur = document.createElement('span');
  dur.className = 'tape-dur';
  dur.textContent = formatCounter(t.duration || 0).replace(/^0:/, '');

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'tape-del';
  del.setAttribute('aria-label', `Delete ${t.label}`);
  del.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4zm-3 6h12l-1 12H7zm4 2v8h1.5v-8zm2.5 0v8H14v-8z"/></svg>';
  del.addEventListener('click', () => {
    if (card.querySelector('.tape-confirm')) return;
    const c = document.createElement('div');
    c.className = 'tape-confirm';
    const q = document.createElement('span');
    q.textContent = `Erase ${t.label}?`;
    const row = document.createElement('div');
    const yes = document.createElement('button');
    yes.type = 'button'; yes.className = 'action small danger'; yes.textContent = 'ERASE';
    const no = document.createElement('button');
    no.type = 'button'; no.className = 'action small'; no.textContent = 'KEEP';
    yes.addEventListener('click', async () => {
      await removeTape(t);
      await renderAlbum();
    });
    no.addEventListener('click', () => c.remove());
    row.append(yes, no);
    c.append(q, row);
    card.append(c);
    no.focus();
  });

  card.append(open, dur, del);
  return card;
}

async function removeTape(t) {
  try {
    await db.deleteTape(t.id);
    toast(`${t.label} erased`);
  } catch (e) {
    console.error(e);
    toast('Couldn’t delete that tape.');
  }
  refreshAlbumButton();
}

// ---------------------------------------------------------------- player
let current = null, currentBlob = null, currentUrl = null;

async function openPlayer(t) {
  let blob;
  try { blob = await db.getBlob(t.id); } catch {}
  if (!blob) { toast('That tape’s video is missing.'); return; }
  current = t;
  currentBlob = blob;
  currentUrl = URL.createObjectURL(blob);
  el.pTitle.textContent = t.label;
  el.pMeta.textContent = `${formatCounter(t.duration || 0)} · ${fmtBytes(t.size || blob.size)} · recorded ${new Date(t.created).toLocaleString()}`;
  el.confirm.hidden = true;
  el.pVideo.src = currentUrl;
  openSheet(el.player);
  el.pVideo.play().catch(() => {});
}

function closePlayer() {
  el.pVideo.pause();
  el.pVideo.removeAttribute('src');
  el.pVideo.load();
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  current = currentBlob = currentUrl = null;
}

// MediaRecorder WebM files have no duration; nudge the browser into finding it so seeking works.
el.pVideo.addEventListener('loadedmetadata', () => {
  const v = el.pVideo;
  if (v.duration === Infinity) {
    const fix = () => { v.removeEventListener('timeupdate', fix); v.currentTime = 0; };
    v.addEventListener('timeupdate', fix);
    v.currentTime = 1e9;
  }
});

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast('Downloading…');
}

// When running as a claude.ai page, files can only be saved through the host.
let hostDownloads = null;
if (window.claude?.use) window.claude.use('downloads').then((d) => { hostDownloads = d; }).catch(() => {});

el.save.addEventListener('click', () => {
  if (!currentBlob || !current) return;
  const ext = currentBlob.type.includes('mp4') ? 'mp4' : 'webm';
  const name = `${current.label.replace(/\s+/g, '_')}.${ext}`;
  if (hostDownloads) {
    hostDownloads.save({ filename: name, data: currentBlob })
      .then(() => toast('Saved'))
      .catch((e) => toast(e?.code === 'declined' ? 'Not saved' : 'Saving isn’t available here. Open the app in a browser.', 3500));
    return;
  }
  const file = new File([currentBlob], name, { type: currentBlob.type });
  if (navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file], title: current.label }).catch((e) => {
      if (e.name !== 'AbortError') downloadBlob(currentBlob, name);
    });
  } else {
    downloadBlob(currentBlob, name);
  }
});

el.del.addEventListener('click', () => {
  if (!current) return;
  el.confirmText.textContent = `Erase ${current.label}? It can’t be recovered.`;
  el.confirm.hidden = false;
  el.delNo.focus();
});
el.delNo.addEventListener('click', () => { el.confirm.hidden = true; });
el.delYes.addEventListener('click', async () => {
  if (!current) return;
  const t = current;
  closeSheet(el.player);
  await removeTape(t);
  if (!el.album.hidden) await renderAlbum();
});

// ---------------------------------------------------------------- settings
const f = {
  real: $('#clock-real'), custom: $('#clock-custom-mode'), customBox: $('#custom-clock'), customInput: $('#clock-custom'),
  readout: $('#clock-readout'), dateFmt: $('#date-format'), timeFmt: $('#time-format'),
  seconds: $('#show-seconds'), showTime: $('#show-time'), showDate: $('#show-date'),
  camLabel: $('#cam-label'), caseText: $('#case-text'), showRec: $('#show-rec'), showCounter: $('#show-counter'),
  wear: $('#wear'), wearOut: $('#wear-out'), quality: $('#quality'),
};

for (const [k, v] of Object.entries(DATE_FORMATS)) f.dateFmt.add(new Option(v.label, k));
for (const [k, v] of Object.entries(TIME_FORMATS)) f.timeFmt.add(new Option(v.label, k));

function fillSettings() {
  f.real.checked = settings.clockMode !== 'custom';
  f.custom.checked = settings.clockMode === 'custom';
  f.customBox.hidden = settings.clockMode !== 'custom';
  f.customInput.value = toLocalInput(tapeNow());
  f.dateFmt.value = settings.dateFormat;
  f.timeFmt.value = settings.timeFormat;
  f.seconds.checked = settings.showSeconds;
  f.showTime.checked = settings.showTime;
  f.showDate.checked = settings.showDate;
  f.camLabel.value = settings.camLabel;
  f.caseText.value = settings.caseText;
  f.showRec.checked = settings.showRec;
  f.showCounter.checked = settings.showCounter;
  f.wear.value = settings.wear;
  f.wearOut.textContent = `${settings.wear}%`;
  f.quality.value = settings.quality;
  updateReadout();
}

function updateReadout() {
  const d = tapeNow();
  f.readout.replaceChildren();
  const a = document.createElement('span');
  a.textContent = formatTime(d, settings.timeFormat, settings.showSeconds);
  const b = document.createElement('span');
  b.textContent = formatDate(d, settings.dateFormat);
  f.readout.append(a, b);
}

function setCustomClock(date) {
  if (isNaN(date.getTime())) return;
  settings.clockMode = 'custom';
  settings.clockOffset = date.getTime() - Date.now();
  persist();
  fillSettings();
}

let readoutTimer = 0;
el.settingsBtn.addEventListener('click', () => {
  fillSettings();
  openSheet(el.settings);
  clearInterval(readoutTimer);
  readoutTimer = setInterval(() => { if (el.settings.hidden) clearInterval(readoutTimer); else updateReadout(); }, 500);
});

$('#settings-form').addEventListener('submit', (e) => e.preventDefault());

f.real.addEventListener('change', () => { settings.clockMode = 'real'; persist(); fillSettings(); });
f.custom.addEventListener('change', () => {
  settings.clockMode = 'custom';
  persist();
  fillSettings();
});
f.customInput.addEventListener('change', () => setCustomClock(new Date(f.customInput.value)));
document.querySelectorAll('.preset').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.preset === 'tonight-3am') {
    const d = new Date();
    if (d.getHours() >= 3) d.setDate(d.getDate() + 1);
    d.setHours(3, 0, 0, 0);
    setCustomClock(d);
  } else {
    setCustomClock(new Date(b.dataset.preset));
  }
}));

const bind = (input, key, read) => input.addEventListener(input.type === 'text' || input.type === 'range' ? 'input' : 'change', () => {
  settings[key] = read(input);
  persist();
  updateReadout();
});
bind(f.dateFmt, 'dateFormat', (i) => i.value);
bind(f.timeFmt, 'timeFormat', (i) => i.value);
bind(f.seconds, 'showSeconds', (i) => i.checked);
bind(f.showTime, 'showTime', (i) => i.checked);
bind(f.showDate, 'showDate', (i) => i.checked);
bind(f.camLabel, 'camLabel', (i) => i.value.toUpperCase());
bind(f.caseText, 'caseText', (i) => i.value.toUpperCase());
bind(f.showRec, 'showRec', (i) => i.checked);
bind(f.showCounter, 'showCounter', (i) => i.checked);
bind(f.wear, 'wear', (i) => Number(i.value));
f.wear.addEventListener('input', () => { f.wearOut.textContent = `${f.wear.value}%`; tape?.setWear(settings.wear / 100); });
f.quality.addEventListener('change', async () => {
  settings.quality = f.quality.value;
  persist();
  if (renderer && !recording) {
    try { await openCamera(settings.facing); } catch { toast('Couldn’t restart the camera.'); }
  }
});

// ---------------------------------------------------------------- boot
syncChips();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
