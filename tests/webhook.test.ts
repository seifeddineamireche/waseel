import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { ConfigurationError, WebhookVerificationError } from '../src/errors.js';
import {
  parseWebhook,
  readRawBody,
  verifySignature,
  verifySubscription,
  verifyWebhook,
  type IncomingMessage,
  type WebhookEvents
} from '../src/webhook.js';

const SECRET = 'app-secret-for-tests';
const WABA_ID = '102290129340398';
const PHONE_ID = '106540352242922';
const DISPLAY = '15550783881';
const USER = '16315551181';

// Documented formula: "sha256=" + hex(HMAC-SHA256(rawBody, appSecret)).
// https://developers.facebook.com/docs/graph-api/webhooks/getting-started
function sign(body: string | Uint8Array, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

// Envelope shaped like https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages
function envelope(value: Record<string, unknown>): Record<string, unknown> {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA_ID,
        changes: [
          {
            field: 'messages',
            value: { messaging_product: 'whatsapp', metadata: { display_phone_number: DISPLAY, phone_number_id: PHONE_ID }, ...value }
          }
        ]
      }
    ]
  };
}

function incoming(message: Record<string, unknown>): Record<string, unknown> {
  return envelope({
    contacts: [{ profile: { name: 'Sheena Nelson' }, wa_id: USER }],
    messages: [{ from: USER, id: 'wamid.ABGGFlA5Fpa', timestamp: '1504902988', ...message }]
  });
}

function status(value: Record<string, unknown>): Record<string, unknown> {
  return envelope({
    statuses: [{ id: 'wamid.OUT1', recipient_id: USER, timestamp: '1750000000', ...value }]
  });
}

function only(events: WebhookEvents): IncomingMessage {
  assert.equal(events.messages.length, 1);
  const m = events.messages[0];
  assert.ok(m);
  return m;
}

function pick<T extends IncomingMessage['type']>(m: IncomingMessage, type: T): Extract<IncomingMessage, { type: T }> {
  assert.equal(m.type, type);
  return m as Extract<IncomingMessage, { type: T }>;
}

// ---- verifySubscription ---------------------------------------------------------------------

test('verifySubscription returns the challenge', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '1158201444' };
  assert.equal(verifySubscription(q, 'my-token'), '1158201444');
});

test('verifySubscription accepts the PHP-style underscore names and array values', () => {
  const q = { hub_mode: ['subscribe'], hub_verify_token: ['my-token'], hub_challenge: ['42'] };
  assert.equal(verifySubscription(q, 'my-token'), '42');
});

test('verifySubscription ignores a line break after the token, as in a token read from a file', () => {
  const query = (token: string) => ({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '42' });
  for (const [sent, own] of [['my-token', 'my-token\r\n'], ['my-token ', 'my-token '], [' my-token', 'my-token']] as const) {
    assert.equal(verifySubscription(query(sent), own), '42');
  }
  assert.throws(() => verifySubscription(query('mytoken'), 'my token'), WebhookVerificationError);
});

test('verifySubscription rejects a wrong token', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'other', 'hub.challenge': '1' };
  assert.throws(() => verifySubscription(q, 'my-token'), WebhookVerificationError);
});

test('verifySubscription rejects a wrong or missing mode', () => {
  assert.throws(
    () => verifySubscription({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '1' }, 'my-token'),
    WebhookVerificationError
  );
  assert.throws(
    () => verifySubscription({ 'hub.verify_token': 'my-token', 'hub.challenge': '1' }, 'my-token'),
    WebhookVerificationError
  );
});

test('verifySubscription rejects a missing token and a missing challenge', () => {
  assert.throws(() => verifySubscription({ 'hub.mode': 'subscribe', 'hub.challenge': '1' }, 'my-token'), WebhookVerificationError);
  assert.throws(
    () => verifySubscription({ 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token' }, 'my-token'),
    WebhookVerificationError
  );
});

test('verifySubscription reads a URLSearchParams as well as a plain object', () => {
  const query = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '42' });
  assert.equal(verifySubscription(query, 'my-token'), '42');
  assert.throws(() => verifySubscription(query, 'other'), WebhookVerificationError);
});

test('verifySubscription takes a query that a framework types with an interface', () => {
  interface Query {
    'hub.mode': string;
    'hub.verify_token': string;
    'hub.challenge': string;
  }
  const request: { url: URL; query: Query } = {
    url: new URL('https://example.com/webhook'),
    query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '42' }
  };
  assert.equal(verifySubscription(request.query, 'my-token'), '42');
  // @ts-expect-error the address in place of its searchParams is still a mistake that the compiler finds
  assert.throws(() => verifySubscription(request.url, 'my-token'), WebhookVerificationError);
});

test('verifySubscription rejects nested values and a missing query, as query parsers can give them', () => {
  const good = { 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '1' };
  for (const name of ['hub.mode', 'hub.verify_token', 'hub.challenge']) {
    for (const value of [{ a: 'b' }, [{ a: 'b' }], [], 7]) {
      assert.throws(() => verifySubscription({ ...good, [name]: value }, 'my-token'), WebhookVerificationError);
    }
  }
  for (const query of [null, undefined]) {
    assert.throws(() => verifySubscription(query as unknown as Record<string, unknown>, 'my-token'), WebhookVerificationError);
  }
});

test('verifySubscription: each refusal says what is wrong', () => {
  const good = { 'hub.mode': 'subscribe', 'hub.verify_token': 'my-token', 'hub.challenge': '1' };
  assert.throws(() => verifySubscription({ ...good, 'hub.mode': 'unsubscribe' }, 'my-token'), /hub\.mode is not "subscribe"/);
  assert.throws(() => verifySubscription({ ...good, 'hub.verify_token': 'other' }, 'my-token'), /verify token does not match/);
  assert.throws(() => verifySubscription({ ...good, 'hub.challenge': '' }, 'my-token'), /hub\.challenge is missing/);
  assert.throws(() => verifySubscription(good, ' '), /verifyToken must not be blank/);
  assert.throws(() => verifySubscription(good, 1234 as never), { name: 'ConfigurationError', message: 'verifyToken must be a string' });
});

test('verifySubscription fails closed on a blank verify token', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' };
  assert.throws(() => verifySubscription(q, ''), ConfigurationError);
  assert.throws(() => verifySubscription(q, '   '), ConfigurationError);
});

// ---- verifySignature ------------------------------------------------------------------------

test('verifySignature accepts a correct signature over a string body', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'hi' } }));
  assert.equal(verifySignature(body, sign(body), SECRET), true);
});

test('verifySignature accepts a correct signature over bytes, including non-ASCII text', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'مرحبا \u00e9\u{1F600}' } }));
  const bytes = new TextEncoder().encode(body);
  assert.equal(verifySignature(bytes, sign(bytes), SECRET), true);
  assert.equal(verifySignature(body, sign(bytes), SECRET), true);
});

test('verifySignature ignores a line break after the secret, as in a secret read from a file', () => {
  const body = '{"object":"whatsapp_business_account","entry":[]}';
  for (const secret of [`${SECRET}\n`, ` ${SECRET}\r\n`]) assert.equal(verifySignature(body, sign(body), secret), true);
  assert.equal(verifySignature(body, sign(body), `${SECRET} x`), false);
});

test('verifySignature rejects a tampered body', () => {
  const body = '{"a":1}';
  assert.equal(verifySignature('{"a":2}', sign(body), SECRET), false);
});

test('verifySignature rejects a wrong secret', () => {
  const body = '{"a":1}';
  assert.equal(verifySignature(body, sign(body, 'another-secret'), SECRET), false);
});

