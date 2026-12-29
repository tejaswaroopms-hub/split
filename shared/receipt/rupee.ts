/**
 * Finds the ₹ sign by its shape. The text reader does not know ₹ and often reads it as
 * a digit ("₹2,400" became "32,400"), so we locate the sign ourselves and hand the
 * reader only the digits after it. Plain image comparison, no AI.
 */

const GW = 20;
const GH = 28;

interface Box { x0: number; y0: number; x1: number; y1: number }
export interface Hit extends Box { height: number }

/** The last two are the device's own fonts, whatever they are called. They only work without quotes. */
const FONTS = ['"Baloo 2"', '"Anek Latin"', 'Roboto', '"Noto Sans"', '"Nirmala UI"', '"Segoe UI"', 'Arial', 'system-ui', 'sans-serif'];
const OTHERS = '0123456789RFTEZPBSIK%XYVAMNLCDGHJQUW';
let templates: { rupee: boolean; grid: Float32Array; aspect: number }[] | null = null;

function normalise(v: Float32Array) {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let size = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] -= mean;
    size += v[i] * v[i];
  }
  size = Math.sqrt(size) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= size;
  return v;
}

/** Shrink one shape to a small grid so shapes of any size can be compared. */
function toGrid(ink: (x: number, y: number) => number, b: Box) {
  const out = new Float32Array(GW * GH);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  for (let gy = 0; gy < GH; gy++)
    for (let gx = 0; gx < GW; gx++) {
      const xa = b.x0 + (gx * w) / GW;
      const xb = b.x0 + ((gx + 1) * w) / GW;
      const ya = b.y0 + (gy * h) / GH;
      const yb = b.y0 + ((gy + 1) * h) / GH;
      let s = 0;
      let n = 0;
      for (let y = Math.floor(ya); y < Math.max(Math.floor(ya) + 1, Math.ceil(yb)); y++)
        for (let x = Math.floor(xa); x < Math.max(Math.floor(xa) + 1, Math.ceil(xb)); x++) {
          s += ink(x, y);
          n++;
        }
      out[gy * GW + gx] = s / n;
    }
  return normalise(out);
}

function buildTemplates() {
  if (templates) return templates;
  templates = [];
  const c = document.createElement('canvas');
  c.width = c.height = 160;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  for (const font of FONTS)
    for (const weight of [400, 700])
      for (const ch of '₹' + OTHERS) {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, 160, 160);
        g.fillStyle = '#000';
        g.font = `${weight} 90px ${font}, sans-serif`;
        g.fillText(ch, 30, 115);
        const d = g.getImageData(0, 0, 160, 160).data;
        const b = { x0: 160, y0: 160, x1: 0, y1: 0 };
        for (let y = 0; y < 160; y++)
          for (let x = 0; x < 160; x++)
            if (d[(y * 160 + x) * 4] < 128) {
              b.x0 = Math.min(b.x0, x);
              b.x1 = Math.max(b.x1, x + 1);
              b.y0 = Math.min(b.y0, y);
              b.y1 = Math.max(b.y1, y + 1);
            }
        if (b.x1 <= b.x0) continue;
        templates.push({
          rupee: ch === '₹',
          grid: toGrid((x, y) => 1 - d[(Math.min(159, y) * 160 + Math.min(159, x)) * 4] / 255, b),
          aspect: (b.x1 - b.x0) / (b.y1 - b.y0),
        });
      }
  return templates;
}

/** Connected dark (or light) shapes, judged against their surroundings so any background works. */
function shapes(gray: Uint8ClampedArray, w: number, h: number, light: boolean) {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const r = 45;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(w, x + r + 1), ya = Math.max(0, y - r), yb = Math.min(h, y + r + 1);
      const mean = (integral[yb * (w + 1) + xb] - integral[ya * (w + 1) + xb] - integral[yb * (w + 1) + xa] + integral[ya * (w + 1) + xa]) / ((xb - xa) * (yb - ya));
      const v = gray[y * w + x];
      if (light ? v > mean + 28 : v < mean - 28) ink[y * w + x] = 1;
    }
  const label = new Int32Array(w * h);
  const boxes: (Box & { id: number })[] = [];
  const stack: number[] = [];
  let id = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i] || label[i]) continue;
    id++;
    const b = { id, x0: w, y0: h, x1: 0, y1: 0 };
    stack.push(i);
    label[i] = id;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      if (x < b.x0) b.x0 = x;
      if (x + 1 > b.x1) b.x1 = x + 1;
      if (y < b.y0) b.y0 = y;
      if (y + 1 > b.y1) b.y1 = y + 1;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (ink[q] && !label[q]) {
            label[q] = id;
            stack.push(q);
          }
        }
    }
    boxes.push(b);
  }
  return { label, boxes };
}

/** Boxes holding only the digits after each ₹, biggest text first. */
export function findRupeeAmounts(gray: Uint8ClampedArray, w: number, h: number): Hit[] {
  const all = buildTemplates();
  const hits: Hit[] = [];
  for (const light of [false, true]) {
    const { label, boxes } = shapes(gray, w, h, light);
    const tall = boxes.filter(b => b.y1 - b.y0 >= 14 && b.y1 - b.y0 <= h / 5);
    for (const b of tall) {
      const bh = b.y1 - b.y0;
      const aspect = (b.x1 - b.x0) / bh;
      if (aspect < 0.35 || aspect > 0.95) continue;
      const grid = toGrid((x, y) => (label[y * w + x] === b.id ? 1 : 0), b);
      let rupee = -1;
      let other = -1;
      for (const t of all) {
        if (Math.abs(t.aspect - aspect) > 0.28) continue;
        let score = 0;
        for (let i = 0; i < grid.length; i++) score += grid[i] * t.grid[i];
        if (t.rupee) rupee = Math.max(rupee, score);
        else other = Math.max(other, score);
      }
      if (rupee < 0.62 || rupee <= other) continue;
      // Walk right along the same baseline, collecting digits, commas and points.
      const run: Box = { x0: b.x1 + 1, y0: b.y0, x1: b.x1 + 1, y1: b.y1 };
      const near = boxes
        .filter(o => o.id !== b.id && o.x0 >= b.x1 - bh * 0.1 && o.y1 > b.y0 + bh * 0.6 && o.y0 >= b.y0 - bh * 0.25 && o.y1 <= b.y1 + bh * 0.35 && o.x1 - o.x0 < bh * 1.2)
        .sort((p, q) => p.x0 - q.x0);
      let edge = b.x1;
      let count = 0;
      for (const o of near) {
        if (o.x0 - edge > bh * 0.5) break;
        if (count === 0) run.x0 = o.x0;
        edge = Math.max(edge, o.x1);
        run.y0 = Math.min(run.y0, o.y0);
        run.y1 = Math.max(run.y1, o.y1);
        count++;
      }
      run.x1 = edge;
      if (count > 0) hits.push({ ...run, height: bh });
    }
  }
  return hits.sort((a, b) => b.height - a.height).slice(0, 5);
}
