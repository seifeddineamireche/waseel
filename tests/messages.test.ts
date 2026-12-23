import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppClient, type MediaHeader, type SendContactsInput, type SendOptions, type SendResult } from '../src/client.js';
import { MessageInputError } from '../src/errors.js';

// The recipient, texts and expected bodies are those of the examples in Meta's pages.
const TO = '+16505551234';
const calls: Record<string, unknown>[] = [];
const client = new WhatsAppClient({
  accessToken: 'test-token-123',
  phoneNumberId: '106540352242922',
  fetch: (async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.OUT' }] }));
  }) as typeof fetch
});

/** The body of the one request that `send` makes. */
async function sentBy(send: () => Promise<SendResult>): Promise<Record<string, unknown>> {
  calls.length = 0;
  assert.equal((await send()).messageId, 'wamid.OUT');
  assert.equal(calls.length, 1);
  return calls[0]!;
}

/** The problems that `send` names. Nothing may be sent. */
async function issuesOf(send: () => Promise<SendResult>): Promise<string[]> {
  calls.length = 0;
  let issues: string[] = [];
  await assert.rejects(send(), (err: unknown) => {
    assert.ok(err instanceof MessageInputError, String(err));
    issues = err.issues;
    return true;
  });
  assert.equal(calls.length, 0);
  return issues;
}

const envelope = { messaging_product: 'whatsapp', recipient_type: 'individual', to: TO };

test('callbackData goes with every kind of message, next to replyTo', async () => {
  const buttons = [{ id: 'a', title: 'A' }];
  const kinds: ((opts: SendOptions) => Promise<SendResult>)[] = [
    (opts) => client.sendText(TO, 'x', opts),
    (opts) => client.sendTemplate(TO, { name: 't', language: 'ar' }, opts),
    (opts) => client.sendButtons(TO, { body: 'b', buttons, ...opts }),
    (opts) => client.sendList(TO, { body: 'b', buttonText: 'Open', sections: [{ rows: buttons }], ...opts }),
    (opts) => client.sendUrlButton(TO, { body: 'b', buttonText: 'Open', url: 'https://example.com', ...opts }),
    (opts) => client.sendLocationRequest(TO, { body: 'b', ...opts }),
    (opts) => client.sendMedia(TO, { type: 'image', id: '1', ...opts }),
    (opts) => client.sendLocation(TO, { latitude: 1, longitude: 2, ...opts }),
    (opts) => client.sendContacts(TO, { contacts: [{ formattedName: 'n' }], ...opts })
  ];
  for (const send of kinds) {
    const sent = await sentBy(() => send({ callbackData: 'order 1042', replyTo: 'wamid.IN' }));
    assert.equal(sent.biz_opaque_callback_data, 'order 1042', String(sent.type));
    assert.deepEqual(sent.context, { message_id: 'wamid.IN' });
    assert.ok(!('biz_opaque_callback_data' in (await sentBy(() => send({})))), String(sent.type));
    assert.deepEqual(await issuesOf(() => send({ callbackData: ' ' })), ['callbackData must not be empty (leave it out instead)']);
    assert.deepEqual(await issuesOf(() => send({ callbackData: 1042 as never })), ['callbackData must be a string']);
  }
});

test('sendUrlButton: the documented example', async () => {
  const url = 'https://www.luckyshrub.com?clickID=kqDGWd24Q5TRwoEQTICY7W1JKoXvaZOXWAS7h1P76s0R7Paec4';
  const link = 'https://www.luckyshrub.com/assets/lucky-shrub-banner-logo-v1.png';
  const body = 'Tap the button below to see available dates.';
  const footer = 'Dates subject to change.';
  assert.deepEqual(await sentBy(() => client.sendUrlButton(TO, { body, buttonText: 'See Dates', url, header: { type: 'image', link }, footer })), {
    ...envelope,
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      header: { type: 'image', image: { link } },
      body: { text: body },
      action: { name: 'cta_url', parameters: { display_text: 'See Dates', url } },
      footer: { text: footer }
    }
  });
});

