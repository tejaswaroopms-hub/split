import type { ApiError, ErrorCode } from '../shared/api';

const STATUS: Record<ErrorCode, number> = {
  'signed-out': 401, 'not-allowed': 403, waiting: 403, closed: 403, 'not-found': 404, conflict: 409, gone: 410, invalid: 422, 'too-many': 429, server: 500,
};

/** Throw this anywhere in a route. The message is shown to people, so keep it plain. */
export class Fail extends Error {
  status: number;
  constructor(public code: ErrorCode, message: string, public extra: Pick<ApiError, 'field' | 'latest'> = {}) {
    super(message);
    this.status = STATUS[code];
  }
  toJSON(): { error: ApiError } {
    return { error: { code: this.code, message: this.message, ...this.extra } };
  }
}
export const notFound = () => new Fail('not-found', 'This was not found, or you cannot see it');
export const notAllowed = (message = 'You cannot do this') => new Fail('not-allowed', message);
export const invalid = (message: string, field?: string) => new Fail('invalid', message, { field });
