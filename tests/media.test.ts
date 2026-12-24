import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

/** The form of an upload, read from the bytes that were sent. */
function sentForm({ init, headers }: Call): Promise<FormData> {
  assert.ok(init.body instanceof Uint8Array, 'any implementation of fetch takes bytes');
  return new Response(init.body, { headers: { 'Content-Type': headers['Content-Type']! } }).formData();
}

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
  assert.match(call.headers['Content-Type']!, /^multipart\/form-data; boundary=/);
  assert.equal(call.init.redirect, 'manual');
  const form = await sentForm(call);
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
    const sent = (await sentForm(calls[0]!)).get('file') as File;
    assert.deepEqual([...new Uint8Array(await sent.arrayBuffer())], [1, 2, 3]);
    assert.equal(sent.type, 'image/png');
  }
});

test('uploadMedia: reads a Blob before it joins it to the rest, because Bun leaves a Blob of a file out', async () => {
  const data = new Blob([]);
  Object.defineProperties(data, {
    size: { value: 3 },
    arrayBuffer: { value: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
  });
  const { client, calls } = setup([() => json({ id: MEDIA_ID })]);
  await client.uploadMedia({ data, mimeType: 'image/png', filename: 'a.png' });
  assert.deepEqual([...new Uint8Array(await ((await sentForm(calls[0]!)).get('file') as File).arrayBuffer())], [1, 2, 3]);
});

test('uploadMedia: a file name cannot change the request', async () => {
  const { client, calls } = setup([() => json({ id: MEDIA_ID })]);
  await client.uploadMedia({ data: Buffer.from('x'), mimeType: 'image/png', filename: 'a"\r\nX: y 100%.png' });
  const body = Buffer.from(calls[0]!.init.body as Uint8Array).toString();
  assert.match(body, /\r\nContent-Disposition: form-data; name="file"; filename="a%22%0D%0AX: y 100%\.png"\r\nContent-Type: image\/png\r\n\r\nx\r\n--/);
});

test('uploadMedia: does not need the global FormData and Response', async () => {
  // A program can replace them with those of the npm package undici, and not all of them.
  const { FormData, Response } = globalThis;
  const { client, calls } = setup([() => new Response(JSON.stringify({ id: MEDIA_ID }))]);
  try {
    Object.assign(globalThis, { FormData: undefined, Response: undefined });
    await client.uploadMedia({ data: Buffer.from('x'), mimeType: 'image/png', filename: 'a.png' });
  } finally {
    Object.assign(globalThis, { FormData, Response });
  }
  assert.equal(((await sentForm(calls[0]!)).get('file') as File).name, 'a.png');
});

test('uploadMedia: sends every type that Meta supports as it is given', async () => {
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types
  const office = 'application/vnd.openxmlformats-officedocument';
  const types = [
    ...['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg; codecs=opus'],
    ...['text/plain', 'application/pdf', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'],
    ...[`${office}.wordprocessingml.document`, `${office}.spreadsheetml.sheet`, `${office}.presentationml.presentation`],
    ...['image/jpeg', 'image/png', 'image/webp', 'video/3gpp', 'video/mp4']
  ];
  const { client, calls } = setup(types.map(() => () => json({ id: MEDIA_ID })));
  for (const mimeType of types) await client.uploadMedia({ data: Buffer.from('x'), mimeType, filename: 'f' });
  for (const [i, mimeType] of types.entries()) {
    // Read as text, because the form parser of Node 20.9 drops the parameters of a type.
    const sent = Buffer.from(calls[i]!.init.body as Uint8Array).toString();
    assert.ok(sent.includes(`name="type"\r\n\r\n${mimeType}\r\n`), mimeType);
    assert.ok(sent.includes(`filename="f"\r\nContent-Type: ${mimeType}\r\n\r\nx\r\n`), mimeType);
  }
});

test('uploadMedia: a Blob of a file that was removed is a problem of the input', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'waseel-'));
  try {
    const path = join(folder, 'photo.jpg');
    await writeFile(path, 'photo');
    const data = await openAsBlob(path);
    await rm(path);
    const { client, calls } = setup([]);
    await assert.rejects(client.uploadMedia({ data, mimeType: 'image/jpeg', filename: 'photo.jpg' }), (err: unknown) => {
      assert.ok(err instanceof MessageInputError, String(err));
      assert.match(err.issues.join(), /^data could not be read: ./);
      return true;
    });
    assert.equal(calls.length, 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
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
  const { client } = setup([() => json({ id: MEDIA_ID })]);
  const image = { mimeType: 'image/jpeg', filename: 'f' };
  const large = new Uint8Array(5 * MB + 1);
  for (const data of [large, Buffer.from(large.buffer), large.buffer]) {
    await assert.rejects(client.uploadMedia({ data, ...image }), /the maximum for image\/jpeg is 5 MB/);
  }
  await client.uploadMedia({ data: large.subarray(0, 10), ...image }); // only the part that is sent counts
});

test('uploadMedia: the file alone is not blamed for being no file', async () => {
  const { client, calls } = setup([]);
  for (const file of [Buffer.from('x'), new Uint8Array(1).buffer, new Blob(['x']), './photo.jpg']) {
    await assert.rejects(client.uploadMedia(file as never), { name: 'MessageInputError', message: /uploadMedia takes one object: \{ data, mimeType, filename \}/ });
  }
  const inPieces = client.uploadMedia as (...pieces: unknown[]) => Promise<unknown>;
  await assert.rejects(inPieces.call(client, Buffer.from('x'), 'image/jpeg', 'a.jpg'), { message: /uploadMedia takes one object/ });
  assert.equal(calls.length, 0);
});

test('uploadMedia: the options count as they were when it was called', async () => {
  const waits: number[] = [];
  const answer = new Response(JSON.stringify({ id: MEDIA_ID }));
  const client = new WhatsAppClient({
    accessToken: TOKEN,
    phoneNumberId: PHONE_ID,
    fetch: async () => answer.clone()
  });
  const { timeout } = AbortSignal;
  AbortSignal.timeout = (ms) => (waits.push(ms), timeout.call(AbortSignal, ms));
  try {
    const opts = { timeoutMs: 5000 };
    const upload = client.uploadMedia({ data: new Blob(['x']), mimeType: 'image/png', filename: 'a.png' }, opts);
    opts.timeoutMs = 300;
    await upload;
  } finally {
    AbortSignal.timeout = timeout;
  }
  assert.deepEqual(waits, [5000]);
});

test('uploadMedia: every problem of the input is named at once', async () => {
  const wrongData = 'data must be a Uint8Array (such as a Buffer), an ArrayBuffer or a Blob';
  const wrongType = 'mimeType must be a MIME type such as image/jpeg';
  const cases: [unknown, string[]][] = [
    [undefined, [wrongData, wrongType, 'filename is required']],
    [{ data: './photo.jpg', mimeType: 'jpg', filename: ' ' }, [wrongData, wrongType, 'filename is required']],
    [{ data: new Uint8Array(), mimeType: 'image/jpeg\r\nX: y', filename: 'a' }, ['data is empty', wrongType]],
    [{ data: Buffer.from('x'), mimeType: 'image/', filename: 7 }, [wrongType, 'filename must be a string']],
    [{ data: Buffer.from('x'), mimeType: 'type: image/jpeg', filename: 'a' }, [wrongType]],
    // A line break would end the header of the part, and put the rest in front of the file.
    [{ data: Buffer.from('x'), mimeType: 'image/jpeg\r\n\r\n;x', filename: 'a' }, [wrongType]]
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
  const { data } = await direct.client.downloadMedia(message);
  // By their type they can go to a Blob or to fetch, which refuse a view of a SharedArrayBuffer.
  const bytes: Uint8Array<ArrayBuffer> = data;
  assert.equal(Buffer.from(bytes.buffer).toString(), 'abc');
  assert.deepEqual(urls(direct.calls), [FILE]);

  const renewed = `${FILE}&new=1`;
  const expired = setup([() => new Response('gone', { status: 404 }), () => json({ url: renewed }), () => file('abc')]);
  assert.equal(Buffer.from((await expired.client.downloadMedia(message)).data).toString(), 'abc');
  assert.deepEqual(urls(expired.calls), [FILE, LOOKUP, renewed]);
  for (const call of expired.calls) assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);

  const deleted = setup([() => json({}, 404), () => json({ url: renewed }), () => json({ error: { message: 'Not found' } }, 404)]);
  await assert.rejects(deleted.client.downloadMedia(message), { name: 'WhatsAppApiError', status: 404, message: 'Not found' });
  assert.equal(deleted.calls.length, 3, 'asked again only once');

  // null is what a database can make of undefined.
  for (const url of [undefined, null as never]) {
    const noAddress = setup([() => json({ url: FILE }), () => file('abc')]);
    await noAddress.client.downloadMedia({ mediaId: MEDIA_ID, url, phoneNumberId: url });
    assert.deepEqual(urls(noAddress.calls), [LOOKUP, FILE]);
  }
});

test('downloadMedia: a message to another of your numbers is looked up with that number', async () => {
  const cases: [phoneNumberId: string | undefined, asked: string][] = [
    ['555', '555'],
    [' 555\n', '555'],
    ['', PHONE_ID], // what the message has when the webhook does not name the number
    [undefined, PHONE_ID]
  ];
  for (const [phoneNumberId, asked] of cases) {
    const { client, calls } = setup([() => json({}, 404), () => json({ url: FILE }), () => file('abc')]);
    await client.downloadMedia({ mediaId: MEDIA_ID, url: FILE, phoneNumberId });
    assert.equal(calls[1]!.url, `${BASE}/${MEDIA_ID}?phone_number_id=${asked}`);
  }
});

test('downloadMedia: every problem of the input is named at once', async () => {
  const { client, calls } = setup([]);
  const media = { mediaId: '../x', phoneNumberId: '+213550123456' };
  await assert.rejects(client.downloadMedia(media, { maxBytes: 0 }), (err: unknown) => {
    assert.ok(err instanceof MessageInputError);
    assert.deepEqual(err.issues, [
      'mediaId must be the id of the media: letters, digits, - and _ only',
      'phoneNumberId must be a string of digits',
      'maxBytes must be a whole number from 1'
    ]);
    return true;
  });
  assert.equal(calls.length, 0);
});

test('downloadMedia: any other refusal is thrown at once, without the token', async () => {
  for (const status of [400, 401, 403, 429, 500, 503]) {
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

test('downloadMedia: a failed connection does not lead to a new address, and a failed lookup is reported', async () => {
  const message = { mediaId: MEDIA_ID, url: FILE };
  const offline = setup([() => Promise.reject(new TypeError('fetch failed'))]);
  await assert.rejects(offline.client.downloadMedia(message), { status: 0, message: 'request failed: fetch failed' });
  assert.equal(offline.calls.length, 1);

  const forgotten = setup([() => json({}, 404), () => json({ error: { message: 'Media expired', code: 100 } }, 400)]);
  await assert.rejects(forgotten.client.downloadMedia(message), { status: 400, code: 100, message: 'Media expired' });
  assert.equal(forgotten.calls.length, 2);
});

test('downloadMedia: a connection that breaks in the middle of the file is an error', async () => {
  const broken = new ReadableStream({
    start: (controller) => controller.enqueue(new Uint8Array(5)),
    pull: (controller) => controller.error(new TypeError('terminated'))
  });
  await assert.rejects(setup([() => new Response(broken)]).client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), {
    name: 'WhatsAppApiError',
    status: 0,
    message: 'request failed: terminated'
  });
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
    // The API itself, where the answer would be anything that the token can read.
    'https://graph.facebook.com/v27.0/me/accounts?fields=access_token',
    'https://GRAPH.facebook.com:443/me',
    'file:///etc/passwd',
    '//lookaside.fbsbx.com/file',
    'not a url',
    ''
  ];
  for (const url of refused) {
    const direct = setup([]);
    await assert.rejects(direct.client.downloadMedia({ mediaId: MEDIA_ID, url }), /is not a media host|not a valid URL/, url);
    if (url === '') continue;
    const looked = setup([() => json({ url })]);
    await assert.rejects(looked.client.downloadMedia(MEDIA_ID), /is not a media host|not a valid URL/, url);
  }
  await assert.rejects(setup([]).client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://evil.example/file?hash=secret' }), (err: unknown) => {
    assert.ok(err instanceof ConfigurationError);
    assert.equal(
      err.message,
      'the media is on https://evil.example, which is not a media host: add its host to mediaHosts if you trust it with the access token'
    );
    return true;
  });
  // No advice to trust the Graph API: the token opens much more there than files.
  await assert.rejects(setup([]).client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://graph.facebook.com/v27.0/me' }), {
    message: 'the media is on https://graph.facebook.com, which is not a media host: give the url that a webhook or getMedia() names'
  });
  await assert.rejects(setup([]).client.downloadMedia({ mediaId: MEDIA_ID, url: 'x' }), MessageInputError);

  // curl, which a custom fetch may call, would read the host of the first form as evil.example.
  const odd = setup([() => file('abc')]);
  await odd.client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://lookaside.fbsbx.com\\@evil.example/file' });
  assert.deepEqual(urls(odd.calls), ['https://lookaside.fbsbx.com/@evil.example/file']);
});

