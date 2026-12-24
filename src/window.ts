import { types } from 'node:util';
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
  let ms = Number.NaN;
  if (types.isDate(value)) {
    ms = value.getTime();
  } else if (typeof value === 'number') {
    // In milliseconds these are days from 1970 to 1973. In seconds they are the times of today.
    if (value >= 1e9 && value < 1e11) throw new MessageInputError([`${label} is in seconds: multiply it by 1000`]);
    ms = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!/^\d+$/.test(text)) ms = Date.parse(text);
    // A WhatsApp webhook `timestamp` is a string of epoch SECONDS, which has 10 digits until the
    // year 2286. More digits are milliseconds, or a phone number passed by mistake. Read as seconds,
    // they would report the window as open forever.
    else if (text.length <= 10) ms = Number(text) * 1000;
  }
  // A number beyond the dates JavaScript can hold is not a time either.
  if (Number.isNaN(new Date(ms).getTime())) throw new MessageInputError([`${label} is not a valid date`]);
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
 * (clock skew) counts as inside the window, and one that is a day or more ahead is an error. The dates
 * are read as in serviceWindowEndsAt, and `now` defaults to the current time.
 * This is a local estimate; Meta's servers decide, and a send can still be refused.
 */
export function isWithinServiceWindow(lastUserMessageAt: TimestampInput, now: TimestampInput = Date.now()): boolean {
  const last = toEpochMs(lastUserMessageAt, 'lastUserMessageAt');
  const current = toEpochMs(now, 'now');
  // The two are swapped, or one is not a time, such as the index that filter() gives, and the window would never close.
  // Or the clock is a day behind.
  if (last - current >= SERVICE_WINDOW_MS) {
    const order = 'give the time of the last message first, and then the current time, each as a Date or in milliseconds. If you do, look at the values, and at the clock of this computer';
    throw new MessageInputError([`lastUserMessageAt is a day or more after now: ${order}`]);
  }
  return current < last + SERVICE_WINDOW_MS;
}
