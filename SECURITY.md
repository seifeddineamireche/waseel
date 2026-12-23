# Security Policy

## Supported versions

waseel is at version 0.1.0 and has not been released yet. Only the `main` branch is supported.

## Reporting a vulnerability

Please do not report vulnerabilities in public issues. Report them privately at
https://github.com/seifeddineamireche/waseel/security/advisories/new.

Include the version or commit, what you did, and what you expected. Do not include real access tokens, app secrets or real customer data in a report.

## How waseel handles secrets

- The access token, app secret and verify token are passed in by your code and held in memory. waseel does not read environment variables, write files or log anything.
- The access token is sent only to the Graph API host (or to the `baseUrl` you set yourself), and to `lookaside.fbsbx.com` when you download media. That is the host in Meta's documentation. An address on any other host is refused, unless you list it in `mediaHosts`. So is the address of a file on the Graph API itself, because the answer could be anything that the token can read. The host of a `baseUrl` that you set is allowed, so with one take the `url` of a file only from Meta's webhooks. Redirects are not followed, so a redirect is an error and the token is never forwarded to another host.
- Error messages and results do not contain the token, even when the answer of the API quotes it. `WhatsAppApiError.body` and the `raw` field of a result carry what the API answered, which can include customer phone numbers, so do not log them blindly.
- Webhook signatures and the verify token are compared in constant time. A blank app secret or verify token is a configuration error: the check never passes by default.
- There are no runtime dependencies, so there is no dependency supply chain in the installed package.

## What waseel does not protect you from

- A file that a user sends can be anything. waseel limits its size, not its content, and its name and type are whatever the sender chose.
- A valid signature proves the webhook came from Meta. It does not prove it is fresh or that it arrives once. Deduplicate as described in the README.
- Keep the access token and app secret on your server. Never put them in a browser, a mobile app or a public repository.
- If a secret leaks, rotate it in the Meta App dashboard. waseel cannot do that for you.
- waseel has not yet been tested against a live WhatsApp Business account.
