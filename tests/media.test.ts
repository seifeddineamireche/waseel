import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { WhatsAppClient, type WhatsAppClientOptions } from '../src/client.js';
import { ConfigurationError, MessageInputError, WhatsAppApiError } from '../src/errors.js';
import type { UploadMediaInput } from '../src/index.js';

const TOKEN = 'test-token-123';
const PHONE_ID = '106540352242922';
const MEDIA_ID = '1037543291543636';
const BASE = 'https://graph.facebook.com/v27.0';
const LOOKUP = `${BASE}/${MEDIA_ID}?phone_number_id=${PHONE_ID}`;
const FILE = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=133';
const MB = 1024 * 1024;

interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  init: RequestInit;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function file(bytes: number[] | string, type = 'image/jpeg'): Response {
  const body = typeof bytes === 'string' ? bytes : new Uint8Array(bytes);
  return new Response(body, { headers: { 'content-type': type } });
}

/** A client whose requests are answered by `answers`, one after the other. */
function setup(answers: (() => Response | Promise<Response>)[], extra: Partial<WhatsAppClientOptions> = {}): { client: WhatsAppClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const answer = answers[calls.length];
    calls.push({ url: String(url), method: init.method, headers: init.headers as Record<string, string>, init });
    assert.ok(answer, `unexpected request ${calls.length}: ${String(url)}`);
    return answer();
  }) as typeof fetch;
  return { client: new WhatsAppClient({ accessToken: TOKEN, phoneNumberId: PHONE_ID, fetch: fetchImpl, ...extra }), calls };
}

const urls = (calls: Call[]): string[] => calls.map((call) => call.url);

/** A Blob that says it has this size, so that a test does not need 100 MB. */
function sized(size: number): Blob {
  return Object.defineProperty(new Blob(['x']), 'size', { value: size });
}

test('uploadMedia: exact request, as in the documented example, and the id', async () => {
  const { client, calls } = setup([() => json({ id: MEDIA_ID })]);
  const data = Buffer.from('%PDF-1.7 قائمة');
  const uploaded = await client.uploadMedia({ data, mimeType: 'application/pdf', filename: 'قائمة.pdf' });
  assert.deepEqual(uploaded, { id: MEDIA_ID, raw: { id: MEDIA_ID } });
  const call = calls[0]!;
  assert.equal(call.url, `${BASE}/${PHONE_ID}/media`);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(call.headers['Content-Type'], undefined, 'fetch adds it, with the boundary of the form');
  assert.equal(call.init.redirect, 'manual');
  const form = call.init.body as FormData;
  assert.deepEqual([...form.keys()], ['messaging_product', 'type', 'file']);
  assert.equal(form.get('messaging_product'), 'whatsapp');
  assert.equal(form.get('type'), 'application/pdf');
  const sent = form.get('file') as File;
  assert.equal(sent.name, 'قائمة.pdf');
  assert.equal(sent.type, 'application/pdf');
  assert.deepEqual(Buffer.from(await sent.arrayBuffer()), data);
});

test('uploadMedia: takes bytes of any kind, and only the part that a view covers', async () => {
  const all = new Uint8Array([9, 1, 2, 3, 9]);
  const inputs = [all.subarray(1, 4), Buffer.from([1, 2, 3]), new Uint8Array([1, 2, 3]).buffer, new Blob([new Uint8Array([1, 2, 3])])];
  for (const data of inputs) {
    const { client, calls } = setup([() => json({ id: MEDIA_ID })]);
    await client.uploadMedia({ data, mimeType: 'image/png', filename: 'a.png' });
    const sent = (calls[0]!.init.body as FormData).get('file') as File;
    assert.deepEqual([...new Uint8Array(await sent.arrayBuffer())], [1, 2, 3]);
    assert.equal(sent.type, 'image/png');
  }
});

