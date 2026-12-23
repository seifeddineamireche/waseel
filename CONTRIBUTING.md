# Contributing to waseel

Thank you for helping. waseel is small on purpose: sending messages through the official WhatsApp Cloud API, webhook checks, phone and Arabic helpers, with no runtime dependencies. It is unofficial and not affiliated with Meta or WhatsApp.

## Setup

You need Node.js 20 or later.

```sh
git clone https://github.com/seifeddineamireche/waseel.git
cd waseel
npm ci
npm run typecheck
npm test
npm run build
```

- `npm test` compiles `src` and `tests` into `dist-tests/` with `tsc` and runs `dist-tests/tests/*.test.js` with `node:test`.
- The code is TypeScript in strict mode, ESM with NodeNext, so relative imports end in `.js`.

## Rules

- No runtime dependencies. `dependencies` in `package.json` stays empty. Use `node:` built-ins.
- No test touches the network. Pass a mock `fetch` through the client options.
- Never send a request to the real Graph API from a test, a script or an example, and never commit a real token or secret.
- Official WhatsApp Cloud API only. No WhatsApp Web automation and no reverse-engineered protocols.
- Do not invent API fields, limits or statuses. Take them from Meta's documentation (https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages and the pages next to it) and put the URL in a comment above each request shape and each check. Where the documentation is unclear, say so in a comment.

## Adding a message type or a webhook field

1. Add the request shape in `src/client.ts`, validating every documented limit and reporting all issues together with `MessageInputError`.
2. Send it with `#send()`, or `#sendInteractive()` for an interactive message. They add the reply, the callback data, the Messaging account and the retries, and turn a refusal into a `WhatsAppApiError`.
3. For an incoming type, extend the parser in `src/webhook.ts`. An unknown type must stay `unsupported`, never throw.
4. Add tests with fixtures shaped like the documented examples: the exact URL, headers and body, each limit at its boundary, and the error paths.
5. Update the README and `CHANGELOG.md`. `README.ar.md` is the same text in Arabic, with the same examples. If you do not write Arabic, change only the example there and say so in the pull request.

## Before opening a pull request

- `npm run typecheck` and `npm test` pass.
- The README and `CHANGELOG.md` are updated if behaviour changed.
- Commits carry your own name and email. Describe what changed and why.

## Releasing (for the maintainer)

npm does not let you change the README or the changelog of a version once it is published, so first:

1. In `CHANGELOG.md`, put the date in place of `(unreleased)`.
2. For the first release, in `README.md` and `README.ar.md`, make the Install section start with `npm install waseel`, and remove "not on npm yet" there and under Limits. The first lines of `CHANGELOG.md` and of `SECURITY.md` say it too.
3. Look at the list of files from `npm pack --dry-run`, then run `npm publish`, which first runs the type check, the tests and the build.
4. Tag the commit with the version, such as `v0.1.0`, and push the tag.

By contributing you agree that your work is released under the MIT license.
