const KEY = 'vhs-cam-settings-v1';

export const DEFAULTS = {
  // tape clock
  clockMode: 'real',      // 'real' | 'custom'
  clockOffset: 0,         // ms added to the real clock when clockMode === 'custom'
  dateFormat: 'MON_D_YYYY',
  timeFormat: 'AMPM_FIRST',
  showSeconds: true,
  showDate: true,
  showTime: true,
  // overlay text
  showRec: true,
  showCounter: true,
  camLabel: 'CAM 03',
  caseText: 'CASE 0417-B // SITE K',
  // look & sound
  wear: 45,               // 0..100
  censor: false,
  tapeAudio: true,
  quality: '480',         // '480' | '720'
  facing: 'environment',
  tapeCount: 0,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {}
  return { ...DEFAULTS };
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
}
