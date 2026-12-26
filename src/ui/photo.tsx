import { useRef, useState } from 'react';
import { haptic, m } from './base';
import { Btn } from './controls';
import { toast } from './overlay';
import { Avatar } from './show';

/** The server takes 39,999 letters. */
const MAX = 38000;

/** Cut to a square from the middle and shrink until it is small enough to travel with every bill. */
export async function squarePhoto(file: Blob): Promise<string> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  try {
    for (const size of [256, 192, 128]) {
      canvas.width = canvas.height = Math.min(size, side);
      const c = canvas.getContext('2d')!;
      c.fillStyle = 'white';
      c.fillRect(0, 0, canvas.width, canvas.width);
      c.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, canvas.width, canvas.width);
      for (const q of [0.85, 0.7, 0.55, 0.4]) {
        // Browsers that cannot write WebP answer with a PNG.
        const webp = canvas.toDataURL('image/webp', q);
        const url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', q);
        if (url.length < MAX) return url;
      }
    }
  } finally { image.close(); }
  throw new Error('too large');
}

export function PhotoPicker({ photo, color, name, onPhoto, onColor }: { photo?: string; color: number; name: string; onPhoto: (p?: string) => void; onColor: (c: number) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const take = async (f: File) => {
    setBusy(true);
    try { onPhoto(await squarePhoto(f)); } catch { toast('That photo could not be opened', { icon: 'alert-circle' }); }
    setBusy(false);
  };
  return (
    <div className="stack s2" style={{ justifyItems: 'center' }}>
      <Avatar who={{ name: name || 'You', color, photo }} size="xl" />
      <div className="row s2"><Btn kind="b3" size="sm" icon="camera" busy={busy} onClick={() => ref.current?.click()}>{photo ? 'Change photo' : 'Add photo'}</Btn>{photo && <Btn kind="" size="sm" onClick={() => onPhoto(undefined)}>Remove</Btn>}</div>
      {!photo && <div className="swatches" role="group" aria-label="Your colour">{['Blue', 'Peach', 'Deep blue', 'Grey'].map((n, c) => <button key={n} type="button" aria-label={n} aria-pressed={c === color} onClick={() => { haptic.pick(); onColor(c); }}><m.span className={`av c${c}`} style={{ display: 'grid' }} animate={{ scale: c === color ? 1 : 0.88 }} /></button>)}</div>}
      <input ref={ref} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(f); }} />
    </div>
  );
}