test('downloadMedia: hosts in mediaHosts, and the one of a baseUrl that is not the default, are allowed', async () => {
  const own = setup([() => file('abc'), () => file('abc')], { baseUrl: 'http://127.0.0.1:4000/graph' });
  for (const url of ['http://127.0.0.1:4000/file', FILE]) await own.client.downloadMedia({ mediaId: MEDIA_ID, url });
  const hosts = { mediaHosts: ['Media.example.com', 'cdn.example.com:8443'] };
  const extra = setup([() => file('a'), () => file('b'), () => file('c')], hosts);
  for (const url of ['https://media.example.com/file', 'https://cdn.example.com:8443/file', FILE]) {
    await extra.client.downloadMedia({ mediaId: MEDIA_ID, url });
  }
  await assert.rejects(extra.client.downloadMedia({ mediaId: MEDIA_ID, url: 'https://sub.media.example.com/file' }), ConfigurationError);
  // The host is in the list, so the advice to add it there would lead nowhere.
  await assert.rejects(extra.client.downloadMedia({ mediaId: MEDIA_ID, url: 'http://media.example.com/file' }), {
    name: 'ConfigurationError',
    message: 'the media is on http://media.example.com, which is not a media host: only https, or the origin of your baseUrl, can get the access token'
  });
  assert.equal(extra.calls.length, 3);
  for (const mediaHosts of ['media.example.com', ['https://media.example.com'], ['media.example.com/path'], ['*.example.com'], ['*'], [''], [7], [null]]) {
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
      if (sent > 100_000) return controller.close(); // so that a missing limit fails this test, and does not hang it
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
  const looked = setup([() => json({ url: FILE }), () => file([1, 2, 3])]);
  await assert.rejects(looked.client.downloadMedia(MEDIA_ID, { maxBytes: 2 }), /larger than 2 bytes/);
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
  const { client } = setup([() => new Response(null), () => file([1])]);
  assert.deepEqual(await client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }), { data: new Uint8Array(), mimeType: undefined });
  assert.equal((await client.downloadMedia({ mediaId: MEDIA_ID, url: FILE }, { maxBytes: 1 })).data.byteLength, 1);
});

