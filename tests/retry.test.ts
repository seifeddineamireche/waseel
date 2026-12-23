import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppClient, type WhatsAppClientOptions } from '../src/client.js';
import { ConfigurationError, WhatsAppApiError } from '../src/errors.js';

const TO = '+966501234567';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const refusal = (code: number, status = 400) => (): Response => json({ error: { message: `(#${code}) refused`, code } }, status);
const accepted = (): Response => json({ messages: [{ id: 'wamid.OUT' }], success: true, id: '1' });

/**
 * A client whose requests are answered by `answers` in turn. Its waits end soon, and `waits` holds their lengths
 * in ms, or NaN for a wait during which a request was sent. `random` is what Math.random() gives.
 */
function setup(
  t: TestContext,
  answers: (() => Response | Promise<Response>)[],
  extra: Partial<WhatsAppClientOptions> = {},
  random = 0
): { client: WhatsAppClient; sent: RequestInit[]; urls: string[]; waits: number[] } {
  const sent: RequestInit[] = [];
  const urls: string[] = [];
  const waits: number[] = [];
  t.mock.restoreAll(); // of an earlier call in the same test
  t.mock.method(Math, 'random', () => random);
  t.mock.method(globalThis, 'setTimeout', ((done: () => void, ms: number) => {
    const before = sent.length;
    setImmediate(() => {
      waits.push(sent.length === before ? ms : Number.NaN);
      done();
    });
  }) as unknown as typeof setTimeout);
  const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const answer = answers[sent.length];
    sent.push(init);
    urls.push(String(url));
    assert.ok(answer, `unexpected request ${sent.length}`);
    return answer();
  }) as typeof fetch;
  const options = { accessToken: 'test-token-123', phoneNumberId: '106540352242922', fetch: fetchImpl, ...extra };
  return { client: new WhatsAppClient(options), sent, urls, waits };
}

test('maxRetries: a message refused for its speed is sent again after the waits that Meta advises', async (t) => {
  const answers = [refusal(131056), refusal(130429, 429), refusal(131056, 200), refusal(130429), refusal(130429), accepted];
  const { client, sent, urls, waits } = setup(t, answers, { maxRetries: 5 });
  assert.equal((await client.sendText(TO, 'مرحبا')).messageId, 'wamid.OUT');
  assert.deepEqual(waits, [1000, 4000, 16_000, 64_000, 256_000]);
  assert.equal(sent.length, 6);
  assert.deepEqual([...new Set(urls)], [urls[0]]);
  // The same request each time, with a timeout of its own.
  const requests = sent.map(({ signal: _signal, ...request }) => request);
  for (const request of requests) assert.deepEqual(request, requests[0]);
  assert.equal(new Set(sent.map(({ signal }) => signal)).size, 6);
});

test('maxRetries: each wait gets up to as much again at random, so that messages refused together spread out', async (t) => {
  const { client, waits } = setup(t, [refusal(130429), refusal(130429), accepted], { maxRetries: 2 }, 0.5);
  await client.sendText(TO, 'hi');
  assert.deepEqual(waits, [1500, 6000]);
});

test('maxRetries: the last refusal is thrown when all the retries are used', async (t) => {
  const { client, sent, waits } = setup(t, [refusal(131056), refusal(131056), refusal(130429)], { maxRetries: 2 });
  await assert.rejects(client.sendText(TO, 'hi'), { name: 'WhatsAppApiError', code: 130429, message: '(#130429) refused' });
  assert.equal(sent.length, 3);
  assert.equal(waits.length, 2);
});

test('maxRetries: nothing is sent again by default', async (t) => {
  for (const extra of [{}, { maxRetries: 0 }, { maxRetries: undefined }]) {
    const { client, sent, waits } = setup(t, [refusal(130429)], extra);
    await assert.rejects(client.sendText(TO, 'hi'), { code: 130429 });
    assert.deepEqual([sent.length, waits.length], [1, 0]);
  }
});

