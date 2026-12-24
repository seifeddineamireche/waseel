# Security Policy

## Supported versions

waseel is at version 0.1.0 and has not been released yet. Only the `main` branch is supported.

## Reporting a vulnerability

Please do not report vulnerabilities in public issues. Report them privately at
https://github.com/seifeddineamireche/waseel/security/advisories/new.

Include the version or commit, what you did, and what you expected. Do not include real access tokens, app secrets or real customer data in a report.

## How waseel handles secrets

- The access token, app secret and verify token are passed in by your code and held in memory. waseel does not read environment variables, write files or log anything.
- The access token is sent only to the Graph API host (or to the `baseUrl` you set yourself), and, when you download media, to `lookaside.fbsbx.com`, the host in Meta's documentation, and, over https, to the hosts that you list in `mediaHosts`. A file on any other host is refused, even on the Graph API itself, because an address there could read anything that the token can. If you set a `baseUrl`, files on its host are allowed too. So with a `baseUrl`, give `downloadMedia` only a `url` that came in a webhook from Meta, never one that somebody typed. Redirects are not followed, so a redirect is an error and the token is never forwarded to another host. A `fetch` of your own must honour `redirect: 'manual'` for this.
- Error messages and results do not contain the token, even when the answer of the API quotes it. `WhatsAppApiError.body` and the `raw` field of a result carry what the API answered, which can include customer phone numbers, so do not log them blindly. The id of a message (`wamid...`) can hold the customer's phone number too, in base64, although Meta does not document it. So treat logs with ids as personal data.
- Webhook signatures and the verify token are compared in constant time. A blank app secret or verify token is a configuration error: the check never passes by default.
- There are no runtime dependencies, so there is no dependency supply chain in the installed package.

## What waseel does not protect you from

- A file that a user sends can be anything. waseel limits its size, not its content, and its name and type are whatever the sender chose.
- A valid signature proves that the sender knows the app secret: Meta, or anybody else who has it. If your server serves several Meta apps, use only the messages and statuses whose `phoneNumberId` belongs to the app whose secret matched. The signature does not prove that the webhook is fresh or that it arrives once. Deduplicate as described in the README.
- Keep the access token and app secret on your server. Never put them in a browser, a mobile app or a public repository.
- If a secret leaks, rotate it in the Meta App dashboard. waseel cannot do that for you.
- waseel has not yet been tested against a live WhatsApp Business account.
