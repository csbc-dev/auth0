import { ERROR_PREFIX } from "../raiseError.js";

/** The longest delay a timer takes. Beyond it, Node fires after 1 ms instead. */
export const MAX_TIMER_MS = 2_147_483_647;

function fail(name: string, requirement: string, value: unknown): never {
  // JSON turns `NaN` into "null".
  const got = typeof value === "number" ? String(value) : JSON.stringify(value);
  throw new Error(`${ERROR_PREFIX} \`${name}\` must be ${requirement}; got ${got}.`);
}

/**
 * Durations are checked because every bad value used to pass silently, and
 * mostly towards the permissive side: `NaN` (an environment variable that is
 * not set) switched the refresh rate limit off and closed every connection as
 * expired, a negative grace period switched the expiry check off.
 */
export function assertDuration(name: string, value: unknown, max = Infinity): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !(value >= 0) || value > max) {
    fail(name, `a number of milliseconds >= 0${max === Infinity ? "" : ` and <= ${max}`}`, value);
  }
}

/** `ws` reads `0` and `NaN` as "no limit". */
export function assertMaxPayload(value: unknown): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || (value as number) < 1) fail("maxPayload", "a positive integer (bytes)", value);
}

/** Anything but `"close"` used to behave like `"allow"`, a typo included. */
export function assertExpParseFailurePolicy(value: unknown): void {
  if (value === undefined || value === "allow" || value === "close") return;
  fail("expParseFailurePolicy", '"allow" or "close"', value);
}

/**
 * An empty list used to accept every origin, and so did a string for each
 * origin that is a substring of it (`String.prototype.includes`). An empty
 * list is most often a missing environment variable, so it is refused rather
 * than read as either extreme.
 */
export function assertAllowedOrigins(value: unknown, allowEmpty = false): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((origin) => typeof origin !== "string")) {
    fail("allowedOrigins", "an array of origin strings", value);
  }
  if (value.length === 0 && !allowEmpty) {
    fail("allowedOrigins", "a non-empty array (leave the option out to accept any origin)", value);
  }
}
