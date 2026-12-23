import { timingSafeEqual } from 'node:crypto';
import { inspect, types } from 'node:util';
import { ConfigurationError, WhatsAppApiError } from './errors.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface JsonRequest {
  method: 'GET' | 'POST' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  /** Access token, sent as a bearer token. It is kept out of the answer and of every error. */
  token?: string;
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
  fetch?: typeof fetch | undefined;
  /** Timeout of each request, in milliseconds: an integer from 1 to 2147483647. Default 30000. */
  timeoutMs?: number | undefined;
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

/** Shorter tokens are not real, and one such as "token" in a test would blank out ordinary words. */
const MIN_TOKEN_LENGTH = 10;

function quotesToken(text: string, token: string | undefined): token is string {
  return token !== undefined && token.length >= MIN_TOKEN_LENGTH && text.includes(token);
}

/** Text from the server without the access token, which Meta quotes when it is malformed. */
function withoutToken(text: string, token: string | undefined): string {
  return quotesToken(text, token) ? text.replaceAll(token, '[access token]') : text;
}

/** A failure before a complete answer. Left out when it quotes the token, as errors of some fetch implementations do. */
function transportError(err: unknown, timedOutAfter: number | undefined, token: string | undefined): WhatsAppApiError {
  const reason = (err as Error | null)?.message ?? String(err);
  const leaks = quotesToken(reason + inspect(err, { depth: 5, customInspect: false }), token);
  let message = `request failed: ${reason}`;
  if (leaks) message = 'request failed (details withheld because they contained the access token)';
  if (timedOutAfter !== undefined) message = `request timed out after ${timedOutAfter} ms`;
  return new WhatsAppApiError(0, message, {}, leaks ? undefined : { cause: err });
}

/**
 * Sends one JSON request and returns the status and body for any HTTP status. Throws
 * WhatsAppApiError with status 0 when there is no response (network error or timeout, including a
 * timeout while the body is read). Redirects are not followed, so the access token never goes to
 * another host.
 */
export async function requestJson(request: JsonRequest, options: ResolvedFetchOptions): Promise<JsonResponse> {
  const headers: Record<string, string> = { Accept: 'application/json', ...request.headers };
  if (request.token !== undefined) headers['Authorization'] = `Bearer ${request.token}`;
  if (request.body !== undefined) headers['Content-Type'] = 'application/json';
  const content = request.body === undefined ? {} : { body: JSON.stringify(request.body) };
  const { fetch: send, timeoutMs } = options; // called without a receiver, which some native fetches refuse
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let text: string;
  try {
    response = await send(request.url, { method: request.method, headers, ...content, redirect: 'manual', signal });
    text = withoutToken(await response.text(), request.token);
  } catch (err) {
    throw transportError(err, signal.aborted ? timeoutMs : undefined, request.token);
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
 * Turns a refusing Graph API response into WhatsAppApiError, reading the documented error object
 * `{ error: { message, type, code, error_subcode, fbtrace_id, error_data } }` when present.
 */
export function graphError(res: JsonResponse): WhatsAppApiError {
  const error = (res.body as { error?: Record<string, unknown> } | undefined)?.error;
  const pick = (key: string): unknown => (error && typeof error === 'object' ? error[key] : undefined);
  const message = typeof pick('message') === 'string' ? (pick('message') as string) : `HTTP ${res.status}`;
  const code = typeof pick('code') === 'number' ? (pick('code') as number) : undefined;
  const subcode = typeof pick('error_subcode') === 'number' ? (pick('error_subcode') as number) : undefined;
  const fbtraceId = typeof pick('fbtrace_id') === 'string' ? (pick('fbtrace_id') as string) : undefined;
  const errorData = pick('error_data') as { details?: unknown } | null | undefined;
  const details = typeof errorData?.details === 'string' && errorData.details !== '' ? errorData.details : undefined;
  const full = details === undefined ? message : `${message} (${details})`;
  return new WhatsAppApiError(res.status, full, { code, subcode, fbtraceId, details, body: res.body ?? res.text });
}

/** Joins a base URL and a path without doubling or dropping the slash. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** Something read with `get(name)`, such as the Fetch `Headers` and `URLSearchParams` objects. */
export interface ValueReader {
  get(name: string): string | null;
}

export function isReader(value: unknown): value is ValueReader {
  return typeof (value as Partial<ValueReader> | null | undefined)?.get === 'function';
}

/** Request headers: a plain object, as Node and Express give them, or a Fetch `Headers` object. */
export type HeadersSource = Record<string, string | string[] | undefined> | ValueReader;

/** Header value by name, without regard to case. The first value when the header repeats. */
export function getHeader(headers: HeadersSource, name: string): string | undefined {
  if (isReader(headers)) return headers.get(name) ?? undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== wanted || value === undefined) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** A request body exactly as received. */
export type RawBody = string | Uint8Array | ArrayBuffer;

/** The bytes of a raw body, or undefined for anything else, such as a body that was already parsed. */
export function bodyBytes(body: unknown): Buffer | undefined {
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (types.isUint8Array(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (types.isAnyArrayBuffer(body)) return Buffer.from(body);
  return undefined;
}

/** Constant-time comparison of two strings (for signatures and tokens). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
