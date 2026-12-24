import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import {
  DEFAULT_GRAPH_API_VERSION,
  WhatsAppClient,
  type SendResult,
  type TemplateMessage,
  type WhatsAppClientOptions
} from '../src/client.js';
import { ConfigurationError, MessageInputError, WhatsAppApiError } from '../src/errors.js';

const TOKEN = 'test-token-123';
const PHONE_ID = '106540352242922';
const TO = '966501234567';
const URL_ = `https://graph.facebook.com/${DEFAULT_GRAPH_API_VERSION}/${PHONE_ID}/messages`;

interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const OK_BODY = {
  messaging_product: 'whatsapp',
  contacts: [{ input: '+966501234567', wa_id: TO }],
  messages: [{ id: 'wamid.ABC' }]
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function setup(
  respond: (call: Call) => Response | Promise<Response> = () => json(OK_BODY),
  extra: Partial<WhatsAppClientOptions> = {}
): { client: WhatsAppClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(url),
      method: init?.method,
      headers: { ...(init?.headers as Record<string, string>) },
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  const client = new WhatsAppClient({
    accessToken: TOKEN,
    phoneNumberId: PHONE_ID,
    fetch: fetchImpl,
    timeoutMs: 1000,
    ...extra
  });
  return { client, calls };
}

function only(calls: Call[]): Call {
  assert.equal(calls.length, 1);
  return calls[0] as Call;
}

async function refused(promise: Promise<unknown>): Promise<MessageInputError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof MessageInputError, `expected MessageInputError, got ${String(err)}`);
    return err;
  }
  assert.fail('expected the call to be refused');
}

test('constructor: blank token, blank phone number id and bad apiVersion throw ConfigurationError', () => {
  const base = { accessToken: TOKEN, phoneNumberId: PHONE_ID };
  assert.throws(() => new WhatsAppClient({ ...base, accessToken: '  ' }), ConfigurationError);
  assert.throws(() => new WhatsAppClient({ ...base, phoneNumberId: '' }), ConfigurationError);
  assert.throws(() => new WhatsAppClient({ ...base, apiVersion: '27' }), ConfigurationError);
  assert.throws(() => new WhatsAppClient({ ...base, apiVersion: 'v27' }), ConfigurationError);
  assert.throws(() => new WhatsAppClient({ ...base, baseUrl: 'graph.facebook.com' }), ConfigurationError);
  assert.doesNotThrow(() => new WhatsAppClient({ ...base, apiVersion: 'v19.0' }));
});

test('constructor: each refusal says what is wrong', () => {
  const cases: [Record<string, unknown> | undefined, RegExp][] = [
    [undefined, /accessToken is required/],
    [{ accessToken: undefined }, /accessToken is required/],
    [{ accessToken: Promise.resolve('test-token') }, /accessToken must be a string/],
    [{ accessToken: 'EAAJB one' }, /accessToken must be printable ASCII without spaces/],
    [{ accessToken: '"EAAJB1x2y3"' }, /accessToken must not contain quotes or backslashes: check the variable or file/],
    [{ accessToken: "'EAAJB1x2y3'" }, /accessToken must not contain quotes/],
    [{ accessToken: 'EAAJB\\1x2y3' }, /accessToken must not contain quotes or backslashes/],
    [{ phoneNumberId: undefined }, /phoneNumberId is required/],
    [{ phoneNumberId: ' ' }, /phoneNumberId is required/],
    [{ phoneNumberId: 106540352242922 }, /phoneNumberId must be a string/],
    [{ phoneNumberId: '+966501234567' }, /phoneNumberId must contain digits only/],
    // The version and the ids go into the URL or the body as they are.
    [{ apiVersion: 'v27.0/../v1.0' }, /apiVersion must look like "v27.0"$/],
    [{ apiVersion: '../v27.0' }, /apiVersion must look like/],
    [{ messagingAccountId: '12x' }, /messagingAccountId must be a string of digits/],
    [{ messagingAccountId: 'x12' }, /messagingAccountId must be a string of digits/],
    [{ baseUrl: 'proxy?to=https://graph.facebook.com' }, /baseUrl must start with http:\/\/ or https:\/\//],
    [{ baseUrl: 5 }, /baseUrl must start with http:\/\/ or https:\/\//],
    [{ baseUrl: 'https://' }, /baseUrl is not a valid URL/],
    [{ baseUrl: 'https://user@proxy.test' }, /baseUrl must not contain a user name or password/],
    [{ baseUrl: 'https://:secret@proxy.test' }, /baseUrl must not contain a user name or password/],
    [{ baseUrl: 'https://proxy.test/?to=' }, /baseUrl must not contain a query or fragment/],
    [{ baseUrl: 'https://graph.facebook.com/v21.0' }, /baseUrl must not contain the version: give it as apiVersion/],
    [{ baseUrl: 'https://Graph.Facebook.com//v21.0/' }, /baseUrl must not contain the version: give it as apiVersion/]
  ];
  for (const [options, message] of cases) {
    const input = options && { accessToken: TOKEN, phoneNumberId: PHONE_ID, ...options };
    assert.throws(
      () => new WhatsAppClient(input as unknown as WhatsAppClientOptions),
      (err: unknown) => {
        assert.ok(err instanceof ConfigurationError, `${JSON.stringify(options)}: ${String(err)}`);
        assert.match(err.message, message);
        return true;
      }
    );
  }
});

test('constructor: spaces and line breaks around the token, the id and the version are ignored', async () => {
  // As in a secret read from a file.
  const options = { accessToken: `${TOKEN}\r\n`, phoneNumberId: ` ${PHONE_ID}\n`, apiVersion: `${DEFAULT_GRAPH_API_VERSION}\n`, baseUrl: 'HTTPS://graph.facebook.com' };
  const { client, calls } = setup(undefined, options);
  await client.sendText(TO, 'x');
  assert.equal(client.phoneNumberId, PHONE_ID);
  assert.equal(only(calls).url.toLowerCase(), URL_.toLowerCase());
  assert.equal(only(calls).headers.Authorization, `Bearer ${TOKEN}`);
});

test('constructor errors and the client never contain the token', () => {
  assert.throws(
    () => new WhatsAppClient({ accessToken: TOKEN, phoneNumberId: PHONE_ID, apiVersion: 'bad' }),
    (err: unknown) => err instanceof ConfigurationError && !inspect(err).includes(TOKEN)
  );
  const { client } = setup();
  assert.ok(!JSON.stringify(client).includes(TOKEN));
  assert.ok(!Object.values(client).some((v) => v === TOKEN));
});

test('sendText: exact URL, headers and body, and the result mapping', async () => {
  const { client, calls } = setup();
  const result = await client.sendText('+966 50 123 4567', 'مرحبا');
  const call = only(calls);
  assert.equal(call.url, URL_);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.deepEqual(call.body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    type: 'text',
    text: { body: 'مرحبا' }
  });
  assert.equal(result.messageId, 'wamid.ABC');
  assert.equal(result.waId, TO);
  assert.deepEqual(result.raw, OK_BODY);
});

test('the number is sent with a plus sign, whatever form it was given in', async () => {
  // Without the plus, Meta prepends the country code of the business number.
  const { client, calls } = setup();
  for (const to of ['+966 50 123 4567', '00966501234567', '966501234567', '+966 0501234567']) await client.sendText(to, 'hi');
  assert.deepEqual(calls.map((call) => call.body.to), Array(4).fill('+966501234567'));
});

test('sendText: previewUrl and replyTo', async () => {
  const { client, calls } = setup();
  await client.sendText(TO, 'see https://example.com', { previewUrl: true, replyTo: 'wamid.IN' });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    context: { message_id: 'wamid.IN' },
    type: 'text',
    text: { preview_url: true, body: 'see https://example.com' }
  });
});

