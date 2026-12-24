// @ts-check
/*
 * Tries waseel with a real number, such as the test number that Meta gives you. Write the word waseel to the number
 * from your phone: you get messages of most kinds, and the console shows whether Meta took them and what became of
 * them. No template is among them, because Meta must approve one first.
 *
 *   npm ci                                   in the root of the repository; it also builds waseel
 *   copy examples/env.example to .env, in the root too, and write your own values in it (not SUPPORT_PHONE)
 *   node --env-file=.env examples/try.js     needs Node.js 20.6 or later
 *
 * With Meta's test number, first add your phone as a recipient in the API Setup panel of the app. The webhook needs
 * a public HTTPS address and the field `messages`, as for examples/bot.js. Stop the program with Ctrl+C.
 *
 * For a first try without a webhook, write any message to the number from your phone, and give the program your phone
 * number with + and the country code: it only sends the messages, and ends. In .env it then needs only the token and
 * the phone number id.
 *
 *   node --env-file=.env examples/try.js +966501234567
 */
import { createServer } from 'node:http';
import {
  WebhookVerificationError,
  WhatsAppApiError,
  WhatsAppClient,
  isWithinServiceWindow,
  normalizeArabic,
  normalizePhone,
  readRawBody,
  verifySubscription,
  verifyWebhook
} from 'waseel';

/** @param {string} name */
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: see examples/env.example`);
  return value;
}

// A number with spaces comes as several arguments. A wrong one stops the program here.
const phone = process.argv.length > 2 ? normalizePhone(process.argv.slice(2).join(' ')) : undefined;
const APP_SECRET = phone ? '' : env('WHATSAPP_APP_SECRET');
const VERIFY_TOKEN = phone ? '' : env('WHATSAPP_VERIFY_TOKEN');
const client = new WhatsAppClient({ accessToken: env('WHATSAPP_TOKEN'), phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID') });

const START_WORD = 'waseel';

/** @param {unknown} err */
const reason = (err) => (err instanceof Error ? err.message : err);

/**
 * Sends a message of each kind. A kind that fails does not stop the next one.
 * @param {string} to
 * @param {string} [messageId] the message to answer, when there is one
 */
async function sendEachKind(to, messageId) {
  /** @type {Record<string, (callbackData: string) => Promise<unknown>>} */
  const kinds = {
    ...(messageId && {
      'read mark': () => client.markAsRead(messageId, { typingIndicator: true }),
      reaction: () => client.sendReaction(to, messageId, '👍')
    }),
    // Every status of a message brings its callbackData back, so the console can name the kind. A reaction has none.
    text: (callbackData) => client.sendText(to, 'إليك رسائل للتجربة.', { replyTo: messageId, callbackData }),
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
  let accepted = 0;
  for (const [kind, send] of Object.entries(kinds)) {
    try {
      await send(kind);
      if (kind !== 'read mark') accepted += 1; // Meta takes this one also when it refuses every message
      console.log('accepted by Meta:', kind); // the statuses come later, by webhook
    } catch (err) {
      // Without a code of Meta, the message can still arrive: the connection broke, or the answer came too late.
      const isUnclear = err instanceof WhatsAppApiError && err.code === undefined;
      console.error(isUnclear ? 'NO CLEAR ANSWER:' : 'REFUSED:', kind, '-', reason(err));
    }
  }
  if (accepted === 0) {
    console.log('Meta confirmed no message. One without a clear answer can still arrive.');
    if (phone) console.log('Settle the reason above, then start this program again.');
    else console.log(`Settle the reason above (after a change in .env, start this program again), then write ${START_WORD} again.`);
  } else if (phone) {
    console.log('Now look at your phone. If nothing arrives, write any message to the number from it, and start this program again:');
    console.log('Meta delivers these messages only within 24 hours of your last one. Only a webhook says what became of each.');
  } else console.log('Now tap a button and a row of the list on your phone, and send your location and a photo.');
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
 * Who wrote the start word. Everybody else who writes to the number is left alone.
 * @type {Set<string>}
 */
const testers = new Set();
let isSending = false;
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
  if (!to || message.groupId) return;
  if (message.type === 'text' && normalizeArabic(message.body) === START_WORD) {
    // Meta delivers what came in while the program was not running, and refuses an answer after 24 hours.
    // The later of the two times is for a computer whose clock is behind.
    const isOpen = isWithinServiceWindow(message.timestamp, Math.max(Date.now(), message.timestamp.getTime()));
    if (!isOpen) return void console.log(`ignored: ${START_WORD}, written more than 24 hours ago by the clock of this computer`);
    if (isSending) return void console.log(`ignored: ${START_WORD}, because messages are still being sent. Whoever gets none can write it again after them.`);
    testers.add(to);
    isSending = true;
    await sendEachKind(to, message.id).finally(() => (isSending = false));
  } else if (testers.has(to)) {
    await show(message).catch((err) => console.error('NOT DOWNLOADED:', reason(err)));
  } else console.log(`ignored: a message from somebody who has not started with ${START_WORD} since this program runs`);
}

const server = createServer(async (req, res) => {
  // Keep everything inside the try: an error that escapes an async handler stops the process.
  try {
    const url = new URL(`http://localhost${req.url}`);
    if (url.pathname !== '/webhook') return void res.writeHead(404).end();
    if (req.method === 'GET') {
      const challenge = verifySubscription(url.searchParams, VERIFY_TOKEN);
      console.log(`Meta has checked the address. Now subscribe to messages there, and write ${START_WORD} to the number.`);
      return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
    }

    const body = await readRawBody(req); // stops at 4 MB, because anyone can call this address
    const events = verifyWebhook({ body, headers: req.headers }, APP_SECRET);
    res.writeHead(200).end(); // answer quickly, then work

    for (const { status, phoneNumberId, callbackData, errors } of events.statuses) {
      if (phoneNumberId !== client.phoneNumberId) continue;
      console.log(`${status}:`, callbackData ?? 'the reaction, or a message that this program did not send', errors ?? '');
    }
    for (const error of events.errors) console.error(error.code, error.title, error.details);
    for (const skipped of events.skipped) console.error('NOT UNDERSTOOD:', skipped);
    for (const message of events.messages) {
      if (message.phoneNumberId === client.phoneNumberId) await handle(message);
      else {
        console.error(`ignored: a message to the number with the id ${message.phoneNumberId}, which is not your WHATSAPP_PHONE_NUMBER_ID.`);
        console.error('A test from the app dashboard has such an id, and then all is well. If it was your own message, correct the id in .env and start this program again.');
      }
    }
  } catch (err) {
    console.error(reason(err)); // also names a wrong secret or verify token
    if (!res.headersSent) res.writeHead(err instanceof WebhookVerificationError ? 401 : 500, { Connection: 'close' }).end();
  }
});

if (phone) {
  console.log(`Sending to +${phone}. If that is not your number, write it with + and the country code.`);
  await sendEachKind(phone);
} else server.listen(Number(process.env.PORT || 3000), () => {
  const address = server.address();
  console.log(`listening on port ${typeof address === 'object' ? address?.port : address}`);
  console.log('Save the public address, with /webhook at the end, in the app dashboard, and subscribe to messages there.');
  console.log(`Then write ${START_WORD} to the number from your phone.`);
});
