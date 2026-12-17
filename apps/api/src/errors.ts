import { StoreError } from "@af/core";

/** An error that becomes an ErrorResponse with this status and code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Only these application errors may be surfaced verbatim to a caller. */
export function publicError(error: unknown): HttpError | undefined {
  if (error instanceof HttpError) return error;
  if (error instanceof StoreError) {
    const status = { not_found: 404, conflict: 409, invalid: 422, too_many_tasks: 429 }[error.code];
    return new HttpError(status, error.code, error.message);
  }
  return undefined;
}