test('apiVersion and baseUrl overrides change the URL', async () => {
  const { client, calls } = setup(undefined, { apiVersion: 'v19.0', baseUrl: 'http://localhost:9999/' });
  await client.sendText(TO, 'hi');
  assert.equal(only(calls).url, `http://localhost:9999/v19.0/${PHONE_ID}/messages`);
});

test('constructor: a baseUrl that cannot carry the API path is refused, without repeating it', () => {
  const make = (baseUrl: string) => new WhatsAppClient({ accessToken: TOKEN, phoneNumberId: PHONE_ID, baseUrl });
  const bad = ['graph.facebook.com', 'https://', 'https://proxy.test:99999', 'https://proxy.test/?tenant=pw', 'https://proxy.test/#pw', 'https://me:pw@proxy.test'];
  for (const baseUrl of bad) {
    assert.throws(() => make(baseUrl), (err: unknown) => {
      assert.ok(err instanceof ConfigurationError, baseUrl);
      assert.ok(!err.message.includes('pw'), err.message);
      return true;
    });
  }
  assert.equal(make(' https://proxy.test/meta/ ').baseUrl, 'https://proxy.test/meta/');
});

test('messagingAccountId goes with every message, and with nothing else', async () => {
  const { client, calls } = setup(() => json({ success: true, ...OK_BODY }), { messagingAccountId: ' 102290129340398 ' });
  await client.sendText(TO, 'hi');
  await client.sendReaction(TO, 'wamid.IN', '👍');
  await client.markAsRead('wamid.IN');
  assert.deepEqual(calls.map((call) => call.body.messaging_account_id), ['102290129340398', '102290129340398', undefined]);
  const without = setup();
  await without.client.sendText(TO, 'hi');
  assert.ok(!('messaging_account_id' in only(without.calls).body));
  for (const bad of ['', ' ', 'abc', 102290129340398 as never, null as never]) {
    assert.throws(() => setup(undefined, { messagingAccountId: bad }), /messagingAccountId must be/, String(bad));
  }
});

test('result: messageStatus says when Meta holds a template back', async () => {
  for (const message_status of ['accepted', 'held_for_quality_assessment', 'paused', 'something_new']) {
    const { client } = setup(() => json({ ...OK_BODY, messages: [{ id: 'wamid.ABC', message_status }] }));
    assert.equal((await client.sendTemplate(TO, { name: 'promo', language: 'ar' })).messageStatus, message_status);
  }
  const { client } = setup(() => json({ ...OK_BODY, messages: [{ id: 'wamid.ABC', message_status: 1 }] }));
  assert.ok(!('messageStatus' in (await client.sendText(TO, 'hi'))));
});

test('result: waId is undefined when the response has no contacts', async () => {
  const { client } = setup(() => json({ messages: [{ id: 'wamid.X' }] }));
  const result = await client.sendText(TO, 'hi');
  assert.equal(result.messageId, 'wamid.X');
  assert.equal(result.waId, undefined);
});

test('sendText: 4096 characters is accepted, 4097 refused', async () => {
  const { client, calls } = setup();
  await client.sendText(TO, 'a'.repeat(4096));
  assert.equal(calls.length, 1);
  const err = await refused(client.sendText(TO, 'a'.repeat(4097)));
  assert.match(err.issues.join(' '), /4097.*4096/);
  assert.equal(calls.length, 1);
});