test('uploadMedia: a file over the documented size of its kind is refused before the upload', async () => {
  const limits: [string, number][] = [
    ['image/jpeg', 5],
    ['IMAGE/PNG', 5],
    ['audio/ogg; codecs=opus', 16],
    ['video/mp4', 16],
    ['application/pdf', 100],
    ['text/plain', 100]
  ];
  for (const [mimeType, max] of limits) {
    const { client, calls } = setup([() => json({ id: MEDIA_ID })]);
    await client.uploadMedia({ data: sized(max * MB), mimeType, filename: 'f' });
    await assert.rejects(client.uploadMedia({ data: sized(max * MB + 1), mimeType, filename: 'f' }), (err: unknown) => {
      assert.ok(err instanceof MessageInputError);
      assert.deepEqual(err.issues, [`data is ${max * MB + 1} bytes, the maximum for ${mimeType} is ${max} MB`]);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('uploadMedia: every problem of the input is named at once', async () => {
  const wrongData = 'data must be a Uint8Array (such as a Buffer), an ArrayBuffer or a Blob';
  const wrongType = 'mimeType must be a MIME type such as image/jpeg';
  const cases: [unknown, string[]][] = [
    [undefined, [wrongData, wrongType, 'filename is required']],
    [{ data: './photo.jpg', mimeType: 'jpg', filename: ' ' }, [wrongData, wrongType, 'filename is required']],
    [{ data: new Uint8Array(), mimeType: 'image/jpeg\r\nX: y', filename: 'a' }, ['data is empty', wrongType]],
    [{ data: Buffer.from('x'), mimeType: 'image/', filename: 7 }, [wrongType, 'filename is required']],
    [{ data: Buffer.from('x'), mimeType: 'type: image/jpeg', filename: 'a' }, [wrongType]]
  ];
  const { client, calls } = setup([]);
  for (const [input, issues] of cases) {
    await assert.rejects(client.uploadMedia(input as UploadMediaInput), (err: unknown) => {
      assert.ok(err instanceof MessageInputError, String(err));
      assert.deepEqual(err.issues, issues);
      return true;
    });
  }
  assert.equal(calls.length, 0);
});

test('uploadMedia: a refusal and an answer without an id are errors', async () => {
  const input = { data: Buffer.from('x'), mimeType: 'image/jpeg', filename: 'a.jpg' };
  const refusal = setup([() => json({ error: { message: 'Unsupported', code: 100 } }, 400)]);
  await assert.rejects(refusal.client.uploadMedia(input), { name: 'WhatsAppApiError', status: 400, code: 100 });
  for (const body of [{}, { id: '' }, { id: 7 }]) {
    await assert.rejects(setup([() => json(body)]).client.uploadMedia(input), {
      name: 'WhatsAppApiError',
      message: 'the API answered without the id of the media',
      body
    });
  }
});

test('getMedia: exact request and every documented field', async () => {
  const raw = { messaging_product: 'whatsapp', url: FILE, mime_type: 'image/jpeg', sha256: 'abc', file_size: '303833', id: MEDIA_ID };
  const { client, calls } = setup([() => json(raw), () => json({ ...raw, file_size: 303833 }), () => json({ url: FILE })]);
  const expected = { mediaId: MEDIA_ID, url: FILE, mimeType: 'image/jpeg', sha256: 'abc', fileSize: 303833 };
  assert.deepEqual(await client.getMedia(MEDIA_ID), { ...expected, raw });
  assert.equal(calls[0]!.url, LOOKUP);
  assert.equal(calls[0]!.method, 'GET');
  assert.equal(calls[0]!.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal((await client.getMedia(MEDIA_ID)).fileSize, 303833);
  const { raw: _, ...sparse } = await client.getMedia(MEDIA_ID);
  assert.deepEqual(sparse, { mediaId: MEDIA_ID, url: FILE, mimeType: undefined, sha256: undefined, fileSize: undefined });
  for (const body of [{}, { url: '' }]) {
    await assert.rejects(setup([() => json(body)]).client.getMedia(MEDIA_ID), { message: 'the API answered without the url of the media' });
  }
});

test('downloadMedia: by id it asks for the address first, and sends the token to both', async () => {
  const { client, calls } = setup([() => json({ url: FILE }), () => file([1, 2, 3])]);
  assert.deepEqual(await client.downloadMedia(MEDIA_ID), { data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' });
  assert.deepEqual(urls(calls), [LOOKUP, FILE]);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(call.init.redirect, 'manual');
  }
});

test('downloadMedia: an incoming message is downloaded from its own address, or from a new one when that has expired', async () => {
  const message = { mediaId: MEDIA_ID, url: FILE };
  const direct = setup([() => file('abc')]);
  assert.equal(Buffer.from((await direct.client.downloadMedia(message)).data).toString(), 'abc');
  assert.deepEqual(urls(direct.calls), [FILE]);

  const renewed = `${FILE}&new=1`;
  const expired = setup([() => new Response('gone', { status: 404 }), () => json({ url: renewed }), () => file('abc')]);
  assert.equal(Buffer.from((await expired.client.downloadMedia(message)).data).toString(), 'abc');
  assert.deepEqual(urls(expired.calls), [FILE, LOOKUP, renewed]);

  const deleted = setup([() => json({}, 404), () => json({ url: renewed }), () => json({ error: { message: 'Not found' } }, 404)]);
  await assert.rejects(deleted.client.downloadMedia(message), { name: 'WhatsAppApiError', status: 404, message: 'Not found' });
  assert.equal(deleted.calls.length, 3, 'asked again only once');

  const noAddress = setup([() => json({ url: FILE }), () => file('abc')]);
  await noAddress.client.downloadMedia({ mediaId: MEDIA_ID, url: undefined });
  assert.deepEqual(urls(noAddress.calls), [LOOKUP, FILE]);
});

test('downloadMedia: any other refusal is thrown at once, without the token', async () => {
  for (const status of [400, 401, 403, 500]) {
    const { client, calls } = setup([() => json({ error: { message: `Bad token ${TOKEN}`, code: 190 } }, status)]);
    await assert.rejects(client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.deepEqual([err.status, err.code, err.message], [status, 190, 'Bad token [access token]']);
      assert.ok(!inspect(err, { depth: 20, showHidden: true }).includes(TOKEN));
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('downloadMedia: the access token goes to no other host', async () => {
  const refused = [
    'https://evil.example/file',
    'http://lookaside.fbsbx.com/file',
    'https://lookaside.fbsbx.com.evil.example/file',
    'https://lookaside.fbsbx.com@evil.example/file',
    'https://lookaside.fbsbx.com:8443/file',
    'https://evil.example/lookaside.fbsbx.com',
    'http://graph.facebook.com/file',
    'file:///etc/passwd',
    '//lookaside.fbsbx.com/file',
    'not a url',
    ''
  ];
  for (const url of refused) {
    const direct = setup([]);
    await assert.rejects(direct.client.downloadMedia({ mediaId: MEDIA_ID, url }), /does not get the access token|not a valid URL/, url);
    if (url === '') continue;
    const looked = setup([() => json({ url })]);
    await assert.rejects(looked.client.downloadMedia(MEDIA_ID), /does not get the access token|not a valid URL/, url);
  }
  await assert.rejects(setup([]).client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://evil.example/file?hash=secret' }), (err: unknown) => {
    assert.ok(err instanceof ConfigurationError);
    assert.equal(
      err.message,
      'the media is on https://evil.example, which does not get the access token: add its host to mediaHosts if you trust it'
    );
    return true;
  });
  await assert.rejects(setup([]).client.downloadMedia({ mediaId: MEDIA_ID, url: 'x' }), MessageInputError);
});

test('downloadMedia: hosts in mediaHosts, and the one of baseUrl, are allowed', async () => {
  const own = setup([() => file('abc')], { baseUrl: 'http://127.0.0.1:4000/graph' });
  await own.client.downloadMedia({ mediaId: MEDIA_ID, url: 'http://127.0.0.1:4000/file' });
  const extra = setup([() => file('a'), () => file('b')], { mediaHosts: ['Media.example.com', 'cdn.example.com:8443'] });
  await extra.client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://media.example.com/file' });
  await extra.client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://cdn.example.com:8443/file' });
  await assert.rejects(extra.client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://sub.media.example.com/file' }), ConfigurationError);
  assert.equal(extra.calls.length, 2);
  for (const mediaHosts of ['media.example.com', ['https://media.example.com'], ['media.example.com/path'], ['*.example.com/'], [''], [7], [null]]) {
    assert.throws(() => setup([], { mediaHosts: mediaHosts as string[] }), /mediaHosts must be a list of host names/, JSON.stringify(mediaHosts));
    assert.throws(() => setup([], { mediaHosts: mediaHosts as string[] }), ConfigurationError);
  }
});

test('downloadMedia: a redirect is not followed', async () => {
  const { client, calls } = setup([() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })]);
  await assert.rejects(client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), { status: 302, message: 'unexpected redirect (HTTP 302)' });
  assert.equal(calls.length, 1);
});

test('downloadMedia: a file larger than maxBytes is refused while it arrives', async () => {
  let sent = 0;
  let cancelled = false;
  const endless = new ReadableStream({
    pull(controller) {
      sent += 1000;
      controller.enqueue(new Uint8Array(1000));
    },
    cancel() {
      cancelled = true;
    }
  });
  const { client } = setup([() => new Response(endless)]);
  await assert.rejects(client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }, { maxBytes: 5000 }), {
    name: 'WhatsAppApiError',
    status: 200,
    message: 'the file is larger than 5000 bytes'
  });
  assert.ok(cancelled);
  assert.ok(sent <= 10_000, `${sent} bytes were sent`);

  const exact = setup([() => file([1, 2, 3]), () => file([1, 2, 3])]);
  assert.equal((await exact.client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }, { maxBytes: 3 })).data.byteLength, 3);
  await assert.rejects(exact.client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }, { maxBytes: 2 }), /larger than 2 bytes/);
  for (const maxBytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '9' as unknown as number]) {
    await assert.rejects(setup([]).client.downloadMedia(MEDIA_ID, { maxBytes }), /maxBytes must be a whole number from 1/);
  }
});

test('downloadMedia: a file that arrives in parts is put together in order, up to 100 MB by default', async () => {
  const parts = (chunks: Uint8Array[]): Response =>
    new Response(
      new ReadableStream({
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk === undefined) controller.close();
          else controller.enqueue(chunk);
        }
      })
    );
  const small = setup([() => parts([new Uint8Array([1, 2]), new Uint8Array(), new Uint8Array([3]), new Uint8Array([4, 5, 6])])]);
  assert.deepEqual((await small.client.downloadMedia({ mediaId: MEDIA_ID, url: FILE })).data, new Uint8Array([1, 2, 3, 4, 5, 6]));

  const megabyte = new Uint8Array(MB); // sent again and again, so the test needs little memory
  const large = setup([() => parts([...Array<Uint8Array>(100).fill(megabyte), new Uint8Array(1)])]);
  await assert.rejects(large.client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), /larger than 104857600 bytes/);
});

