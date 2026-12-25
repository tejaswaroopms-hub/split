const NAMES = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];

/** Finds the web app settings in what Firebase shows, as JavaScript or JSON. null when some are missing. Other text is ignored. */
export function readFirebase(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const n of NAMES) {
    const m = text.match(new RegExp(`["']?\\b${n}["']?\\s*:\\s*["']([^"'\\s]+)["']`));
    if (m) out[n] = m[1];
    else if (n !== 'storageBucket') return null;
  }
  return out;
}

/** Changes one line of a settings file and leaves the rest as it is. */
export function setLine(file: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const at = new RegExp(`^${name}=.*$`, 'm');
  return at.test(file) ? file.replace(at, () => line) : `${file}${file && !file.endsWith('\n') ? '\n' : ''}${line}\n`;
}
