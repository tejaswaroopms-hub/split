import type { Worker } from 'tesseract.js';
import { toPaise } from '../../shared/money/format';
import { readFacts, type ReceiptFacts } from '../../shared/receipt/parse';
import { findRupeeAmounts } from '../../shared/receipt/rupee';

/** Everything runs on the phone. The image is never sent anywhere. */

const base = new URL('./ocr/', document.baseURI).href;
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

async function toCanvas(file: Blob, maxWidth: number, maxHeight: number) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height, 1);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bitmap.width * scale));
  c.height = Math.max(1, Math.round(bitmap.height * scale));
  c.getContext('2d', { willReadFrequently: true })!.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  return c;
}

/** A smaller copy to keep, so receipts do not fill the phone. */
export async function shrink(file: Blob): Promise<Blob> {
  const c = await toCanvas(file, 1200, 2600);
  const out = await new Promise<Blob | null>(done => c.toBlob(done, 'image/jpeg', 0.82));
  if (!out) throw new Error('This image could not be opened');
  return out;
}

export async function readReceipt(file: Blob, extraText = ''): Promise<ReceiptFacts & { text: string }> {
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
