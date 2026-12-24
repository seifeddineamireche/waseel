import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import {
  DEFAULT_TIMEOUT_MS,
  bodyBytes,
  getHeader,
  graphError,
  joinUrl,
  requestJson,
  resolveFetchOptions,
  safeEqual,
  type JsonResponse,
  type ResolvedFetchOptions
} from '../src/http.js';
import { ConfigurationError, WhatsAppApiError } from '../src/errors.js';

interface Call {
  url: string;
  init: RequestInit;
}

function mockFetch(respond: (call: Call) => Response | Promise<Response>): {
  options: ResolvedFetchOptions;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { options: { fetch: fetchImpl, timeoutMs: 1000 }, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const URL_X = 'https://graph.example.test/v1/x';

test('resolveFetchOptions: defaults', () => {
  const resolved = resolveFetchOptions({});
  assert.equal(resolved.timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(DEFAULT_TIMEOUT_MS, 30_000);
  assert.equal(typeof resolved.fetch, 'function');
});

test('resolveFetchOptions: uses the given fetch and timeout', () => {
  const fetchImpl = (async () => json({})) as typeof fetch;
  const resolved = resolveFetchOptions({ fetch: fetchImpl, timeoutMs: 5 });
  assert.equal(resolved.fetch, fetchImpl);
  assert.equal(resolved.timeoutMs, 5);
});

test('resolveFetchOptions: a global fetch replaced later is the one that is used', async (t) => {
  const { fetch: resolved } = resolveFetchOptions({});
  t.mock.method(globalThis, 'fetch', async () => new Response('mocked'));
  assert.equal(await (await resolved(URL_X)).text(), 'mocked');
});

test('resolveFetchOptions: a timeout or fetch that cannot work is a configuration error', () => {
  const bad = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31, '5000' as unknown as number];
  for (const timeoutMs of bad) {
    assert.throws(() => resolveFetchOptions({ timeoutMs }), ConfigurationError, String(timeoutMs));
    assert.throws(() => resolveFetchOptions({ timeoutMs }), /timeoutMs must be an integer from 1 to 2147483647/);
  }
  for (const timeoutMs of [1, 2 ** 31 - 1]) assert.equal(resolveFetchOptions({ timeoutMs }).timeoutMs, timeoutMs);
  assert.throws(() => resolveFetchOptions({ fetch: {} as typeof fetch }), ConfigurationError);
  assert.throws(() => resolveFetchOptions({ fetch: {} as typeof fetch }), /fetch must be a function/);
});

test('requestJson: POST sends Accept, Content-Type, the JSON body and the caller headers', async () => {
  const { options, calls } = mockFetch(() => json({ id: 'x' }, 201));
  const res = await requestJson(
    { method: 'POST', url: URL_X, headers: { Authorization: 'Bearer t' }, body: { a: 1, b: 'two' } },
    options
  );
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, URL_X);
  assert.equal(call.init.method, 'POST');
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['Accept'], 'application/json');
  assert.equal(headers['Content-Type'], 'application/json');
  assert.equal(headers['Authorization'], 'Bearer t');
  assert.equal(call.init.body, JSON.stringify({ a: 1, b: 'two' }));
  assert.equal(call.init.redirect, 'manual');
  assert.ok(call.init.signal instanceof AbortSignal);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: 'x' });
});

test('requestJson: GET without a body sends no Content-Type and no body', async () => {
  const { options, calls } = mockFetch(() => json({ ok: true }));
  await requestJson({ method: 'GET', url: URL_X, headers: {} }, options);
  const call = calls[0]!;
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['Accept'], 'application/json');
  assert.equal(headers['Content-Type'], undefined);
  assert.equal(call.init.body, undefined);
});

test('requestJson: a non-JSON body gives body undefined and keeps the text', async () => {
  const { options } = mockFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
  const res = await requestJson({ method: 'GET', url: URL_X, headers: {} }, options);
  assert.equal(res.status, 502);
  assert.equal(res.body, undefined);
  assert.equal(res.text, '<html>Bad gateway</html>');
});