test('every problem of a message is named, all of them at once, and nothing is sent', async () => {
  const { client, calls } = setup();
  const x = (count: number): string => 'x'.repeat(count);
  const number = 'phone number must have 8 to 15 digits, got 3';
  const replyTo = 'replyTo must be a non-empty message id';
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const cases: [() => Promise<unknown>, string[]][] = [
    [() => client.sendText('123', ' ', { replyTo: ' ' }), [number, 'text is required', replyTo]],
    [() => client.sendText(TO, x(4097)), ['text is 4097 characters, the maximum is 4096']],
    [
      () => client.sendTemplate('123', { name: ' ', language: ' ' }, { replyTo: '' }),
      [number, 'template name is required', 'template language is required', replyTo]
    ],
    [
      () => client.sendTemplate(TO, { name: 'Promo', language: { code: '' }, components: [circular as never] }),
      [
        'template name may contain only lowercase letters a-z, digits and underscores',
        'template language is required',
        'template components cannot be written as JSON: Converting circular structure to JSON'
      ]
    ],
    [
      () =>
        client.sendButtons('123', {
          body: '',
          header: ' ',
          footer: ' ',
          replyTo: '',
          buttons: [
            { id: 'a', title: 'Yes' },
            { id: 'b', title: 'Yes' }
          ]
        }),
      [
        number,
        'body is required',
        'footer must not be empty (leave it out instead)',
        'header must be a non-empty string',
        replyTo,
        'button 2 title is used twice (button 1 has it too)'
      ]
    ],
    [
      () => client.sendButtons(TO, { body: 'b', footer: 5 as never, buttons: [] }),
      ['footer must be a string', 'buttons must have 1 to 3 entries, got 0']
    ],
    [
      () =>
        client.sendList('123', {
          body: x(4097),
          buttonText: x(21),
          header: x(61),
          footer: x(61),
          replyTo: ' ',
          sections: [
            {
              title: x(25),
              rows: [
                { id: 'a', title: x(25), description: x(73) },
                { id: 'a', title: '' }
              ]
            }
          ]
        }),
      [
        number,
        'body is 4097 characters, the maximum is 4096',
        'buttonText is 21 characters, the maximum is 20',
        'header is 61 characters, the maximum is 60',
        'footer is 61 characters, the maximum is 60',
        replyTo,
        'section 1 title is 25 characters, the maximum is 24',
        'section 1 row 1 title is 25 characters, the maximum is 24',
        'section 1 row 1 description is 73 characters, the maximum is 72',
        'section 1 row 2 title is required',
        'section 1 row 2 id is used twice (section 1 row 1 has it too)'
      ]
    ],
    [
      () => client.sendList(TO, { body: 'b', buttonText: 'Open', sections: [{ rows: [] }] }),
      ['section 1 has no rows']
    ],
    [
      () => client.sendMedia('123', { type: 'gif' as never, replyTo: '' }),
      [number, 'type must be one of image, video, audio, document, sticker', 'give exactly one of id and link', replyTo]
    ],
    [
      () => client.sendMedia(TO, { type: 'audio', id: '', caption: 'c', filename: 'f' }),
      ['id must be a non-empty string', 'audio messages do not take a caption', 'audio messages do not take a filename']
    ],
    [
      () => client.sendMedia(TO, { type: 'document', link: ' ', caption: x(1025), filename: ' ', voice: true }),
      [
        'link must be a non-empty string',
        'caption is 1025 characters, the maximum is 1024',
        'filename must be a non-empty string',
        'document messages do not take voice'
      ]
    ],
    [
      () => client.sendLocation('123', { latitude: 90.1, longitude: '3' as never, name: 5 as never, address: null as never, replyTo: ' ' }),
      [
        number,
        'latitude must be a number between -90 and 90',
        'longitude must be a number between -180 and 180',
        'name must be a string',
        'address must be a string',
        replyTo
      ]
    ],
    [() => client.sendReaction('123', '', ' '), [number, 'messageId is required', 'emoji is required']],
    [() => client.markAsRead(' '), ['messageId is required']],
    [() => client.markAsRead({ id: 'wamid.IN' } as never), ['messageId must be a string']]
  ];
  for (const [send, issues] of cases) assert.deepEqual((await refused(send())).issues, issues);
  assert.equal(calls.length, 0);
});

test('every kind of message can be a reply', async () => {
  const { client, calls } = setup();
  const replyTo = 'wamid.IN';
  await client.sendText(TO, 'x', { replyTo });
  await client.sendTemplate(TO, { name: 't', language: 'ar' }, { replyTo });
  await client.sendButtons(TO, { body: 'b', buttons: [{ id: 'a', title: 'A' }], replyTo });
  await client.sendList(TO, { body: 'b', buttonText: 'Open', sections: [{ rows: [{ id: 'a', title: 'A' }] }], replyTo });
  await client.sendMedia(TO, { type: 'image', id: '1', replyTo });
  await client.sendLocation(TO, { latitude: 1, longitude: 2, replyTo });
  assert.equal(calls.length, 6);
  for (const { body } of calls) assert.deepEqual(body.context, { message_id: replyTo }, String(body.type));
});

test('sendText: empty text and an invalid number are both listed, nothing is sent', async () => {
  const { client, calls } = setup();
  const err = await refused(client.sendText('abc', ''));
  assert.ok(err.issues.length >= 2);
  assert.equal(calls.length, 0);
});

test('sendTemplate: exact body with language string and components', async () => {
  const { client, calls } = setup();
  await client.sendTemplate(TO, {
    name: 'order_confirmation',
    language: 'ar',
    components: [
      { type: 'header', parameters: [{ type: 'image', image: { link: 'https://example.com/a.png' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Jessica' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'abc' }] }
    ]
  });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    type: 'template',
    template: {
      name: 'order_confirmation',
      language: { code: 'ar' },
      components: [
        { type: 'header', parameters: [{ type: 'image', image: { link: 'https://example.com/a.png' } }] },
        { type: 'body', parameters: [{ type: 'text', text: 'Jessica' }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'abc' }] }
      ]
    }
  });
});

test('sendTemplate: language object with policy, no components, and validation', async () => {
  const { client, calls } = setup();
  await client.sendTemplate(TO, { name: 'hello', language: { code: 'en_US', policy: 'deterministic' } });
  const template = only(calls).body.template as Record<string, unknown>;
  assert.deepEqual(template, { name: 'hello', language: { code: 'en_US', policy: 'deterministic' } });
  const err = await refused(client.sendTemplate(TO, { name: ' ', language: '' }));
  assert.equal(err.issues.length, 2);
});

// The type checker reads these as well: each is a send example of Meta's page of that template.
const DOCUMENTED_COMPONENTS: Record<string, NonNullable<TemplateMessage['components']>> = {
  coupon: [
    { type: 'body', parameters: [{ type: 'text', parameter_name: 'coupon_code', text: 'WINTER25' }] },
    { type: 'button', sub_type: 'copy_code', index: 1, parameters: [{ type: 'coupon_code', coupon_code: 'WINTER25' }] }
  ],
  'limited-time offer': [
    { type: 'header', parameters: [{ type: 'image', image: { id: '1602186516975000' } }] },
    { type: 'limited_time_offer', parameters: [{ type: 'limited_time_offer', limited_time_offer: { expiration_time_ms: 1209600000 } }] },
    { type: 'button', sub_type: 'copy_code', index: 0, parameters: [{ type: 'coupon_code', coupon_code: 'CARIBE25' }] },
    { type: 'button', sub_type: 'url', index: 1, parameters: [{ type: 'text', text: 'n3mtql' }] }
  ],
  carousel: [
    { type: 'body', parameters: [{ type: 'text', text: 'Pablo' }] },
    {
      type: 'carousel',
      cards: [
        {
          card_index: 0,
          components: [
            { type: 'header', parameters: [{ type: 'image', image: { id: '1558081531584829' } }] },
            { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'more-aloes' }] }
          ]
        }
      ]
    }
  ],
  authentication: [
    { type: 'body', parameters: [{ type: 'text', text: 'J$FpnYnP' }] },
    { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'J$FpnYnP' }] }
  ],
  'template media': [
    {
      type: 'body',
      parameters: [
        { type: 'currency', currency: { fallback_value: 'VALUE', code: 'USD', amount_1000: 1000 } },
        { type: 'date_time', date_time: { fallback_value: 'MONTH DAY, YEAR' } }
      ]
    }
  ],
  'voice call': [
    { type: 'button', sub_type: 'voice_call', parameters: [{ type: 'ttl_minutes', ttl_minutes: 100 }, { type: 'payload', payload: 'payload data' }] }
  ],
  'single product': [
    { type: 'header', parameters: [{ type: 'product', product: { product_retailer_id: 'nqryix03ez', catalog_id: '194836987003835' } }] }
  ],
  flow: [{ type: 'button', sub_type: 'flow', index: '0', parameters: [{ type: 'action', action: { flow_token: 'FLOW_TOKEN' } }] }],
  booking: [
    {
      type: 'button',
      sub_type: 'booking_status',
      index: 0,
      parameters: [{ type: 'action', action: { booking_status: { start_datetime: '2025-07-10T09:30:00-04:00', location: '456 Elm Street' } } }]
    }
  ],
  'group invite': [{ type: 'body', parameters: [{ type: 'group_id', group_id: '<GROUP_ID>' }] }]
};

