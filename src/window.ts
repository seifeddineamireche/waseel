import { MessageInputError } from './errors.js';

/**
 * The customer service window: when a user messages the business, a 24-hour window opens. While it
 * is open the business can send free-form (non-template) messages; after it closes only
 * pre-approved template messages can be sent. A new user message resets the timer to 24 hours.
 * A call from the user opens or resets the window too. A message in a group opens the window of that
 * group, not one with the person who wrote it. Meta's page "Service messages", section "Customer
 * service windows", and the groups pricing page:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/pricing
 */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type TimestampInput = Date | number | string;

function toEpochMs(value: TimestampInput, label: string): number {
  let ms: number;
  if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === 'number') {
    ms = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (/^\d+$/.test(text)) {
      // A WhatsApp webhook `timestamp` is a string of epoch SECONDS. More than 12 digits is
      // almost certainly milliseconds; reading it as seconds would give a date tens of thousands
      // of years away and report the window as open forever, so it is refused.
      ms = text.length <= 12 ? Number(text) * 1000 : Number.NaN;
    } else if (text !== '') {
      ms = Date.parse(text);
    } else {
      ms = Number.NaN;
    }
  } else {
    ms = Number.NaN;
  }
  if (!Number.isFinite(ms) || Number.isNaN(new Date(ms).getTime())) {
    throw new MessageInputError([`${label} is not a valid date`]);
  }
  return ms;
}

/**
 * When the service window that started at the user's last message ends.
 * A number is epoch milliseconds; a string is an ISO date or a webhook timestamp (epoch seconds as
 * digits). End an ISO date in Z or an offset such as +03:00: without one, JavaScript reads it in the
 * time zone of the server. Throws MessageInputError for an invalid date.
 */
export function serviceWindowEndsAt(lastUserMessageAt: TimestampInput): Date {
  const end = new Date(toEpochMs(lastUserMessageAt, 'lastUserMessageAt') + SERVICE_WINDOW_MS);
  if (Number.isNaN(end.getTime())) throw new MessageInputError(['lastUserMessageAt is not a valid date']);
  return end;
}

/**
 * True while less than 24 hours have passed since the user's last message, so a free-form message
 * can be sent. At exactly 24 hours the window counts as closed. A last message dated in the future
 * (clock skew) counts as inside the window. The dates are read as in serviceWindowEndsAt, and `now`
 * defaults to the current time.
 * This is a local estimate; Meta's servers decide, and a send can still be refused.
 */
export function isWithinServiceWindow(lastUserMessageAt: TimestampInput, now: Date | number = Date.now()): boolean {
  const end = toEpochMs(lastUserMessageAt, 'lastUserMessageAt') + SERVICE_WINDOW_MS;
  const current = toEpochMs(now, 'now');
  return current < end;
}