test('requestJson: an empty body gives body undefined', async () => {
  const { options } = mockFetch(() => new Response(null, { status: 204 }));
  const res = await requestJson({ method: 'GET', url: URL_X, headers: {} }, options);
  assert.equal(res.status, 204);
  assert.equal(res.body, undefined);
  assert.equal(res.text, '');
});

test('requestJson: 4xx and 5xx are returned, not thrown', async () => {
  for (const status of [400, 401, 404, 422, 500, 503]) {
    const { options } = mockFetch(() => json({ error: { message: 'nope' } }, status));
    const res = await requestJson({ method: 'GET', url: URL_X, headers: {} }, options);
    assert.equal(res.status, status);
    assert.deepEqual(res.body, { error: { message: 'nope' } });
  }
});

test('requestJson: a network error becomes WhatsAppApiError with status 0', async () => {
  const cause = new TypeError('fetch failed');
  const { options } = mockFetch(() => {
    throw cause;
  });
  await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {} }, options), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 0);
    assert.match(err.message, /request failed: fetch failed/);
    assert.equal(err.cause, cause);
    return true;
  });
});

test('requestJson: the error names the reason that fetch keeps in its cause', async () => {
  const reason = (code: unknown): Error => Object.assign(new Error('getaddrinfo ENOTFOUND graph.facebook.com'), { code });
  const cases: [thrown: Error, message: string][] = [
    [new TypeError('fetch failed', { cause: reason('ENOTFOUND') }), 'request failed: fetch failed (ENOTFOUND)'],
    [new Error('connect ECONNREFUSED 127.0.0.1:443', { cause: reason('ECONNREFUSED') }), 'request failed: connect ECONNREFUSED 127.0.0.1:443'],
    [new TypeError('fetch failed', { cause: new Error('bad port') }), 'request failed: fetch failed (bad port)'],
    [new TypeError('fetch failed', { cause: new Error('') }), 'request failed: fetch failed'],
    [new TypeError('fetch failed', { cause: reason(7) }), 'request failed: fetch failed'],
    [new TypeError('fetch failed', { cause: null }), 'request failed: fetch failed'],
    // As when a proxy refuses the tunnel: the code of the first cause is the 0 of every DOMException.
    [
      new TypeError('fetch failed', {
        cause: Object.assign(reason(0), { cause: Object.assign(new Error('Proxy response (407) !== 200 when HTTP Tunneling'), { code: 'UND_ERR_ABORTED' }) })
      }),
      'request failed: fetch failed (Proxy response (407) !== 200 when HTTP Tunneling)'
    ],
    // As from a wrapper that throws an error of its own over the one of Node's fetch.
    [new Error('POST failed', { cause: new TypeError('fetch failed', { cause: reason('ENOTFOUND') }) }), 'request failed: POST failed (ENOTFOUND)'],
    [new Error('POST failed', { cause: new TypeError('fetch failed', { cause: new Error('bad port') }) }), 'request failed: POST failed (bad port)'],
    [new Error('POST failed', { cause: new TypeError('fetch failed') }), 'request failed: POST failed (fetch failed)']
  ];
  for (const [thrown, message] of cases) {
    const { options } = mockFetch(() => {
      throw thrown;
    });
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {} }, options), { status: 0, message });
  }
});

test('requestJson: something thrown that is not an Error is still reported', async () => {
  for (const thrown of ['offline', null]) {
    const { options } = mockFetch(() => {
      throw thrown;
    });
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {} }, options), {
      name: 'WhatsAppApiError',
      message: `request failed: ${thrown}`
    });
  }
});

test('requestJson: an error whose message is not a text is still reported', async () => {
  const cases: [thrown: unknown, message: string][] = [
    [{ message: 403 }, 'request failed: 403'],
    [{ message: { code: 7 } }, 'request failed: [object Object]'],
    [Object.create(null), 'request failed: an error that cannot be shown']
  ];
  for (const [thrown, message] of cases) {
    const { options } = mockFetch(() => {
      throw thrown;
    });
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {}, token: 'EAAJB1x2y3' }, options), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError, String(err));
      assert.deepEqual([err.status, err.message, err.cause], [0, message, thrown]);
      return true;
    });
  }
});

