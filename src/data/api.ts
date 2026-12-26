import type { ApiError, ErrorCode } from '../../shared/api';
import { cell } from './cell';

/** offline: it was never sent. unsure: it was sent, but the answer got lost. */
export type FailCode = ErrorCode | 'offline' | 'unsure';
export type Problem = Omit<ApiError, 'code'> & { code: FailCode };

/** Every failed call throws this. `message` is ready to show. */
export class ApiFail extends Error implements Problem {
  field?: string;
  latest?: unknown;
  constructor(public code: FailCode, message: string, more: { field?: string; latest?: unknown } = {}) {
    super(message);
    this.field = more.field;
    this.latest = more.latest;
  }
}
export const toProblem = (e: unknown): ApiFail => (e instanceof ApiFail ? e : new ApiFail('server', (e as Error)?.message || 'Something went wrong. Try again'));
/** The server could not be reached, so nothing was refused. */
export const lostConnection = (e: unknown) => e instanceof ApiFail && (e.code === 'offline' || e.code === 'unsure');

/** Can we reach the server? Learned from real calls, because phones often say "online" on a dead network. */
export const online = cell(typeof navigator === 'undefined' || navigator.onLine);

/** core.ts sets this, to leave the signed-in screens when the server says so. */
let onRefused: (e: ApiFail) => void = () => {};
export const whenRefused = (f: typeof onRefused) => { onRefused = f; };

interface Options {
  method?: string;
  /** Sent as JSON, or as it is when it is an image. */
  body?: unknown;
  headers?: Record<string, string>;
  /** For friends without an account: a refusal says nothing about our own session. */
  guest?: boolean;
  timeout?: number;
}

export async function call(path: string, { method = 'GET', body, headers = {}, guest, timeout = 20_000 }: Options = {}): Promise<Response> {
  const changing = method !== 'GET';
  if (!navigator.onLine) {
    online.set(false);
    throw new ApiFail('offline', changing ? 'You are offline. Connect to the internet and try again' : 'You are offline');
  }
  const lost = () => new ApiFail(changing ? 'unsure' : 'offline', changing ? 'The connection dropped, so we are not sure it saved. Try again: it will not be added twice' : 'Split could not be reached. Check your internet');
  let r: Response;
  try {
    const image = body instanceof Blob;
    r = await fetch('/api' + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': image ? body.type : 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : image ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
      cache: 'no-store',
    });
  } catch {
    online.set(false);
    throw lost();
  }
  if (r.ok) { online.set(true); return r; }
  const said = r.headers.get('content-type')?.includes('json') ? ((await r.json().catch(() => null)) as { error?: ApiError } | null)?.error : undefined;
  // An answer without our own error in it came from something in between, so we cannot know what happened.
  if (!said?.code) {
    if (r.status >= 500) throw lost();
    throw new ApiFail('server', 'Something went wrong. Try again');
  }
  online.set(true);
  const e = new ApiFail(said.code, said.message, said);
  if (!guest) onRefused(e);
  throw e;
}

export const get = <T>(path: string, o?: Options) => call(path, o).then(r => r.json() as Promise<T>);
export const send = <T>(method: string, path: string, body: unknown, o?: Options) => call(path, { ...o, method, body }).then(r => r.json() as Promise<T>);

/* ---------- IDs ---------- */

export function newId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}

/** One attempt by a person to save something. Trying again uses the same IDs, so it can only be saved once. */
export interface Try {
  changeId: string;
  /** ID of the new record, for changes that make one. */
  id: string;
  /** ID for uploading the image that belongs to it. */
  imageId: string;
  /** An earlier try with this record ID may already have been saved. */
  maybe?: boolean;
}
export const newTry = (): Try => ({ changeId: newId(), id: newId(), imageId: newId() });
