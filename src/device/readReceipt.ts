import type { Worker } from 'tesseract.js';
import { toPaise } from '../../shared/money/format';
import { readFacts, type ReceiptFacts } from '../../shared/receipt/parse';
import { findRupeeAmounts } from '../../shared/receipt/rupee';

/** Reading runs on the phone. The image only leaves it when the person saves a bill or payment with it. */

const base = location.origin + '/ocr/';
/** Give up after this long and let the person type. */
const PATIENCE = 40_000;
let ready: Promise<Worker> | null = null;

function reader(): Promise<Worker> {
  ready ??= import('tesseract.js')
    .then(({ createWorker }) => createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base, workerBlobURL: false }))
    .catch(e => {
      ready = null;
      throw e;
    });
  return ready;
}

/** Start loading the reader early so the first receipt is quick. */
export const warmUp = () => void reader().catch(() => {});

/** Some phones only open a photo the older way. */
async function open(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file);
  } catch {
    const url = URL.createObjectURL(file);
    const i = new Image();
    i.src = url;
    return i.decode().then(() => i).finally(() => URL.revokeObjectURL(url));
  }
}

async function toCanvas(file: Blob, maxWidth: number, maxHeight: number) {
  const bitmap = await open(file);
  const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height, 1);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bitmap.width * scale));
  c.height = Math.max(1, Math.round(bitmap.height * scale));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  // See-through parts would turn black.
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, c.width, c.height);
  if ('close' in bitmap) bitmap.close();
  return c;
}

/** Aim for about 200 kB, so the free storage holds thousands of receipts. */
const SMALL = 220_000;
/** A smaller copy to keep. Drawing it again also drops hidden details, such as where a photo was taken. */
export async function shrink(file: Blob): Promise<Blob> {
  let out: Blob | null = null;
  for (const [width, height, quality] of [[1200, 2600, 0.82], [1200, 2600, 0.65], [1080, 2300, 0.55], [900, 2000, 0.5], [720, 1600, 0.45], [540, 1200, 0.4]]) {
    const c = await toCanvas(file, width, height);
    out = await new Promise<Blob | null>(done => c.toBlob(done, 'image/jpeg', quality));
    if (!out) throw new Error('This image could not be opened');
    if (out.size <= SMALL) break;
  }
  return out!;
}

/** One at a time: the reader changes its settings half way. */
let turn: Promise<unknown> = Promise.resolve();
export function readReceipt(file: Blob, extraText = ''): Promise<ReceiptFacts & { text: string }> {
  const mine = turn.then(() => {
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => {
        // It is stuck. Start with a new one next time.
        void ready?.then(w => w.terminate()).catch(() => {});
        ready = null;
        no(new Error('Reading took too long'));
      }, PATIENCE);
    });
    return Promise.race([read(file, extraText), late]).finally(() => clearTimeout(timer));
  });
  turn = mine.catch(() => {});
  return mine;
}

async function read(file: Blob, extraText: string): Promise<ReceiptFacts & { text: string }> {
  const [worker, canvas] = await Promise.all([reader(), toCanvas(file, 1080, 2600)]);
  const w = canvas.width;
  const h = canvas.height;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const image = g.getImageData(0, 0, w, h);
  const gray = new Uint8ClampedArray(w * h);
  let total = 0;
  for (let i = 0; i < gray.length; i++) {
    gray[i] = 0.299 * image.data[i * 4] + 0.587 * image.data[i * 4 + 1] + 0.114 * image.data[i * 4 + 2];
    total += gray[i];
  }
  // Dark mode screenshots read better as dark text on white.
  const dark = total / gray.length < 110;
  for (let i = 0; i < gray.length; i++) {
    const v = dark ? 255 - gray[i] : gray[i];
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = 255;
  }
  g.putImageData(image, 0, 0);

  await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '3' as never });
  const page = (await worker.recognize(canvas)).data.text;

  const amounts: number[] = [];
  await worker.setParameters({ tessedit_char_whitelist: '0123456789,.', tessedit_pageseg_mode: '7' as never });
  for (const hit of findRupeeAmounts(gray, w, h)) {
    // The reader works best with digits about 44 pixels tall and room around them.
    const scale = 44 / (hit.y1 - hit.y0);
    const pad = 22;
    const crop = document.createElement('canvas');
    crop.width = Math.round((hit.x1 - hit.x0) * scale) + pad * 2;
    crop.height = 44 + pad * 2;
    const cg = crop.getContext('2d')!;
    cg.fillStyle = '#fff';
    cg.fillRect(0, 0, crop.width, crop.height);
    cg.imageSmoothingQuality = 'high';
    cg.drawImage(canvas, hit.x0, hit.y0, hit.x1 - hit.x0, hit.y1 - hit.y0, pad, pad, crop.width - pad * 2, 44);
    const digits = (await worker.recognize(crop)).data.text.trim().replace(/[.,]+$/, '');
    const value = toPaise(digits);
    if (value > 0) amounts.push(value);
  }
  const text = page + '\n' + extraText;
  return { ...readFacts(text, amounts), text };
}
