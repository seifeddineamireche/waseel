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
- Never send a request to the real Graph API from a test or a script, and never commit a real token or secret. The programs in `examples/` send real messages, but only when somebody runs them with their own token. Their tests use a mock.
- Official WhatsApp Cloud API only. No WhatsApp Web automation and no reverse-engineered protocols.
- Do not invent API fields, limits or statuses. Take them from Meta's documentation (https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages and the pages next to it) and put the URL in a comment above each request shape and each check. Where the documentation is unclear, say so in a comment.

## Adding a message type or a webhook field

1. Add the request shape in `src/client.ts`, validating every documented limit and reporting all issues together with `MessageInputError`.
2. Send it with `#send()`, or `#sendInteractive()` for an interactive message. They add the reply, the callback data, the Messaging account and the retries, and turn a refusal into a `WhatsAppApiError`.
3. For an incoming type, extend the parser in `src/webhook.ts`. An unknown type must stay `unsupported`, never throw.
4. Add tests with fixtures shaped like the documented examples: the exact URL, headers and body, each limit at its boundary, and the error paths.
5. Update the README and `CHANGELOG.md`, where a change goes under the version marked `(unreleased)`. If there is none, add it at the top. `README.ar.md` is the same text in Arabic, with the same examples. If you do not write Arabic, change only the example there and say so in the pull request.

## Before opening a pull request

- `npm run typecheck` and `npm test` pass.
- The README and `CHANGELOG.md` are updated if behaviour changed.
- Commits carry your own name and email. Describe what changed and why.

## Releasing (for the maintainer)

npm does not let you change the README or the changelog of a version once it is published. It also records the commit, and the links on its page go to the files on `main`. So `main` comes first:

1. Raise the version in `package.json` and `package-lock.json`, for example with `npm version 0.1.1 --no-git-tag-version`. The first release has its version already.
2. In `CHANGELOG.md`, put the date in place of `(unreleased)`.
3. For the first release only:
   - in `README.md` and `README.ar.md`, put `npm install waseel` in place of all that the Install section says before "waseel is an ES module", except that it needs Node.js 20 or later. Remove "Not on npm yet" under Limits;
   - in `CHANGELOG.md`, remove "Not published to npm yet" from the first lines;
   - in `SECURITY.md`, write under Supported versions that the latest version on npm is supported, without its number.
4. Commit these changes, push them to `main`, and wait until the CI has passed.
5. On that commit, with nothing left to commit, look at the list of files from `npm pack --dry-run`. Then run `npm publish`, which first runs the type check, the tests and the build.
6. Tag the same commit with the version, such as `v0.1.1`, and push the tag.

By contributing you agree that your work is released under the MIT license.