test('downloadMedia: an answer without a body or a type is an empty file', async () => {
  const { client } = setup([() => new Response(null)]);
  assert.deepEqual(await client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), { data: new Uint8Array(), mimeType: undefined });
});

test('uploadMedia and downloadMedia: timeoutMs replaces the timeout of the client', async () => {
  const slow = (answer: () => Response) => (): Promise<Response> => new Promise((resolve) => setTimeout(() => resolve(answer()), 60));
  const aborting = (async (url: string | URL | Request, init?: RequestInit) => {
    const answer = slow(() => (String(url).endsWith('/media') ? json({ id: MEDIA_ID }) : file('abc')))();
    return Promise.race([answer, new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))]);
  }) as typeof fetch;
  const client = new WhatsAppClient({ accessToken: TOKEN, phoneNumberId: PHONE_ID, fetch: aborting, timeoutMs: 10 });
  const input = { data: Buffer.from('x'), mimeType: 'image/jpeg', filename: 'a.jpg' };
  const media = { mediaId: MEDIA_ID, url: FILE };
  await assert.rejects(client.uploadMedia(input), /timed out after 10 ms/);
  await assert.rejects(client.downloadMedia(media), /timed out after 10 ms/);
  assert.equal((await client.uploadMedia(input, { timeoutMs: 5000 })).id, MEDIA_ID);
  assert.equal((await client.downloadMedia(media, { timeoutMs: 5000 })).data.byteLength, 3);
  await assert.rejects(client.downloadMedia(media, { timeoutMs: 0 }), ConfigurationError);
});

