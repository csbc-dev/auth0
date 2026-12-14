/**
 * Package-identifying prefix for every Error thrown by auth0-gate.
 * Exported so downstream integrators (and tests) can match on it
 * without hard-coding the string in multiple places; the build
 * pipeline can also swap it at bundle time for forks / renames.
 */
export const ERROR_PREFIX = "[@csbc-dev/auth0]";

/**
 * Sentinel property attached to Connection Ownership violations
 * (SPEC-REMOTE §3.7). `AuthSession` preserves a standing ownership
 * error across auto-restarts triggered by framework attribute
 * re-stamps, and this sentinel is the stable identifier used for
 * that check — previously the code relied on a message-substring
 * match (`message.includes("§3.7")`) which would silently break if
 * the wording ever drifted. Using a non-enumerable symbol-ish
 * property keeps it out of serialisation paths while still being
 * instance-checkable via `isOwnershipError()`.
 */
export const OWNERSHIP_ERROR_MARKER = "_authOwnership" as const;

export function raiseError(message: string): never {
  throw new Error(`${ERROR_PREFIX} ${message}`);
}

/**
 * Throw for a token the Auth0 SDK could not issue. The SDK's own error
 * travels along as `cause`, and its OAuth / OIDC code (`login_required`,
 * `invalid_grant`, ...) as `error`, so that a caller of `connect()` /
 * `reconnect()` / `refreshToken()` can tell "sign in again" from a
 * failure worth retrying without reading `authEl.error` on the side.
 */
export function raiseTokenError(message: string, cause: unknown): never {
  const err = new Error(`${ERROR_PREFIX} ${message}`);
  // Not the `new Error(message, { cause })` form: the package targets ES2020.
  if (cause) Object.defineProperty(err, "cause", { value: cause, writable: true, configurable: true });
  const code = (cause as { error?: unknown } | null | undefined)?.error;
  if (typeof code === "string") Object.assign(err, { error: code });
  throw err;
}

/**
 * Throw a Connection Ownership violation (SPEC-REMOTE §3.7) error
 * tagged with `OWNERSHIP_ERROR_MARKER` so callers can identify it
 * without relying on brittle message-substring matching.
 */
export function raiseOwnershipError(message: string): never {
  const err = new Error(`${ERROR_PREFIX} ${message}`);
  (err as unknown as Record<string, boolean>)[OWNERSHIP_ERROR_MARKER] = true;
  throw err;
}

/** Narrow an unknown value to an ownership-violation Error. */
export function isOwnershipError(value: unknown): value is Error {
  return (
    value instanceof Error &&
    (value as unknown as Record<string, unknown>)[OWNERSHIP_ERROR_MARKER] === true
  );
}