test('requestJson: a timeout of the caller\'s own fetch is not reported as timeoutMs', async () => {
  const { options } = mockFetch(() => {
    throw Object.assign(new Error('gave up after 5 seconds'), { name: 'TimeoutError' });
  });
  await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {} }, options), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 0);
    assert.equal(err.message, 'request failed: gave up after 5 seconds');
    return true;
  });
});

test('requestJson: a body that cannot be written as JSON is not reported as a failed request', async () => {
  const { options, calls } = mockFetch(() => json({}));
  await assert.rejects(requestJson({ method: 'POST', url: URL_X, headers: {}, body: { n: 1n } }, options), TypeError);
  assert.equal(calls.length, 0);
});

test('requestJson: the token is sent as a bearer token and kept out of the answer and the errors', async () => {
  const token = 'EAAJB1x2y3';
  const request = { method: 'GET' as const, url: URL_X, headers: {}, token };
  const quoted = mockFetch(() => json({ error: { message: `Malformed access token ${token}: ${token} has expired`, code: 190 } }, 401));
  const res = await requestJson(request, quoted.options);
  assert.equal((quoted.calls[0]?.init.headers as Record<string, string>)['Authorization'], `Bearer ${token}`);
  assert.deepEqual(res.body, { error: { message: 'Malformed access token [access token]: [access token] has expired', code: 190 } });
  assert.ok(!res.text.includes(token));
  // JSON may escape a character of the token. PHP writes "/" as "\/".
  const quote = 'Malformed access token EAAJB\\/1x2y3: EAAJB\\/1x2y3 has expired';
  const slashed = mockFetch(() => new Response(`{"error":{"message":"${quote}","code":190}}`, { status: 401 }));
  assert.deepEqual((await requestJson({ ...request, token: 'EAAJB/1x2y3' }, slashed.options)).body, res.body);
  // A proxy or a mock can also answer with a map that has the token as a key.
  const keyed = mockFetch(() => new Response('{"calls":[{"EAAJB\\/1x2y3":{"count":1},"other":2}]}'));
  assert.deepEqual((await requestJson({ ...request, token: 'EAAJB/1x2y3' }, keyed.options)).body, {
    calls: [{ '[access token]': { count: 1 }, other: 2 }]
  });
  // A fetch wrapper may attach the whole request to its error, at any depth.
  const config = { headers: { Authorization: `Bearer ${token}` } };
  const headers = new Headers(config.headers);
  const send = Object.assign(() => undefined, { token });
  for (const error of [
    new TypeError(`invalid header value "Bearer ${token}"`),
    Object.assign(new Error('failed'), { config }),
    Object.assign(new Error('failed'), { headers }),
    Object.assign(new Error('failed'), { cause: { request: new Request(URL_X, { headers }) } }),
    Object.assign(new Error('failed'), { a: { b: { c: { d: { e: { f: { g: { headers } } } } } } } }),
    Object.assign(new Error('failed'), { a: { b: { c: { d: { e: { f: { g: new Request(URL_X, { headers }) } } } } } } }),
    // Only an inspect that ignores the object's own method shows the properties of a function.
    Object.assign(new Error('failed'), { send, [inspect.custom]: () => 'failed' }),
    new Error('failed', { cause: Object.assign(new Error('inner'), { config }) }),
    Object.assign(new Error('failed'), { context: { attempts: [{ error: { response: { config } } }] } }),
    Object.assign(new Error('failed'), { sent: `${'x'.repeat(20_000)} Authorization: Bearer ${token}` })
  ]) {
    const { options } = mockFetch(() => {
      throw error;
    });
    await assert.rejects(requestJson(request, options), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.equal(err.status, 0);
      assert.match(err.message, /details withheld because they contained the access token/);
      assert.ok(!inspect(err, { depth: 20, showHidden: true, customInspect: false }).includes(token));
      assert.ok(!inspect(err, { depth: 20 }).includes(token));
      return true;
    });
  }
  const unprintable = mockFetch(() => {
    const show = (): string => {
      throw new Error('cannot be shown');
    };
    throw Object.assign(new Error('failed'), { send, [inspect.custom]: show });
  });
  await assert.rejects(requestJson(request, unprintable.options), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.message, 'request failed: failed (details withheld because they could not be searched for the access token)');
    assert.equal(err.cause, undefined);
    return true;
  });
  // A short token, as in a test, must not blank out ordinary words.
  const short = mockFetch(() => json({ error: { message: 'Invalid OAuth access token.' } }, 401));
  assert.equal((await requestJson({ ...request, token: 'token' }, short.options)).text, '{"error":{"message":"Invalid OAuth access token."}}');
  const failing = mockFetch(() => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(requestJson({ ...request, token: 't' }, failing.options), /request failed: fetch failed/);
});