test('maxRetries: a failure after which the message may have been sent is never repeated', async (t) => {
  const failures: (() => Response | Promise<Response>)[] = [
    () => Promise.reject(new TypeError('fetch failed')),
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
    () => new Response('Too many requests', { status: 429 }),
    () => json({}),
    () => json({ error: 'refused' }, 500),
    () => json({ error: null }, 500),
    () => json({ error: { message: 'm', code: '130429' } }, 400),
    () => json({ error: { message: 'm', code: 130429 }, messages: [{ id: 'wamid.OUT' }] }),
    // 4 and 80007 count requests per hour, 131048 and 131064 need a person, and the rest are failures of a server.
    ...[1, 2, 4, 368, 80007, 131000, 131016, 131026, 131048, 131049, 131057, 131064, 133016].map((code) => refusal(code)),
    refusal(131016, 503)
  ];
  for (const failure of failures) {
    const { client, sent, waits } = setup(t, [failure], { maxRetries: 5 });
    await assert.rejects(client.sendText(TO, 'hi'), WhatsAppApiError);
    assert.deepEqual([sent.length, waits.length], [1, 0]);
  }
});

test('maxRetries: what is sent again is the first message, even when the caller has changed its object', async (t) => {
  const { client, sent } = setup(t, [refusal(130429), accepted], { maxRetries: 1 });
  const name = { type: 'text' as const, text: 'Sara' };
  const template = { name: 'hello', language: 'ar', components: [{ type: 'body' as const, parameters: [name] }] };
  const sending = client.sendTemplate(TO, template);
  name.text = 'Omar';
  await sending;
  assert.equal(sent.length, 2);
  for (const { body } of sent) assert.ok(String(body).includes('Sara'));
});

test('maxRetries: applies to every kind of message and to markAsRead, but not to media', async (t) => {
  const messages: ((client: WhatsAppClient) => Promise<unknown>)[] = [
    (client) => client.sendText(TO, 'hi'),
    (client) => client.sendTemplate(TO, { name: 't', language: 'ar' }),
    (client) => client.sendButtons(TO, { body: 'b', buttons: [{ id: 'a', title: 'A' }] }),
    (client) => client.sendList(TO, { body: 'b', buttonText: 'B', sections: [{ rows: [{ id: 'a', title: 'A' }] }] }),
    (client) => client.sendUrlButton(TO, { body: 'b', buttonText: 'B', url: 'https://example.com' }),
    (client) => client.sendLocationRequest(TO, { body: 'b' }),
    (client) => client.sendContactRequest(TO, { body: 'b' }),
    (client) => client.sendMedia(TO, { type: 'image', id: '1' }),
    (client) => client.sendLocation(TO, { latitude: 1, longitude: 2 }),
    (client) => client.sendContacts(TO, { contacts: [{ formattedName: 'n' }] }),
    (client) => client.sendReaction(TO, 'wamid.IN', '👍'),
    (client) => client.markAsRead('wamid.IN')
  ];
  for (const send of messages) {
    const { client, sent } = setup(t, [refusal(130429), accepted], { maxRetries: 1 });
    await send(client);
    assert.equal(sent.length, 2, String(send));
  }
  const media = setup(t, [refusal(130429), refusal(130429), refusal(130429)], { maxRetries: 1 });
  await assert.rejects(media.client.uploadMedia({ data: Buffer.from('x'), mimeType: 'image/png', filename: 'a.png' }), { code: 130429 });
  await assert.rejects(media.client.getMedia('1'), { code: 130429 });
  await assert.rejects(media.client.deleteMedia('1'), { code: 130429 });
  assert.equal(media.waits.length, 0);
});

test('maxRetries: must be a whole number from 0 to 5', (t) => {
  for (const maxRetries of [0, 1, 5]) assert.ok(setup(t, [], { maxRetries }).client);
  for (const maxRetries of [-1, 6, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3' as unknown as number, true as unknown as number]) {
    assert.throws(() => setup(t, [], { maxRetries }), (err: unknown) => {
      assert.ok(err instanceof ConfigurationError);
      assert.equal(err.message, 'maxRetries must be an integer from 0 to 5');
      return true;
    });
  }
});