test('a result can be copied field by field, or written by hand in a test, with what is missing as undefined', async () => {
  const { client } = setup(() => json(OK_BODY));
  const { messageId, waId, userId, messageStatus, raw } = await client.sendText(TO, 'hi');
  // Under exactOptionalPropertyTypes too, as in tsconfig.json: the type checker has to accept this.
  const copy: SendResult = { messageId, waId, userId, messageStatus, raw };
  assert.deepEqual([copy.userId, copy.messageStatus], [undefined, undefined]);
});

test('an optional field that is undefined is the same as one left out', async () => {
  // tsconfig.json has exactOptionalPropertyTypes, so the type checker also has to accept these.
  const no = undefined;
  const { client, calls } = setup(() => json({ success: true, ...OK_BODY }), {
    apiVersion: no,
    baseUrl: no,
    messagingAccountId: no,
    timeoutMs: no
  });
  await client.sendText(TO, 'hi', { previewUrl: no, replyTo: no });
  await client.sendTemplate(TO, { name: 'n', language: { code: 'ar', policy: no }, components: no }, { replyTo: no });
  const buttons = [{ id: '1', title: 'Yes' }];
  await client.sendButtons(TO, { body: 'b', buttons, header: no, footer: no, replyTo: no });
  const sections = [{ title: no, rows: [{ id: '1', title: 'Row', description: no }] }];
  await client.sendList(TO, { body: 'b', buttonText: 'Open', sections, header: no, footer: no, replyTo: no });
  await client.sendMedia(TO, { type: 'image', id: '5', link: no, caption: no, filename: no, voice: no, replyTo: no });
  await client.sendLocation(TO, { latitude: 1, longitude: 2, name: no, address: no, replyTo: no });
  await client.markAsRead('wamid.IN', { typingIndicator: no });
  assert.deepEqual(calls.map(({ url, body: { messaging_product: _, recipient_type: __, to: ___, ...rest } }) => ({ url, rest })), [
    { url: URL_, rest: { type: 'text', text: { body: 'hi' } } },
    { url: URL_, rest: { type: 'template', template: { name: 'n', language: { code: 'ar' } } } },
    {
      url: URL_,
      rest: {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: 'b' },
          action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'Yes' } }] }
        }
      }
    },
    {
      url: URL_,
      rest: {
        type: 'interactive',
        interactive: { type: 'list', body: { text: 'b' }, action: { button: 'Open', sections: [{ rows: [{ id: '1', title: 'Row' }] }] } }
      }
    },
    { url: URL_, rest: { type: 'image', image: { id: '5' } } },
    { url: URL_, rest: { type: 'location', location: { latitude: '1', longitude: '2' } } },
    { url: URL_, rest: { status: 'read', message_id: 'wamid.IN' } }
  ]);
});

test('sendTemplate: every documented kind of component can be written, and is sent as given', async () => {
  const { client, calls } = setup();
  for (const [kind, components] of Object.entries(DOCUMENTED_COMPONENTS)) {
    await client.sendTemplate(TO, { name: 'n', language: 'en_US', components });
    assert.deepEqual((calls.at(-1)?.body.template as { components: unknown }).components, components, kind);
  }
  // @ts-expect-error A misspelled button is still an error for the type checker.
  const misspelled: TemplateMessage['components'] = [{ type: 'button', sub_type: 'copycode', index: 0, parameters: [] }];
  assert.ok(misspelled);
});

test('sendTemplate: the name follows the documented rules', async () => {
  const { client, calls } = setup();
  await client.sendTemplate(TO, { name: 'a1_'.repeat(170) + 'zz', language: 'ar' });
  assert.equal(calls.length, 1);
  assert.match((await refused(client.sendTemplate(TO, { name: 'a'.repeat(513), language: 'ar' }))).message, /513 characters/);
  for (const name of ['Order Confirmation', 'order-confirmation', 'تأكيد', 'hello ']) {
    assert.match((await refused(client.sendTemplate(TO, { name, language: 'ar' }))).message, /lowercase letters/, name);
  }
});

