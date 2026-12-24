// Checks that the messages share. Each adds what it finds to `issues`, so that all the problems of a message are reported together.
import { ConfigurationError } from './errors.js';

export function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The input itself, or an empty one when a JavaScript caller gave none, so that every check still runs. */
export function fieldsOf<T extends object>(input: T): T {
  return asRecord(input) === undefined ? ({} as T) : input;
}

/** The input of a message. Anything else in its place, such as its first field, is named before the fields that are missing then. */
export function inputOf<T extends object>(issues: string[], input: T): T {
  if (input && asRecord(input) === undefined) issues.push('the second argument must be an object with the fields of the message');
  return fieldsOf(input);
}

/**
 * sendText and sendTemplate take the options in their third argument, and the other methods with the fields of the
 * message. An option that is only in the other place is reported: a reply or an identity check would be lost
 * without a word.
 */
export function checkMisplacedOptions(issues: string[], elsewhere: unknown, options: object, place: string): void {
  for (const name of ['replyTo', 'callbackData', 'identityKeyHash']) {
    const isThere = (source: unknown): boolean => (asRecord(source)?.[name] ?? undefined) !== undefined;
    if (isThere(elsewhere) && !isThere(options)) issues.push(`${name} goes in the ${place}`);
  }
}

/**
 * The options of a call. Anything else in their place, such as a message id, is reported, because it would be
 * ignored without a word. But null, false and '' mean no options: `condition && { ... }` gives them.
 */
export function optionsOf<T extends object>(issues: string[], opts: T): T {
  if (opts && asRecord(opts) === undefined) issues.push('the options must be an object');
  return fieldsOf(opts);
}

/** The entries of a list. A hole in it becomes undefined, so that it is checked like the others. */
export function entriesOf<T>(list: readonly T[] | undefined): (T | undefined)[] {
  return Array.isArray(list) ? Array.from<T>(list) : [];
}

/** The entries of a list that must have 1 to `max` of them. */
export function requiredEntriesOf<T>(issues: string[], label: string, list: readonly T[] | undefined, max: number): (T | undefined)[] {
  const entries = entriesOf(list);
  if (list && !Array.isArray(list)) issues.push(`${label} must be a list`);
  else if (entries.length < 1 || entries.length > max) issues.push(`${label} must have 1 to ${max} entries, got ${entries.length}`);
  return entries;
}

/** `seen` holds each value with the entry that had it first. Blank values are reported elsewhere. */
export function checkNotRepeated(issues: string[], seen: Map<string, string>, entry: string, field: string, value: unknown): void {
  if (isBlank(value)) return;
  const first = seen.get(value as string);
  if (first === undefined) seen.set(value as string, entry);
  else issues.push(`${entry} ${field} is used twice (${first} has it too)`);
}

/**
 * The docs do not say how "characters" are counted. UTF-16 code units are never fewer than code
 * points, so counting them cannot let a message through that is over the limit by either measure
 * (an emoji outside the BMP counts as 2).
 */
function checkLength(issues: string[], label: string, value: string, max: number): void {
  if (value.length > max) issues.push(`${label} is ${value.length} characters, the maximum is ${max}`);
}

function isOtherThanText(value: unknown): boolean {
  return value !== undefined && value !== null && typeof value !== 'string';
}

/** Leave out `max` where Meta documents no limit. */
export function checkRequiredText(issues: string[], label: string, value: unknown, max = Infinity): void {
  if (isOtherThanText(value)) issues.push(`${label} must be a string`);
  else if (isBlank(value)) issues.push(`${label} is required`);
  else checkLength(issues, label, value as string, max);
}

/** Refuses a setting that is missing or blank, or not a text, such as a number, or a promise that was not awaited. */
export function checkSetting(name: string, value: unknown, missing = 'is required'): asserts value is string {
  if (isOtherThanText(value)) throw new ConfigurationError(`${name} must be a string`);
  if (isBlank(value)) throw new ConfigurationError(`${name} ${missing}`);
}

export function checkOptionalText(issues: string[], label: string, value: unknown, max = Infinity): void {
  if (value === undefined) return;
  if (typeof value !== 'string') issues.push(`${label} must be a string`);
  else if (value.trim() === '') issues.push(`${label} must not be empty (leave it out instead)`);
  else checkLength(issues, label, value, max);
}
