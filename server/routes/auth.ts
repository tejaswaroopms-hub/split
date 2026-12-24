import type { Caller, Route } from '../router';

export async function readSession(_req: Request): Promise<Caller | null> {
  return null;
}

export const routes: Route[] = [];