test('requestJson: an error that leads to many objects is searched for the token quickly', async () => {
  const token = 'EAAJB1x2y3z4';
  // As the error of axios, which leads to its agent, all open sockets and their requests.
  const linked = (count: number, last: object): Error => {
    const sockets = Array.from({ length: count }, (_, id) => ({ id, agent: {} }));
    for (const socket of sockets) socket.agent = { sockets: [...sockets] };
    return Object.assign(new Error('socket hang up'), { sockets, last });
  };
  const failing = [
    { error: linked(12, { bytes: Buffer.from(token) }), withheld: false },
    { error: linked(500, new Map([['a', new Set([{ header: `Bearer ${token}` }])]])), withheld: true },
    { error: linked(1000, {}), withheld: true }, // as in the last two, too much to search
    { error: linked(1, new Array(200_000).fill(0)), withheld: true },
    { error: linked(1, new Set(Array.from({ length: 200_000 }, (_, i) => i))), withheld: true }
  ];
  const start = performance.now();
  for (const { error, withheld } of failing) {
    const { options } = mockFetch(() => {
      throw error;
    });
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {}, token }, options), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.match(err.message, withheld ? /^request failed: socket hang up \(details withheld because they / : /^request failed: socket hang up$/);
      assert.equal(err.cause === undefined, withheld);
      return true;
    });
  }
  assert.ok(performance.now() - start < 2000, `took ${performance.now() - start} ms`);
});

test('requestJson: on Bun, an error is kept back when only the inspect of Bun shows the token in it', async () => {
  const token = 'EAAJB1x2y3z4';
  const { options } = mockFetch(() => {
    throw new TypeError('fetch failed');
  });
  Object.assign(globalThis, { Bun: { inspect: () => `Headers { "authorization": "Bearer ${token}" }` } });
  try {
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {}, token }, options), (err: unknown) => {
      assert.match(String(err), /details withheld/);
      return err instanceof WhatsAppApiError && err.cause === undefined;
    });
  } finally {
    Reflect.deleteProperty(globalThis, 'Bun');
  }
});

/** An answer that never comes: it fails when the request is aborted. If that does not happen, the test fails and does not hang. */
function untilAborted(init: RequestInit | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    // It also keeps the process alive, which the timer of AbortSignal.timeout() does not.
    const lost = setTimeout(() => reject(new Error('the request was not aborted')), 5000);
    init?.signal?.addEventListener('abort', () => {
      clearTimeout(lost);
      reject(init.signal?.reason);
    });
  });
}

test('requestJson: a timeout is still named when the error quotes the token', async () => {
  const token = 'EAAJB1x2y3z4';
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) =>
    untilAborted(init).catch((err: Error) => {
      throw Object.assign(new Error(err.message), { headers: init?.headers });
    })) as typeof fetch;
  await assert.rejects(
    requestJson({ method: 'GET', url: URL_X, headers: {}, token }, { fetch: fetchImpl, timeoutMs: 20 }),
    (err: unknown) => {
      assert.match(String(err), /timed out after 20 ms/);
      assert.ok(!inspect(err, { depth: 20, showHidden: true }).includes(token));
      return true;
    }
  );
});

test('requestJson: a request that never answers is aborted by timeoutMs', async () => {
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => untilAborted(init)) as typeof fetch;
  await assert.rejects(
    requestJson({ method: 'GET', url: URL_X, headers: {} }, { fetch: fetchImpl, timeoutMs: 20 }),
    (err: unknown) => err instanceof WhatsAppApiError && err.status === 0 && /timed out after 20 ms/.test(err.message)
  );
});

