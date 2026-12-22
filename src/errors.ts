export class WaseelError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** A client or webhook helper was created with a missing or malformed option, such as an empty token. */
export class ConfigurationError extends WaseelError {}

/** A message to send is invalid (for example a button title that is too long). Nothing was sent. */
export class MessageInputError extends WaseelError {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid message: ${issues.join('; ')}`);
    this.issues = issues;
  }
}

/**
 * The Graph API answered with an error, or could not be reached. `status` is the HTTP status, or 0
 * when there was no response (network error or timeout). `code`, `subcode` and `fbtraceId` come
 * from the Graph error object when there is one.
 */
export class WhatsAppApiError extends WaseelError {
  readonly status: number;
  readonly code: number | undefined;
  readonly subcode: number | undefined;
  readonly fbtraceId: string | undefined;
  readonly body: unknown;
  constructor(
    status: number,
    message: string,
    details: { code?: number; subcode?: number; fbtraceId?: string; body?: unknown } = {},
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.status = status;
    this.code = details.code;
    this.subcode = details.subcode;
    this.fbtraceId = details.fbtraceId;
    this.body = details.body;
  }
}

/** A webhook failed its signature or verify-token check, or is not a WhatsApp webhook. */
export class WebhookVerificationError extends WaseelError {}
