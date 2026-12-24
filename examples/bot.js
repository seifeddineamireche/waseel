// @ts-check
/*
 * A delivery bot in Arabic, in one file and with nothing else to install: it shows the menu, takes an order,
 * asks for the location of the customer, and gives the number of a person to those who need one.
 *
 *   npm ci                                   in the root of the repository; it also builds waseel
 *   copy examples/env.example to .env, in the root too, and write your own values in it
 *   node --env-file=.env examples/bot.js     needs Node.js 20.6 or later
 *
 * Meta only calls a public HTTPS address, so put a tunnel or a proxy in front of the bot. Then save that
 * address with /webhook at the end, and your verify token, in the app dashboard, subscribe to `messages`, and
 * publish the app.
 *
 * In a project of your own, install waseel as the README says, and copy this file.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import {
  WebhookVerificationError,
  WhatsAppApiError,
  WhatsAppClient,
  createKeywordRouter,
  isWithinServiceWindow,
  normalizePhone,
  verifySubscription,
  verifyWebhook
} from 'waseel';

/** @param {string} name */
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: see examples/env.example`);
  return value;
}

const APP_SECRET = env('WHATSAPP_APP_SECRET');
const VERIFY_TOKEN = env('WHATSAPP_VERIFY_TOKEN');
const SUPPORT_PHONE = env('SUPPORT_PHONE');
if (!SUPPORT_PHONE.startsWith('+')) throw new Error('SUPPORT_PHONE needs a plus sign and the country code, such as +213 550 12 34 56');
normalizePhone(SUPPORT_PHONE); // a wrong number stops the bot here, and not the customer who asks for help
const client = new WhatsAppClient({
  accessToken: env('WHATSAPP_TOKEN'),
  phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'),
  maxRetries: 3
});

const DISHES = [
  { id: 'couscous', title: 'كسكسي بالخضر', description: '600 دج' },
  { id: 'chorba', title: 'شوربة فريك', description: '250 دج' },
  { id: 'mhajeb', title: 'محاجب', description: '100 دج' }
];

// The first rule that matches wins, so a customer who asks for a person comes first.
const route = createKeywordRouter([
  // Without "مشكل": a customer who writes "ماشي مشكل" has no problem.
  { id: 'support', keywords: ['موظف', 'موظفة'], attachedLetters: true },
  // attachedLetters: also "القائمة" and "بالسعر".
  { id: 'menu', keywords: ['قائمة', 'منيو', 'سعر', 'أسعار', 'واش عندكم', 'ماذا لديكم', 'menu'], attachedLetters: true },
  { id: 'hours', keywords: ['ساعات العمل', 'متى تفتحون', 'وقتاش تفتحو', 'وقتاش تفتحوا'] }
]);

/**
 * The last order of each customer, with the last dish they chose, and the time in which a location belongs to it.
 * This and what comes below is only in memory: use a database in production.
 * @type {Map<string, { id: string, dish: string, from: Date, until: Date }>}
 */
const orders = new Map();
const MAX_ORDER_AGE = 3 * 60 * 60 * 1000; // a location sent later than this has another reason
/**
 * The last message of each customer, until it is answered.
 * @type {Map<string, { id: string, done: Promise<void> }>}
 */
const last = new Map();

/**
 * @param {string} to
 * @param {string} user
 * @param {import('waseel').IncomingMessage} message
 */
async function answer(to, user, message) {
  // What the customer wants, written or tapped.
  let wish = message.type === 'text' ? route(message.body)?.rule.id : undefined;
  if (message.type === 'interactive') wish = message.reply.id;

  const order = orders.get(user);
  const isOpen = order !== undefined && message.timestamp >= order.from && message.timestamp < order.until;
  if (message.type === 'location' && isOpen) {
    // Tell your kitchen here, and wait until it has the order. If that fails, the order stays open, and the customer
    // can send the location again. The kitchen can then get the same order.id twice.
    console.log('new order:', order.id, order.dish, message.latitude, message.longitude);
    orders.set(user, { ...order, until: order.from }); // closed, but kept to know a choice from before this one that comes late
    // Every status of this message brings the order number back, so a failure can be matched to the order.
    await client
      .sendText(to, `استلمنا طلبك: ${order.dish}. سنوصله إلى موقعك.`, { callbackData: order.id })
      .catch((err) => {
        // Without a code Meta did not refuse the message, and it may have arrived. If it did, a status brings this order
        // number to the webhook: look for one before you send it again.
        const isUnclear = err instanceof WhatsAppApiError && err.code === undefined;
        console.error(isUnclear ? 'no clear answer, it may have arrived:' : 'not delivered:', order.id, reason(err));
      });
    return;
  }
  const dish = DISHES.find(({ id }) => id === wish);
  if (dish !== undefined) {
    if (order !== undefined && message.timestamp < order.from) return; // an older choice that Meta delivers late
    // Until 3 hours from now, and not from the choice: after an outage Meta delivers what came in hours ago.
    // The clock of the server can be behind, so take the later of the two times.
    const until = new Date(Math.max(Date.now(), message.timestamp.getTime()) + MAX_ORDER_AGE);
    orders.set(user, { id: randomUUID(), dish: dish.title, from: message.timestamp, until });
    await client.sendLocationRequest(to, { body: `طلبك الآن: ${dish.title}، ${dish.description}. أين نوصله؟` });
    return;
  }
  switch (wish) {
    case 'menu':
      await client.sendList(to, { body: 'ماذا تطلب اليوم؟', buttonText: 'القائمة', sections: [{ rows: DISHES }] });
      return;
    case 'hours':
      await client.sendText(to, 'نفتح كل يوم من 11 صباحا إلى 10 ليلا.');
      return;
    case 'support':
      await client.sendContacts(to, {
        contacts: [{ formattedName: 'خدمة الزبائن', phones: [{ phone: SUPPORT_PHONE, waId: SUPPORT_PHONE }] }]
      });
      return;
    default:
      // Many photos at once, or a question in several short messages: when they come together, greet only after the last one.
      if (last.get(user)?.id !== message.id) return;
      await client.sendButtons(to, {
        body: `أهلا${message.contactName ? ` ${message.contactName}` : ''}! كيف نساعدك؟`,
        buttons: [
          { id: 'menu', title: 'القائمة' },
          { id: 'hours', title: 'ساعات العمل' },
          { id: 'support', title: 'التحدث مع موظف' }
        ]
      });
  }
}

/** @param {unknown} err */
const reason = (err) => (err instanceof Error ? err.message : err);
/** @param {unknown} err */
const report = (err) => console.error(reason(err));

/**
 * Ids of the last messages: a webhook can be delivered more than once.
 * @type {Set<string>}
 */
const seen = new Set();

/**
 * The messages of one customer are answered in order, and those of different customers side by side.
 * Keep this function synchronous: with an await before last.set the order is lost, and forEach does not catch the
 * error of an async function. To look for the id in a database too, do it at the start of answer().
 * @param {import('waseel').IncomingMessage} message
 */
function handle(message) {
  if (seen.has(message.id)) return;
  seen.add(message.id);
  if (seen.size > 10_000) seen.delete(/** @type {string} */ (seen.values().next().value));

  if (message.phoneNumberId !== client.phoneNumberId) {
    // Written to another number of the same app. If it was this one, WHATSAPP_PHONE_NUMBER_ID is wrong.
    // To serve several numbers, make a client for each, and answer with the one of message.phoneNumberId. Put that id in
    // `user` too, because a customer can have the same id at all of them.
    console.log('ignored a message to the phone number id', message.phoneNumberId);
    return;
  }
  const to = message.from ?? message.userId; // a customer with a username can hide their number
  const user = message.userId ?? message.from; // Meta advises to recognize people by the user id
  if (!to || !user || message.groupId) return;
  if (message.type === 'reaction' || message.type === 'system') return;
  // Of the messages that Meta cannot show, answer only the first one of a new customer (131060). The others can
  // come from a business that uses the API too, and two bots would answer each other for ever.
  if (message.type === 'unsupported' && !message.errors.some(({ code }) => code === 131060)) return;
  // After an outage Meta delivers old webhooks too. When 24 hours have passed, only a template can be sent.
  // The later of the two times, for a server whose clock is behind.
  if (!isWithinServiceWindow(message.timestamp, Math.max(Date.now(), message.timestamp.getTime()))) {
    console.log('too old to answer without a template:', message.id);
    return;
  }

  const done = (last.get(user)?.done ?? Promise.resolve()).then(() => answer(to, user, message)).catch(report);
  last.set(user, { id: message.id, done });
  void done.then(() => last.get(user)?.id === message.id && last.delete(user));
}

const MAX_BODY_BYTES = 4 * 1024 * 1024; // Meta's webhooks can be up to 3 MB

const server = createServer(async (req, res) => {
  // Keep everything inside the try: an error that escapes an async handler stops the process.
  try {
    const url = new URL(`http://localhost${req.url}`);
    if (url.pathname !== '/webhook') return void res.writeHead(404).end();
    if (req.method === 'GET') {
      const challenge = verifySubscription(url.searchParams, VERIFY_TOKEN);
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

    for (const { status, callbackData, id, errors } of events.statuses) {
      if (status === 'failed') console.error('not delivered:', callbackData ?? id, errors);
    }
    for (const error of events.errors) console.error(error.code, error.title, error.details);
    events.messages.forEach(handle);
  } catch (err) {
    report(err);
    if (!res.headersSent) res.writeHead(err instanceof WebhookVerificationError ? 401 : 500).end();
  }
});

server.listen(Number(process.env.PORT || 3000), () => {
  const address = server.address();
  console.log(`listening on port ${typeof address === 'object' ? address?.port : address}`);
});
// Stop taking webhooks, and end when the messages that have come in are answered. server.close() does not wait for
// these: before you close a database in its callback, wait for Promise.all([...last.values()].map(({ done }) => done)).
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close();
    setTimeout(() => server.closeAllConnections(), 5000).unref(); // those that never finish their request
  });
}
