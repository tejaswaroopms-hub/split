import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';

export const newId = () => randomUUID();
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const cleanEmail = (s: string) => s.trim().toLowerCase();
export const emailHash = (s: string) => sha256(cleanEmail(s));
/** 192 random bits for sessions and links. We store only sha256(code). */
export const newCode = () => randomBytes(24).toString('base64url');

export const id = z.uuid();
export const changeId = z.uuid();
export const isId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
