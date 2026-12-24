// @ts-check
/*
 * Tries waseel with a real number, such as the test number that Meta gives you. Write anything to the number from
 * your phone: you get one message of each kind, and the console shows whether Meta took it and what became of it.
 *
 *   npm ci                                   in the root of the repository; it also builds waseel
 *   copy examples/env.example to .env, in the root too, and write your own values in it (not SUPPORT_PHONE)
 *   node --env-file=.env examples/try.js     needs Node.js 20.6 or later
 *
 * With Meta's test number, first add your phone as a recipient in the API Setup panel of the app. The webhook needs
 * a public HTTPS address, as for examples/bot.js. Stop the program with Ctrl+C.
 */
import { createServer } from 'node:http';
import { WebhookVerificationError, WhatsAppClient, verifySubscription, verifyWebhook } from 'waseel';

/** @param {string} name */
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: see examples/env.example`);
  return value;
}

const APP_SECRET = env('WHATSAPP_APP_SECRET');
const VERIFY_TOKEN = env('WHATSAPP_VERIFY_TOKEN');
const client = new WhatsAppClient({ accessToken: env('WHATSAPP_TOKEN'), phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID') });

/** @param {unknown} err */
const reason = (err) => (err instanceof Error ? err.message : err);

/**
 * Sends one message of each kind. A kind that fails does not stop the next one.
 * @param {string} to
 * @param {string} messageId
 */
async function sendEachKind(to, messageId) {
  /** @type {Record<string, (callbackData: string) => Promise<unknown>>} */
  const kinds = {
    'read mark': () => client.markAsRead(messageId, { typingIndicator: true }),
    reaction: () => client.sendReaction(to, messageId, '👍'),
    // Every status of a message brings its callbackData back, so the console can name the kind. A reaction has none.
    text: (callbackData) => client.sendText(to, 'وصلت رسالتك. إليك رسالة من كل نوع.', { replyTo: messageId, callbackData }),
    buttons: (callbackData) =>
      client.sendButtons(to, { body: 'اضغط زرا', buttons: [{ id: 'yes', title: 'نعم' }, { id: 'no', title: 'لا' }], callbackData }),
    list: (callbackData) =>
      client.sendList(to, {
        body: 'اختر سطرا',
        buttonText: 'القائمة',
        sections: [{ rows: [{ id: 'first', title: 'الأول', description: 'مع وصف' }, { id: 'second', title: 'الثاني' }] }],
        callbackData
      }),
    'url button': (callbackData) => {
      const url = 'https://github.com/seifeddineamireche/waseel';
      return client.sendUrlButton(to, { body: 'زر يفتح رابطا', buttonText: 'المشروع', url, callbackData });
    },
    location: (callbackData) => client.sendLocation(to, { latitude: 36.7538, longitude: 3.0588, name: 'الجزائر العاصمة', callbackData }),
    contact: (callbackData) => {
      const card = { formattedName: 'جهة اتصال للتجربة', phones: [{ phone: '+16505551234' }] };
      return client.sendContacts(to, { contacts: [card], callbackData });
    },
    document: async (callbackData) => {
      const file = { data: Buffer.from('ملف من waseel\n'), mimeType: 'text/plain', filename: 'تجربة.txt' };
      const { id } = await client.uploadMedia(file);
      await client.sendMedia(to, { type: 'document', id, filename: file.filename, caption: 'ملف مرفوع', callbackData });
    },
    'location request': (callbackData) => client.sendLocationRequest(to, { body: 'أرسل موقعك، ثم أرسل صورة', callbackData })
  };
  for (const [kind, send] of Object.entries(kinds)) {
    await send(kind).then(
      () => console.log('accepted by Meta:', kind), // the statuses come later, by webhook
      (err) => console.error('REFUSED:', kind, '-', reason(err))
    );
  }
  console.log('Now tap a button and a row of the list on your phone, and send your location and a photo.');
}

/** @param {import('waseel').IncomingMessage} message */
async function show(message) {
  if (message.type === 'text') console.log('received: text of', message.body.length, 'characters');
  else if (message.type === 'interactive') console.log('received: a tap on', message.reply.title, message.reply.id);
  else if (message.type === 'location') console.log('received: location', message.latitude, message.longitude);
  else if ('mediaId' in message) {
    const { data, mimeType } = await client.downloadMedia(message);
    console.log('received:', message.type, mimeType, data.length, 'bytes');
  } else console.log('received:', message.type);
}

/**
 * Only the first person who writes gets the messages, and only once.
 * @type {string | undefined}
 */
let tester;
/**
 * A webhook can be delivered more than once.
 * @type {Set<string>}
 */
const seen = new Set();

/** @param {import('waseel').IncomingMessage} message */
async function handle(message) {
  if (seen.has(message.id)) return;
  seen.add(message.id);
  const to = message.from ?? message.userId; // a user with a username can hide their number
  if (to === undefined || message.groupId !== undefined) return;
  const isFirst = tester === undefined;
  tester ??= to;
  await show(message).catch((err) => console.error('NOT DOWNLOADED:', reason(err)));
  if (isFirst) await sendEachKind(to, message.id);
}

const MAX_BODY_BYTES = 4 * 1024 * 1024; // Meta's webhooks can be up to 3 MB

const server = createServer(async (req, res) => {
  // Keep everything inside the try: an error that escapes an async handler stops the process.
  try {
    const url = new URL(`http://localhost${req.url}`);
    if (url.pathname !== '/webhook') return void res.writeHead(404).end();
    if (req.method === 'GET') {
      const challenge = verifySubscription(url.searchParams, VERIFY_TOKEN);
      console.log('Meta has checked the address of the webhook. Now write to the number from your phone.');
      return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
    }

    // One buffer that grows: a list of chunks can take hundreds of times the size of the body.
    let buffer = Buffer.alloc(0);
    let size = 0;
    for await (const chunk of req) {
      if (size + chunk.length > MAX_BODY_BYTES) return void res.writeHead(413, { Connection: 'close' }).end();
      if (size + chunk.length > buffer.length) buffer = Buffer.concat([buffer], 2 * (size + chunk.length));
      size += chunk.copy(buffer, size);
    }
    const events = verifyWebhook({ body: buffer.subarray(0, size), headers: req.headers }, APP_SECRET);
    res.writeHead(200).end(); // answer quickly, then work

    for (const { status, callbackData, errors } of events.statuses) console.log(`${status}:`, callbackData ?? 'reaction', errors ?? '');
    for (const error of events.errors) console.error(error.code, error.title, error.details);
    for (const skipped of events.skipped) console.error('NOT UNDERSTOOD:', skipped);
    for (const message of events.messages) {
      if (message.phoneNumberId === client.phoneNumberId) await handle(message);
      else console.error('WHATSAPP_PHONE_NUMBER_ID is not the number you wrote to, which has the id', message.phoneNumberId);
    }
  } catch (err) {
    console.error(reason(err)); // also names a wrong secret or verify token
    if (!res.headersSent) res.writeHead(err instanceof WebhookVerificationError ? 401 : 500).end();
  }
});

server.listen(Number(process.env.PORT || 3000), () => {
  const address = server.address();
  console.log(`listening on port ${typeof address === 'object' ? address?.port : address}`);
  console.log('Save the public address, with /webhook at the end, in the app dashboard. Then write to the number.');
});
