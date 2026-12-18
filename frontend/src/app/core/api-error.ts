import { HttpErrorResponse } from '@angular/common/http';

export const RATE_LIMITED_MESSAGE = 'You are sending requests too quickly. Please wait a moment and try again.';

/**
 * Turns any backend error into one display string. Handles:
 *  - booking-service RFC 7807 ProblemDetail: { title, detail, errors?: { field: msg } }
 *  - ai-service: { statusCode, message: string | string[], issues?: [{ path, message }] }
 *  - network failures (status 0) and non-JSON bodies (e.g. an Nginx 502 HTML page)
 *  - chat transport errors, whose Error.message is the raw response body
 */
export function toErrorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Cannot reach the server. Is the backend running?';
    // Gateway rate limit (protects the shared Gemini quota): the body may be JSON or an HTML page.
    if (error.status === 429) return messageFromBody(error.error) ?? RATE_LIMITED_MESSAGE;
    return messageFromBody(error.error) ?? `Request failed (${error.status}${error.statusText ? ` ${error.statusText}` : ''})`;
  }
  if (error instanceof Error) return messageFromBody(error.message) ?? (error.message || 'Unexpected error');
  return 'Unexpected error';
}

/** Extracts a readable message from an error body, or null if it has no recognisable shape. */
export function messageFromBody(body: unknown): string | null {
  const parsed = typeof body === 'string' ? tryParseJson(body) : body;
  if (!parsed || typeof parsed !== 'object') return null;
  const b = parsed as Record<string, unknown>;

  const base =
    asText(b['detail']) ??
    (Array.isArray(b['message']) ? b['message'].map(String).join('; ') : asText(b['message'])) ??
    asText(b['title']);

  const details: string[] = [];
  if (Array.isArray(b['issues'])) {
    for (const issue of b['issues'] as Array<{ path?: unknown; message?: unknown }>) {
      const path = asText(issue?.path);
      const message = asText(issue?.message);
      if (message) details.push(path ? `${path}: ${message}` : message);
    }
  }
  if (b['errors'] && typeof b['errors'] === 'object' && !Array.isArray(b['errors'])) {
    for (const [field, message] of Object.entries(b['errors'] as Record<string, unknown>)) {
      details.push(`${field}: ${String(message)}`);
    }
  }

  if (!base && details.length === 0) return null;
  if (details.length === 0) return base;
  return base ? `${base} (${details.join('; ')})` : details.join('; ');
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
