import { timingSafeEqual } from 'node:crypto';
import { ConfigurationError, WhatsAppApiError } from './errors.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface JsonRequest {
  method: 'GET' | 'POST' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  /** Serialized with JSON.stringify. */
  body?: unknown;
}

export interface JsonResponse {
  status: number;
  /** Parsed JSON, or undefined when the body is empty or not JSON. */
  body: unknown;
  text: string;
}

export interface FetchOptions {
  /** fetch implementation. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Timeout of each request, in milliseconds: an integer from 1 to 2147483647. Default 30000. */
  timeoutMs?: number;
}

export interface ResolvedFetchOptions {
  fetch: typeof fetch;
  timeoutMs: number;
}

/** The longest delay a Node timer accepts. A longer one fires after 1 ms. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export function resolveFetchOptions(options: FetchOptions): ResolvedFetchOptions {
  // The global fetch is looked up at each request, so a test can replace it after the client is created.
  const fetchImpl: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  if (typeof fetchImpl !== 'function') throw new ConfigurationError('fetch must be a function');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // An unusable value would make every request fail like a network error (NaN is what Number() gives
  // for an environment variable that is not set).
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new ConfigurationError(`timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  return { fetch: fetchImpl, timeoutMs };
}

/**
 * Sends one JSON request and returns the status and body for any HTTP status. Throws
 * WhatsAppApiError with status 0 when there is no response (network error or timeout, including a
 * timeout while the body is read). Redirects are not followed, so the access token never goes to
 * another host.
 */
export async function requestJson(request: JsonRequest, options: ResolvedFetchOptions): Promise<JsonResponse> {
  const headers: Record<string, string> = { Accept: 'application/json', ...request.headers };
  if (request.body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  let text: string;
  try {
    response = await options.fetch(request.url, {
      method: request.method,
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs)
    });
    text = await response.text();
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name;
    const message =
      name === 'TimeoutError' || name === 'AbortError'
        ? `request timed out after ${options.timeoutMs} ms`
        : `request failed: ${(err as Error)?.message ?? String(err)}`;
    throw new WhatsAppApiError(0, message, {}, { cause: err });
  }
  let body: unknown;
  if (text.trim() !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  if (response.status >= 300 && response.status < 400) {
    throw new WhatsAppApiError(response.status, `unexpected redirect (HTTP ${response.status})`, { body: body ?? text });
  }
  return { status: response.status, body, text };
}

/**
 * Turns a non-2xx Graph API response into WhatsAppApiError, reading the documented error object
 * `{ error: { message, type, code, error_subcode, fbtrace_id, error_data } }` when present.
 */
export function graphError(res: JsonResponse): WhatsAppApiError {
  const error = (res.body as { error?: Record<string, unknown> } | undefined)?.error;
  const pick = (key: string): unknown => (error && typeof error === 'object' ? error[key] : undefined);
  const message = typeof pick('message') === 'string' ? (pick('message') as string) : `HTTP ${res.status}`;
  const code = typeof pick('code') === 'number' ? (pick('code') as number) : undefined;
  const subcode = typeof pick('error_subcode') === 'number' ? (pick('error_subcode') as number) : undefined;
  const fbtraceId = typeof pick('fbtrace_id') === 'string' ? (pick('fbtrace_id') as string) : undefined;
  const details = (pick('error_data') as { details?: unknown } | undefined)?.details;
  const full = typeof details === 'string' && details !== '' ? `${message} (${details})` : message;
  return new WhatsAppApiError(res.status, full, { code, subcode, fbtraceId, body: res.body ?? res.text });
}

/** Joins a base URL and a path without doubling or dropping the slash. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** Header value by name, without regard to case. The first value when the header repeats. */
export function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted || value === undefined) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** The raw body as a UTF-8 string. */
export function bodyText(body: string | Uint8Array): string {
  return typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
}

/** Constant-time comparison of two strings (for signatures and tokens). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
