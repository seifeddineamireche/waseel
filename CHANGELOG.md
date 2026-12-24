# Changelog

## 0.1.0 (unreleased)

First release. Not published to npm yet, and not yet tested against a live WhatsApp Business account.

- `WhatsAppClient`: send text, template, media, location, contact and reaction messages, reply buttons (with a text, image, video or document header), lists, a button that opens a web page and a request for the user's location, and mark a message as read, through the official WhatsApp Cloud API. Messages are validated against the documented limits before anything is sent, and a phone number is always sent with a plus sign, as Meta recommends.
- Users with a WhatsApp username, whose phone number you may not get: `to` can be the `userId` of an incoming message, and `sendContactRequest()` asks the user for their number.
- `callbackData` on every message but a reaction: a text of yours that comes back in each status of the message.
- `identityKeyHash` on the same messages, for a number with Meta's identity change check: the message is delivered only if the user has not changed identity.
- `maxRetries`, off by default: sends a message again when Meta refused it because it came too fast (codes `130429` and `131056`), after the waits that Meta advises. No other failure is sent again, because the customer could get the message twice.
- `messagingAccountId`, a client option that names the Messaging account that pays, when the token reaches more than one. For some templates the result of a send has a `messageStatus`, which says whether Meta holds the message back.
- Media: `uploadMedia()`, `getMedia()`, `downloadMedia()` and `deleteMedia()`. `downloadMedia()` takes an incoming message as it is, gets a new address when the one in the message has expired, and stops at `maxBytes`.
- Templates: `listTemplates()` goes through the templates of an account with their status, quality and rejection reason, and the category that Meta is going to give them, and `getTemplate()` reads one.
- Webhooks: `verifySubscription()` for the verification request, `verifySignature()` for `X-Hub-Signature-256`, `parseWebhook()` for incoming messages and statuses, and `verifyWebhook()` which does the signature check and the parsing on the same raw body. They take plain objects, as Node and Express give them, also when a framework types the query with an interface, or the `Headers`, `URLSearchParams` and `ArrayBuffer` of a Fetch request. A blank secret or token is a configuration error, never a pass. Messages also carry the group they were written in, whether they were forwarded, and the ad or catalog product they came from, and statuses of a group message say which participant they are about.
- `normalizePhone()`: digits-only international numbers, with Arabic-Indic and Persian digits accepted. A national 0 left after the country code (`+213 0550123456`) is dropped, except in countries where it is part of the number, and `nationalNumberLength` accepts national numbers typed without their 0. Some ways of writing that would give a number that cannot exist are refused with the reason, such as `0966501234567`, or `011 966 50 123 4567` where the default country code is 1. A number that a spreadsheet saved as a decimal (`966501234567.0`) is refused, because its last 0 would become a digit.
- `normalizeArabic()`, `matchKeywords()` and `createKeywordRouter()` for keyword matching in Arabic bots, with an opt-in `attachedLetters` for words written with و, ف, ب, ل or ال in front. An Arabic letter repeated for emphasis ("السعررر") and a number that touches an Arabic word ("مقاس42") do not hide a keyword.
- `isWithinServiceWindow()` and `serviceWindowEndsAt()` for the 24-hour customer service window.
- Typed errors: `ConfigurationError`, `MessageInputError`, `WhatsAppApiError` (with `status`, 0 when there was no complete answer, plus `code`, `subcode`, `details` and `fbtraceId`) and `WebhookVerificationError`.
- Zero runtime dependencies. Requests are never redirected, so the access token is sent only to the Graph API host (or the `baseUrl` you set) and, for downloads, to Meta's media host or one you list in `mediaHosts`.
- A complete bot in Arabic in `examples/bot.js`: it shows a menu, takes an order and asks where to deliver it. And `examples/try.js`, to try waseel on your own number: it sends messages of most kinds to whoever writes the word `waseel`, and prints what becomes of them.
- Documentation in English and in Arabic (`README.ar.md`).
- Not included: sending to groups, creating or changing templates, the Marketing Messages API, Flows, catalog and commerce.