test('uploadMedia and downloadMedia: timeoutMs replaces the timeout of the client', async () => {
  const answers = (url: string): Response => {
    if (url.endsWith('/media')) return json({ id: MEDIA_ID });
    return url === LOOKUP ? json({ url: FILE }) : file('abc');
  };
  const aborting = (async (url: string | URL | Request, init?: RequestInit) => {
    const answer = new Promise<Response>((resolve) => setTimeout(() => resolve(answers(String(url))), 60));
    return Promise.race([answer, new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))]);
  }) as typeof fetch;
  const client = new WhatsAppClient({ accessToken: TOKEN, phoneNumberId: PHONE_ID, fetch: aborting, timeoutMs: 10 });
  const input = { data: Buffer.from('x'), mimeType: 'image/jpeg', filename: 'a.jpg' };
  const media = { mediaId: MEDIA_ID, url: FILE };
  await assert.rejects(client.uploadMedia(input), /timed out after 10 ms/);
  await assert.rejects(client.downloadMedia(media), /timed out after 10 ms/);
  assert.equal((await client.uploadMedia(input, { timeoutMs: 5000 })).id, MEDIA_ID);
  assert.equal((await client.downloadMedia(media, { timeoutMs: 5000 })).data.byteLength, 3);
  assert.equal((await client.downloadMedia(MEDIA_ID, { timeoutMs: 5000 })).data.byteLength, 3, 'the lookup and the file');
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