test('deleteMedia: exact request, and an answer without success is an error', async () => {
  const { client, calls } = setup([() => json({ success: true }), () => json({ success: false }), () => json({}, 404)]);
  assert.equal(await client.deleteMedia(MEDIA_ID), undefined);
  assert.equal(calls[0]!.url, LOOKUP);
  assert.equal(calls[0]!.method, 'DELETE');
  assert.equal(calls[0]!.headers.Authorization, `Bearer ${TOKEN}`);
  await assert.rejects(client.deleteMedia(MEDIA_ID), /delete media: the response did not contain success: true/);
  await assert.rejects(client.deleteMedia(MEDIA_ID), { status: 404 });
});

test('a media id that would change the URL is refused, and nothing is sent', async () => {
  const { client, calls } = setup([]);
  for (const id of ['', ' ', '..', '../me', '1?fields=x', 'a/b', '1#', 7, undefined, null]) {
    const mediaId = id as string;
    for (const attempt of [
      () => client.getMedia(mediaId),
      () => client.deleteMedia(mediaId),
      () => client.downloadMedia(mediaId),
      () => client.downloadMedia({ mediaId, url: FILE })
    ]) {
      await assert.rejects(attempt(), (err: unknown) => err instanceof MessageInputError && /mediaId must be the id/.test(err.message), String(id));
    }
  }
  assert.equal(calls.length, 0);
});
