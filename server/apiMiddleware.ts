import type express from 'express';

/**
 * Wraps an Express 4 async route handler so rejected promises forward cleanly
 * to Express error middleware instead of triggering unhandled rejections or
 * leaking into downstream SPA HTML fallbacks.
 */
export function asyncHandler<
  Req extends express.Request = express.Request,
  Res extends express.Response = express.Response,
>(
  fn: (req: Req, res: Res, next: express.NextFunction) => Promise<unknown> | unknown,
): express.RequestHandler {
  return (req, res, next) => {
    try {
      Promise.resolve(fn(req as Req, res as Res, next)).catch(next);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Terminal `/api/*` catch-all barrier mounted BEFORE Vite dev middleware and
 * production `express.static` / `app.get('*')` SPA fallback. Ensures unmatched
 * `/api/*` paths always return structured JSON (never `<!doctype html>`).
 */
export function apiNotFoundMiddleware(
  req: express.Request,
  res: express.Response,
): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(404).json({
    error: `API endpoint not found: ${req.method} ${req.originalUrl || req.path}`,
    code: 'API_ROUTE_NOT_FOUND',
  });
}

/**
 * Dedicated `/api/*` JSON error middleware. Guarantees any thrown error,
 * async rejection, or malformed JSON payload under `/api` always returns a
 * safe JSON response rather than HTML error pages.
 */
export function apiErrorMiddleware(
  err: Error & { status?: number; statusCode?: number; type?: string },
  _req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({
      error: 'Malformed JSON request body.',
      code: 'INVALID_JSON_BODY',
    });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'Request payload exceeds the 1 MB limit.',
      code: 'PAYLOAD_TOO_LARGE',
    });
    return;
  }

  const rawStatus = typeof err?.status === 'number' ? err.status : err?.statusCode;
  const status =
    typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600
      ? rawStatus
      : 500;

  console.error('[api-error]', status, err?.name || 'Error');
  res.status(status).json({
    error:
      status >= 500
        ? 'An internal server error occurred.'
        : 'Request could not be processed.',
    code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST',
  });
}