test('requestJson: a timeout while the body is read becomes WhatsAppApiError status 0', async () => {
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) =>
    ({ status: 200, text: () => untilAborted(init) }) as unknown as Response) as typeof fetch;
  await assert.rejects(
    requestJson({ method: 'GET', url: URL_X, headers: {} }, { fetch: fetchImpl, timeoutMs: 50 }),
    (err: unknown) => err instanceof WhatsAppApiError && err.status === 0 && /timed out after 50 ms/.test(err.message)
  );
});

test('requestJson: any other error while the body is read becomes status 0', async () => {
  const fetchImpl = (async () =>
    ({
      status: 200,
      text: async () => {
        throw new TypeError('terminated');
      }
    }) as unknown as Response) as typeof fetch;
  await assert.rejects(
    requestJson({ method: 'GET', url: URL_X, headers: {} }, { fetch: fetchImpl, timeoutMs: 50 }),
    (err: unknown) => err instanceof WhatsAppApiError && err.status === 0 && /request failed: terminated/.test(err.message)
  );
});

test('requestJson: a redirect is an error, and is not followed', async () => {
  const { options, calls } = mockFetch(
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } })
  );
  await assert.rejects(
    requestJson({ method: 'POST', url: URL_X, headers: { Authorization: 'Bearer t' }, body: {} }, options),
    (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.equal(err.status, 302);
      assert.match(err.message, /unexpected redirect/);
      return true;
    }
  );
  assert.equal(calls.length, 1);
  for (const status of [300, 399]) {
    const refused = mockFetch(() => json({ moved: true }, status));
    await assert.rejects(requestJson({ method: 'GET', url: URL_X, headers: {} }, refused.options), { status, body: { moved: true } });
  }
});

test('graphError: reads message, code, subcode and fbtrace id', () => {
  const res: JsonResponse = {
    status: 400,
    text: '',
    body: {
      error: {
        message: '(#131030) Recipient phone number not in allowed list',
        type: 'OAuthException',
        code: 131030,
        error_subcode: 2494073,
        fbtrace_id: 'AbCdEf'
      }
    }
  };
  const err = graphError(res);
  assert.ok(err instanceof WhatsAppApiError);
  assert.equal(err.status, 400);
  assert.equal(err.message, '(#131030) Recipient phone number not in allowed list');
  assert.equal(err.code, 131030);
  assert.equal(err.subcode, 2494073);
  assert.equal(err.fbtraceId, 'AbCdEf');
  assert.equal(err.body, res.body);
});

test('graphError: appends error_data.details to the message', () => {
  const err = graphError({
    status: 400,
    text: '',
    body: { error: { message: 'Param invalid', code: 100, error_data: { messaging_product: 'whatsapp', details: 'Body is too long' } } }
  });
  assert.equal(err.message, 'Param invalid (Body is too long)');
  assert.equal(err.details, 'Body is too long');
  assert.equal(err.code, 100);
});

test('graphError: takes the explanation from error_user_msg when there are no details', () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api
  const refused = (error: object): [string, string | undefined] => {
    const { message, details } = graphError({ status: 400, text: '', body: { error: { message: 'Invalid parameter', code: 100, ...error } } });
    return [message, details];
  };
  const why = 'Unable to query this combination of product types.';
  assert.deepEqual(refused({ error_user_title: 'Invalid query', error_user_msg: why }), [`Invalid parameter (${why})`, why]);
  assert.deepEqual(refused({ error_user_msg: why, error_data: { details: 'Body is too long' } }), ['Invalid parameter (Body is too long)', 'Body is too long']);
  assert.deepEqual(refused({ error_user_msg: '' }), ['Invalid parameter', undefined]);
});

test('graphError: ignores an empty or non-string details', () => {
  for (const error_data of [{ details: '' }, { details: 5 }, 'text', null, undefined]) {
    const err = graphError({ status: 400, text: '', body: { error: { message: 'm', error_data } } });
    assert.equal(err.message, 'm');
    assert.equal(err.details, undefined);
  }
});