test('sendTemplate: components that cannot be written as JSON are an input problem, not a network error', async () => {
  const { client, calls } = setup();
  const loop: Record<string, unknown> = { type: 'body' };
  loop.parameters = [loop];
  for (const component of [loop, { type: 'body', parameters: [{ type: 'text', text: 12n }] }]) {
    const err = await refused(client.sendTemplate('1', { name: 'n', language: 'ar', components: [component as never] }));
    assert.equal(err.issues.length, 2);
    assert.match(err.issues[1] ?? '', /^template components cannot be written as JSON: [^\n]+$/);
  }
  assert.equal(calls.length, 0);
});

test('sendButtons: exact body with header, footer and replyTo', async () => {
  const { client, calls } = setup();
  await client.sendButtons(TO, {
    body: 'Pick one',
    header: 'Title',
    footer: 'Footer',
    replyTo: 'wamid.IN',
    buttons: [
      { id: 'a', title: 'Yes' },
      { id: 'b', title: 'No' }
    ]
  });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    context: { message_id: 'wamid.IN' },
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: 'Pick one' },
      action: {
        buttons: [
          { type: 'reply', reply: { id: 'a', title: 'Yes' } },
          { type: 'reply', reply: { id: 'b', title: 'No' } }
        ]
      },
      header: { type: 'text', text: 'Title' },
      footer: { text: 'Footer' }
    }
  });
});