test('sendUrlButton: text header, no header, and replyTo', async () => {
  const input = { body: 'b', buttonText: 'Open', url: 'http://example.com/' };
  const plain = { type: 'cta_url', body: { text: 'b' }, action: { name: 'cta_url', parameters: { display_text: 'Open', url: input.url } } };
  assert.deepEqual((await sentBy(() => client.sendUrlButton(TO, input))).interactive, plain);
  const sent = await sentBy(() => client.sendUrlButton(TO, { ...input, header: 'New dates', replyTo: 'wamid.IN' }));
  assert.deepEqual(sent.interactive, { ...plain, header: { type: 'text', text: 'New dates' } });
  assert.deepEqual(sent.context, { message_id: 'wamid.IN' });
});

test('sendUrlButton: the documented limits', async () => {
  const send = (over: number) => () =>
    client.sendUrlButton(TO, {
      body: 'b'.repeat(1024 + over),
      buttonText: 't'.repeat(20 + over),
      header: 'h'.repeat(60 + over),
      footer: 'f'.repeat(60 + over),
      url: 'https://example.com'
    });
  await sentBy(send(0));
  assert.deepEqual(await issuesOf(send(1)), [
    'body is 1025 characters, the maximum is 1024',
    'buttonText is 21 characters, the maximum is 20',
    'header is 61 characters, the maximum is 60',
    'footer is 61 characters, the maximum is 60'
  ]);
});

test('sendUrlButton: every problem is named at once', async () => {
  const url = 'url must be a web address that starts with http:// or https://';
  assert.deepEqual(await issuesOf(() => client.sendUrlButton('123', { header: ' ', footer: 5, replyTo: '' } as never)), [
    'phone number must have 8 to 15 digits, got 3',
    'body is required',
    'buttonText is required',
    url,
    'header must not be empty (leave it out instead)',
    'footer must be a string',
    'replyTo must be a non-empty message id'
  ]);
  const input = { body: 'b', buttonText: 'Open', url: 'https://example.com' };
  for (const wrong of ['www.example.com', 'example.com:8080', 'ftp://example.com', ' https://example.com', 'https://', 'x', '', 7]) {
    assert.deepEqual(await issuesOf(() => client.sendUrlButton(TO, { ...input, url: wrong as string })), [url], String(wrong));
  }
  const headers: [unknown, string][] = [
    [{ type: 'image', id: '1' }, 'header: give a link, and no id'],
    [{ type: 'image', id: '1', link: 'https://example.com/a.png' }, 'header: give a link, and no id'],
    [{ type: 'video' }, 'header: give a link, and no id'],
    [{ type: 'document', link: ' ' }, 'header: give a link, and no id'],
    [{ type: 'audio', link: 'https://example.com/a.ogg' }, 'header must be a text, or media with the type image, video or document'],
    [null, 'header must be a text, or media with the type image, video or document']
  ];
  for (const [header, issue] of headers) {
    assert.deepEqual(await issuesOf(() => client.sendUrlButton(TO, { ...input, header: header as string })), [issue]);
  }
});

test('sendLocationRequest: the documented example, and its limit', async () => {
  const body = "Let's start with your pickup. You can either manually *enter an address* or *share your current location*.";
  assert.deepEqual(await sentBy(() => client.sendLocationRequest(TO, { body })), {
    ...envelope,
    type: 'interactive',
    interactive: { type: 'location_request_message', body: { text: body }, action: { name: 'send_location' } }
  });
  const sent = await sentBy(() => client.sendLocationRequest(TO, { body: 'b'.repeat(1024), replyTo: 'wamid.IN' }));
  assert.deepEqual(sent.context, { message_id: 'wamid.IN' });
  assert.deepEqual(await issuesOf(() => client.sendLocationRequest(TO, { body: 'b'.repeat(1025) })), ['body is 1025 characters, the maximum is 1024']);
  assert.deepEqual(await issuesOf(() => client.sendLocationRequest('123', { replyTo: ' ' } as never)), [
    'phone number must have 8 to 15 digits, got 3',
    'body is required',
    'replyTo must be a non-empty message id'
  ]);
});

