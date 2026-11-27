// Camcorder on-screen display, drawn to a 2D canvas and composited by the shader.

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const pad = (n, l = 2) => String(n).padStart(l, '0');

export const DATE_FORMATS = {
  MON_D_YYYY: { label: 'NOV. 27 1996', fn: (d) => `${MONTHS[d.getMonth()]}. ${d.getDate()} ${d.getFullYear()}` },
  MDY: { label: '11/27/1996', fn: (d) => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}` },
  MDY_SHORT: { label: '11-27-96', fn: (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getFullYear() % 100)}` },
  DMY: { label: '27.11.1996', fn: (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` },
  YMD: { label: '1996-11-27', fn: (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` },
};

export const TIME_FORMATS = {
  AMPM_FIRST: { label: 'PM 3:14' },
  AMPM_LAST: { label: '3:14 PM' },
  H24: { label: '15:14' },
};

export function formatTime(d, fmt, seconds) {
  const h = d.getHours(), m = pad(d.getMinutes()), s = pad(d.getSeconds());
  const tail = seconds ? `:${s}` : '';
  if (fmt === 'H24') return `${pad(h)}:${m}${tail}`;
  const ap = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return fmt === 'AMPM_FIRST' ? `${ap} ${h12}:${m}${tail}` : `${h12}:${m}${tail} ${ap}`;
}

export function formatDate(d, fmt) {
  return (DATE_FORMATS[fmt] || DATE_FORMATS.MON_D_YYYY).fn(d);
}

export function formatCounter(sec) {
  sec = Math.floor(sec);
  return `${Math.floor(sec / 3600)}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`;
}

export class OSD {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.key = '';
  }

  /** Returns true when the canvas changed and needs re-uploading. */
  render(w, h, state, settings) {
    const tapeNow = new Date(Date.now() + (settings.clockMode === 'custom' ? settings.clockOffset : 0));
    const blinkOn = Math.floor(performance.now() / 500) % 2 === 0;

    const lines = {
      tl: settings.showRec ? (state.recording ? 'REC' : 'STBY') : '',
      dot: settings.showRec && state.recording && blinkOn,
      tr1: settings.camLabel || '',
      tr2: settings.showCounter ? formatCounter(state.elapsed) : '',
      bl: settings.caseText || '',
      br1: settings.showTime ? formatTime(tapeNow, settings.timeFormat, settings.showSeconds) : '',
      br2: settings.showDate ? formatDate(tapeNow, settings.dateFormat) : '',
    };
    const key = `${w}x${h}|${JSON.stringify(lines)}`;
    if (key === this.key) return false;
    this.key = key;

    const c = this.canvas, g = this.ctx;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    g.clearRect(0, 0, w, h);

    const s = Math.min(w, h);
    const fs = Math.round(s * 0.07);
    const m = Math.round(s * 0.065);
    const lh = Math.round(fs * 1.0);
    g.font = `${fs}px "VT323", "Courier New", monospace`;
    g.textBaseline = 'top';

    const text = (str, x, y, align = 'left') => {
      if (!str) return;
      g.textAlign = align;
      g.fillStyle = 'rgba(0,0,0,0.65)';
      g.fillText(str, x + Math.max(1, fs * 0.06), y + Math.max(1, fs * 0.06));
      g.fillStyle = '#f4f4ec';
      g.fillText(str, x, y);
    };

    // top-left: REC / STBY
    if (lines.tl) {
      let x = m;
      if (state.recording) {
        const r = fs * 0.26;
        if (lines.dot) {
          g.fillStyle = 'rgba(0,0,0,0.65)';
          g.beginPath(); g.arc(x + r + 2, m + fs * 0.5 + 2, r, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#ff2a1f';
          g.beginPath(); g.arc(x + r, m + fs * 0.5, r, 0, Math.PI * 2); g.fill();
        }
        x += r * 2 + fs * 0.3;
      }
      text(lines.tl, x, m);
    }

    // top-right: camera label + tape counter
    text(lines.tr1, w - m, m, 'right');
    text(lines.tr2, w - m, m + (lines.tr1 ? lh : 0), 'right');

    // bottom-left: case text ("//" starts a second line)
    if (lines.bl) {
      const rows = lines.bl.split(/\s*\/\/\s*/).filter(Boolean).slice(0, 2);
      const max = w * 0.46;
      rows.forEach((row, i) => {
        const y = h - m - lh * (rows.length - i);
        const wpx = g.measureText(row).width;
        if (wpx <= max) { text(row, m, y); return; }
        // shrink a long line instead of letting it run into the date
        const small = Math.floor(fs * max / wpx);
        g.save();
        g.font = `${small}px "VT323", "Courier New", monospace`;
        text(row, m, y + (fs - small));
        g.restore();
      });
    }

    // bottom-right: time over date
    const brRows = [lines.br1, lines.br2].filter(Boolean);
    brRows.forEach((row, i) => text(row, w - m, h - m - lh * (brRows.length - i), 'right'));

    return true;
  }
}
