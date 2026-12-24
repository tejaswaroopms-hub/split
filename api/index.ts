import { handle } from '../server/app';

/** The single Vercel function. vercel.json sends every /api address here. */
export default { fetch: handle };
