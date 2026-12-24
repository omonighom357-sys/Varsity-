export class ApiResponseParseError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly contentType: string;
  readonly isHtmlFallback: boolean;

  constructor(params: {
    message: string;
    status: number;
    endpoint: string;
    contentType: string;
    isHtmlFallback: boolean;
  }) {
    super(params.message);
    this.name = 'ApiResponseParseError';
    this.status = params.status;
    this.endpoint = params.endpoint;
    this.contentType = params.contentType;
    this.isHtmlFallback = params.isHtmlFallback;
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly endpoint: string;
  readonly payload: Record<string, unknown>;

  constructor(params: {
    message: string;
    status: number;
    endpoint: string;
    code?: string;
    payload?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'ApiHttpError';
    this.status = params.status;
    this.endpoint = params.endpoint;
    this.code = params.code;
    this.payload = params.payload ?? {};
  }
}

function looksLikeHtmlPayload(text: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const head = text.trimStart().slice(0, 64).toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<?xml')
  );
}

/**
 * Safely parses a fetch Response expecting JSON from `/api/*`.
 * Detects SPA/proxy HTML fallbacks (`<!doctype html>`) and invalid JSON without
 * throwing raw browser `SyntaxError: Unexpected token '<'`.
 */
export async function parseApiJsonResponse<T = Record<string, unknown>>(
  res: Response,
  endpoint: string,
): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').trim();
  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (looksLikeHtmlPayload(trimmed, contentType)) {
    throw new ApiResponseParseError({
      message: `The server returned an HTML page instead of JSON for ${endpoint} (HTTP ${res.status}). Ensure the VARSITY EDGE API server is active and routing /api/* requests.`,
      status: res.status,
      endpoint,
      contentType: contentType || 'text/html',
      isHtmlFallback: true,
    });
  }

  if (!trimmed) {
    if (!res.ok) {
      throw new ApiHttpError({
        message: `Request to ${endpoint} failed (HTTP ${res.status}).`,
        status: res.status,
        endpoint,
      });
    }
    return {} as T;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new ApiResponseParseError({
      message: `Invalid JSON response received from ${endpoint} (HTTP ${res.status}).`,
      status: res.status,
      endpoint,
      contentType: contentType || 'unknown',
      isHtmlFallback: false,
    });
  }

  if (!res.ok) {
    const record =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    const msg =
      typeof record.error === 'string' && record.error.trim()
        ? record.error
        : `Request to ${endpoint} failed (HTTP ${res.status}).`;
    const code = typeof record.code === 'string' ? record.code : undefined;
    throw new ApiHttpError({
      message: msg,
      status: res.status,
      endpoint,
      code,
      payload: record,
    });
  }

  return parsed as T;
}
