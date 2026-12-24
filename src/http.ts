import { timingSafeEqual } from 'node:crypto';
import { inspect, types } from 'node:util';
import { asRecord } from './checks.js';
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
  /** Sent in place of `body`. */
  encoded?: EncodedBody;
  /** How many times to send it again when Meta refuses it for its speed. Default 0. */
  maxRetries?: number;
}

/**
 * Bytes that Blob and fetch take: Uint8Array<ArrayBuffer>. Before 5.7 TypeScript does not know it by that name,
 * and there Uint8Array.of() gives a plain Uint8Array.
 */
export type Bytes = ReturnType<typeof Uint8Array.of> & { buffer: ArrayBuffer };

/** A request body as bytes, with its Content-Type. */
export interface EncodedBody {
  type: string;
  bytes: Bytes;
}

export interface JsonResponse {
  status: number;
  /** Parsed JSON, or undefined when the body is empty or not JSON. */
  body: unknown;
  text: string;
}

export interface FetchOptions {
  /** fetch implementation. Default: the global fetch. It must honour the `signal` it is given, or `timeoutMs` has no effect, and `redirect: 'manual'`, or a redirect can take the token to another host. */
  fetch?: typeof fetch | undefined;
  /** Timeout of each request, in milliseconds: an integer from 1 to 2147483647. Default 30000. Node's own fetch stops connecting after 10 seconds all the same. */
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

/**
 * Enough for an error of axios with 20 open connections, to all of which it leads. When hundreds of connections break
 * at once, a search of all that each error leads to would block the process for seconds.
 */
const MAX_SEARCHED = 2000;

/**
 * Whether the token is anywhere in an object, however deep: a logger that writes JSON goes deeper than the console.
 * Each object is read once, unlike with inspect, which shows an object again on each way to it. Gives undefined
 * when there is too much to search.
 */
function holdsToken(root: unknown, token: string): boolean | undefined {
  const found = new Set([root]);
  for (const value of found) {
    if (typeof value === 'string' && quotesToken(value, token)) return true;
    // The environment of the process often has the token, and says nothing about the error.
    if (typeof value !== 'object' || value === null || value === globalThis.process || ArrayBuffer.isView(value)) continue;
    const isList = Array.isArray(value);
    const isCollection = value instanceof Map || value instanceof Set;
    if (found.size + (isList ? value.length : isCollection ? value.size : 0) > MAX_SEARCHED) return undefined;
    if (isCollection) for (const entry of [...value].flat()) found.add(entry);
    // Their content is in private fields.
    if (/^\[object (?:Headers|Request)\]$/.test(Object.prototype.toString.call(value))) found.add(inspect(value, { depth: 5 }));
    for (const key of Reflect.ownKeys(value)) {
      found.add(key);
      found.add(Object.getOwnPropertyDescriptor(value, key)?.value); // does not call a getter
    }
  }
  return false;
}

/** Whether the token is in what a log would show of an error, or undefined when that is not known. */
function showsToken(err: unknown, token: string | undefined): boolean | undefined {
  if (token === undefined || token.length < MIN_TOKEN_LENGTH) return false;
  // On Bun, this inspect shows a Headers or Request object as empty, and the one that the console uses does not.
  const { Bun } = globalThis as { Bun?: { inspect: typeof inspect } };
  try {
    const holds = holdsToken(err, token);
    if (holds !== false) return holds;
    // A Headers or Request object shows its content only with customInspect, and other objects can hide some with it.
    return [inspect, Bun?.inspect].some((show) =>
      [true, false].some((customInspect) => show !== undefined && quotesToken(show(err, { depth: 5, customInspect }), token))
    );
  } catch {
    return undefined; // The error has an inspect method that throws.
  }
}

/** What was thrown, as text. A fetch wrapper can throw anything, also a parsed answer whose message is an object. */
function reasonOf(err: unknown): string {
  try {
    type Cause = { code?: unknown; message?: unknown; cause?: Cause } | null | undefined;
    const { message, cause: thrown } = (err ?? {}) as { message?: unknown; cause?: Cause };
    const reason = String(message ?? err);
    // Node's fetch says only "fetch failed". Why is in its cause, as a code such as ENOTFOUND or else in words.
    // A wrapper can throw an error of its own over the one of fetch, and then why is one cause deeper.
    const cause = thrown?.message === 'fetch failed' ? (thrown.cause ?? thrown) : thrown;
    let why = cause?.code ?? cause?.message;
    // When a proxy refuses the tunnel, that is a DOMException with the code 0. The answer of the proxy is one cause deeper.
    if (typeof why !== 'string') why = cause?.cause?.message;
    return typeof why === 'string' && !reason.includes(why) ? `${reason} (${why})` : reason;
  } catch {
    return 'an error that cannot be shown';
  }
}

/**
 * A failure before a complete answer. What was thrown is the cause, unless it leads to the token, as with the errors
 * of some fetch implementations that hold the whole request.
 */
function transportError(err: unknown, timedOutAfter: number | undefined, token: string | undefined): WhatsAppApiError {
  const reason = reasonOf(err);
  const isQuoted = quotesToken(reason, token);
  const leaks = isQuoted || showsToken(err, token);
  let message = isQuoted ? 'request failed' : `request failed: ${reason}`;
  if (leaks) message += ' (details withheld because they contained the access token)';
  if (leaks === undefined) message += ' (details withheld because they could not be searched for the access token)';
  if (timedOutAfter !== undefined) message = `request timed out after ${timedOutAfter} ms`;
  return new WhatsAppApiError(0, message, {}, leaks === false ? { cause: err } : undefined);
}

/**
 * Sends one request and lets `read` take the answer. Throws WhatsAppApiError with status 0 when there
 * is no complete answer (network error or timeout, including a timeout while the body is read).
 * Redirects are not followed, so the access token never goes to another host.
 */
async function exchange<T>(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string | Bytes },
  token: string | undefined,
  options: ResolvedFetchOptions,
  read: (response: Response) => Promise<T>
): Promise<T> {
  const headers = token === undefined ? init.headers : { ...init.headers, Authorization: `Bearer ${token}` };
  const { fetch: send, timeoutMs } = options; // called without a receiver, which some native fetches refuse
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await read(await send(url, { ...init, headers, redirect: 'manual', signal }));
  } catch (err) {
    if (err instanceof WhatsAppApiError) throw err;
    throw transportError(err, signal.aborted ? timeoutMs : undefined, token);
  }
}

