# waseel

[![CI](https://github.com/seifeddineamireche/waseel/actions/workflows/ci.yml/badge.svg)](https://github.com/seifeddineamireche/waseel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[العربية](README.ar.md)

waseel is a TypeScript library for the official **WhatsApp Cloud API** (Meta Graph API). It sends messages, verifies and parses webhooks, normalizes phone numbers, and matches Arabic keywords for simple bots. It has zero runtime dependencies and uses only `fetch` and modules that come with Node.js.

> **Unofficial.** waseel is not made, endorsed or supported by Meta or WhatsApp. It uses only the official Cloud API, never WhatsApp Web or any reverse-engineered protocol. It was written from Meta's public documentation and has **not yet been tested against a live WhatsApp Business account** (see [Limits](#limits)). Try it with the test number Meta gives you first.

مكتبة TypeScript مفتوحة المصدر وبدون اعتماديات للتعامل مع واجهة WhatsApp Cloud API الرسمية: إرسال الرسائل، والتحقق من الـ webhook وقراءته، وتوحيد أرقام الهواتف، ومطابقة الكلمات المفتاحية العربية لبوتات بسيطة. المكتبة غير رسمية وغير تابعة لشركة Meta أو WhatsApp، ولم تُجرَّب بعد على حساب WhatsApp Business حقيقي.

## Install

waseel is not on npm yet. Until the first release, build it from source (Node.js 20 or later):

```sh
git clone https://github.com/seifeddineamireche/waseel.git
cd waseel
npm ci
npm run build
```

Then add it to your own project with the path of the clone:

```sh
npm install ../waseel
```

This makes only a link to the clone, so it works on your computer but not on a server or in a container. For those, run `npm pack` in the clone, copy the file `waseel-0.1.0.tgz` that it makes into your project, commit it, and run `npm install ./waseel-0.1.0.tgz`.

After the first release it will be `npm install waseel`.

waseel is an ES module. In a new project, set `"type": "module"` in your `package.json` and use `import`. An existing CommonJS project stays as it is: load waseel with `await import('waseel')` inside an async function, or with `require('waseel')` from Node.js 20.19 or 22.12 on. In TypeScript, also install `@types/node` and list `"node"` under `types` in `tsconfig.json`. If it compiles to CommonJS, set `module` to `nodenext`, so that `import()` is not turned into `require()`. An `import` at the top of a file still is, so it needs Node.js 20.19 or 22.12 there too, and TypeScript 5.8 or later.

## What you need from Meta

You need a Meta developer app created with the WhatsApp use case. Meta's guide is [Get started with the Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started). In general terms:

| Value | Where it comes from |
| --- | --- |
| Access token | In the app dashboard, the API Setup panel has a button to generate a temporary token, which expires quickly. For production, create a [system user](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens) in Business Settings, assign it your app, your WhatsApp account and your Messaging account, and generate a token with the `whatsapp_business_messaging` permission (the guide also lists `whatsapp_business_management` and `business_management`). You choose there when it expires, so note the date. |
| Phone number id | Shown in the API Setup panel when you pick the sending number. It is not the phone number itself. Incoming webhooks also carry it as `metadata.phone_number_id`. Meta's test number is ready to use. A number of your own must first be [registered](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/registration) with one request to the API, which neither the dashboard nor waseel makes. Until then Meta refuses every send with the code `133010`. |
| App secret | In the app dashboard under App settings, Basic. It signs every webhook in the `X-Hub-Signature-256` header. See [Webhooks getting started](https://developers.facebook.com/docs/graph-api/webhooks/getting-started). |
| Verify token | A string you choose yourself. You enter the same string in the app's webhook configuration later, when your server runs, and Meta sends it back in the verification request so you can check it. |

Meta splits the former WhatsApp Business account (WABA) into [two accounts](https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution). The WhatsApp account holds your phone number. The Messaging account holds your templates, the billing and the webhook subscriptions, and keeps the old id. The system user needs access to both. Meta [charges for messages](#the-24-hour-window-and-templates), so add a payment method to the Messaging account before you send templates from a number of your own, or many people use your bot.

The dashboard changes over time, so follow Meta's current pages if a label differs. Keep all four values on your server, outside the repository.

## Quick start

The examples are in TypeScript. In a `.js` file, leave out the types and the `!` after `process.env`. A whole bot in JavaScript is in [`examples/bot.js`](examples/bot.js).

Put your four values in a `.env` file as `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN`, and start your app with `node --env-file=.env app.js` (Node.js 20.6 or later).

Before you send the first text, write any message from your own phone to the business number. Meta delivers a text only within 24 hours of the last message of the user: see [the 24-hour window](#the-24-hour-window-and-templates). With Meta's test number, also add your phone as a recipient in the API Setup panel.

Send a text:

```ts
import { WhatsAppClient, MessageInputError, WhatsAppApiError } from 'waseel';

const client = new WhatsAppClient({
  accessToken: process.env.WHATSAPP_TOKEN!,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!
});

try {
  // Full international number. Spaces, dashes and parentheses are fine: "+966 50 123-4567".
  const sent = await client.sendText('+966501234567', 'مرحبا');
  console.log(sent.messageId);
} catch (err) {
  if (err instanceof MessageInputError) console.error(err.issues);
  else if (err instanceof WhatsAppApiError) console.error(err.status, err.code, err.message);
  else throw err;
}
```

Receive webhooks with `node:http`. The signature is computed over the raw bytes, so read the body as it arrives and do not parse it first:

```ts
import { createServer } from 'node:http';
import {
  WhatsAppClient,
  WebhookVerificationError,
  createKeywordRouter,
  readRawBody,
  verifySubscription,
  verifyWebhook,
  type IncomingMessage
} from 'waseel';

const client = new WhatsAppClient({
  accessToken: process.env.WHATSAPP_TOKEN!,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!
});

const route = createKeywordRouter([
  { id: 'hours', keywords: ['ساعات العمل', 'متى تفتحون'] },
  { id: 'price', keywords: ['سعر', 'أسعار'], attachedLetters: true }, // also "السعر" and "والأسعار"
  { id: 'how-much', keywords: ['كم'] } // a whole word, so not "مرحبا بكم"
]);

const seen = new Set<string>(); // use a shared store with an expiry in production

async function handleMessage(message: IncomingMessage): Promise<void> {
  const to = message.from ?? message.userId; // a user with a username can hide their number
  if (message.type !== 'text' || !to || message.groupId) return;
  const hit = route(message.body);
  if (hit?.rule.id === 'hours') await client.sendText(to, 'نفتح من 9 إلى 5');
}

createServer(async (req, res) => {
  // Keep everything inside the try: an error that escapes an async handler stops the process.
  try {
    const url = new URL(`http://localhost${req.url}`);
    if (url.pathname !== '/webhook') return void res.writeHead(404).end();

    if (req.method === 'GET') {
      // Meta's verification request, sent when you save the webhook URL.
      const challenge = verifySubscription(url.searchParams, process.env.WHATSAPP_VERIFY_TOKEN!);
      return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
    }

    const body = await readRawBody(req); // stops at 4 MB, because anyone can call this address
    const events = verifyWebhook({ body, headers: req.headers }, process.env.WHATSAPP_APP_SECRET!);
    res.writeHead(200).end(); // answer quickly, then work

    // A message Meta accepted can still fail later, and only the webhook says so.
    for (const { id, status, errors } of events.statuses) if (status === 'failed') console.error(id, errors);
    for (const { code, title, details } of events.errors) console.error(code, title, details);

    for (const message of events.messages) {
      if (seen.has(message.id)) continue; // a webhook can be delivered more than once
      seen.add(message.id);
      // One failed reply must not stop the others.
      await handleMessage(message).catch((err) => console.error(err instanceof Error ? err.message : err));
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err); // also names a wrong secret or verify token
    if (!res.headersSent) res.writeHead(err instanceof WebhookVerificationError ? 401 : 500, { Connection: 'close' }).end();
  }
}).listen(3000);
```

Meta calls only a public HTTPS address, so on your own computer put a tunnel in front of port 3000. Start the server first. Then enter that address with `/webhook` at the end, and your verify token, in the webhook configuration of the app, and subscribe to `messages`: see [Webhooks](#webhooks). To try it, write "متى تفتحون؟" to the number of the app: the example answers only that rule, and stays silent for anything else. If no webhook arrives at all, look at the mode of the app too: a new one is in [Development mode](https://developers.facebook.com/documentation/development/build-and-test/app-modes), and Meta [does not send all webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview#troubleshooting) to it until you publish it.

To see more of it on your phone, stop your server and run [`examples/try.js`](examples/try.js) in a clone of the repository, with the same four values and the same webhook address. Write `waseel` to the number from your phone: it sends you messages of most kinds (no template, because Meta must approve one first), and prints what Meta accepts, what is delivered and what you send back. Before you have a webhook, write any message to the number and add your own phone number to the command, as in `node --env-file=.env examples/try.js +966501234567`: it only sends the messages, and needs just the token and the phone number id.

A complete bot, with a menu, orders and the location of the customer, is in [`examples/bot.js`](examples/bot.js).

Keep the `try` in your own server: an error that escapes an async handler stops the process. And keep a limit on the size of the body: anyone can call this URL, because the signature can only be checked once the body has been read. After a 200, do not count on Meta sending the webhook again: hand the work to a queue if you cannot afford to lose a message.

`message.from` is the sender's phone number, which `sendText` accepts as it is. It can be missing for a user who has a WhatsApp username. Send to `message.userId` then, as the example does. To recognize a person, use `message.userId` too, as Meta advises: it is there with or without a phone number. It changes when they change their number, and a message of type `system` then gives you `newUserId` and, when Meta knows it, `previousUserId`, so update what you stored. Their new number is in `newWaId`. When it is missing, delete the number you stored and write to `newUserId`: the old number can belong to someone else later. A message with a `groupId` was written in a group, and `from` is the person who wrote it, so replying to `from` would answer them privately.

A client sends from one phone number. If your app has several, their webhooks all come to this URL by default, once the app is [subscribed](#webhooks) to the Messaging account of each. `message.phoneNumberId` tells you which number the user wrote to, so answer with the client of that number.

If your server serves several Meta apps, give each app its own webhook address, so that you know which app secret and verify token to use. After `verifyWebhook()`, use only the messages and statuses whose `phoneNumberId` is a number of that app: whoever has the secret of one app can sign a webhook that names the number of another.

## Sending messages

```ts
const to = '+966501234567';

await client.sendText(to, 'Your order has shipped', { previewUrl: false });
await client.sendButtons(to, {
  body: 'Confirm your appointment?',
  buttons: [{ id: 'yes:1042', title: 'Yes' }, { id: 'no:1042', title: 'No' }]
});
await client.sendList(to, {
  body: 'Choose a branch',
  buttonText: 'Branches',
  sections: [{ title: 'Riyadh', rows: [{ id: 'olaya', title: 'Olaya', description: 'Open until 11 pm' }] }]
});
await client.sendTemplate(to, {
  name: 'order_confirmation',
  language: 'ar',
  components: [{ type: 'body', parameters: [{ type: 'text', text: '1042' }] }]
});
await client.sendMedia(to, { type: 'image', link: 'https://example.com/receipts/1042.png', caption: 'Receipt' });
await client.sendLocation(to, { latitude: 24.7136, longitude: 46.6753, name: 'Olaya branch' });
await client.sendUrlButton(to, { body: 'Book your visit online', buttonText: 'Book now', url: 'https://example.com/book' });
await client.sendLocationRequest(to, { body: 'Where should we deliver?' });
await client.sendContacts(to, {
  contacts: [{ formattedName: 'Sara, support', phones: [{ phone: '+966 50 123 4567', waId: '966501234567' }] }]
});

// incomingMessageId is the `id` of a message you received.
await client.sendReaction(to, incomingMessageId, '👍');
await client.markAsRead(incomingMessageId, { typingIndicator: true });
```

- The methods are:
  - `sendText`, `sendTemplate`, `sendButtons` (1 to 3 reply buttons), `sendList` and `sendUrlButton` (one button that opens a web page). These last three also take a `header` and a `footer` of text. The `header` of `sendButtons` can be a file instead: `{ type: 'image', id }` or `{ type: 'image', link }`, and the same with `video` and `document`. In `sendUrlButton` such a file needs a `link`, not an `id`;
  - `sendMedia` (image, video, audio, document or sticker, by the `id` of an [uploaded file](#files) or a public `link`). Meta keeps a copy of a linked file for 10 minutes, so when the file changes, send it with a new link. With `voice: true` an audio file is sent as a voice message, and must be Ogg with the OPUS codec;
  - `sendLocation`, and `sendLocationRequest`, which asks for the user's location. The answer is an incoming message of type `location`;
  - `sendContactRequest`, which asks a user with a username for their phone number. The answer is an incoming message of type `contacts`, with a card whose `origin` is `contact_request`;
  - `sendContacts`: only `formattedName` is required. A phone with its `waId` gets a button to write to that contact, and one without it a button to invite them to WhatsApp;
  - `sendReaction`, and `markAsRead`, which returns nothing. Meta then marks the earlier messages of the chat as read too, except in a group.
- A user can tap a button or a list row of an old message too. So put your order number in its `id`, as in the example (up to 256 characters for a button, 200 for a row), or compare the `replyTo` of the answer with the `messageId` of the message you sent. The quick reply button of a template has no `id`: add `{ type: 'button', sub_type: 'quick_reply', index: 0, parameters: [{ type: 'payload', payload: 'confirm:1042' }] }` to the `components` for each such button, with its own place among all the buttons as `index`, from 0. The tap brings the payload back in a `button` message. Without it, `payload` is only the label of the button. `callbackData` does not come back with the answer, only with statuses.
- Every send returns `{ messageId, waId, raw }`, and for some templates `messageStatus`, which says whether Meta holds the message back to judge a new template or a large campaign first. Match `messageId` with the `id` in `events.statuses` to follow the delivery.
- Three options go with every message but a reaction. `sendText` and `sendTemplate` take them in their third argument, and all other methods in their input object:
  - `replyTo`: the id of a message, to send yours as a reply to it. WhatsApp does not show the quoted message above a template;
  - `callbackData`: a text of yours, such as an order number. Every status of the message brings it back as `callbackData`. It can have up to 512 characters. A status can arrive before the send has given you the `messageId`, so if you store statuses, save a key of your own first and send it here. Use a new key for each message, also when you send one again (such as `1042:2`), or you cannot tell the statuses of the two apart;
  - `identityKeyHash`: for a message that only the person you know may get, such as a bank statement. It needs Meta's [identity change check](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers#identity-change-check), which you turn on for your number. Incoming messages and statuses then have an `identityKeyHash`: store it when you know for sure who the user is. If the user has changed identity since, Meta does not deliver the message, and a `failed` status brings the error code `137000`. Check in another way than WhatsApp who has the number now. Then send again without `identityKeyHash`, and store the new one that the status brings. When a message or a status brings another one than yours, do not store it before you have checked in the same way: the number can belong to a stranger now.
- To send on to somebody else what you received, give the fields one by one, such as `{ latitude, longitude }`, and not the message itself: its `replyTo` and `identityKeyHash` belong to the chat it came from.
- `to` is a phone number or a user id:
  - a number goes through `normalizePhone()` with no default country, so pass full international numbers. It is sent with a plus sign, because Meta puts the country code of your business number in front of a number without one;
  - a user id, such as `US.13491208655302741918`, is the `userId` of an incoming message, or the `recipientUserId` of a status. The result then has `userId` in place of `waId`. It works only from the numbers of the business that received it, and not for authentication templates, which Meta refuses with code `131062`.
- The `components` of `sendTemplate` hold the values of the variables of the template: above, `1042` takes the place of `{{1}}` in the body. A variable with a name, such as `{{first_name}}`, needs it too: `{ type: 'text', parameter_name: 'first_name', text: 'Sara' }`. When the address of a link button ends in a variable, percent-encode its value yourself (`encodeURIComponent`), but not a one-time password. The `components` are typed for every kind of template Meta documents, such as coupons, carousels and one-time passwords.
- The limits documented by Meta are checked before anything is sent: text 4096 characters, button title 20, at most 10 list rows, caption 1024 and the rest. A `MessageInputError` lists every problem at once. The full table is exported as `MESSAGE_LIMITS`. Two things are sent as given, because waseel cannot judge them:
  - the `components` of a template, because their limits depend on the approved text;
  - the format of a media file: see Meta's [supported media types](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types).
- The default Graph API version is `DEFAULT_GRAPH_API_VERSION`. Set `apiVersion` to pin another one. A request is given up after 30 seconds, or the `timeoutMs` you set, and `fetch` takes your own implementation, for a proxy for example. It must honour the `signal` it is given, or `timeoutMs` has no effect, and `redirect: 'manual'`, or a redirect can take the token to another host. Node's own `fetch` stops connecting after 10 seconds all the same, and when the host has several addresses, it leaves each one after a quarter of a second for the next. If sends fail at once with `ETIMEDOUT`, the connection needs longer than that: call `setDefaultAutoSelectFamilyAttemptTimeout(2000)` from `node:net` when your program starts.
- Meta refuses messages that come too fast: with code `130429` above the throughput of your number (80 messages a second by default, incoming ones included), and with `131056` above one message every 6 seconds to the same user, after a burst of up to 45. Set the client option `maxRetries` (0 to 5, off by default) to send a refused message again after 1 to 2 seconds, then 4 to 8, then 16 to 32 and so on, as [Meta advises](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits). To know before you turn it on:
  - no other failure is ever sent again, because after a timeout or a server error the customer could get the message twice;
  - a refusal can also arrive later, as a `failed` status with the same codes. That one is yours to handle;
  - with 5, the promise of a send can stay pending for 11 and a half minutes, plus the requests. So answer a webhook before you send, and do not make other customers wait for that send. A message that waits is only in memory, and is lost when the process ends;
  - a message that you send later can go out before one that waits, unless you await each send to a user before the next. `markAsRead` is sent again in the same way.
- Meta also limits how many different people you can write to outside the 24-hour window, in any 24 hours: 250 for a new business portfolio, later 2,000 and more, for all its numbers together. See Meta's [messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits) before you send a campaign.
- Meta [does not promise](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#delivery-sequence-of-multiple-messages) that messages arrive in the order you send them. Where the order matters, wait for the `delivered` or `read` status of one message before you send the next.
- If your token reaches more than one Messaging account of the number, set `messagingAccountId` in the client options, so that Meta [charges the right one](https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/messaging). Leave it out otherwise.
- The client never returns a fake result: a 2xx answer without a message id throws `WhatsAppApiError`. The access token is kept in a private field and never appears in errors, results or `JSON.stringify(client)`, even when the answer quotes it.

### Files

```ts
import { readFile, writeFile } from 'node:fs/promises';

// Upload once and send many times: Meta keeps the file for 30 days.
const { id } = await client.uploadMedia({
  data: await readFile('menu.pdf'),
  mimeType: 'application/pdf',
  filename: 'menu.pdf'
});
await client.sendMedia(to, { type: 'document', id, filename: 'menu.pdf', caption: 'قائمة الطعام' });

// Download what a user sent you. `message` is one of events.messages.
if (message.type === 'image') {
  const { data, mimeType } = await client.downloadMedia(message);
  if (mimeType === 'image/jpeg') await writeFile(`${message.mediaId}.jpg`, data);
}
```

- `downloadMedia` takes an incoming image, video, audio, document or sticker message, or the id of a file of the client's own number. Meta keeps incoming files for 7 days. The address in a message works for 5 minutes, and after that waseel asks for a new one. The `mimeType` can have parameters: a voice message is `audio/ogg; codecs=opus`.
- If you turned on Meta's [No Storage](https://developers.facebook.com/documentation/business-messaging/whatsapp/no-storage) setting, Meta keeps incoming files for 1 hour only, and uploads too, because waseel does not send the `ttl_minutes` that can make it longer.
- The file is held in memory. One larger than `maxBytes` is refused while it arrives, with a `WhatsAppApiError`. The default is 100 MB, the largest file that Meta passes on. When a user sends a larger one, the webhook brings the error code `131052` instead of the file, so that you can tell them. Look for it in the `errors` of an `unsupported` message and in `events.errors`. With a smaller `maxBytes` of your own, compare it with the `fileSize` from `getMedia(id)` first if you want to tell the user, because the error has no `code`.
- The type, the content and the `filename` of an incoming file are chosen by its sender. Never use `filename` as a path on your server.
- The access token goes with every download, so waseel only contacts `lookaside.fbsbx.com`, the media host in Meta's documentation, and the host of a `baseUrl` that you set. For a file anywhere else, even on the Graph API itself, it throws a `ConfigurationError` that names the host. If you trust that host, list it in the client option `mediaHosts`. It must use https.
- An upload over Meta's size for its type is refused before it starts: 5 MB for an image, 16 MB for audio and video, 100 MB for anything else.
- `getMedia(id)` returns the address, type and size of a file, and `deleteMedia(id)` deletes it. A large file on a slow connection can need more than the usual 30 seconds: pass `{ timeoutMs }` after the file or the message. Node's own `fetch` gives up an upload after 5 minutes all the same. For a longer one, give the client a `fetch` without that limit, such as the one of the npm package undici with `new Agent({ headersTimeout: 0, bodyTimeout: 0 })` as its `dispatcher`. In TypeScript it needs a cast: `fetch: ((url: string, init: object) => undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch`.

## Webhooks

Your webhook URL must be public and use HTTPS with a valid certificate, not a self-signed one (see Meta's [Create a webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint)). Meta calls it in two ways:
- with GET, to verify it, each time you save the callback URL or the verify token;
- with POST, for every event of the webhook fields you subscribe to. Subscribe to `messages`: it brings the incoming messages and the statuses of those you send. Without it, the verification succeeds and then nothing arrives. Nothing arrives either from a number whose Messaging account your app is not subscribed to. On the Graph API, `GET /<Messaging account id>/subscribed_apps` lists the apps, and `POST` to the same address [adds yours](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/manage-webhooks).

These functions do the work:

- **`verifySubscription(query, verifyToken)`** checks `hub.mode` and `hub.verify_token` in constant time, and returns `hub.challenge` for you to send back.
- **`readRawBody(req, maxBytes?)`** reads the body of a request of `node:http`, as in the example above. A body of more than 4 MB, or of more than the `maxBytes` you give, throws `WebhookVerificationError`, and the rest is not read. Answer with `Connection: close` then, as the example does, or the sender can keep the connection open. Behind a framework, use its own way: see `body` below.
- **`verifyWebhook({ body, headers }, appSecret)`** checks `X-Hub-Signature-256`, which is `sha256=` followed by the HMAC-SHA256 of the raw body, keyed with your app secret. It checks this **before** it parses anything. A bad or missing signature throws `WebhookVerificationError`.
  - `verifySignature(rawBody, signatureHeader, appSecret)` does the check alone. The header is `req.headers['x-hub-signature-256']` in Node and Express, or `request.headers.get('x-hub-signature-256')` of a Fetch request. It does not throw for a wrong signature: it returns `true` or `false`, and you must refuse the request when it is `false`.
  - `parseWebhook(payload)` reads the messages and statuses of a body you have already verified. Give it the object from `JSON.parse`, not the raw body.
- `body` must be the raw text or bytes, and a webhook can be up to 3 MB. Most frameworks parse the JSON before your code runs, and refuse more than 100 KB or 1 MB, unless you say otherwise:
  - Express: use `express.raw({ type: 'application/json', limit: '4mb' })` on this route, not `express.json()`, and define the route before any `app.use(express.json())`.
  - NestJS: create the app with `{ rawBody: true }`, call `app.useBodyParser('json', { limit: '4mb' })` and give `req.rawBody`.
  - Fastify: in the plugin of this route, call `addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 4 * 1024 * 1024 }, (_req, body, done) => done(null, body))`.
  - AWS Lambda: give `Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8')`.
- `headers` and `query` are plain objects such as Express's `req.headers` and `req.query`, or the `Headers` and `URLSearchParams` of a Fetch request.
- A blank verify token or app secret throws `ConfigurationError`. The check never passes by default.
- **Messages:** `events.messages` is a union on `type`, so TypeScript narrows each case:
  - text;
  - image, video, audio, document, sticker;
  - location, contacts;
  - interactive (a button reply or a list reply, in `reply`);
  - button (a template quick reply);
  - reaction, order, system;
  - `unsupported`, for an unknown or malformed type. The object is in `raw`, and the reasons that Meta gives are in `errors`. This never throws.
- **Where a message comes from:** any of them can also have `replyTo` (the message it answers), `groupId`, `forwarded`, `referral` (a Click to WhatsApp ad, with its click id) and `referredProduct` (a catalog product).
- **Statuses:** `events.statuses` holds `sent`, `delivered`, `read`, `played` (a voice message) and `failed`, or any other status string kept as it is. Each status includes `errors`, `conversation` and `pricing` when Meta sends them. Only some of the statuses of a message have `pricing`. Meta charges for the message when its `pricing.type` is `regular`, and [only when it is delivered](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing). So to add up what messages cost, count each such `id` once (in a group, once for each participant), and only when a `delivered` or `read` has come. Statuses can arrive late or out of order: for each message, keep the one furthest along, never replace `failed` with a late `sent`, and expect a `read` without a `delivered`. In rare cases a message gets [both `delivered` and `failed`](https://developers.facebook.com/documentation/business-messaging/whatsapp/support#conflicting-message-delivery-status): then it has reached at least one device of the user. `events.errors` holds errors at the webhook level.
- **Skipped items:** items that cannot be used, such as one with no id or a bad timestamp, are listed in `events.skipped` instead of crashing the parser.
- **Duplicates:** a webhook can arrive more than once, and Meta retries for up to 7 days. Deduplicate messages by `id`, and statuses by `id` plus `status`, plus the participant for a message sent to a group (`participantUserId`, or `participantId` when it is missing). Messages can also arrive late or out of order: order a chat by `timestamp`, and for the 24-hour window keep the latest `timestamp` of the customer. Answer 200 quickly and do the work afterwards. A serverless platform can stop your code as soon as it has answered: there, put the work in a queue first, finish it first, or give it to what the platform has for this, such as Vercel's `waitUntil`.
- **Other webhook fields:** only the `messages` field is parsed. If you subscribe to others, such as `message_template_status_update` or `user_preferences`, they give empty results: refuse the request unless `verifySignature()` returns `true`, and read the body yourself. Do the same for what Meta can put beside the messages in that field: `user_actions` (what people do with a marketing message, such as [clicks](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-click-events) and [landing page views](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-landing-page-views): `action_type` says which) and `conversation_context` ([a summary of the conversation](https://developers.facebook.com/documentation/business-messaging/whatsapp/conversation-routing/conversation-context)).

## The 24-hour window and templates

Meta only allows free-form (non-template) messages within 24 hours of the customer's last message or call to you. Outside that window you must send an approved message template with [`sendTemplate()`](#sending-messages). Templates are created and approved in Meta's WhatsApp Manager, not by waseel, but waseel can [read them](#reading-your-templates). See Meta's [messages documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#customer-service-windows).

Meta charges for messages inside the window as well. Each phone number has [1,000 free ones a month](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing#free-tier-of-monthly-service-messages), not counting templates. After those, Meta does not deliver them unless the Messaging account has a payment method, so add one before your bot gets busy. Templates need it from the first one, unless you send them from [Meta's test number](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#test-resources): a problem with the payment gives the error code `131042`.

`isWithinServiceWindow(lastUserMessageAt, now?)` says whether the window is still open, and `serviceWindowEndsAt(lastUserMessageAt)` gives the `Date` when it ends. They take a `Date` such as `message.timestamp`, epoch milliseconds, an ISO string that ends in `Z` or an offset (without one it is read in your server's time zone), or a webhook timestamp string (epoch seconds). waseel does not enforce the window when sending. Meta reports a message outside it with code `131047`, either at once as a `WhatsAppApiError` or later as a `failed` status in your webhook.

### Reading your templates

```ts
for await (const { name, language, status } of client.listTemplates({ messagingAccountId: '102290129340398' })) {
  console.log(name, language, status); // only an APPROVED one can be sent
}
```

- `listTemplates` goes through every page. `status` limits it to templates with one status, such as `APPROVED`, and each template also has its `category`, `correctCategory` (the category that Meta says it should have, undefined for most templates: when it is there and is not the `category`, Meta is going to [act on it](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization#automatic-category-updates), often by making it a marketing template with another price), `quality`, `rejectedReason`, `parameterFormat` and `components` (its text, not the [values that `sendTemplate` takes](#sending-messages)). `getTemplate(id)` reads one.
- `messagingAccountId` is the id of your Messaging account, the former WhatsApp Business account. The API Setup panel shows it. The default is the one in the client options.
- The token needs the `whatsapp_business_management` permission, and its system user needs access to the Messaging account. Without them Meta refuses the request, and the `code` of the `WhatsAppApiError` is `200`, which is not the HTTP status.
- Meta allows 200 of these requests an hour by default, or [5000](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits) to an active account with a registered phone number. Each page is one request, so do not ask before every message.

## Phone numbers and Arabic keywords

- `normalizePhone(input, { defaultCountryCode?, nationalNumberLength? })` returns digits only, with the country code and no plus sign, the form of a `wa_id`. The two can still differ (Meta names Brazil and Mexico), so store the `waId` of a send or a webhook if you need to recognize a customer later. It accepts spaces, dashes, dots, parentheses, a `+` or `00` prefix, a `+` after the number (as people type it in right-to-left text), and Arabic-Indic and Persian digits. The result must be 8 to 15 digits, or `MessageInputError` is thrown. So the few numbers of Niue and Tokelau that have only 7 with the country code are refused: send to `message.userId` there. Countries are never guessed:
  - A national number with a leading `0` needs `defaultCountryCode`.
  - A national number typed without its `0`, such as `550123456`, looks like an international one. To accept it, say how long your national numbers are: `{ defaultCountryCode: '213', nationalNumberLength: 9 }`. Do the same where national numbers have no `0` in front at all (Tunisia, Qatar, Kuwait, Bahrain, Oman, Spain) or are dialled with an `8` in front (Russia, Kazakhstan, Belarus, Turkmenistan).
  - Give every length that your national numbers have: `[8, 9]` in Algeria if there are landlines, `[10, 11]` in Brazil. A number of another length is refused when it starts with a `0`. So the option also finds mistakes such as `0971501234567`, where `00971` was meant. A national number without its `0`, of a length that you did not list, is read as international, which gives a wrong number.
  - A `0` left after the country code, as in `+213 0550123456`, is dropped where it is only dialled inside the country, and kept where it is part of the number (Italian landlines, Côte d'Ivoire).
  - A number that ends in `.0`, such as `966501234567.0`, is refused. A spreadsheet saved it as a number, which also loses a leading `0` or `+`, so read that column as text.
- `normalizeArabic(text)` removes Arabic diacritics and tatweel, folds the variants of alef, yeh and teh marbuta and the letters that Persian, Urdu and Kurdish keyboards type for ي, ك and ه (such as ی, ک and ہ), converts Arabic-Indic and Persian digits to 0-9, lower-cases Latin letters and turns punctuation and emoji into spaces. A ء on the line stays, because without it a word can become another, so list both spellings of a keyword such as "دواء" and "دوا". The accents of Latin letters stay too, so list both "arrêt" and "arret".
- `matchKeywords(text, rules)` and `createKeywordRouter(rules)` normalize both sides and return the first matching rule. A rule matches whole words by default, so a keyword never matches inside another word. `match: 'exact'` and `'prefix'` are also available. An Arabic letter repeated three times or more for emphasis does not hide a keyword: "السعررر" matches "السعر". Neither does a number written against an Arabic word: "مقاس42" matches "مقاس" and "مقاس 42". All the repeated letters of a message are read as one letter, or all as two, so "مممتاااز" does not match "ممتاز". waseel ships no keyword lists.
- Arabic writes some letters attached to the next word, so "السعر" and "بالسعر" do not match the keyword "سعر". Set `attachedLetters: true` on a rule to match it after و, ف, ب, ل and ال as well. It cannot tell an attached letter from the first letter of another word: "كرة" (ball) also matches "بكرة" (tomorrow). So use it only for a keyword that does not become another word that way, and list the forms yourself for the others.
- Leave `attachedLetters` off for the question word "كم", and list "وكم" as well: as whole words they are not in the greeting "مرحبا بكم". The keyword "بكم" is in it. The first matching rule wins, so put a rule with such greetings, "مرحبا بكم" and "أهلا بكم", before the rule for "بكم" and after your other price rules. Punctuation counts as a space, so a question like "مرحبا، بكم القميص؟" then goes to the greeting. With `match: 'exact'` on the greeting rule, only a message with nothing else in it does. List "وبكم" beside "بكم" too. Phrases such as "اتصل بكم" (contact you) still match it. With `match: 'prefix'` they do not, but then only questions that begin with the word are found.

## Errors

| Error | When |
| --- | --- |
| `MessageInputError` | What you gave a method is invalid: a message that breaks a documented limit, a phone number, an id, a date, the `maxBytes` of a download, or `pageSize`. `issues` lists every problem. Nothing was sent. |
| `ConfigurationError` | A setting is missing or malformed: an option of the client, `timeoutMs`, a secret or verify token, the `maxBytes` of `readRawBody`, `defaultCountryCode`, or keyword rules that cannot work. Also when a media file is on a host that you do not allow. |
| `WhatsAppApiError` | The Graph API answered with an error, or no complete answer arrived, or a file is larger than `maxBytes`. `status` is the HTTP status, or `0` after a network error or a timeout. Build your handling on `code` and `details`, as Meta advises in its [list of codes](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes). `fbtraceId` is what Meta's support asks for, and `body` holds the answer. |
| `WebhookVerificationError` | The signature or verify token is missing or wrong, the body is empty or too large, or the payload is not a WhatsApp webhook. |

All extend `WaseelError`. waseel never returns a fake result: when something is missing it throws.

Catch these errors in the routes of your server. Express answers with the `status` of an error that escapes, so an expired token (401) looks as if your own user had to log in again. And an error tracker such as Sentry can leave out errors with a `status` below 500.

The code `190` means that the access token has expired or is not valid. Every request fails then, until you create a new client with a new token.

When the error of a send has no `code`, the message may have been sent all the same: the connection broke or the time ran out (`status` 0), a server on the way failed (such as 502), or the answer had no message id (200). If you send it again, the customer can get it twice. If you gave the message a `callbackData`, a status that brings it back later shows that Meta accepted it. If that status is `failed`, and no `delivered` or `read` comes, the message did not arrive.

A send that succeeds means that Meta accepted the message, not that it was delivered. It can still fail later: Meta then sends a webhook with the status `failed`, whose `id` is the `messageId` of the send and whose `errors` say why, with the same codes. Watch `events.statuses` for it. Look at the code before you send such a message again: with `131050`, for example, the customer has stopped your marketing messages.

For a message that Meta could not deliver in time, [no status may come at all](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#message-time-to-live-ttl): after 30 days by default, or 10 minutes for an authentication template (30 days if it was created before October 23, 2024), Meta drops it, unless the template has [a time of its own](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/time-to-live). Until then it can still arrive, such as a reminder after the appointment. If neither `delivered` nor `read` has come by then, take it as lost. Meta lists [other reasons](https://developers.facebook.com/documentation/business-messaging/whatsapp/support#message-not-delivered) why a message can stay at `sent`, often without telling you which, such as a customer who blocked you or a country that Meta excludes. A reaction is different: Meta [reports only `sent`](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/reaction-messages) for it, never `delivered` or `read`.

## Security

- The webhook check fails closed: a blank app secret or verify token throws `ConfigurationError`, and a missing, malformed or wrong signature is rejected.
- Verify the signature on the raw body, then parse that same body. Never parse and re-serialize first.
- The access token is sent only to the Graph API host, or the `baseUrl` you set, and, when you [download a file](#files), to Meta's media host and those you list in `mediaHosts`. Redirects are not followed. Never log the token, and do not log `WhatsAppApiError.body` blindly, since it can contain phone numbers. The id of a message can hold the customer's number too, in base64, so keep logs with ids private.
- Webhooks can arrive more than once. Deduplicate before you act (see [Webhooks](#webhooks)).
- Keep the access token and app secret on your server. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Limits

- Not yet tested against a live WhatsApp Business account. The requests and webhook checks follow Meta's public documentation, and the tests use mock responses and payloads shaped like the documented examples. Expect differences until someone runs it against a real account, and please report them.
- No sending to groups, no creating or changing of templates, no Flows, no catalog or commerce messages.
- Marketing templates, such as offers and coupons, have an end date here. waseel uses the Cloud API, and Meta [stops marketing messages on it](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview) on October 13, 2027. A Messaging account created on or after April 13, 2027 cannot send them there at all. Both then need Meta's Marketing Messages API, which waseel does not support. Utility and authentication templates, and all other messages, are not affected.
- The Graph API version is a default that you can override. Meta retires old versions over time.
- An update of waseel can bring a newer default Graph API version, and new message types and fields. Set `apiVersion` to stay on one version, and keep a `default` branch in a `switch` on `message.type`. A message that is `unsupported` today can have a type of its own later. So if you handle one yourself, recognize it by `message.raw`, which stays as Meta sent it, before you look at `message.type`.
- Not on npm yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