test('graphError: without a Graph error object it uses the status and keeps the text', () => {
  const err = graphError({ status: 502, text: '<html>Bad gateway</html>', body: undefined });
  assert.equal(err.status, 502);
  assert.equal(err.message, 'HTTP 502');
  assert.equal(err.code, undefined);
  assert.equal(err.body, '<html>Bad gateway</html>');
});

test('graphError: fields of the wrong type are ignored', () => {
  const err = graphError({
    status: 400,
    text: '',
    body: { error: { message: 42, code: '100', error_subcode: '1', fbtrace_id: 7 } }
  });
  assert.equal(err.message, 'HTTP 400');
  assert.equal(err.code, undefined);
  assert.equal(err.subcode, undefined);
  assert.equal(err.fbtraceId, undefined);
});

test('graphError: an error that is not an object does not crash', () => {
  assert.equal(graphError({ status: 500, text: '', body: { error: 'oops' } }).message, 'HTTP 500');
  assert.equal(graphError({ status: 500, text: '', body: { error: null } }).message, 'HTTP 500');
  assert.equal(graphError({ status: 500, text: '', body: null }).message, 'HTTP 500');
});

test('joinUrl: handles slashes on either side', () => {
  assert.equal(joinUrl('https://graph.test', 'v1/x'), 'https://graph.test/v1/x');
  assert.equal(joinUrl('https://graph.test/', 'v1/x'), 'https://graph.test/v1/x');
  assert.equal(joinUrl('https://graph.test', '/v1/x'), 'https://graph.test/v1/x');
  assert.equal(joinUrl('https://graph.test//', '//v1/x'), 'https://graph.test/v1/x');
  assert.equal(joinUrl('https://graph.test/base', 'x'), 'https://graph.test/base/x');
});

test('getHeader: matches names without regard to case', () => {
  const headers = { 'X-Hub-Signature-256': 'sha256=abc', 'content-type': 'application/json' };
  assert.equal(getHeader(headers, 'x-hub-signature-256'), 'sha256=abc');
  assert.equal(getHeader(headers, 'X-HUB-SIGNATURE-256'), 'sha256=abc');
  assert.equal(getHeader(headers, 'Content-Type'), 'application/json');
});

test('getHeader: arrays give the first value, missing gives undefined', () => {
  assert.equal(getHeader({ 'x-a': ['one', 'two'] }, 'x-a'), 'one');
  assert.equal(getHeader({ 'x-a': undefined }, 'x-a'), undefined);
  assert.equal(getHeader({}, 'x-a'), undefined);
  assert.equal(getHeader({ 'x-a': [] }, 'x-a'), undefined);
  assert.equal(getHeader(undefined as unknown as Record<string, string>, 'x-a'), undefined);
});

test('getHeader: reads a Fetch Headers object', () => {
  const headers = new Headers({ 'X-Hub-Signature-256': 'sha256=abc' });
  assert.equal(getHeader(headers, 'x-hub-signature-256'), 'sha256=abc');
  assert.equal(getHeader(headers, 'x-other'), undefined);
});

test('bodyBytes: text is encoded as UTF-8, and bytes of any kind are taken as they are', () => {
  const text = '{"name":"سارة"}';
  const bytes = new TextEncoder().encode(text);
  const padded = Buffer.concat([Buffer.from('xx'), bytes, Buffer.from('yy')]);
  const inputs = [text, bytes, Buffer.from(bytes), padded.subarray(2, 2 + bytes.length), new Uint8Array(bytes).buffer];
  for (const input of inputs) assert.equal(bodyBytes(input)?.toString('utf8'), text);
  for (const input of [undefined, null, 7, {}, [1, 2], { length: 3 }, new Date()]) assert.equal(bodyBytes(input), undefined);
});

test('safeEqual: equal, different, different length, empty and non-ASCII', () => {
  assert.equal(safeEqual('abc123', 'abc123'), true);
  assert.equal(safeEqual('abc123', 'abc124'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(safeEqual('', 'a'), false);
  assert.equal(safeEqual('سارة', 'سارة'), true);
  assert.equal(safeEqual('سارة', 'سارا'), false);
});