test('sendButtons: an image, a video or a document in the header', async () => {
  const input = { body: 'b', buttons: [{ id: 'a', title: 'A' }] };
  const headers: MediaHeader[] = [
    { type: 'image', id: '2762702990552401' },
    { type: 'video', link: 'https://example.com/a.mp4' },
    { type: 'document', id: '5', link: undefined }
  ];
  for (const { type, ...ref } of headers) {
    const sent = await sentBy(() => client.sendButtons(TO, { ...input, header: { type, ...ref } as MediaHeader }));
    assert.deepEqual((sent.interactive as { header: unknown }).header, JSON.parse(JSON.stringify({ type, [type]: ref })));
  }
  const wrong: [unknown, string[]][] = [
    [{ type: 'image' }, ['header: give exactly one of id and link']],
    [{ type: 'image', id: '1', link: 'https://example.com' }, ['header: give exactly one of id and link']],
    [{ type: 'image', id: '' }, ['header: id must be a non-empty string']],
    [{ type: 'video', link: 5 }, ['header: link must be a non-empty string']],
    [{ type: 'sticker', id: '1' }, ['header must be a text, or media with the type image, video or document']],
    [{}, ['header must be a text, or media with the type image, video or document']],
    [' ', ['header must be a non-empty string']]
  ];
  for (const [header, issues] of wrong) assert.deepEqual(await issuesOf(() => client.sendButtons(TO, { ...input, header: header as string })), issues);
});

test('sendContacts: the documented example', async () => {
  const office = { city: 'Menlo Park', state: 'CA', zip: '94025', country: 'United States' };
  const sent = await sentBy(() =>
    client.sendContacts(TO, {
      contacts: [
        {
          formattedName: 'Barbara J. Johnson',
          firstName: 'Barbara',
          lastName: 'Johnson',
          middleName: 'Joana',
          suffix: 'Esq.',
          prefix: 'Dr.',
          birthday: '1999-01-23',
          company: 'Lucky Shrub',
          department: 'Legal',
          title: 'Lead Counsel',
          addresses: [
            { ...office, street: '1 Lucky Shrub Way', countryCode: 'US', type: 'Office' },
            { ...office, street: '1 Hacker Way', countryCode: 'US', type: 'Pop-Up' }
          ],
          emails: [
            { email: 'bjohnson@luckyshrub.com', type: 'Work' },
            { email: 'bjohnson@luckyshrubplants.com', type: 'Work (old)' }
          ],
          phones: [
            { phone: '+16505559999', type: 'Landline' },
            { phone: '+19175559999', type: 'Mobile', waId: '19175559999' }
          ],
          urls: [
            { url: 'https://www.luckyshrub.com', type: 'Company' },
            { url: 'https://www.facebook.com/luckyshrubplants', type: 'Company (FB)' }
          ]
        }
      ]
    })
  );
  assert.deepEqual(sent, {
    ...envelope,
    type: 'contacts',
    contacts: [
      {
        addresses: [
          { ...office, street: '1 Lucky Shrub Way', country_code: 'US', type: 'Office' },
          { ...office, street: '1 Hacker Way', country_code: 'US', type: 'Pop-Up' }
        ],
        birthday: '1999-01-23',
        emails: [
          { email: 'bjohnson@luckyshrub.com', type: 'Work' },
          { email: 'bjohnson@luckyshrubplants.com', type: 'Work (old)' }
        ],
        name: {
          formatted_name: 'Barbara J. Johnson',
          first_name: 'Barbara',
          last_name: 'Johnson',
          middle_name: 'Joana',
          suffix: 'Esq.',
          prefix: 'Dr.'
        },
        org: { company: 'Lucky Shrub', department: 'Legal', title: 'Lead Counsel' },
        phones: [
          { phone: '+16505559999', type: 'Landline' },
          { phone: '+19175559999', type: 'Mobile', wa_id: '19175559999' }
        ],
        urls: [
          { url: 'https://www.luckyshrub.com', type: 'Company' },
          { url: 'https://www.facebook.com/luckyshrubplants', type: 'Company (FB)' }
        ]
      }
    ]
  });
});