test('verifySignature returns false for a missing or malformed header', () => {
  const body = '{"a":1}';
  const hex = sign(body).slice('sha256='.length);
  assert.equal(verifySignature(body, undefined, SECRET), false);
  assert.equal(verifySignature(body, '', SECRET), false);
  assert.equal(verifySignature(body, hex, SECRET), false);
  assert.equal(verifySignature(body, `sha1=${hex}`, SECRET), false);
  assert.equal(verifySignature(body, `sha256=${hex.slice(2)}`, SECRET), false);
  assert.equal(verifySignature(body, `sha256=${hex}00`, SECRET), false);
  assert.equal(verifySignature(body, `sha256=${'z'.repeat(64)}`, SECRET), false);
  assert.equal(verifySignature(body, `x sha256=${hex}`, SECRET), false);
  assert.equal(verifySignature(body, ` sha256=${hex}\t`, SECRET), true, 'spaces around the value are not part of it');
});

test('verifySignature takes the header as Node, Express and a Fetch request give it', () => {
  const body = '{"a":1}';
  const node: IncomingHttpHeaders = { 'x-hub-signature-256': sign(body) };
  assert.equal(verifySignature(body, node['x-hub-signature-256'], SECRET), true);
  const { headers } = new Request('https://waseel.test', { method: 'POST', body, headers: { 'X-Hub-Signature-256': sign(body) } });
  assert.equal(verifySignature(body, headers.get('x-hub-signature-256'), SECRET), true);
  assert.equal(verifySignature(body, headers.get('x-other'), SECRET), false);
  // The first value of an array, as in getHeader.
  assert.equal(verifySignature(body, [sign(body), 'sha256=0'], SECRET), true);
  assert.equal(verifySignature(body, ['sha256=0', sign(body)], SECRET), false);
  assert.equal(verifySignature(body, [], SECRET), false);
});

test('verifySignature accepts uppercase hex (decision: the docs do not state the case)', () => {
  const body = '{"a":1}';
  const hex = sign(body).slice('sha256='.length).toUpperCase();
  assert.equal(verifySignature(body, `sha256=${hex}`, SECRET), true);
});

test('verifySignature throws on a blank app secret and never returns true', () => {
  const body = '{"a":1}';
  assert.throws(() => verifySignature(body, sign(body, ''), ''), ConfigurationError);
  assert.throws(() => verifySignature(body, sign(body, ' '), ' '), ConfigurationError);
});

// ---- readRawBody ----------------------------------------------------------------------------

test('readRawBody gives the exact bytes, however they were cut', async () => {
  const bytes = Buffer.from(JSON.stringify(envelope({ contacts: [{ profile: { name: 'سيف 🎉' } }] })));
  for (const size of [1, 2, 3, 7, bytes.length]) {
    const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
    const body = await readRawBody(Readable.from(pieces));
    assert.ok(Buffer.isBuffer(body));
    assert.deepEqual(body, bytes, `pieces of ${size}`);
    assert.equal(verifySignature(body, sign(bytes), SECRET), true);
  }
  // What a stream with setEncoding('utf8') gives, and plain bytes that are not a Buffer.
  assert.deepEqual(await readRawBody(Readable.from(['{"a":', '"سيف"}'])), Buffer.from('{"a":"سيف"}'));
  assert.deepEqual(await readRawBody(Readable.from([new Uint8Array([1, 2]), new Uint8Array([3])])), Buffer.from([1, 2, 3]));
});

test('readRawBody stops at the limit, which is 4 MB unless you say otherwise', async () => {
  const MB = Buffer.alloc(1024 * 1024);
  assert.equal((await readRawBody(Readable.from([MB, MB, MB, MB]))).length, 4 * MB.length);
  let given = 0;
  const endless = (function* () {
    for (;;) {
      given++;
      yield MB;
    }
  })();
  await assert.rejects(readRawBody(Readable.from(endless, { highWaterMark: 1 })), {
    name: 'WebhookVerificationError',
    message: 'the webhook body is larger than 4194304 bytes'
  });
  assert.ok(given < 10, `it took ${given} MB`);
  assert.equal((await readRawBody(Readable.from([Buffer.alloc(5)]), 5)).length, 5);
  await assert.rejects(readRawBody(Readable.from([Buffer.alloc(5), Buffer.alloc(1)]), 5), /larger than 5 bytes/);
  // It does not take much more memory than the body needs, and never more than the limit.
  const grown = await readRawBody(Readable.from([40_000, 40_000, 10_000].map((length) => Buffer.alloc(length))), 100_000);
  assert.ok(grown.buffer.byteLength <= 100_000, `${grown.buffer.byteLength}`);
  assert.ok((await readRawBody(Readable.from([Buffer.from('{}')]))).buffer.byteLength < 1024 * 1024);
});

test('readRawBody: a limit that is not a number of bytes is a wrong setting, not a body without a limit', async () => {
  for (const maxBytes of [NaN, Infinity, 0, -1, 1.5, '4mb', null]) {
    await assert.rejects(readRawBody(Readable.from([Buffer.alloc(1)]), maxBytes as number), {
      name: 'ConfigurationError',
      message: 'maxBytes must be a whole number from 1'
    });
  }
});

test('readRawBody says so when there is nothing to read, or it is not a stream', async () => {
  const gone = Readable.from([Buffer.from('{}')]);
  gone.resume();
  await new Promise((resolve) => gone.once('end', resolve));
  for (const stream of [Readable.from([]), gone]) {
    await assert.rejects(readRawBody(stream), { name: 'WebhookVerificationError', message: /^the webhook body is empty: .*express\.json\(\)/ });
  }
  for (const other of [undefined, null, {}, { object: 'whatsapp_business_account' }, '{}', Buffer.from('{}')]) {
    await assert.rejects(readRawBody(other as never), { name: 'WebhookVerificationError', message: /give the request itself/ }, String(other));
  }
});

test('readRawBody with a request of node:http: a sender that stops, or sends too much, is only an error, which can be answered', async () => {
  const results: unknown[] = [];
  const addresses: unknown[] = [];
  const server = createServer(async (req, res) => {
    try {
      const body = await readRawBody(req, 100);
      results.push(body.length);
      res.writeHead(200).end();
    } catch (err) {
      results.push(err);
      addresses.push(req.socket.remoteAddress); // a server may log who sent it
      if (!res.headersSent) res.writeHead(401, { Connection: 'close' }).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const send = (length: number, bytes: number, stop = false): Promise<number | undefined> =>
    new Promise((resolve) => {
      const req = httpRequest({ port, host: '127.0.0.1', method: 'POST', headers: { 'Content-Length': length }, agent: false, timeout: 5000 });
      req.once('timeout', () => req.destroy());
      let status: number | undefined;
      req.once('close', () => resolve(status)).once('error', () => {});
      req.once('response', (res) => {
        status = res.statusCode;
        res.resume();
      });
      req.write(Buffer.alloc(bytes), () => (stop ? req.destroy() : undefined));
      if (!stop) req.end();
    });
  try {
    assert.equal(await send(100, 100), 200);
    assert.ok([401, undefined].includes(await send(101, 101)), 'the system may drop the answer when the connection closes');
    assert.equal(await send(100, 50, true), undefined);
    for (let i = 0; i < 100 && results.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(results[0], 100);
    assert.match(String(results[1]), /^WebhookVerificationError: the webhook body is larger than 100 bytes$/);
    assert.equal(addresses[0], '127.0.0.1', 'the request must keep its socket');
    assert.equal((results[2] as NodeJS.ErrnoException).code, 'ECONNRESET');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// ---- verifyWebhook --------------------------------------------------------------------------

test('verifyWebhook verifies the raw body and parses it', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'Hello' } }));
  const events = verifyWebhook({ body, headers: { 'X-Hub-Signature-256': sign(body) } }, SECRET);
  assert.equal(pick(only(events), 'text').body, 'Hello');
});

test('verifyWebhook finds the header whatever its case, also as an array', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'Hello' } }));
  const events = verifyWebhook({ body: Buffer.from(body), headers: { 'x-hub-signature-256': [sign(body)] } }, SECRET);
  assert.equal(events.messages.length, 1);
});