async function readJson(response: Response, token: string | undefined): Promise<JsonResponse> {
  const received = await response.text();
  const text = withoutToken(received, token);
  // The token is taken out of texts and keys after parsing, because JSON may escape one of its characters, such as "/".
  const clean = (_key: string, value: unknown): unknown => {
    if (typeof value === 'string') return withoutToken(value, token);
    const entries = Object.entries(asRecord(value) ?? {});
    if (!entries.some(([key]) => quotesToken(key, token))) return value;
    return Object.fromEntries(entries.map(([key, item]) => [withoutToken(key, token), item]));
  };
  let body: unknown;
  try {
    body = JSON.parse(received, clean);
  } catch {
    // Empty, or not JSON.
  }
  if (response.status >= 300 && response.status < 400) {
    throw new WhatsAppApiError(response.status, `unexpected redirect (HTTP ${response.status})`, { body: body ?? text });
  }
  return { status: response.status, body, text };
}

/**
 * The refusals of a message that came too fast: 130429 for all the messages of the phone number, 131056
 * for those to one user. The codes 4 and 80007 are not here, because they count the requests of an
 * hour, and Meta says to stop when that limit is reached: more calls make the wait longer.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes#throttling-errors
 * https://developers.facebook.com/docs/graph-api/overview/rate-limiting
 */
function sentTooFast(res: JsonResponse): boolean {
  const { error, messages } = asRecord(res.body) ?? {};
  const code = asRecord(error)?.code;
  // An answer that also has a message id would not be a clear refusal.
  return messages === undefined && (code === 130429 || code === 131056);
}

/**
 * Meta: "retry after 4^X seconds (starting with X=0 and increasing X by 1 after each failure)". Up to as
 * much again is added at random, so that messages refused together are not all sent together again.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits
 */
function waitToRetry(retry: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 4 ** retry * 1000 * (1 + Math.random())));
}

/**
 * Sends a request and returns the status and the JSON body for any HTTP status. Throws as `exchange` does.
 * It is sent again only when `maxRetries` allows it, and only after an answer that refuses it for its speed.
 */
export async function requestJson(request: JsonRequest, options: ResolvedFetchOptions): Promise<JsonResponse> {
  const init: Parameters<typeof exchange>[1] = {
    method: request.method,
    headers: { Accept: 'application/json', ...request.headers }
  };
  if (request.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(request.body);
  }
  if (request.encoded !== undefined) {
    init.headers['Content-Type'] = request.encoded.type;
    init.body = request.encoded.bytes;
  }
  for (let retry = 0; ; retry += 1) {
    const res = await exchange(request.url, init, request.token, options, (response) => readJson(response, request.token));
    if (retry >= (request.maxRetries ?? 0) || !sentTooFast(res)) return res;
    await waitToRetry(retry);
  }
}

/** Downloads a file into memory. A refusal, or a file of more than `maxBytes`, is a WhatsAppApiError. */
export async function requestBytes(
  url: string,
  token: string,
  maxBytes: number,
  options: ResolvedFetchOptions
): Promise<{ data: Bytes; mimeType: string | undefined }> {
  return exchange(url, { method: 'GET', headers: {} }, token, options, async (response) => {
    if (!response.ok) throw graphError(await readJson(response, token));
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      // Leaving the loop ends the download.
      if (size > maxBytes) throw new WhatsAppApiError(response.status, `the file is larger than ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { data, mimeType: response.headers.get('content-type') ?? undefined };
  });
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
  // The pages on templates and on the Graph API have the explanation in the second one.
  const details = [errorData?.details, pick('error_user_msg')].find((text) => typeof text === 'string' && text !== '') as string | undefined;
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

/**
 * Header value by name, without regard to case. The first value of an array. A repeated header that Node or
 * `Headers` has joined into one text, such as `a, b`, is returned like that.
 */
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
