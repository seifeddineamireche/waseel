import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppClient } from '../src/client.js';
import type { MediaHeader, SendContactsInput, SendOptions, SendResult, SendUrlButtonInput } from '../src/client.js';
import type { OutgoingContact } from '../src/contacts.js';
import { MessageInputError } from '../src/errors.js';

// The recipient, texts and expected bodies are those of the examples in Meta's pages.
const TO = '+16505551234';
const calls: Record<string, unknown>[] = [];
const client = new WhatsAppClient({
  accessToken: 'test-token-123',
  phoneNumberId: '106540352242922',
  fetch: (async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push(body);
    // As in the documented responses: a parent user id comes back as `input` only.
    const { to, recipient } = body as { to?: string; recipient?: string };
    const user = to === undefined ? { input: recipient, user_id: recipient } : { input: to, wa_id: to.slice(1) };
    return new Response(JSON.stringify({ contacts: [recipient?.includes('ENT') ? { input: recipient } : user], messages: [{ id: 'wamid.OUT' }] }));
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

const buttons = [{ id: 'a', title: 'A' }];
/** Every kind of message that takes SendOptions. */
const kinds: ((to: string, opts: SendOptions) => Promise<SendResult>)[] = [
  (to, opts) => client.sendText(to, 'x', opts),
  (to, opts) => client.sendTemplate(to, { name: 't', language: 'ar' }, opts),
  (to, opts) => client.sendButtons(to, { body: 'b', buttons, ...opts }),
  (to, opts) => client.sendList(to, { body: 'b', buttonText: 'Open', sections: [{ rows: buttons }], ...opts }),
  (to, opts) => client.sendUrlButton(to, { body: 'b', buttonText: 'Open', url: 'https://example.com', ...opts }),
  (to, opts) => client.sendLocationRequest(to, { body: 'b', ...opts }),
  (to, opts) => client.sendContactRequest(to, { body: 'b', ...opts }),
  (to, opts) => client.sendMedia(to, { type: 'image', id: '1', ...opts }),
  (to, opts) => client.sendLocation(to, { latitude: 1, longitude: 2, ...opts }),
  (to, opts) => client.sendContacts(to, { contacts: [{ formattedName: 'n' }], ...opts })
];

test('callbackData goes with every kind of message, next to replyTo', async () => {
  for (const send of kinds) {
    const sent = await sentBy(() => send(TO, { callbackData: 'order 1042', replyTo: 'wamid.IN' }));
    assert.equal(sent.biz_opaque_callback_data, 'order 1042', String(sent.type));
    assert.deepEqual(sent.context, { message_id: 'wamid.IN' });
    assert.ok(!('biz_opaque_callback_data' in (await sentBy(() => send(TO, {})))), String(sent.type));
    assert.deepEqual(await issuesOf(() => send(TO, { callbackData: ' ' })), ['callbackData must not be empty (leave it out instead)']);
    assert.deepEqual(await issuesOf(() => send(TO, { callbackData: 1042 as never })), ['callbackData must be a string']);
    await sentBy(() => send(TO, { callbackData: 'x'.repeat(512) }));
    assert.deepEqual(await issuesOf(() => send(TO, { callbackData: 'x'.repeat(513) })), ['callbackData is 513 characters, the maximum is 512']);
  }
});

test('options in the place where another method takes them are refused, because they would be lost', async () => {
  type Send = (...args: unknown[]) => Promise<SendResult>;
  const inputs: Partial<Record<keyof WhatsAppClient, object>> = {
    sendButtons: { body: 'b', buttons },
    sendList: { body: 'b', buttonText: 'Open', sections: [{ rows: buttons }] },
    sendUrlButton: { body: 'b', buttonText: 'Open', url: 'https://example.com' },
    sendLocationRequest: { body: 'b' },
    sendContactRequest: { body: 'b' },
    sendMedia: { type: 'image', id: '1' },
    sendLocation: { latitude: 1, longitude: 2 },
    sendContacts: { contacts: [{ formattedName: 'n' }] }
  };
  for (const [name, input] of Object.entries(inputs)) {
    const send = (client[name as keyof WhatsAppClient] as unknown as Send).bind(client);
    for (const field of ['replyTo', 'callbackData', 'identityKeyHash']) {
      assert.deepEqual(await issuesOf(() => send(TO, input, { [field]: 'x' })), [`${field} goes in the second argument, with the other fields`], name);
    }
    // Nothing is lost here: the index that forEach gives, the empty options of a wrapper, or an option that is in both places.
    for (const extra of [undefined, null, 0, {}, { replyTo: null }]) await sentBy(() => send(TO, input, extra));
    await sentBy(() => send(TO, { ...input, replyTo: 'x' }, { replyTo: 'x' }));
  }
  const template = { name: 't', language: 'ar' };
  for (const field of ['replyTo', 'callbackData', 'identityKeyHash']) {
    assert.deepEqual(await issuesOf(() => client.sendTemplate(TO, { ...template, [field]: 'x' })), [`${field} goes in the third argument`]);
    await sentBy(() => client.sendTemplate(TO, { ...template, [field]: undefined }));
    const both = { ...template, [field]: 'x' };
    assert.ok(Object.hasOwn(await sentBy(() => client.sendTemplate(TO, both, both as SendOptions)), 'template'));
  }
});

test('identityKeyHash goes with every kind of message', async () => {
  for (const send of kinds) {
    const sent = await sentBy(() => send(TO, { identityKeyHash: 'DF2lS5v2W6x=' }));
    assert.equal(sent.recipient_identity_key_hash, 'DF2lS5v2W6x=', String(sent.type));
    assert.ok(!('recipient_identity_key_hash' in (await sentBy(() => send(TO, {})))), String(sent.type));
    // A blank one, as from an empty column, would send the message without the check.
    assert.deepEqual(await issuesOf(() => send(TO, { identityKeyHash: '' })), ['identityKeyHash must not be empty (leave it out instead)']);
    assert.deepEqual(await issuesOf(() => send(TO, { identityKeyHash: null as never })), ['identityKeyHash must be a string']);
  }
});

test('a user id is sent as `recipient`, without `to`, by every method that sends', async () => {
  const userId = 'US.13491208655302741918';
  for (const send of [...kinds, (to: string) => client.sendReaction(to, 'wamid.IN', '👍')]) {
    const sent = await sentBy(() => send(userId, {}));
    assert.equal(sent.recipient, userId, String(sent.type));
    assert.equal(sent.recipient_type, 'individual');
    assert.ok(!('to' in sent), String(sent.type));
    assert.ok(!('recipient' in (await sentBy(() => send(TO, {})))), String(sent.type));
  }
});

test('a user id: the result names it, and a parent id works too', async () => {
  const contact = { input: 'DZ.13491208655302741918', user_id: 'DZ.13491208655302741918' };
  assert.deepEqual(await client.sendText(` ${contact.input}\n`, 'x'), {
    messageId: 'wamid.OUT',
    waId: undefined,
    userId: contact.user_id,
    raw: { contacts: [contact], messages: [{ id: 'wamid.OUT' }] }
  });
  const parent = 'US.ENT.11815799212886844830';
  assert.equal((await sentBy(() => client.sendText(parent, 'x'))).recipient, parent);
  assert.ok(!('userId' in (await client.sendText(parent, 'x'))));
  assert.ok(!('userId' in (await client.sendText(TO, 'x'))));
  // Up to 128 letters and digits, in upper and lower case, sent as they are.
  for (const id of ['MA.1', 'US.ENT.aB3', `SA.${'aB3'.repeat(42)}xy`]) assert.equal((await sentBy(() => client.sendText(id, 'x'))).recipient, id);
});

test('texts are sent exactly as given, spaces and line breaks too', async () => {
  const text = '  مرحبا\n';
  const callbackData = ` ${'x'.repeat(510)}\n`;
  assert.deepEqual((await sentBy(() => client.sendText(TO, text, { callbackData }))).text, { body: text });
  const sent = await sentBy(() => client.sendButtons(TO, { body: text, header: text, footer: text, buttons: [{ id: ' a ', title: ' A ' }], callbackData }));
  const { body, header, footer, action } = sent.interactive as { body: object; header: object; footer: object; action: object };
  assert.deepEqual([body, header, footer], [{ text }, { type: 'text', text }, { text }]);
  assert.deepEqual(action, { buttons: [{ type: 'reply', reply: { id: ' a ', title: ' A ' } }] });
  assert.equal(sent.biz_opaque_callback_data, callbackData);
  const card = await sentBy(() => client.sendContacts(TO, { contacts: [{ formattedName: text }] }));
  assert.deepEqual(card.contacts, [{ name: { formatted_name: text } }]);
  // Meta documents no limit for this one.
  const request = await sentBy(() => client.sendContactRequest(TO, { body: 'x'.repeat(5000) }));
  assert.deepEqual((request.interactive as { body: object }).body, { text: 'x'.repeat(5000) });
});

test('an optional field can be undefined, and the types refuse what Meta does not document', async () => {
  // tsconfig.json has exactOptionalPropertyTypes, so the type checker also has to accept these.
  const no = undefined;
  const opts = { replyTo: no, callbackData: no, identityKeyHash: no };
  const contact = {
    ...{ formattedName: 'n', firstName: no, middleName: no, lastName: no, prefix: no, suffix: no },
    ...{ birthday: no, company: no, department: no, title: no },
    phones: [{ phone: '+1', waId: no, type: no }],
    emails: [{ email: 'e', type: no }],
    urls: [{ url: 'u', type: no }],
    addresses: [{ city: 'c', street: no, state: no, zip: no, country: no, countryCode: no, type: no }]
  };
  const card = { name: { formatted_name: 'n' }, phones: [{ phone: '+1' }], emails: [{ email: 'e' }], urls: [{ url: 'u' }], addresses: [{ city: 'c' }] };
  assert.deepEqual(await sentBy(() => client.sendContacts(TO, { contacts: [contact], ...opts })), { ...envelope, type: 'contacts', contacts: [card] });
  const button = { body: 'b', buttonText: 'Open', url: 'HTTPS://example.com', header: no, footer: no, ...opts };
  const parameters = { display_text: 'Open', url: 'HTTPS://example.com' };
  assert.deepEqual((await sentBy(() => client.sendUrlButton(TO, button))).interactive, { type: 'cta_url', body: { text: 'b' }, action: { name: 'cta_url', parameters } });

  // @ts-expect-error Meta's page shows no media id above a link button.
  const byId: SendUrlButtonInput['header'] = { type: 'image', id: '1' };
  // @ts-expect-error An id or a link, not both.
  const both: MediaHeader = { type: 'image', id: '1', link: 'https://example.com/a.png' };
  // @ts-expect-error One of the two is needed.
  const neither: MediaHeader = { type: 'image' };
  // @ts-expect-error A date is a text, such as 1999-01-23.
  const birthday: OutgoingContact['birthday'] = new Date(0);
  assert.equal([byId, both, neither, birthday].length, 4);
});

test('anything else with letters, or too long for a phone number, is refused, and the form of a user id named', async () => {
  const wrong = [`US.${'1'.repeat(129)}`, 'US.', 'US.ENT.', 'us.134', 'USA.134', 'U.134', 'US134', 'US.134 5', 'US.134-5', 'US.13_4', 'US.ent.134', 'US.ENT.ENT.134', 'US.ABC.134', 'ENT.134', 'x US.134', 'username', '13491208655302741918'];
  const userId = 'to is not a user id either: that is two capital letters, a period and an id, such as US.13491208655302741918';
  for (const to of wrong) {
    const [issue, ...more] = await issuesOf(() => client.sendText(to, 'x'));
    assert.match(issue ?? '', /^phone number /, to);
    assert.deepEqual(more, [userId]);
  }
  for (const to of ['', '0550', '+213 550/123456', '2345 6789 0123 4567 8']) {
    assert.ok(!(await issuesOf(() => client.sendText(to, 'x'))).includes(userId), to);
  }
});

test('the requests for a location and for a phone number send only what they document', async () => {
  const input = { body: 'b', footer: 5, header: 'h' };
  for (const send of [() => client.sendLocationRequest(TO, input), () => client.sendContactRequest(TO, input)]) {
    const { interactive } = (await sentBy(send)) as { interactive: object };
    assert.deepEqual(Object.keys(interactive), ['type', 'body', 'action']);
  }
});

test('an input that is missing is reported by every method', async () => {
  const methods = ['sendTemplate', 'sendButtons', 'sendList', 'sendUrlButton', 'sendLocationRequest', 'sendContactRequest', 'sendMedia', 'sendLocation', 'sendContacts'] as const;
  for (const method of methods) {
    for (const input of [undefined, null, 'x', []]) {
      const issues = await issuesOf(() => client[method](TO, input as never));
      assert.ok(issues.length > 0 && issues.every((issue) => /required|must|got 0|exactly one/.test(issue)), `${method}: ${issues.join()}`);
    }
  }
});

test('sendContactRequest: the documented request', async () => {
  assert.deepEqual(await sentBy(() => client.sendContactRequest('US.13491208655302741918', { body: 'Can you share your number?' })), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    recipient: 'US.13491208655302741918',
    type: 'interactive',
    interactive: {
      type: 'request_contact_info',
      body: { text: 'Can you share your number?' },
      action: { name: 'request_contact_info' }
    }
  });
  assert.deepEqual(await issuesOf(() => client.sendContactRequest('123', undefined as never)), [
    'phone number must have 8 to 15 digits, got 3',
    'body is required'
  ]);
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

test('a link to media that nobody can open is refused before it is sent', async () => {
  const wrong = 'link must be a web address that starts with http:// or https://';
  const input = { body: 'b', buttonText: 'Open', url: 'https://example.com' };
  for (const link of ['/uploads/1042.png', 'example.com/a.png', '//example.com/a.png', 'C:\\img\\a.png', 'file:///tmp/a.png', 'data:image/png;base64,AA==', 'https://', '1013859600285441']) {
    assert.deepEqual(await issuesOf(() => client.sendMedia(TO, { type: 'image', link })), [wrong], link);
    assert.deepEqual(await issuesOf(() => client.sendButtons(TO, { body: 'b', buttons, header: { type: 'image', link } })), [`header: ${wrong}`], link);
    assert.deepEqual(await issuesOf(() => client.sendUrlButton(TO, { ...input, header: { type: 'image', link } })), [`header: ${wrong}`], link);
  }
  // Sent as they are given.
  for (const link of ['http://example.com/a.png', 'HTTPS://example.com/a.png', 'https://example.com/صورة 1.png', ' https://example.com/a.png\n', 'http://127.0.0.1:8080/a.png?x=1#y']) {
    assert.deepEqual((await sentBy(() => client.sendMedia(TO, { type: 'image', link }))).image, { link });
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

test('an id that is not the one of a file is refused, such as the one of the incoming message', async () => {
  const message = { type: 'image', id: 'wamid.HBgLMTY0NjcwNDM1OTUVAgASGBQzQUY=', mediaId: '1166414785519855', caption: 'Menu' } as const;
  const hint = 'id must be the id of the media (letters, digits, - and _ only): for an incoming message its mediaId, not its id';
  assert.deepEqual(await issuesOf(() => client.sendMedia(TO, message)), [hint]);
  assert.deepEqual(await issuesOf(() => client.sendMedia(TO, { ...message, id: `${message.mediaId}\n` })), [hint]); // as read from a file
  assert.deepEqual(await issuesOf(() => client.sendButtons(TO, { body: 'b', buttons, header: message })), [`header: ${hint}`]);
  const sent = await sentBy(() => client.sendMedia(TO, { ...message, id: message.mediaId }));
  assert.deepEqual(sent.image, { id: message.mediaId, caption: 'Menu' });
});

test('options that are not an object are refused, and a condition that gives none is not', async () => {
  const answer = { messages: [{ id: 'wamid.OUT' }], success: true, id: '1', data: [] };
  const any = new WhatsAppClient({ accessToken: 'test-token-123', phoneNumberId: '1', messagingAccountId: '2', fetch: async () => Response.json(answer) });
  const file = { data: Buffer.from('x'), mimeType: 'image/png', filename: 'a.png' };
  const methods: ((opts: never) => Promise<unknown>)[] = [
    (opts) => any.sendText(TO, 'x', opts),
    (opts) => any.sendTemplate(TO, { name: 't', language: 'ar' }, opts),
    (opts) => any.markAsRead('wamid.IN', opts),
    (opts) => any.uploadMedia(file, opts),
    (opts) => any.downloadMedia({ mediaId: '1', url: 'https://lookaside.fbsbx.com/1' }, opts),
    (opts) => any.listTemplates(opts).next()
  ];
  for (const method of methods) {
    for (const wrong of ['wamid.IN', 5000, ['wamid.IN']]) {
      await assert.rejects(method(wrong as never), (err: unknown) => {
        assert.ok(err instanceof MessageInputError, `${method}: ${String(err)}`);
        assert.deepEqual(err.issues, ['the options must be an object']);
        return true;
      });
    }
    // `replyTo && { replyTo }` gives one of these when there is nothing to reply to.
    for (const none of [undefined, null, false, '']) await method(none as never);
  }
});

test('sendButtons: an id may be the same as a title', async () => {
  const replies = [{ id: 'Yes', title: 'No' }, { id: 'No', title: 'Yes' }, { id: 'Later', title: 'Later' }];
  const sent = await sentBy(() => client.sendButtons(TO, { body: 'b', buttons: replies }));
  assert.deepEqual((sent.interactive as { action: { buttons: { reply: object }[] } }).action.buttons.map(({ reply }) => reply), replies);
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
  for (const input of [cards(0), {}, undefined, null]) {
    assert.deepEqual(await issuesOf(() => client.sendContacts(TO, input as SendContactsInput)), ['contacts must have 1 to 257 entries, got 0']);
  }
});

test('an input of the wrong kind is not reported as missing', async () => {
  const one = { id: 'a', title: 'A' };
  const cases: [() => Promise<SendResult>, string[]][] = [
    [() => client.sendContacts(TO, { contacts: { formattedName: 'n' } } as never), ['contacts must be a list']],
    [() => client.sendButtons(TO, { body: 7, buttons: one } as never), ['body must be a string', 'buttons must be a list']],
    [() => client.sendButtons(TO, { body: 'b', buttons: [{ id: 7, title: 'A' }] } as never), ['button 1 id must be a string']],
    [() => client.sendList(TO, { body: 'b', buttonText: 'b', sections: { rows: [one] } } as never), ['sections must be a list']],
    [() => client.sendText(TO, 12 as never), ['text must be a string']],
    [
      () => client.sendMedia(TO, { type: 'Document', id: '1', caption: 'c', filename: 'f', voice: true } as never),
      ['type must be one of image, video, audio, document, sticker']
    ]
  ];
  for (const [send, issues] of cases) assert.deepEqual(await issuesOf(send), issues);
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
  for (const wrong of ['1999-1-3', '1999-13-01', '1999-00-10', '1999-01-32', '1999-01-00', '01999-01-01', '1999-01-011', '', new Date(0), ['1999-01-23']]) {
    const send = () => client.sendContacts(TO, { contacts: [{ formattedName: 'n', birthday: wrong as string }] });
    assert.deepEqual(await issuesOf(send), [`contact 1 ${birthday}`], String(wrong));
  }
  for (const right of ['1999-12-31', '1990-10-30', '2000-02-29', '1985-09-09', '1990-11-19']) {
    const sent = await sentBy(() => client.sendContacts(TO, { contacts: [{ formattedName: 'n', birthday: right }] }));
    assert.equal((sent.contacts as { birthday: string }[])[0]?.birthday, right);
  }
});
