// How a refused call is told to the caller (ApiError, docs/06 §3.7): the same for HTTP routes and the
// executor's control tunnel. Null: not a known failure (the caller logs it and answers 500).
import type { ApiError } from '@cloudcraft/core-protocol';
import { LeaseLostError, RunnerAuthError } from '../db/client.ts';
import { NotFoundError, RevConflictError } from '../db/write.ts';
import { ApiFailure } from '../service/errors.ts';
import { hasText, tr, type Locale } from '../service/i18n.ts';
import { OutputTooLargeError } from '../service/runner-service.ts';

export interface ApiErrorReply {
  status: number;
  body: ApiError;
  retryAfter?: number;
}

export function apiErrorOf(err: unknown, locale: Locale): ApiErrorReply | null {
  if (err instanceof ApiFailure) {
    const key = `error.${err.code}`;
    return {
      status: err.status,
      ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}),
      body: {
        code: err.code,
        // a text may name what the failure carries ({branch}, {error_raw})
        message: hasText(key)
          ? tr(key, err.data as Record<string, string> | undefined, locale)
          : err.code,
        ...(err.data === undefined ? {} : { data: err.data }),
      },
    };
  }
  const plain = (status: number, code: string, message: string) => ({
    status,
    body: { code, message },
  });
  if (err instanceof NotFoundError) return plain(404, err.code, err.message);
  if (err instanceof RevConflictError)
    return {
      status: 409,
      body: {
        code: err.code,
        message: tr(`error.${err.code}`, undefined, locale),
        data: { rev: err.currentRev },
      },
    };
  if (err instanceof RunnerAuthError) return plain(401, err.code, err.message);
  if (err instanceof LeaseLostError) return plain(409, 'runner.lease_lost', err.message);
  if (err instanceof OutputTooLargeError) return plain(413, err.code, err.message);
  return null;
}