test('sendContacts: what is not given is not sent, and a waId is written as Meta writes it', async () => {
  const contacts = [
    { formattedName: 'سارة' },
    { formattedName: 'عمر', phones: [{ phone: '0550 12 34 56', waId: '+213 550 12 34 56' }], emails: [], org: 'ignored', title: 'مدير' }
  ];
  const sent = await sentBy(() => client.sendContacts(TO, { contacts, replyTo: 'wamid.IN' }));
  assert.deepEqual(sent.contacts, [
    { name: { formatted_name: 'سارة' } },
    { name: { formatted_name: 'عمر' }, org: { title: 'مدير' }, phones: [{ phone: '0550 12 34 56', wa_id: '213550123456' }] }
  ]);
  assert.deepEqual(sent.context, { message_id: 'wamid.IN' });
});

test('sendContacts: 1 to 257 cards', async () => {
  const cards = (count: number): SendContactsInput => ({ contacts: Array.from({ length: count }, () => ({ formattedName: 'n' })) });
  assert.equal(((await sentBy(() => client.sendContacts(TO, cards(257)))).contacts as unknown[]).length, 257);
  assert.deepEqual(await issuesOf(() => client.sendContacts(TO, cards(258))), ['contacts must have 1 to 257 entries, got 258']);
  for (const input of [cards(0), {}, { contacts: 'x' }, undefined, null]) {
    assert.deepEqual(await issuesOf(() => client.sendContacts(TO, input as SendContactsInput)), ['contacts must have 1 to 257 entries, got 0']);
  }
});

test('sendContacts: every problem of every card is named at once', async () => {
  const birthday = 'birthday must be a date in the form YYYY-MM-DD';
  const contacts = [
    { formattedName: ' ', firstName: 5, birthday: '23/01/1999', phones: [{ waId: '550' }, null], emails: [{ email: '' }], urls: [{ type: ' ' }] },
    null,
    { formattedName: 'n', company: '', phones: '0550', addresses: [{}, 'x', { city: 7 }] }
  ];
  assert.deepEqual(await issuesOf(() => client.sendContacts('123', { contacts, replyTo: '' } as never)), [
    'phone number must have 8 to 15 digits, got 3',
    `contact 1 ${birthday}`,
    'contact 1 formattedName is required',
    'contact 1 firstName must be a string',
    'contact 1 phones 1 phone is required',
    'contact 1 phones 1 waId: phone number must have 8 to 15 digits, got 3',
    'contact 1 phones 2 phone is required',
    'contact 1 emails 1 email is required',
    'contact 1 urls 1 url is required',
    'contact 1 urls 1 type must not be empty (leave it out instead)',
    'contact 2 formattedName is required',
    'contact 3 company must not be empty (leave it out instead)',
    'contact 3 phones must be a list',
    'contact 3 addresses 1 is empty',
    'contact 3 addresses 2 is empty',
    'contact 3 addresses 3 city must be a string',
    'replyTo must be a non-empty message id'
  ]);
  for (const wrong of ['1999-1-3', '1999-13-01', '1999-00-10', '1999-01-32', '1999-01-00', '01999-01-01', '1999-01-011', new Date(0), ['1999-01-23']]) {
    const send = () => client.sendContacts(TO, { contacts: [{ formattedName: 'n', birthday: wrong as string }] });
    assert.deepEqual(await issuesOf(send), [`contact 1 ${birthday}`], String(wrong));
  }
});