test('verifyWebhook takes the parts of a Fetch Request: Headers and an ArrayBuffer', async () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'مرحبا' } }));
  const request = new Request('https://bot.test/webhook', { method: 'POST', body, headers: { 'X-Hub-Signature-256': sign(body) } });
  const events = verifyWebhook({ body: await request.arrayBuffer(), headers: request.headers }, SECRET);
  assert.equal(pick(only(events), 'text').body, 'مرحبا');
});

test('verifyWebhook rejects a body that is not raw, whatever the signature', () => {
  // A body parser that ran first leaves an object, and a request without a body leaves undefined.
  const headers = { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` };
  for (const body of [undefined, null, {}, { length: 100_000_000 }, [1, 2, 3], 7]) {
    assert.equal(verifySignature(body as unknown as string, headers['x-hub-signature-256'], SECRET), false);
    for (const h of [headers, {}]) {
      assert.throws(() => verifyWebhook({ body: body as unknown as string, headers: h }, SECRET), (err: unknown) => {
        assert.ok(err instanceof WebhookVerificationError, String(err));
        assert.match(err.message, /raw text or bytes/);
        return true;
      });
    }
  }
});

test('verifyWebhook signs the raw bytes, not a re-serialized body', () => {
  const body = '{ "object" : "whatsapp_business_account",   "entry": [] }';
  const events = verifyWebhook({ body, headers: { 'x-hub-signature-256': sign(body) } }, SECRET);
  assert.deepEqual(events.messages, []);
  assert.throws(
    () => verifyWebhook({ body, headers: { 'x-hub-signature-256': sign(JSON.stringify(JSON.parse(body))) } }, SECRET),
    WebhookVerificationError
  );
});

test('verifyWebhook rejects a bad or missing signature before parsing', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'Hello' } }));
  assert.throws(() => verifyWebhook({ body, headers: {} }, SECRET), WebhookVerificationError);
  assert.throws(
    () => verifyWebhook({ body: body + ' ', headers: { 'x-hub-signature-256': sign(body) } }, SECRET),
    WebhookVerificationError
  );
});

test('verifyWebhook rejects a signed body that is not JSON', () => {
  const body = 'not json';
  assert.throws(
    () => verifyWebhook({ body, headers: { 'x-hub-signature-256': sign(body) } }, SECRET),
    WebhookVerificationError
  );
});

test('verifyWebhook: each refusal says what is wrong', () => {
  const headers = (body: string): Record<string, string> => ({ 'x-hub-signature-256': sign(body) });
  assert.throws(() => verifyWebhook({ body: '{}', headers: {} }, SECRET), /invalid or missing X-Hub-Signature-256/);
  assert.throws(() => verifyWebhook({ body: 'not json', headers: headers('{}') }, SECRET), /invalid or missing X-Hub-Signature-256: .*the app secret is wrong, the body .* or the header /);
  assert.throws(() => verifyWebhook({ body: '{}', headers: {} }, ' '), /appSecret must not be blank/);
  assert.throws(() => verifyWebhook({ body: '{}', headers: {} }, undefined as never), /appSecret must not be blank/);
  // A secret manager whose answer was not awaited.
  assert.throws(() => verifyWebhook({ body: '{}', headers: {} }, Promise.resolve('s') as never), { name: 'ConfigurationError', message: 'appSecret must be a string' });
  assert.throws(() => verifyWebhook({ body: null as unknown as string, headers: {} }, SECRET), /as received, got null/);
  assert.throws(() => verifyWebhook({ body: {} as unknown as string, headers: {} }, SECRET), /as received, got object/);
  assert.throws(() => verifyWebhook({ body: '{}', headers: headers('{}') }, SECRET), /not a WhatsApp Business Account webhook payload/);
  assert.throws(() => verifyWebhook({ body: 'not json', headers: headers('not json') }, SECRET), (err: unknown) => {
    assert.match(String(err), /webhook body is not valid JSON/);
    assert.ok((err as Error).cause instanceof SyntaxError);
    return true;
  });
});

test('verifyWebhook throws ConfigurationError on a blank secret', () => {
  assert.throws(() => verifyWebhook({ body: '{}', headers: {} }, ''), ConfigurationError);
});

// ---- parseWebhook: envelope -----------------------------------------------------------------

test('parseWebhook says so when it gets the raw body', () => {
  const body = JSON.stringify(incoming({ type: 'text', text: { body: 'hi' } }));
  for (const raw of [body, Buffer.from(body), new TextEncoder().encode(body).buffer]) {
    assert.throws(() => parseWebhook(raw), { name: 'WebhookVerificationError', message: 'parseWebhook takes the object that JSON.parse gives, not the raw body' });
  }
});

test('parseWebhook rejects an object that is not whatsapp_business_account', () => {
  assert.throws(() => parseWebhook({ object: 'page', entry: [] }), WebhookVerificationError);
  assert.throws(() => parseWebhook(null), WebhookVerificationError);
  assert.throws(() => parseWebhook('text'), WebhookVerificationError);
  assert.throws(() => parseWebhook([]), WebhookVerificationError);
});

test('parseWebhook reports malformed entries instead of throwing', () => {
  const events = parseWebhook({
    object: 'whatsapp_business_account',
    entry: [null, 'x', { id: WABA_ID }, { id: WABA_ID, changes: [7, { field: 'messages' }] }]
  });
  assert.deepEqual(events.messages, []);
  assert.deepEqual(
    events.skipped.map((s) => s.path),
    ['entry[0]', 'entry[1]', 'entry[2].changes', 'entry[3].changes[0]', 'entry[3].changes[1].value']
  );
});

test('parseWebhook names the place and the reason of everything it leaves out', () => {
  const at = '1504902988';
  const events = parseWebhook({
    object: 'whatsapp_business_account',
    entry: [
      null,
      { id: WABA_ID },
      {
        changes: [
          7,
          { field: 'messages' },
          {
            field: 'messages',
            value: {
              messages: [
                {},
                { id: '', timestamp: at },
                { id: 'wamid.A' },
                { id: 'wamid.A', timestamp: 'soon' },
                { id: 'wamid.A', timestamp: `${at}s` },
                { id: 'wamid.A', timestamp: `s${at}` },
                { id: 'wamid.A', timestamp: -1 },
                null
              ],
              statuses: [
                { status: 'sent', timestamp: at },
                { id: '', status: 'sent', timestamp: at },
                { id: 'wamid.B', timestamp: at },
                { id: 'wamid.B', status: '', timestamp: at },
                { id: 'wamid.B', status: 'sent', timestamp: 'soon' }
              ]
            }
          }
        ]
      }
    ]
  });
  assert.deepEqual({ messages: events.messages, statuses: events.statuses, errors: events.errors }, { messages: [], statuses: [], errors: [] });
  const value = 'entry[2].changes[2].value';
  assert.deepEqual(events.skipped.map(({ path, reason }) => `${path}: ${reason}`), [
    'entry[0]: entry is not an object',
    'entry[1].changes: changes is not an array',
    'entry[2].changes[0]: change is not an object',
    'entry[2].changes[1].value: value is not an object',
    `${value}.messages[0]: message has no id`,
    `${value}.messages[1]: message has no id`,
    ...[2, 3, 4, 5, 6].map((i) => `${value}.messages[${i}]: message has no valid timestamp`),
    `${value}.messages[7]: item is not an object`,
    `${value}.statuses[0]: status has no id`,
    `${value}.statuses[1]: status has no id`,
    `${value}.statuses[2]: status has no status string`,
    `${value}.statuses[3]: status has no status string`,
    `${value}.statuses[4]: status has no valid timestamp`
  ]);
});

test('parseWebhook reports an entry that is not an array', () => {
  const events = parseWebhook({ object: 'whatsapp_business_account', entry: {} });
  assert.deepEqual(events.skipped, [{ path: 'entry', reason: 'entry is not an array' }]);
});

test('parseWebhook ignores other fields', () => {
  const events = parseWebhook({
    object: 'whatsapp_business_account',
    entry: [{ id: WABA_ID, changes: [{ field: 'account_update', value: { event: 'VERIFIED_ACCOUNT' } }] }]
  });
  assert.deepEqual(events, { messages: [], statuses: [], errors: [], skipped: [] });
});

test('parseWebhook skips a message without id or with a bad timestamp, and keeps the rest', () => {
  const payload = envelope({
    messages: [
      { from: USER, timestamp: '1504902988', type: 'text', text: { body: 'no id' } },
      { from: USER, id: 'wamid.B', timestamp: 'soon', type: 'text', text: { body: 'bad time' } },
      { from: USER, id: 'wamid.C', timestamp: 1504902988, type: 'text', text: { body: 'ok' } },
      42
    ]
  });
  const events = parseWebhook(payload);
  assert.equal(events.messages.length, 1);
  assert.equal(pick(only(events), 'text').body, 'ok');
  assert.equal(events.skipped.length, 3);
});

test('parseWebhook reports lists of the wrong kind, items that are not objects, and a change without a field', () => {
  const events = parseWebhook(envelope({ messages: {}, statuses: 'x', errors: [null, { code: 1 }] }));
  assert.deepEqual(events.skipped, [
    { path: 'entry[0].changes[0].value.messages', reason: 'messages is not an array' },
    { path: 'entry[0].changes[0].value.statuses', reason: 'statuses is not an array' },
    { path: 'entry[0].changes[0].value.errors[0]', reason: 'item is not an object' }
  ]);
  assert.equal(events.errors.length, 1);
  assert.deepEqual(parseWebhook(envelope({ messages: null })).skipped, []);
  const noField = parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { messages: [] } }] }] });
  assert.deepEqual(noField.skipped, [{ path: 'entry[0].changes[0]', reason: 'change has no field' }]);
});

test('parseWebhook does not read from the prototype chain or pollute it', () => {
  const body = '{"object":"whatsapp_business_account","__proto__":{"polluted":true},"entry":[{"changes":[{"field":"messages","value":{"__proto__":{"messages":[{"id":"x"}]},"metadata":{"__proto__":{"phone_number_id":"evil"}}}}]}]}';
  const events = parseWebhook(JSON.parse(body));
  assert.deepEqual(events.messages, []);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  const inherited = Object.assign(Object.create({ group_id: 'g', context: { id: 'wamid.X' } }), { type: 'text', text: { body: 'x' } });
  const payload = envelope({ messages: [Object.assign(inherited, { id: 'wamid.A', timestamp: '1504902988' })] });
  const m = only(parseWebhook(payload));
  assert.equal(m.groupId, undefined);
  assert.equal(m.replyTo, undefined);
});

// ---- parseWebhook: messages -----------------------------------------------------------------

test('text message: common fields, contact name and timestamp', () => {
  const m = pick(only(parseWebhook(incoming({ type: 'text', text: { body: 'Does it come in another color?' } }))), 'text');
  assert.equal(m.body, 'Does it come in another color?');
  assert.equal(m.id, 'wamid.ABGGFlA5Fpa');
  assert.equal(m.from, USER);
  assert.equal(m.contactName, 'Sheena Nelson');
  assert.equal(m.phoneNumberId, PHONE_ID);
  assert.equal(m.displayPhoneNumber, DISPLAY);
  assert.equal(m.timestamp.toISOString(), new Date(1504902988 * 1000).toISOString());
  assert.equal(m.replyTo, undefined);
});

/** What a message has besides the fields that every message has. */
function own(message: IncomingMessage): Record<string, unknown> {
  const { type: _type, originalType: _original, errors: _errors, ...shared } = pick(only(parseWebhook(incoming({}))), 'unsupported');
  return Object.fromEntries(Object.entries(message).filter(([key]) => !(key in shared)));
}

test('every field of each message type is read', () => {
  const media = { id: '1003383421387256', mime_type: 'a/b', sha256: 'abc=', url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1' };
  const read = { mediaId: media.id, mimeType: 'a/b', sha256: 'abc=', url: media.url, caption: undefined, filename: undefined };
  const cases: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ type: 'text', text: { body: 'x' } }, { body: 'x' }],
    [{ type: 'image', image: { ...media, caption: 'c' } }, { ...read, caption: 'c' }],
    [{ type: 'video', video: { ...media, caption: 'c' } }, { ...read, caption: 'c' }],
    [{ type: 'audio', audio: { ...media, voice: false } }, { ...read, voice: false }],
    [{ type: 'document', document: { ...media, caption: 'c', filename: 'f.pdf' } }, { ...read, caption: 'c', filename: 'f.pdf' }],
    [{ type: 'sticker', sticker: { ...media, animated: false } }, { ...read, animated: false }],
    [
      { type: 'location', location: { latitude: 36.7, longitude: 3.1, name: 'n', address: 'a', url: 'https://example.com' } },
      { latitude: 36.7, longitude: 3.1, name: 'n', address: 'a', url: 'https://example.com' }
    ],
    [
      { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'r', title: 't', description: 'd' } } },
      { replyType: 'list_reply', reply: { id: 'r', title: 't', description: 'd' } }
    ],
    [{ type: 'button', button: { payload: 'p', text: 't' } }, { payload: 'p', text: 't' }],
    [{ type: 'reaction', reaction: { message_id: 'wamid.OUT1', emoji: '👍' } }, { messageId: 'wamid.OUT1', emoji: '👍' }],
    [{ type: 'reaction', reaction: { message_id: 'wamid.OUT1', emoji: '' } }, { messageId: 'wamid.OUT1', emoji: undefined }],
    [
      {
        type: 'order',
        order: { catalog_id: 'c', text: 't', product_items: [{ product_retailer_id: 'p', quantity: 2, item_price: 7.5, currency: 'DZD' }, {}] }
      },
      {
        catalogId: 'c',
        text: 't',
        items: [
          { productRetailerId: 'p', quantity: 2, itemPrice: 7.5, currency: 'DZD' },
          { productRetailerId: undefined, quantity: undefined, itemPrice: undefined, currency: undefined }
        ]
      }
    ],
    [
      { type: 'system', system: { body: 'b', type: 'user_changed_user_id', wa_id: '1', user_id: 'US.2', previous_user_id: 'US.1' } },
      { body: 'b', systemType: 'user_changed_user_id', newWaId: '1', newUserId: 'US.2', previousUserId: 'US.1' }
    ]
  ];
  for (const [message, fields] of cases) {
    assert.deepEqual(own(only(parseWebhook(incoming(message)))), { type: message.type, ...fields }, String(message.type));
  }
});

test('a known type whose content is missing or malformed becomes unsupported, with its type and the raw object', () => {
  const cases: [string, unknown[]][] = [
    ['text', [undefined, null, 'x', [], {}, { body: null }]],
    ['image', [undefined, 'x', {}, { id: '' }, { id: 7 }]],
    ['video', [undefined, { id: '' }]],
    ['audio', [undefined, { id: '' }]],
    ['document', [undefined, { id: '' }]],
    ['sticker', [undefined, { id: '' }]],
    ['location', [undefined, {}, { latitude: 1 }, { longitude: 1 }, { latitude: null, longitude: 1 }]],
    ['contacts', [undefined, null, {}, 'x']],
    ['interactive', [undefined, 'x', {}, { type: 7 }]],
    ['button', [undefined, {}, { payload: 'p' }, { text: 't' }]],
    ['reaction', [undefined, {}, { emoji: '👍' }]],
    ['order', [undefined, {}, { product_items: {} }]],
    ['system', [undefined, 'x']],
    ['unsupported', [undefined, {}, { type: 7 }]]
  ];
  for (const [type, contents] of cases) {
    for (const content of contents) {
      const label = `${type}: ${JSON.stringify(content)}`;
      const m = pick(only(parseWebhook(incoming({ type, [type]: content }))), 'unsupported');
      assert.equal(m.originalType, type, label);
      assert.deepEqual(m.errors, [], label);
      assert.equal((m.raw as Record<string, unknown>)[type], content, label);
    }
  }
});

test('a payload without metadata still gives its messages', () => {
  const change = { field: 'messages', value: { messages: [{ id: 'wamid.A', timestamp: '1504902988', type: 'text', text: { body: 'x' } }] } };
  const m = only(parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [change] }] }));
  assert.equal(m.phoneNumberId, '');
  assert.equal(m.displayPhoneNumber, '');
});

test('text message with a body that is not a string becomes unsupported', () => {
  const m = pick(only(parseWebhook(incoming({ type: 'text', text: { body: 5 } }))), 'unsupported');
  assert.equal(m.originalType, 'text');
});

test('image message', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'image',
          image: { caption: 'Taj Mahal', mime_type: 'image/jpeg', sha256: 'abc123=', id: '1003383421387256' }
        })
      )
    ),
    'image'
  );
  assert.equal(m.mediaId, '1003383421387256');
  assert.equal(m.mimeType, 'image/jpeg');
  assert.equal(m.sha256, 'abc123=');
  assert.equal(m.caption, 'Taj Mahal');
  assert.equal(m.url, undefined);
});

test('video, audio, document and sticker messages', () => {
  const video = pick(
    only(parseWebhook(incoming({ type: 'video', video: { caption: 'Timelapse', mime_type: 'video/mp4', sha256: 's', id: 'v1' } }))),
    'video'
  );
  assert.equal(video.caption, 'Timelapse');
  const audio = pick(
    only(parseWebhook(incoming({ type: 'audio', audio: { mime_type: 'audio/ogg; codecs=opus', sha256: 's', id: 'a1', voice: true } }))),
    'audio'
  );
  assert.equal(audio.voice, true);
  assert.equal(audio.mimeType, 'audio/ogg; codecs=opus');
  const doc = pick(
    only(
      parseWebhook(
        incoming({
          type: 'document',
          document: { caption: 'my receipt', filename: 'receipt.pdf', mime_type: 'application/pdf', sha256: 's', id: 'd1' }
        })
      )
    ),
    'document'
  );
  assert.equal(doc.filename, 'receipt.pdf');
  assert.equal(doc.caption, 'my receipt');
  const sticker = pick(
    only(parseWebhook(incoming({ type: 'sticker', sticker: { mime_type: 'image/webp', sha256: 's', id: 's1', animated: true } }))),
    'sticker'
  );
  assert.equal(sticker.animated, true);
});

test('media message without an id becomes unsupported with the raw object', () => {
  const m = pick(only(parseWebhook(incoming({ type: 'image', image: { mime_type: 'image/jpeg' } }))), 'unsupported');
  assert.equal(m.originalType, 'image');
  assert.equal((m.raw as { type: string }).type, 'image');
});

test('interactive button_reply', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          context: { from: DISPLAY, id: 'wamid.SENT1' },
          type: 'interactive',
          interactive: { type: 'button_reply', button_reply: { id: 'cancel-button', title: 'Cancel' } }
        })
      )
    ),
    'interactive'
  );
  assert.equal(m.replyType, 'button_reply');
  assert.deepEqual(m.reply, { id: 'cancel-button', title: 'Cancel', description: undefined });
  assert.equal(m.replyTo, 'wamid.SENT1');
});

test('interactive list_reply with description', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'interactive',
          interactive: {
            type: 'list_reply',
            list_reply: { id: 'priority_express', title: 'Priority Mail Express', description: 'Next Day to 2 Days' }
          }
        })
      )
    ),
    'interactive'
  );
  assert.equal(m.replyType, 'list_reply');
  assert.equal(m.reply.description, 'Next Day to 2 Days');
});

test('interactive of another kind stays unsupported', () => {
  const m = pick(
    only(parseWebhook(incoming({ type: 'interactive', interactive: { type: 'product', product: { retailer_id: 'x' } } }))),
    'unsupported'
  );
  assert.equal(m.originalType, 'product');
});

test('template quick-reply button', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({ context: { from: DISPLAY, id: 'wamid.TPL' }, type: 'button', button: { payload: 'Unsubscribe', text: 'Unsubscribe' } })
      )
    ),
    'button'
  );
  assert.equal(m.payload, 'Unsubscribe');
  assert.equal(m.text, 'Unsubscribe');
  assert.equal(m.replyTo, 'wamid.TPL');
});

test('reaction, and a removed reaction without an emoji', () => {
  const added = pick(
    only(parseWebhook(incoming({ type: 'reaction', reaction: { message_id: 'wamid.OUT1', emoji: '\u{1F44D}' } }))),
    'reaction'
  );
  assert.equal(added.messageId, 'wamid.OUT1');
  assert.equal(added.emoji, '\u{1F44D}');
  const removed = pick(only(parseWebhook(incoming({ type: 'reaction', reaction: { message_id: 'wamid.OUT1' } }))), 'reaction');
  assert.equal(removed.emoji, undefined);
});

test('location message', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'location',
          location: { address: '1 Hacker Way, Menlo Park', latitude: 37.4847, longitude: -122.1477, name: 'Coffee shop' }
        })
      )
    ),
    'location'
  );
  assert.equal(m.latitude, 37.4847);
  assert.equal(m.longitude, -122.1477);
  assert.equal(m.name, 'Coffee shop');
  assert.equal(m.url, undefined);
});

test('location with string coordinates becomes unsupported instead of crashing', () => {
  const m = pick(
    only(parseWebhook(incoming({ type: 'location', location: { latitude: '37.4', longitude: '-122.1' } }))),
    'unsupported'
  );
  assert.equal(m.originalType, 'location');
});

test('contacts message', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'contacts',
          contacts: [
            {
              name: {
                formatted_name: 'Dr. Barbara J Johnson Esq.',
                first_name: 'Barbara',
                middle_name: 'Joana',
                last_name: 'Johnson',
                prefix: 'Dr.',
                suffix: 'Esq.'
              },
              org: { company: 'Acme', department: 'Oncology', title: 'Surgeon' },
              addresses: [
                { street: '1 Lucky Shrub Way', city: 'Menlo Park', state: 'CA', zip: '94025', country: 'United States', country_code: 'US', type: 'WORK' },
                'junk',
                { city: 5 }
              ],
              phones: [{ phone: '+1 (650) 555-1234', wa_id: '16505551234', type: 'MOBILE' }],
              emails: [{ email: 'b@example.com', type: 'WORK' }],
              urls: [{ url: 'https://example.com', type: 'HOME' }],
              birthday: '1990-01-23',
              origin: 'other',
              vcard: 'BEGIN:VCARD\nVERSION:3.0\nFN:Dr. Barbara J Johnson Esq.\nEND:VCARD'
            },
            'junk',
            { origin: 'contact_request', phones: [{ wa_id: USER }] }
          ]
        })
      )
    ),
    'contacts'
  );
  const no = undefined;
  assert.deepEqual(m.contacts.map(({ raw: _, ...card }) => card), [
    {
      origin: 'other',
      vcard: 'BEGIN:VCARD\nVERSION:3.0\nFN:Dr. Barbara J Johnson Esq.\nEND:VCARD',
      formattedName: 'Dr. Barbara J Johnson Esq.',
      firstName: 'Barbara',
      middleName: 'Joana',
      lastName: 'Johnson',
      prefix: 'Dr.',
      suffix: 'Esq.',
      birthday: '1990-01-23',
      company: 'Acme',
      department: 'Oncology',
      title: 'Surgeon',
      phones: [{ phone: '+1 (650) 555-1234', waId: '16505551234', type: 'MOBILE' }],
      emails: [{ email: 'b@example.com', type: 'WORK' }],
      urls: [{ url: 'https://example.com', type: 'HOME' }],
      addresses: [
        { street: '1 Lucky Shrub Way', city: 'Menlo Park', state: 'CA', zip: '94025', country: 'United States', countryCode: 'US', type: 'WORK' },
        { street: no, city: no, state: no, zip: no, country: no, countryCode: no, type: no }
      ]
    },
    {
      origin: 'contact_request',
      vcard: no,
      ...{ formattedName: no, firstName: no, middleName: no, lastName: no, prefix: no, suffix: no },
      ...{ birthday: no, company: no, department: no, title: no },
      phones: [{ phone: no, waId: USER, type: no }],
      emails: [],
      urls: [],
      addresses: []
    }
  ]);
});

test('order message', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'order',
          order: {
            catalog_id: '1234',
            text: 'Two please',
            product_items: [
              { product_retailer_id: 'di9ozbzfi4', quantity: 2, item_price: 30, currency: 'USD' },
              { product_retailer_id: 'nqryix03ez', quantity: 1, item_price: 25, currency: 'USD' }
            ]
          }
        })
      )
    ),
    'order'
  );
  assert.equal(m.catalogId, '1234');
  assert.equal(m.items.length, 2);
  assert.equal(m.items[0]?.quantity, 2);
  assert.equal(m.items[1]?.itemPrice, 25);
});

test('system message for a changed number', () => {
  const m = pick(
    only(
      parseWebhook(
        envelope({
          messages: [
            {
              from: USER,
              id: 'wamid.SYS',
              timestamp: '1504902988',
              type: 'system',
              system: { body: 'User A changed from 16315551181 to 16315551182', wa_id: '16315551182', type: 'user_changed_number' }
            }
          ]
        })
      )
    ),
    'system'
  );
  assert.equal(m.systemType, 'user_changed_number');
  assert.equal(m.newWaId, '16315551182');
  assert.equal(m.contactName, undefined);
});

test('unsupported message type keeps its errors', () => {
  const m = pick(
    only(
      parseWebhook(
        incoming({
          type: 'unsupported',
          errors: [
            {
              code: 131051,
              title: 'Message type unknown',
              message: 'Message type unknown',
              error_data: { details: 'Message type is not currently supported' }
            }
          ],
          unsupported: { type: 'edit' }
        })
      )
    ),
    'unsupported'
  );
  assert.equal(m.originalType, 'edit');
  assert.equal(m.errors[0]?.code, 131051);
  assert.equal(m.errors[0]?.details, 'Message type is not currently supported');
});

test('an unknown message type never throws', () => {
  const m = pick(only(parseWebhook(incoming({ type: 'brand_new_type', brand_new_type: { a: 1 } }))), 'unsupported');
  assert.equal(m.originalType, 'brand_new_type');
  const none = pick(only(parseWebhook(incoming({ id: 'wamid.X' }))), 'unsupported');
  assert.equal(none.originalType, undefined);
});

test('an answer to a call permission request is named, also without a type as in Meta\'s samples', () => {
  const interactive = { type: 'call_permission_reply', call_permission_reply: { response: 'accept', is_permanent: false, response_source: 'user_action' } };
  for (const type of [undefined, 'interactive']) {
    const m = pick(only(parseWebhook(incoming({ type, interactive }))), 'unsupported');
    assert.equal(m.originalType, 'call_permission_reply');
    assert.deepEqual((m.raw as { interactive: unknown }).interactive, interactive);
  }
});

test('a message from a user without a phone number keeps userId and matches the contact by user id', () => {
  const payload = envelope({
    contacts: [{ profile: { name: 'Pablo', username: '@pablo' }, user_id: 'US.13491208655302741918' }],
    messages: [
      { from_user_id: 'US.13491208655302741918', id: 'wamid.U', timestamp: '1504902988', type: 'text', text: { body: 'hola' } }
    ]
  });
  const m = pick(only(parseWebhook(payload)), 'text');
  assert.equal(m.from, undefined);
  assert.equal(m.userId, 'US.13491208655302741918');
  assert.equal(m.contactName, 'Pablo');
});

test('the user id decides which contact a message belongs to, and the username is read', () => {
  // Two people whose phone number and WhatsApp id differ: matching by number alone would mix them up.
  const payload = envelope({
    contacts: [
      { profile: { name: 'Amina' }, wa_id: '5521987654321', user_id: 'BR.1' },
      { profile: { name: 'Bruno', username: 'bruno' }, wa_id: '552187654321', user_id: 'BR.2' }
    ],
    messages: [
      { from: '5521987654321', from_user_id: 'BR.2', id: 'wamid.1', timestamp: '1504902988', type: 'text', text: { body: 'oi' } }
    ]
  });
  const m = only(parseWebhook(payload));
  assert.deepEqual([m.contactName, m.username, m.waId], ['Bruno', 'bruno', '552187654321']);
  // Without a contact for that user id, the number decides.
  const byNumber = envelope({
    contacts: [{ profile: { name: 'Amina' }, wa_id: USER }, { profile: { name: 'Bruno' }, wa_id: '1' }],
    messages: [{ from: USER, from_user_id: 'US.1', id: 'wamid.1', timestamp: '1504902988', type: 'text', text: { body: 'x' } }]
  });
  assert.equal(only(parseWebhook(byNumber)).contactName, 'Amina');
});

test('the identity hash of the sender is read from the contact, which raw does not include', () => {
  const value = { messages: [{ from: USER, id: 'wamid.1', timestamp: '1504902988', type: 'text', text: { body: 'hi' } }] };
  const contact = { profile: { name: 'Sheena Nelson' }, wa_id: USER, identity_key_hash: 'DF2lS5v2W6x=' };
  assert.equal(only(parseWebhook(envelope({ ...value, contacts: [contact] }))).identityKeyHash, 'DF2lS5v2W6x=');
  assert.equal(only(parseWebhook(incoming({ type: 'text', text: { body: 'hi' } }))).identityKeyHash, undefined);
});

test('the only contact of the only message is its sender, even when from and wa_id differ', () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started
  const contact = { profile: { name: 'Jessica Laverdetman' }, wa_id: '13557825698' };
  const message = { from: '17863559966', id: 'wamid.1', timestamp: '1758254144', type: 'text', text: { body: 'Hi!' } };
  const m = only(parseWebhook(envelope({ contacts: [contact], messages: [message] })));
  assert.deepEqual([m.contactName, m.from, m.waId], ['Jessica Laverdetman', '17863559966', '13557825698']);

  const names = (value: Record<string, unknown>): (string | undefined)[] =>
    parseWebhook(envelope(value)).messages.map((x) => x.contactName);
  assert.deepEqual(names({ contacts: [contact], messages: [message, { ...message, id: 'wamid.2' }] }), [undefined, undefined]);
  assert.deepEqual(names({ contacts: [contact, { profile: { name: 'B' } }], messages: [message] }), [undefined]);
  assert.deepEqual(names({ contacts: [{ ...contact, user_id: 'US.1' }], messages: [{ ...message, from_user_id: 'US.2' }] }), [undefined]);
  // Only one side has a user id: that is no contradiction.
  assert.deepEqual(names({ contacts: [{ ...contact, user_id: 'US.1' }], messages: [message] }), ['Jessica Laverdetman']);
  assert.deepEqual(names({ contacts: [contact], messages: [{ ...message, from_user_id: 'US.2' }] }), ['Jessica Laverdetman']);

  // Beside a status, the contact can be the one of the status. A system message comes without a contact.
  const delivered = { id: 'wamid.OUT', status: 'delivered', timestamp: '1758254144', recipient_id: contact.wa_id };
  const system = { ...message, type: 'system', system: { type: 'user_changed_user_id', user_id: 'US.4', previous_user_id: 'US.3' } };
  const { messages, statuses } = parseWebhook(envelope({ contacts: [contact], messages: [system], statuses: [delivered] }));
  assert.deepEqual([messages[0]?.contactName, messages[0]?.waId, statuses[0]?.contactName], [undefined, undefined, 'Jessica Laverdetman']);
  assert.deepEqual(names({ contacts: [contact], messages: [{ ...message, from: contact.wa_id }], statuses: [delivered] }), ['Jessica Laverdetman']);
  assert.deepEqual(names({ contacts: [contact], messages: [message], statuses: [] }), ['Jessica Laverdetman']);
});

test('a message written in a group has the group id', () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/group
  const groupId = 'HBgLMTY1MDM4Nzk0MzkVAgASGBQzQTRBNjU5OUFFRTAzODEwMTQ0RgA';
  const inGroup = only(parseWebhook(incoming({ group_id: groupId, type: 'text', text: { body: 'What does everyone think?' } })));
  assert.equal(inGroup.groupId, groupId);
  assert.equal(inGroup.from, USER);
  assert.equal(only(parseWebhook(incoming({ type: 'text', text: { body: 'Hi' } }))).groupId, undefined);
});

test('forwarded messages, an ad referral and a product enquiry are read from any type', () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
  const read = (extra: Record<string, unknown>): IncomingMessage =>
    only(parseWebhook(incoming({ type: 'image', image: { id: '1' }, ...extra })));
  const flags = (context: unknown): boolean[] => [read({ context }).forwarded, read({ context }).frequentlyForwarded];
  assert.deepEqual(flags({ forwarded: true }), [true, false]);
  assert.deepEqual(flags({ frequently_forwarded: true }), [true, true]);
  assert.deepEqual(flags({ forwarded: 'yes' }), [false, false]);
  assert.deepEqual(flags(undefined), [false, false]);

  const ad = read({
    referral: {
      source_url: 'https://fb.me/3cr4Wqqkv',
      source_id: '120226305854810726',
      source_type: 'ad',
      body: 'Summer Succulents are here!',
      headline: 'Chat with us',
      media_type: 'image',
      image_url: 'https://scontent.xx.fbcdn.net/v/t45.1...',
      ctwa_clid: 'Aff-n8ZTODiE79d22KtAwQKj9e',
      ref: 'REF_ID',
      welcome_message: { text: 'Hi there! Let us know how we can help!' }
    }
  });
  assert.deepEqual(ad.referral, {
    sourceType: 'ad',
    sourceId: '120226305854810726',
    sourceUrl: 'https://fb.me/3cr4Wqqkv',
    headline: 'Chat with us',
    body: 'Summer Succulents are here!',
    mediaType: 'image',
    imageUrl: 'https://scontent.xx.fbcdn.net/v/t45.1...',
    videoUrl: undefined,
    thumbnailUrl: undefined,
    ctwaClid: 'Aff-n8ZTODiE79d22KtAwQKj9e',
    ref: 'REF_ID',
    welcomeText: 'Hi there! Let us know how we can help!'
  });
  const video = read({ referral: { media_type: 'video', video_url: 'https://v.test/1', thumbnail_url: 'https://v.test/2' } });
  assert.deepEqual([video.referral?.videoUrl, video.referral?.thumbnailUrl], ['https://v.test/1', 'https://v.test/2']);

  const enquiry = read({
    context: { from: DISPLAY, id: 'wamid.P', referred_product: { catalog_id: '194836987003835', product_retailer_id: 'di9ozbzfi4' } }
  });
  assert.deepEqual(enquiry.referredProduct, { catalogId: '194836987003835', productRetailerId: 'di9ozbzfi4' });
  assert.equal(enquiry.replyTo, 'wamid.P');
  assert.deepEqual([read({}).referral, read({}).referredProduct], [undefined, undefined]);
});

test('an order without a list of items is unsupported, not an empty order', () => {
  for (const items of [undefined, { product_retailer_id: 'x' }]) {
    const m = pick(only(parseWebhook(incoming({ type: 'order', order: { catalog_id: '1', product_items: items } }))), 'unsupported');
    assert.equal(m.originalType, 'order');
  }
});

// ---- parseWebhook: statuses and errors ------------------------------------------------------

test('group statuses say which participant they are about', () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/webhooks
  const shared = { id: 'wamid.G', status: 'read', timestamp: '1750000000', recipient_id: 'GROUP', recipient_type: 'group' };
  const events = parseWebhook(
    envelope({
      statuses: [
        {
          ...shared,
          recipient_participant_id: '16505551234',
          recipient_participant_user_id: 'US.1',
          conversation: { id: 'C', pricing: { billable: false, type: 'free_group_customer_service', category: 'group_service', subtype: 'free_tier' } }
        },
        { ...shared, recipient_participant_user_id: 'US.2' }
      ]
    })
  );
  assert.deepEqual(
    events.statuses.map((s) => [s.recipientType, s.recipientId, s.participantId, s.participantUserId]),
    [['group', 'GROUP', '16505551234', 'US.1'], ['group', 'GROUP', undefined, 'US.2']]
  );
  // Meta's example of a status for several participants nests `pricing` in `conversation`.
  assert.equal(events.statuses[0]?.pricing?.subtype, 'free_tier');
  const person = parseWebhook(status({ status: 'read' })).statuses[0];
  assert.deepEqual([person?.recipientType, person?.participantId, person?.participantUserId], [undefined, undefined, undefined]);
});

test('a status takes the name and username of its own recipient or participant', () => {
  const contacts = [
    { profile: { name: 'Pablo M.', username: 'pablomorales' }, user_id: 'US.1' },
    { profile: { name: 'Sheena Nelson' }, wa_id: USER, user_id: 'US.2' }
  ];
  const base = { status: 'delivered', timestamp: '1750030073' };
  const { statuses } = parseWebhook(
    envelope({
      contacts,
      statuses: [
        { ...base, id: 'wamid.A', recipient_user_id: 'US.1' },
        { ...base, id: 'wamid.B', recipient_id: USER },
        { ...base, id: 'wamid.C', recipient_id: 'GROUP', recipient_type: 'group', recipient_participant_user_id: 'US.2' },
        { ...base, id: 'wamid.D', recipient_id: '15550000000', recipient_user_id: 'US.9' }
      ]
    })
  );
  assert.deepEqual(statuses.map((s) => [s.id, s.contactName, s.username]), [
    ['wamid.A', 'Pablo M.', 'pablomorales'],
    ['wamid.B', 'Sheena Nelson', undefined],
    ['wamid.C', 'Sheena Nelson', undefined],
    ['wamid.D', undefined, undefined]
  ]);
});

test('status sent with conversation and pricing', () => {
  const events = parseWebhook(
    status({
      status: 'sent',
      conversation: { id: 'CONV1', expiration_timestamp: '1750086400', origin: { type: 'marketing' } },
      pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' }
    })
  );
  assert.equal(events.statuses.length, 1);
  const s = events.statuses[0];
  assert.ok(s);
  assert.equal(s.status, 'sent');
  assert.equal(s.id, 'wamid.OUT1');
  assert.equal(s.recipientId, USER);
  assert.equal(s.timestamp.getTime(), 1750000000 * 1000);
  assert.equal(s.conversation?.originType, 'marketing');
  assert.equal(s.conversation?.expiresAt?.getTime(), 1750086400 * 1000);
  assert.deepEqual(s.pricing, { billable: true, pricingModel: 'PMP', type: undefined, category: 'marketing', subtype: undefined });
  assert.equal(s.errors, undefined);
});

test('status delivered and read', () => {
  for (const name of ['delivered', 'read']) {
    const events = parseWebhook(
      status({
        status: name,
        conversation: { id: 'CONV1', origin: { type: 'service' } },
        pricing: { billable: false, pricing_model: 'PMP', type: 'free_customer_service', category: 'service' }
      })
    );
    assert.equal(events.statuses[0]?.status, name);
    assert.equal(events.statuses[0]?.pricing?.type, 'free_customer_service');
    assert.equal(events.statuses[0]?.conversation?.expiresAt, undefined);
  }
});

test('status failed with errors', () => {
  const events = parseWebhook(
    status({
      status: 'failed',
      errors: [
        {
          code: 131049,
          title: 'This message was not delivered to maintain healthy ecosystem engagement.',
          message: 'This message was not delivered to maintain healthy ecosystem engagement.',
          error_data: { details: 'Message not delivered.' },
          href: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/'
        }
      ]
    })
  );
  const s = events.statuses[0];
  assert.ok(s);
  assert.equal(s.status, 'failed');
  assert.equal(s.errors?.[0]?.code, 131049);
  assert.equal(s.errors?.[0]?.details, 'Message not delivered.');
  assert.equal(s.conversation, undefined);
});

test('every field of a status is read', () => {
  const raw = {
    id: 'wamid.OUT1',
    recipient_id: '120363025246125486',
    recipient_type: 'group',
    recipient_user_id: 'US.9',
    recipient_participant_id: USER,
    recipient_participant_user_id: 'US.1',
    recipient_identity_key_hash: 'DF2lS5v2W6x=',
    status: 'failed',
    timestamp: '1750000000',
    errors: [{ code: 131026, title: 't', message: 'm', error_data: { details: 'd' }, href: '/docs/x' }, 'junk'],
    conversation: { id: 'c1', expiration_timestamp: '1750086400', origin: { type: 'service' } },
    pricing: { billable: false, pricing_model: 'PMP', type: 'free_customer_service', category: 'service', subtype: 'free_tier' },
    biz_opaque_callback_data: 'order-7'
  };
  const contacts = [{ wa_id: USER, profile: { name: 'Sheena Nelson', username: 'sheena' } }];
  const { statuses } = parseWebhook(envelope({ contacts, statuses: [raw] }));
  assert.deepEqual(statuses, [
    {
      id: 'wamid.OUT1',
      recipientId: '120363025246125486',
      recipientUserId: 'US.9',
      recipientType: 'group',
      participantId: USER,
      participantUserId: 'US.1',
      contactName: 'Sheena Nelson',
      username: 'sheena',
      identityKeyHash: 'DF2lS5v2W6x=',
      status: 'failed',
      timestamp: new Date(1_750_000_000_000),
      errors: [{ code: 131026, title: 't', message: 'm', details: 'd', href: '/docs/x' }],
      conversation: { id: 'c1', expiresAt: new Date(1_750_086_400_000), originType: 'service' },
      pricing: { billable: false, pricingModel: 'PMP', type: 'free_customer_service', category: 'service', subtype: 'free_tier' },
      callbackData: 'order-7',
      phoneNumberId: PHONE_ID,
      displayPhoneNumber: DISPLAY,
      raw
    }
  ]);
});

test('an unknown status string is kept as received, and callback data is read', () => {
  const events = parseWebhook(status({ status: 'played', biz_opaque_callback_data: 'order-7' }));
  const [event] = events.statuses;
  // The type is a plain string, so that a comparison narrows it. A union of the known values and any other text would not.
  const known: 'played' | 'read' | undefined = event?.status === 'played' || event?.status === 'read' ? event.status : undefined;
  assert.equal(known, 'played');
  assert.equal(events.statuses[0]?.callbackData, 'order-7');
});

test('a malformed status is skipped', () => {
  const events = parseWebhook(envelope({ statuses: [{ id: 'x', status: 5, timestamp: '1' }, { status: 'sent', timestamp: '1' }, null] }));
  assert.deepEqual(events.statuses, []);
  assert.equal(events.skipped.length, 3);
});

test('value.errors are returned as error events', () => {
  const events = parseWebhook(
    envelope({
      errors: [
        {
          code: 130429,
          title: 'Rate limit hit',
          message: 'Rate limit hit',
          error_data: { details: 'Cloud API message throughput has been reached.' },
          href: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/'
        }
      ]
    })
  );
  const href = 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/';
  const details = 'Cloud API message throughput has been reached.';
  assert.deepEqual(events.errors, [
    {
      code: 130429,
      title: 'Rate limit hit',
      message: 'Rate limit hit',
      details,
      href,
      phoneNumberId: PHONE_ID,
      displayPhoneNumber: DISPLAY,
      raw: { code: 130429, title: 'Rate limit hit', message: 'Rate limit hit', error_data: { details }, href }
    }
  ]);
});

test('one payload with several entries, changes, messages and statuses', () => {
  const one = incoming({ type: 'text', text: { body: 'a' } }) as { entry: unknown[] };
  const two = status({ status: 'sent' }) as { entry: unknown[] };
  const events = parseWebhook({ object: 'whatsapp_business_account', entry: [...one.entry, ...two.entry] });
  assert.equal(events.messages.length, 1);
  assert.equal(events.statuses.length, 1);
});

test('verifySubscription: the request, an address or the text of the query in place of the parsed query is named', () => {
  const url = new URL('http://localhost/webhook?hub.mode=subscribe&hub.verify_token=t&hub.challenge=1');
  for (const wrong of [{ url: url.href, query: {} }, url, url.search.slice(1), undefined]) {
    assert.throws(() => verifySubscription(wrong as never, 't'), { name: 'WebhookVerificationError', message: /hub\.mode is missing: give the parsed query, such as req\.query or url\.searchParams\. If you do, somebody else opened the address, or a server on the way removed the query$/ });
  }
  assert.equal(verifySubscription(url.searchParams, 't'), '1');
});
