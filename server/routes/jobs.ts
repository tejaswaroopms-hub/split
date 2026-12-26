import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { notFound } from '../errors';
import { nightly } from '../nightly';
import { get, type Route } from '../router';

const hash = (s: string) => createHash('sha256').update(s).digest();

export const routes: Route[] = [
  // Vercel sends the secret. Everyone else learns nothing, not even that this address exists.
  get('/jobs/nightly', { public: true, perMinute: 10 }, async ctx => {
    const secret = config.cronSecret;
    // Both sides are hashed, so the comparison always takes the same time.
    if (!secret || !timingSafeEqual(hash(ctx.req.headers.get('authorization') ?? ''), hash(`Bearer ${secret}`))) throw notFound();
    const done = await nightly();
    // A failed step shows as failed in Vercel's list of jobs.
    return new Response(JSON.stringify(done), { status: done.ok ? 200 : 500, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }),
];