test('sendButtons: button count 1..3 accepted, 0 and 4 refused', async () => {
  const { client, calls } = setup();
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id${i}`, title: `T${i}` }));
  await client.sendButtons(TO, { body: 'b', buttons: mk(1) });
  await client.sendButtons(TO, { body: 'b', buttons: mk(3) });
  assert.equal(calls.length, 2);
  await refused(client.sendButtons(TO, { body: 'b', buttons: mk(0) }));
  await refused(client.sendButtons(TO, { body: 'b', buttons: mk(4) }));
  assert.equal(calls.length, 2);
});

test('sendButtons: title 20 ok, 21 refused; id 256 ok, 257 refused', async () => {
  const { client, calls } = setup();
  await client.sendButtons(TO, { body: 'b', buttons: [{ id: 'x'.repeat(256), title: 't'.repeat(20) }] });
  assert.equal(calls.length, 1);
  await refused(client.sendButtons(TO, { body: 'b', buttons: [{ id: 'a', title: 't'.repeat(21) }] }));
  await refused(client.sendButtons(TO, { body: 'b', buttons: [{ id: 'x'.repeat(257), title: 't' }] }));
});

test('sendButtons: body 1024 ok, 1025 refused; footer 60 ok, 61 refused', async () => {
  const { client, calls } = setup();
  const buttons = [{ id: 'a', title: 'A' }];
  await client.sendButtons(TO, { body: 'b'.repeat(1024), footer: 'f'.repeat(60), buttons });
  assert.equal(calls.length, 1);
  await refused(client.sendButtons(TO, { body: 'b'.repeat(1025), buttons }));
  await refused(client.sendButtons(TO, { body: 'b', footer: 'f'.repeat(61), buttons }));
});

test('sendButtons: duplicate ids and every issue is listed', async () => {
  const { client } = setup();
  const err = await refused(
    client.sendButtons(TO, {
      body: '',
      buttons: [
        { id: 'a', title: 'one' },
        { id: 'a', title: 'two' }
      ]
    })
  );
  assert.equal(err.issues.length, 2);
  assert.match(err.issues.join(' '), /used twice/);
  assert.match(err.issues.join(' '), /body is required/);
});

test('a repeated id or title is named by its place, not by its text', async () => {
  const { client } = setup();
  const buttons = [{ id: 'secret-1', title: 'A' }, { id: 'x', title: 'B' }, { id: 'secret-1', title: 'B' }];
  assert.deepEqual((await refused(client.sendButtons(TO, { body: 'b', buttons }))).issues, [
    'button 3 id is used twice (button 1 has it too)',
    'button 3 title is used twice (button 2 has it too)'
  ]);
  // Blank ids are one problem each, not also a repeated id.
  const blank = [{ id: '', title: 'A' }, { id: '', title: 'B' }];
  assert.deepEqual((await refused(client.sendButtons(TO, { body: 'b', buttons: blank }))).issues, [
    'button 1 id is required',
    'button 2 id is required'
  ]);
});

test('a missing input or options object never ends in a TypeError', async () => {
  const { client, calls } = setup(() => json({ success: true, ...OK_BODY }));
  const none = null as never;
  for (const missing of [none, undefined as never]) {
    assert.deepEqual((await refused(client.sendButtons('1', missing))).issues.slice(1), [
      'body is required',
      'buttons must have 1 to 3 entries, got 0'
    ]);
    assert.equal((await refused(client.sendList('1', missing))).issues.length, 4);
    assert.equal((await refused(client.sendTemplate('1', missing))).issues.length, 3);
    assert.equal((await refused(client.sendLocation('1', missing))).issues.length, 3);
    assert.equal((await refused(client.sendMedia('1', missing))).issues.length, 3);
  }
  // The fields given one by one, or the list alone: what follows would name fields that the caller did give.
  const notAnObject = 'the second argument must be an object with the fields of the message';
  for (const send of [
    client.sendLocation(TO, 24.7136 as never),
    client.sendTemplate(TO, 'hello_world' as never),
    client.sendButtons(TO, 'text' as never),
    client.sendContacts(TO, [{ formattedName: 'Sara' }] as never)
  ]) assert.equal((await refused(send)).issues[0], notAnObject);
  assert.equal(calls.length, 0);
  // Options are optional, so null means none.
  await client.sendText(TO, 'hi', none);
  await client.sendTemplate(TO, { name: 'hello', language: 'ar' }, none);
  await client.markAsRead('wamid.IN', none);
  assert.equal(calls.length, 3);
});

test('holes in a list are reported instead of sent as null', async () => {
  const { client } = setup();
  const button = { id: 'a', title: 'A' };
  assert.deepEqual((await refused(client.sendButtons(TO, { body: 'b', buttons: [, button] as never }))).issues, [
    'button 1 id is required',
    'button 1 title is required'
  ]);
  const list = async (sections: unknown) =>
    (await refused(client.sendList(TO, { body: 'b', buttonText: 'go', sections: sections as never }))).issues;
  assert.deepEqual(await list([{ rows: [, button] }]), ['section 1 row 1 id is required', 'section 1 row 1 title is required']);
  assert.deepEqual(await list([, { title: 'T', rows: [button] }]), ['section 1 title is required', 'section 1 has no rows']);
});

test('sendList: exact body', async () => {
  const { client, calls } = setup();
  await client.sendList(TO, {
    body: 'Which?',
    buttonText: 'Options',
    header: 'H',
    footer: 'F',
    sections: [
      { title: 'S1', rows: [{ id: 'r1', title: 'Row 1', description: 'First' }] },
      { title: 'S2', rows: [{ id: 'r2', title: 'Row 2' }] }
    ]
  });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: 'Which?' },
      action: {
        button: 'Options',
        sections: [
          { title: 'S1', rows: [{ id: 'r1', title: 'Row 1', description: 'First' }] },
          { title: 'S2', rows: [{ id: 'r2', title: 'Row 2' }] }
        ]
      },
      header: { type: 'text', text: 'H' },
      footer: { text: 'F' }
    }
  });
});

test('sendList: 10 rows in total accepted, 11 refused', async () => {
  const { client, calls } = setup();
  const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, title: 'T' }));
  await client.sendList(TO, {
    body: 'b',
    buttonText: 'go',
    sections: [{ title: 'A', rows: rows(5) }, { title: 'B', rows: rows(5, 5) }]
  });
  assert.equal(calls.length, 1);
  const err = await refused(
    client.sendList(TO, {
      body: 'b',
      buttonText: 'go',
      sections: [{ title: 'A', rows: rows(6) }, { title: 'B', rows: rows(5, 6) }]
    })
  );
  assert.match(err.issues.join(' '), /11 rows/);
});

test('sendList: 10 sections accepted, 11 refused', async () => {
  const { client, calls } = setup();
  const sections = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `S${i}`, rows: [{ id: `r${i}`, title: 'T' }] }));
  await client.sendList(TO, { body: 'b', buttonText: 'go', sections: sections(10) });
  assert.equal(calls.length, 1);
  const err = await refused(client.sendList(TO, { body: 'b', buttonText: 'go', sections: sections(11) }));
  assert.match(err.issues.join(' '), /sections/);
  await refused(client.sendList(TO, { body: 'b', buttonText: 'go', sections: [] }));
});

test('sendList: row title 24 / description 72 / id 200 boundaries', async () => {
  const { client, calls } = setup();
  const send = (row: { id: string; title: string; description?: string }) =>
    client.sendList(TO, { body: 'b', buttonText: 'go', sections: [{ rows: [row] }] });
  await send({ id: 'i'.repeat(200), title: 't'.repeat(24), description: 'd'.repeat(72) });
  assert.equal(calls.length, 1);
  await refused(send({ id: 'i', title: 't'.repeat(25) }));
  await refused(send({ id: 'i', title: 't', description: 'd'.repeat(73) }));
  await refused(send({ id: 'i'.repeat(201), title: 't' }));
});

test('sendList: button text 20 / header 60 / footer 60 / section title 24 boundaries', async () => {
  const { client, calls } = setup();
  const rows = [{ id: 'a', title: 'A' }];
  await client.sendList(TO, {
    body: 'b'.repeat(4096),
    buttonText: 'b'.repeat(20),
    header: 'h'.repeat(60),
    footer: 'f'.repeat(60),
    sections: [{ title: 's'.repeat(24), rows }]
  });
  assert.equal(calls.length, 1);
  await refused(client.sendList(TO, { body: 'b', buttonText: 'b'.repeat(21), sections: [{ rows }] }));
  await refused(client.sendList(TO, { body: 'b', buttonText: 'b', header: 'h'.repeat(61), sections: [{ rows }] }));
  await refused(client.sendList(TO, { body: 'b', buttonText: 'b', footer: 'f'.repeat(61), sections: [{ rows }] }));
  await refused(client.sendList(TO, { body: 'b'.repeat(4097), buttonText: 'b', sections: [{ rows }] }));
  await refused(client.sendList(TO, { body: 'b', buttonText: 'b', sections: [{ title: 's'.repeat(25), rows }] }));
});

test('sendList: duplicate row ids across sections are refused', async () => {
  const { client } = setup();
  const err = await refused(
    client.sendList(TO, {
      body: 'b',
      buttonText: 'go',
      sections: [
        { title: 'S1', rows: [{ id: 'same', title: 'A' }] },
        { title: 'S2', rows: [{ id: 'same', title: 'B' }] }
      ]
    })
  );
  assert.match(err.issues.join(' '), /used twice/);
});

test('sendList: section title is required with several sections, optional with one', async () => {
  const { client, calls } = setup();
  const rows = (id: string) => [{ id, title: 'T' }];
  await client.sendList(TO, { body: 'b', buttonText: 'go', sections: [{ rows: rows('a') }] });
  assert.equal(calls.length, 1);
  const err = await refused(
    client.sendList(TO, {
      body: 'b',
      buttonText: 'go',
      sections: [{ title: 'S1', rows: rows('a') }, { rows: rows('b') }]
    })
  );
  assert.match(err.issues.join(' '), /section 2 title is required/);
});

test('length limits count UTF-16 units, so an emoji outside the BMP counts as 2', async () => {
  const { client, calls } = setup();
  const emoji = '\u{1F600}';
  await client.sendButtons(TO, { body: 'b', buttons: [{ id: 'a', title: emoji.repeat(10) }] });
  assert.equal(calls.length, 1);
  const err = await refused(client.sendButtons(TO, { body: 'b', buttons: [{ id: 'a', title: emoji.repeat(11) }] }));
  assert.match(err.issues.join(' '), /22.*20/);
});

test('empty optional strings (footer, header, caption) are refused instead of sent', async () => {
  const { client } = setup();
  await refused(client.sendButtons(TO, { body: 'b', footer: '', buttons: [{ id: 'a', title: 'A' }] }));
  await refused(client.sendList(TO, { body: 'b', buttonText: 'go', header: ' ', sections: [{ rows: [{ id: 'a', title: 'A' }] }] }));
  await refused(client.sendMedia(TO, { type: 'image', id: '1', caption: '' }));
});

test('constructor: phoneNumberId must be digits (no path traversal) and the token header-safe', () => {
  const base = { accessToken: TOKEN, phoneNumberId: PHONE_ID };
  for (const bad of ['..', '../x', '123/456', '12 34', '123?x=1', '%2e%2e']) {
    assert.throws(() => new WhatsAppClient({ ...base, phoneNumberId: bad }), ConfigurationError, bad);
  }
  // What people put there by mistake: the phone number itself, or the id as a number.
  assert.throws(() => new WhatsAppClient({ ...base, phoneNumberId: '+1 555 078 3881' }), /not the phone number/);
  assert.throws(() => new WhatsAppClient({ ...base, phoneNumberId: 106540352242922 as never }), /must be a string/);
  const secret = 'tok en\nwith-newline';
  try {
    new WhatsAppClient({ ...base, accessToken: secret });
    assert.fail('should throw');
  } catch (err) {
    assert.ok(err instanceof ConfigurationError);
    assert.ok(!err.message.includes('with-newline'));
  }
});

test('an error that quotes the token is replaced, so the token never leaves the client', async () => {
  const { client } = setup(() => {
    throw new TypeError(`Headers.append: "Bearer ${TOKEN}" is an invalid header value`);
  });
  await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 0);
    assert.ok(!err.message.includes(TOKEN));
    assert.ok(!String(err.cause).includes(TOKEN));
    return true;
  });
});

test('sendMedia: audio voice flag is sent, and refused for other types', async () => {
  const { client, calls } = setup();
  await client.sendMedia(TO, { type: 'audio', id: '8', voice: true });
  assert.deepEqual(only(calls).body.audio, { id: '8', voice: true });
  await refused(client.sendMedia(TO, { type: 'image', id: '8', voice: true }));
});

test('sendMedia: image by id with caption and replyTo', async () => {
  const { client, calls } = setup();
  await client.sendMedia(TO, { type: 'image', id: '123', caption: 'cap', replyTo: 'wamid.IN' });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    context: { message_id: 'wamid.IN' },
    type: 'image',
    image: { id: '123', caption: 'cap' }
  });
});

test('sendMedia: document by link with filename, video and audio and sticker shapes', async () => {
  const { client, calls } = setup();
  await client.sendMedia(TO, { type: 'document', link: 'https://e.com/a.pdf', filename: 'a.pdf', caption: 'c' });
  await client.sendMedia(TO, { type: 'video', id: '9', caption: 'v' });
  await client.sendMedia(TO, { type: 'audio', id: '8' });
  await client.sendMedia(TO, { type: 'sticker', link: 'https://e.com/s.webp' });
  assert.deepEqual(calls.map((c) => c.body.document), [
    { link: 'https://e.com/a.pdf', caption: 'c', filename: 'a.pdf' },
    undefined,
    undefined,
    undefined
  ]);
  assert.deepEqual(calls[1]?.body.video, { id: '9', caption: 'v' });
  assert.deepEqual(calls[2]?.body.audio, { id: '8' });
  assert.deepEqual(calls[3]?.body.sticker, { link: 'https://e.com/s.webp' });
});

test('sendMedia: exactly one of id and link', async () => {
  const { client, calls } = setup();
  await refused(client.sendMedia(TO, { type: 'image' }));
  await refused(client.sendMedia(TO, { type: 'image', id: '1', link: 'https://e.com/a.png' }));
  assert.equal(calls.length, 0);
});

test('sendMedia: caption 1024 ok and 1025 refused; caption refused for audio and sticker; filename only for document', async () => {
  const { client, calls } = setup();
  await client.sendMedia(TO, { type: 'image', id: '1', caption: 'c'.repeat(1024) });
  await client.sendMedia(TO, { type: 'document', id: '1', caption: 'c'.repeat(1024) });
  await client.sendMedia(TO, { type: 'video', id: '1', caption: 'c'.repeat(1024) });
  assert.equal(calls.length, 3);
  await refused(client.sendMedia(TO, { type: 'image', id: '1', caption: 'c'.repeat(1025) }));
  await refused(client.sendMedia(TO, { type: 'audio', id: '1', caption: 'x' }));
  await refused(client.sendMedia(TO, { type: 'sticker', id: '1', caption: 'x' }));
  await refused(client.sendMedia(TO, { type: 'image', id: '1', filename: 'a.png' }));
  assert.equal(calls.length, 3);
});

test('sendLocation: exact body, coordinates sent as strings', async () => {
  const { client, calls } = setup();
  await client.sendLocation(TO, { latitude: 24.7136, longitude: 46.6753, name: 'Riyadh', address: 'Saudi Arabia' });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    type: 'location',
    location: { latitude: '24.7136', longitude: '46.6753', name: 'Riyadh', address: 'Saudi Arabia' }
  });
});

test('sendLocation: coordinates close to 0 are written as decimals', async () => {
  const { client, calls } = setup();
  for (const latitude of [5e-7, -5e-7, 1.5e-10, 1e-20, -1e-20, -0, 51.4778, -12.0000001]) {
    await client.sendLocation(TO, { latitude, longitude: 0 });
  }
  assert.deepEqual(
    calls.map((call) => (call.body.location as { latitude: string }).latitude),
    ['0.0000005', '-0.0000005', '0.00000000015', '0', '0', '0', '51.4778', '-12.0000001']
  );
});

test('sendLocation: out of range and non-finite coordinates are refused', async () => {
  const { client } = setup();
  const err = await refused(client.sendLocation(TO, { latitude: 91, longitude: Number.NaN }));
  assert.equal(err.issues.length, 2);
  await refused(client.sendLocation(TO, { latitude: 0, longitude: 181 }));
});

test('sendLocation: the poles and the date line are accepted', async () => {
  const { client, calls } = setup();
  await client.sendLocation(TO, { latitude: -90, longitude: 180 });
  await client.sendLocation(TO, { latitude: 90, longitude: -180 });
  assert.deepEqual(calls.map(({ body }) => body.location), [
    { latitude: '-90', longitude: '180' },
    { latitude: '90', longitude: '-180' }
  ]);
});

test('sendReaction: exact body and an empty emoji is refused', async () => {
  const { client, calls } = setup();
  await client.sendReaction(TO, 'wamid.IN', '\u{1F600}');
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: `+${TO}`,
    type: 'reaction',
    reaction: { message_id: 'wamid.IN', emoji: '\u{1F600}' }
  });
  await refused(client.sendReaction(TO, 'wamid.IN', ''));
  await refused(client.sendReaction(TO, '', '\u{1F600}'));
  assert.equal(calls.length, 1);
});

test('markAsRead: exact body, resolves to undefined', async () => {
  const { client, calls } = setup(() => json({ success: true }));
  const result = await client.markAsRead('wamid.IN');
  assert.equal(result, undefined);
  const call = only(calls);
  assert.equal(call.url, URL_);
  assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(call.body, { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.IN' });
});

test('markAsRead: typing indicator option', async () => {
  const { client, calls } = setup(() => json({ success: true }));
  await client.markAsRead('wamid.IN', { typingIndicator: true });
  assert.deepEqual(only(calls).body, {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: 'wamid.IN',
    typing_indicator: { type: 'text' }
  });
});

test('sendReaction and markAsRead: a mistake that would go unnoticed is refused', async () => {
  const { client, calls } = setup();
  await assert.rejects(client.sendReaction('+966501234567', '👍', 'wamid.IN'), { name: 'MessageInputError', message: /emoji is the id of a message: give the id first, and then the emoji/ });
  // The value of Meta's own field, which is not the one of this option.
  await assert.rejects(client.markAsRead('wamid.IN', { typingIndicator: { type: 'text' } as never }), { name: 'MessageInputError', message: /typingIndicator must be true or false/ });
  assert.equal(calls.length, 0);
});

test('markAsRead: blank id refused, a 2xx without success throws', async () => {
  const { client } = setup(() => json({}));
  await refused(client.markAsRead(' '));
  await assert.rejects(client.markAsRead('wamid.IN'), WhatsAppApiError);
});

test('Graph error: code, subcode, fbtrace id and details are mapped', async () => {
  const { client } = setup(() =>
    json(
      {
        error: {
          message: '(#131047) Re-engagement message',
          type: 'OAuthException',
          code: 131047,
          error_subcode: 2494073,
          error_data: { messaging_product: 'whatsapp', details: 'More than 24 hours have passed' },
          fbtrace_id: 'A1b2C3'
        }
      },
      400
    )
  );
  await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 400);
    assert.equal(err.code, 131047);
    assert.equal(err.subcode, 2494073);
    assert.equal(err.fbtraceId, 'A1b2C3');
    assert.equal(err.details, 'More than 24 hours have passed');
    assert.match(err.message, /Re-engagement message \(More than 24 hours have passed\)/);
    assert.ok(!err.message.includes(TOKEN));
    assert.ok(!JSON.stringify(err.body).includes(TOKEN));
    return true;
  });
});

test('an error object in a 2xx answer is an error, with its code', async () => {
  const { client } = setup(() => json({ success: true, ...OK_BODY, error: { message: '(#131000) Something went wrong', code: 131000 } }));
  for (const call of [client.sendText(TO, 'hi'), client.markAsRead('wamid.IN')]) {
    await assert.rejects(call, (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.equal(err.status, 200);
      assert.equal(err.code, 131000);
      return true;
    });
  }
});

test('an answer that quotes the token does not bring it out of the client', async () => {
  const answers = [
    json({ error: { message: `Malformed access token ${TOKEN}`, code: 190 } }, 401),
    new Response(`<p>Bad token ${TOKEN}</p>`, { status: 502 }),
    new Response(`moved, ${TOKEN}`, { status: 302 }),
    json({ echo: { Authorization: `Bearer ${TOKEN}` } })
  ];
  for (const answer of answers) {
    const { client } = setup(() => answer);
    await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.ok(!inspect(err, { depth: 20 }).includes(TOKEN));
      assert.match(inspect(err, { depth: 20 }), /\[access token\]/);
      return true;
    });
  }
  const { client } = setup(() => json({ ...OK_BODY, debug: TOKEN }));
  assert.ok(!JSON.stringify(await client.sendText(TO, 'hi')).includes(TOKEN));
});

test('Graph error without an error object still throws WhatsAppApiError with the status', async () => {
  const { client } = setup(() => new Response('Bad gateway', { status: 502 }));
  await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 502);
    assert.equal(err.code, undefined);
    return true;
  });
});

test('network error gives status 0 and no token in the message', async () => {
  const { client } = setup(() => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
    assert.ok(err instanceof WhatsAppApiError);
    assert.equal(err.status, 0);
    assert.ok(!err.message.includes(TOKEN));
    return true;
  });
});

test('a 2xx answer without messages[0].id throws and does not fake a result', async () => {
  for (const body of [{}, { messages: [] }, { messages: [{}] }, { messages: [{ id: 5 }] }, 'nope']) {
    const { client } = setup(() => json(body));
    await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => {
      assert.ok(err instanceof WhatsAppApiError);
      assert.equal(err.status, 200);
      return true;
    });
  }
});

test('an answer that does not confirm the message says so and keeps what was received', async () => {
  const sent = /the API answered without messages\[0\]\.id, so the send is not confirmed/;
  const read = /mark as read: the response did not contain success: true/;
  const answers: [() => Response, unknown][] = [
    [() => json({ messages: [{ id: '' }] }), { messages: [{ id: '' }] }],
    [() => json({ messages: {} }), { messages: {} }],
    [() => new Response('OK'), 'OK']
  ];
  for (const [respond, body] of answers) {
    await assert.rejects(setup(respond).client.sendText(TO, 'x'), { name: 'WhatsAppApiError', status: 200, body, message: sent });
    await assert.rejects(setup(respond).client.markAsRead('wamid.X'), { name: 'WhatsAppApiError', status: 200, body, message: read });
  }
  // Some fetch implementations answer a refused redirect with this one: its status is 0.
  await assert.rejects(setup(() => Response.error()).client.sendText(TO, 'x'), { name: 'WhatsAppApiError', status: 0, message: 'HTTP 0' });
});

test('a redirect is not followed and throws', async () => {
  const { client } = setup(() => new Response('', { status: 302, headers: { location: 'https://evil.example' } }));
  await assert.rejects(client.sendText(TO, 'hi'), (err: unknown) => err instanceof WhatsAppApiError && err.status === 302);
});
