import { RemoteShellProxy, WebSocketServerTransport } from "@wc-bindable/remote";
import type { ClientMessage, ServerTransport } from "@wc-bindable/remote";
import { verifyAuth0Token } from "./verifyAuth0Token.js";
import { extractTokenFromProtocol } from "./extractTokenFromProtocol.js";
import { createAuthConfigHandler } from "./createAuthConfigHandler.js";
import { base64UrlDecode, parseJwtPayload } from "../jwtPayload.js";
import { PROTOCOL_PREFIX } from "../protocolPrefix.js";
import { ERROR_PREFIX } from "../raiseError.js";
import {
  assertAllowedOrigins,
  assertDuration,
  assertExpParseFailurePolicy,
  assertMaxPayload,
  MAX_TIMER_MS,
} from "./validateOptions.js";
import type {
  AuthenticatedConnectionOptions,
  ExposeAuthConfigOptions,
  IWcBindable,
  UserContext,
} from "../types.js";

/**
 * `error.code` of the refusals this package sends to the client. A client
 * reads the first three as "this identity or token will not do, sign in
 * again"; every other refused refresh is worth a retry.
 */
const CODE_SUBJECT_MISMATCH = "AUTH0_GATE_TOKEN_SUBJECT_MISMATCH";
const CODE_ORGANIZATION_MISMATCH = "AUTH0_GATE_TOKEN_ORGANIZATION_MISMATCH";
const CODE_TOKEN_REJECTED = "AUTH0_GATE_TOKEN_REJECTED";
const CODE_FORBIDDEN = "AUTH0_GATE_FORBIDDEN";

/**
 * Messages kept while a token is being verified after the upgrade. A client
 * sends one `sync` and waits for the answer; more than a few before that is
 * not a client of this package.
 */
const MAX_EARLY_MESSAGES = 16;

/** Wraps a failure of the application's own `createCores` — not an auth failure. */
class SessionSetupError extends Error {}

/**
 * WebSocket-like interface accepted by `WebSocketServerTransport`.
 * Works with the `ws` library, Deno, and Node 22+ built-in WebSocket.
 */
interface WebSocketLike {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
  addEventListener?(type: string, listener: (...args: any[]) => void): void;
  on?(type: string, listener: (...args: any[]) => void): void;
}

/**
 * Observability event emitted by the connection handler.
 *
 * `auth:exp-parse-failure` fires when the JWT payload cannot be decoded
 * or lacks a numeric `exp` claim. What happens next depends on
 * `expParseFailurePolicy`:
 *
 * - `"allow"` (default): the connection proceeds, but server-side session
 *   expiry enforcement is effectively disabled for that connection
 *   (`sessionExpiresAt` falls back to `Infinity`). The event is the only
 *   signal — subscribe to log, alert, or close the socket imperatively.
 * - `"close"`: the connection is rejected.
 *   - On the initial handshake, `auth:exp-parse-failure` is followed by
 *     `auth:failure` and `handleConnection` throws; the caller
 *     (e.g. `createAuthenticatedWSS`) closes the socket with
 *     `1008 Unauthorized`. `createCores` is **not** called.
 *   - On in-band `auth:refresh`, the refresh is rejected with a `throw`
 *     response and `auth:refresh-failure`; the previously honoured
 *     deadline stays in effect and the connection closes at the
 *     original `exp + sessionGraceMs`.
 *
 * See `HandleConnectionOptions.expParseFailurePolicy` for the knob.
 *
 * `core:failure` fires when the application's own part of a connection
 * fails: `createCores` threw or returned something that cannot be served
 * (the connection is closed with `1011`, and `connection:close` follows),
 * or `onConnectionClose` threw.
 */
export interface AuthEvent {
  type:
    | "auth:success"
    | "auth:failure"
    | "auth:refresh"
    | "auth:refresh-failure"
    | "auth:exp-parse-failure"
    | "connection:open"
    | "connection:close"
    | "core:failure";
  user?: UserContext;
  error?: Error;
}

export interface HandleConnectionOptions {
  auth0Domain: string;
  auth0Audience: string;
  /**
   * JWT claim key used to read Auth0 RBAC roles. Forwarded to
   * `verifyAuth0Token` — see `VerifyTokenOptions.rolesClaim` for the
   * full rationale (Auth0's out-of-the-box RBAC emits roles as a
   * namespaced custom claim; setting this option lets deployments
   * using that default configuration surface roles in `UserContext`
   * instead of `UserContext.roles` always being empty).
   */
  rolesClaim?: string;
  createCores: (user: UserContext) => EventTarget;
  proxyOptions?: AuthenticatedConnectionOptions["proxyOptions"];
  /** See {@link AuthenticatedConnectionOptions.onConnectionClose}. */
  onConnectionClose?: AuthenticatedConnectionOptions["onConnectionClose"];
  /**
   * Observability hook — called for auth and connection lifecycle events.
   *
   * A hook that throws, or returns a promise that rejects, is reported with
   * `console.error` and otherwise ignored. It runs for connections that have
   * not authenticated yet, so letting its failure through would let anybody
   * who can reach the port take the process down.
   */
  onEvent?: (event: AuthEvent) => void;
  /**
   * Called after `auth:refresh` re-verifies a new token, before the
   * success response is sent to the client. Use this to propagate the
   * refreshed `UserContext` (e.g. updated permissions/roles) into the
   * Core returned by `createCores`.
   *
   * `createCores` returns a SINGLE `EventTarget` per connection — the
   * factory is named in the plural for historical reasons, but the
   * wire protocol binds one proxy per connection, so composing
   * multiple Cores is the caller's responsibility (typically behind a
   * facade `EventTarget` that fans out events). This hook receives
   * that one facade; if the facade owns multiple inner Cores, the
   * implementation is free to forward the refresh to each of them.
   *
   * May be sync or async. When async, the handler is awaited and the
   * commit only proceeds if it resolves; any rejection (or sync throw)
   * rolls back the refresh exactly like a sync failure — the client
   * receives `throw`, no session state advances, and an
   * `auth:refresh-failure` event fires.
   *
   * **Atomicity contract — caller responsibility.** Core mutations
   * inside `onTokenRefresh` MUST be performed atomically — typically
   * as the final action before return. The connection handler does
   * NOT roll back state changes the hook already pushed onto the wire
   * via `RemoteShellProxy` property events: if the hook mutates the
   * Core mid-execution and THEN throws/rejects, the partial update is
   * already observable by the client even though the server emits
   * `auth:refresh-failure` and replies with `throw`. To stay correct,
   * either (a) compute new state in locals first and assign to the
   * Core only at the end of the hook, or (b) wrap multi-step
   * mutations in transactional logic that the Core itself can roll
   * back on a subsequent failure signal.
   *
   * For the reference `UserCore`, pass `(core, user) => core.updateUser(user)`
   * — its `updateUser` is a single-call atomic update.
   */
  onTokenRefresh?: (core: EventTarget, user: UserContext) => void | Promise<void>;
  /**
   * Minimum interval (ms) between successful in-band `auth:refresh`
   * operations on a single connection. A refresh arriving within
   * `minRefreshIntervalMs` of the previous successful one is
   * rejected with `auth:refresh-failure` (`"Token refresh rate
   * limit exceeded"`) before token verification or the
   * `onTokenRefresh` hook runs. Set to `0` to disable.
   *
   * Default: 5000.
   */
  minRefreshIntervalMs?: number;
  /**
   * Optional pre-verified user context.
   *
   * Used by `createAuthenticatedWSS` to plumb the result of the
   * pre-handshake `verifyClient` hook through to `handleConnection`,
   * so that `handleConnection` does NOT re-run `verifyAuth0Token`
   * after the upgrade has already completed. When this is set the
   * client's `open` event is a true "server accepted the token"
   * signal — verification happened BEFORE the `101 Switching
   * Protocols` response — which is what keeps `token-changed`
   * subscribers and `getTokenExpiry()` from observing a token the
   * server never accepted.
   *
   * Direct callers of `handleConnection` that own their own HTTP
   * upgrade handling should pre-verify the token in the equivalent
   * of `verifyClient` and pass the result here; omitting it keeps
   * the legacy post-upgrade verification path for backwards
   * compatibility.
   */
  preVerifiedUser?: UserContext;
  /**
   * Grace period (ms) after token `exp` before the server forcefully
   * closes the connection. Set to 0 to disable server-side expiry
   * enforcement. Default: 60000 (60 seconds).
   */
  sessionGraceMs?: number;
  /**
   * Policy for handling JWT `exp` claim parse failures.
   *
   * - `"allow"` (default): parse failure falls back to `Infinity`, so
   *   server-side expiry enforcement is disabled **for that connection**.
   *   The failure is still observable via `auth:exp-parse-failure`.
   *   Preserves backward compatibility and lets operators decide policy
   *   out-of-band by subscribing to `onEvent`.
   * - `"close"`: parse failure rejects the connection.
   *   - **Initial handshake:** `auth:exp-parse-failure` is emitted,
   *     then `auth:failure` fires and `handleConnection` throws — the
   *     caller (e.g. `createAuthenticatedWSS`) closes the socket.
   *   - **In-band `auth:refresh`:** the refresh is rejected with a
   *     `throw` response and `auth:refresh-failure`. The previously
   *     honoured deadline stays in effect, so the connection still
   *     closes at the original expiry and never runs unbounded.
   *
   * Choose `"close"` for deployments that must guarantee bounded
   * session lifetime even when IdP claim shapes drift unexpectedly.
   */
  expParseFailurePolicy?: "allow" | "close";
}

export function _normalizeError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** Wrap `onEvent` so that its failures stay its own (see its JSDoc). */
function _safeObserver(onEvent: ((event: AuthEvent) => void) | undefined): (event: AuthEvent) => void {
  return (event) => {
    const report = (err: unknown): void => {
      console.error(`${ERROR_PREFIX} onEvent failed for "${event.type}":`, err);
    };
    try {
      const result = onEvent?.(event) as unknown;
      if (_isThenable(result)) result.then(undefined, report);
    } catch (err) {
      report(err);
    }
  };
}

function _isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === "function";
}

/**
 * Whether a failed verification is about the token itself, as opposed to a
 * JWKS endpoint that could not be reached. Only the former is final.
 */
function _isTokenRejection(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && (/^ERR_(JWT|JWS)_/.test(code) || code === "ERR_JWKS_NO_MATCHING_KEY");
}

/**
 * Commands that declare `requiresPermission` (SPEC-REMOTE §5.3.1).
 *
 * A declaration that names no usable permission is refused instead of
 * skipped: the author meant to protect the command.
 */
function _requiredPermissions(core: EventTarget): Map<string, string> {
  const declaration = (core.constructor as { wcBindable?: IWcBindable }).wcBindable;
  const required = new Map<string, string>();
  for (const command of declaration?.commands ?? []) {
    const permission: unknown = command.requiresPermission;
    if (permission === undefined) continue;
    if (typeof permission !== "string" || permission === "") {
      throw new Error(
        `${ERROR_PREFIX} command "${command.name}": \`requiresPermission\` must be a non-empty string.`,
      );
    }
    required.set(command.name, permission);
  }
  return required;
}

/**
 * Low-level primitive: verify the token from the protocol header,
 * construct the Core, and wrap it in a `RemoteShellProxy`.
 *
 * Intercepts `auth:refresh` commands at the transport layer before
 * they reach RemoteShellProxy, re-verifies the token, and updates
 * the session expiry without reconstructing Cores.
 *
 * Works with any WebSocket implementation — no dependency on `ws`.
 *
 * @returns The created `RemoteShellProxy` (useful for lifecycle management).
 */
export async function handleConnection(
  socket: WebSocketLike,
  protocolHeader: string | string[] | undefined,
  options: HandleConnectionOptions,
): Promise<RemoteShellProxy> {
  assertDuration("sessionGraceMs", options.sessionGraceMs);
  assertDuration("minRefreshIntervalMs", options.minRefreshIntervalMs);
  assertExpParseFailurePolicy(options.expParseFailurePolicy);
  const onEvent = _safeObserver(options.onEvent);
  const {
    sessionGraceMs = 60_000,
    expParseFailurePolicy = "allow",
    preVerifiedUser,
    minRefreshIntervalMs = 5_000,
  } = options;

  const token = extractTokenFromProtocol(protocolHeader);

  // Listen to the socket from the start. Without `preVerifiedUser` the
  // token is verified below while the connection is already open: the
  // client has sent its `sync` by then, and may have left again.
  // Attaching only after the verification lost that `sync` whenever the
  // JWKS had to be fetched first, and the client waited for its answer.
  const rawTransport: ServerTransport = new WebSocketServerTransport(socket as any);
  const earlyMessages: ClientMessage[] = [];
  let closedEarly = false;
  rawTransport.onClose?.(() => { closedEarly = true; });
  rawTransport.onMessage((message) => {
    if (earlyMessages.length < MAX_EARLY_MESSAGES) earlyMessages.push(message);
    else socket.close?.(1008, "Too many messages before authentication");
  });

  let user: UserContext;
  if (preVerifiedUser) {
    // Upstream (createAuthenticatedWSS' verifyClient) already ran
    // verifyAuth0Token BEFORE the upgrade response, so the handshake
    // we're now processing was ONLY allowed to reach this point
    // because the token verified cleanly. Skipping re-verification
    // closes the open→close race that otherwise leaks a token the
    // server has not yet accepted to `token-changed` / `getTokenExpiry`.
    user = preVerifiedUser;
  } else {
    try {
      user = await verifyAuth0Token(token, {
        domain: options.auth0Domain,
        audience: options.auth0Audience,
        rolesClaim: options.rolesClaim,
      });
    } catch (err) {
      rawTransport.dispose?.();
      onEvent({ type: "auth:failure", error: _normalizeError(err) });
      throw err;
    }
    if (closedEarly) {
      rawTransport.dispose?.();
      throw new Error(`${ERROR_PREFIX} The connection was closed while its token was being verified.`);
    }
  }

  // Parse initial token expiry BEFORE emitting auth:success /
  // connection:open and before calling createCores. Under
  // expParseFailurePolicy "close" a parse failure aborts the
  // handshake; doing the parse here avoids leaking the operator's
  // createCores side effects for a connection we're about to reject.
  let initialExpParseFailed = false;
  const initialExpiresAt = _getExpFromToken(token, sessionGraceMs, (e) => {
    initialExpParseFailed = true;
    onEvent(e);
  });

  if (initialExpParseFailed && expParseFailurePolicy === "close") {
    const err = new Error(
      `${ERROR_PREFIX} JWT exp claim unparseable under 'close' policy; rejecting connection.`,
    );
    rawTransport.dispose?.();
    onEvent({ type: "auth:failure", error: err });
    throw err;
  }

  onEvent({ type: "auth:success", user });
  onEvent({ type: "connection:open", user });

  const initialSub = user.sub;
  const initialOrgId = user.orgId;

  // A failure in here is the application's, not the client's. It used to
  // close the connection as "Unauthorized" and leave no trace anywhere.
  function failSetup(err: unknown): never {
    const error = _normalizeError(err);
    console.error(`${ERROR_PREFIX} createCores failed; closing the connection:`, error);
    onEvent({ type: "core:failure", user, error });
    onEvent({ type: "connection:close", user });
    rawTransport.dispose?.();
    throw Object.assign(new SessionSetupError(error.message), { cause: error });
  }

  let core: EventTarget;
  try {
    core = options.createCores(user);
    if (typeof (core as Partial<EventTarget> | null | undefined)?.addEventListener !== "function") {
      throw new Error(
        "createCores must return the Core itself (an EventTarget), synchronously; got " +
        `${_isThenable(core) ? "a Promise" : core === null ? "null" : typeof core}.`,
      );
    }
  } catch (err) {
    failSetup(err);
  }

  let requiredPermissions = new Map<string, string>();
  let disposed = false;

  function closeCore(): void {
    const report = (err: unknown): void => {
      const error = _normalizeError(err);
      console.error(`${ERROR_PREFIX} onConnectionClose failed:`, error);
      onEvent({ type: "core:failure", user, error });
    };
    try {
      const result = options.onConnectionClose?.(core, user) as unknown;
      if (_isThenable(result)) result.then(undefined, report);
    } catch (err) {
      report(err);
    }
  }

  let sessionExpiresAt = initialExpiresAt;

  // Set up session expiry timer
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleExpiryCheck() {
    // Always drop the previous timer BEFORE checking whether to schedule
    // a new one. Otherwise a transition from a finite `sessionExpiresAt`
    // to `Infinity` (e.g. `allow` policy + refresh with an unparseable
    // `exp`) would leave the old deadline's timer live, so the
    // connection would be closed with 4401 at the old deadline even
    // though the JSDoc contract for `allow` says enforcement is
    // effectively disabled after parse failure. Clearing first keeps
    // `sessionExpiresAt` the single source of truth for enforcement.
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    // A refresh hook can settle after the connection is gone; its rollback
    // must not arm a timer that nothing clears any more.
    if (disposed || sessionGraceMs === 0 || sessionExpiresAt === Infinity) return;
    const delay = Math.max(0, sessionExpiresAt - Date.now());
    if (delay > MAX_TIMER_MS) {
      // Auth0 issues tokens for up to 30 days; a timer holds less than 25.
      // Passed on as it is, the delay overflowed and the connection was
      // closed as expired right after it opened.
      expiryTimer = setTimeout(scheduleExpiryCheck, MAX_TIMER_MS);
      return;
    }
    expiryTimer = setTimeout(() => {
      socket.close?.(4401, "Session expired");
    }, delay);
  }

  scheduleExpiryCheck();

  // Serialise concurrent `auth:refresh` commands on the same connection.
  // The handler captures `oldExpiresAt = sessionExpiresAt` BEFORE awaiting
  // `onTokenRefresh`; a second refresh that interleaves the first one's
  // `await` would capture a transiently-written-then-rolled-back value as
  // its "previous deadline", producing inconsistent expiry / user /
  // onTokenRefresh ordering on failure. SPEC-REMOTE §3.4.1 does not
  // guarantee serialisation, and the client-side `refreshToken()` only
  // fires one at a time, so rejecting concurrent refreshes is the
  // simplest correct behaviour: clients that genuinely need parallel
  // refreshes can queue them themselves.
  let refreshInFlight = false;
  // Timestamp (ms epoch) of the last successfully-committed refresh on
  // this connection. Used together with `minRefreshIntervalMs` to
  // reject a flurry of `auth:refresh` commands that would otherwise
  // each run `verifyAuth0Token` + `onTokenRefresh` in tight succession
  // — a hostile or buggy client looping on refresh would otherwise
  // pin server CPU and JWKS network round-trips for no productive
  // work. `refreshInFlight` already serialises concurrent refreshes;
  // this gate adds a minimum gap BETWEEN them. 0 = initial value
  // (no prior refresh on this connection); the gate compares
  // `Date.now() - lastRefreshAt` so a 0 sentinel always passes the
  // first refresh through.
  let lastRefreshAt = 0;
  // One-shot visibility flag: warn the operator the first time an
  // `auth:refresh` arrives without an `onTokenRefresh` handler wired.
  // The refresh STILL succeeds (the new token is honoured for session
  // expiry purposes), but the per-connection Core's `UserContext` —
  // including any `permissions` / `roles` derived from the original
  // handshake token — does NOT update. Without this warning,
  // applications whose Core surfaces token-derived bindable state
  // would silently observe stale claims after every refresh. Latched
  // so a flurry of refreshes only emits the warn once per connection.
  let refreshNoHandlerWarned = false;

  // `rawTransport.send()` can throw synchronously once the peer has
  // already closed (e.g. `ws` throws on a CLOSING/CLOSED socket).
  // The refresh chain has no realistic recovery — the client is gone,
  // delivery cannot succeed — and an unguarded throw in the success
  // path would propagate into the chain's `.catch`, which would then
  // call send() a *second* time and either re-throw or emit a
  // protocol-violating duplicate response (a `throw` after a `return`
  // for the same id). The transport's own close path will fire the
  // server-side `dispose()` cycle and emit `connection:close`, so
  // swallowing here is safe and keeps the handler stable.
  //
  // Caveat: a blanket `try/catch {}` would also swallow logic bugs
  // (e.g. JSON serialisation failures from a non-cloneable object
  // accidentally added to a message payload). To keep these visible,
  // route any error encountered against a STILL-OPEN socket through
  // `onEvent` (or `console.warn` if no observer is wired). Closure
  // races — the common case — are silenced because the socket state
  // is no longer OPEN by the time we re-check.
  function _safeSend(message: any): void {
    try {
      rawTransport.send(message);
    } catch (sendErr) {
      // Re-read the socket's readyState lazily so we observe the
      // CLOSING / CLOSED transition that races send(). Some runtimes
      // (browser WebSocket, ws) expose `readyState` on the underlying
      // socket; treat its absence as "unknown — assume closure" so the
      // legacy swallow behaviour applies when state cannot be probed.
      const rs = (socket as { readyState?: number }).readyState;
      // ws + browser both define CLOSING=2, CLOSED=3.
      const isClosed = rs === undefined || rs === 2 || rs === 3;
      if (isClosed) return;
      const err = _normalizeError(sendErr);
      if (options.onEvent) {
        // Surface as a connection:close-shaped event would mislead
        // observers; the existing `auth:failure` slot is the closest
        // semantic match for "an outbound message could not be
        // delivered against an open socket". `onEvent` is the safe
        // wrapper, so a faulty observer cannot break the send path.
        onEvent({ type: "auth:failure", error: err });
      } else {
        console.warn(
          `${ERROR_PREFIX} createAuthenticatedWSS: send() failed against an open socket: ${err.message}`,
        );
      }
    }
  }

  let deliver: (message: ClientMessage) => void;

  const interceptingTransport: ServerTransport = {
    // Route every outbound message through `_safeSend` — not just the
    // refresh-path response. `rawTransport.send()` throws synchronously
    // once the peer has transitioned to CLOSING / CLOSED (ws library
    // behaviour), and the send paths that bypass the refresh interceptor
    // (RemoteShellProxy property-change pushes, normal `cmd` responses)
    // would otherwise propagate that throw into the RemoteShellProxy
    // event loop. After a fast client disconnect the proxy's "property
    // changed" notification races the socket close; an unguarded send
    // there surfaces as an `unhandledRejection` / `uncaughtException`
    // under Node and tears down the process. The transport's own close
    // path still fires `dispose()` and the `connection:close` event, so
    // swallowing the synchronous throw is safe and keeps the handler
    // stable regardless of how the proxy chooses to send.
    send: _safeSend,
    onMessage(handler) {
      deliver = (msg: any) => {
        // Intercept auth:refresh before it reaches RemoteShellProxy
        if (msg.type === "cmd" && msg.name === "auth:refresh") {
          // Validate the refresh argument BEFORE handing it to
          // `verifyAuth0Token`. The wire payload is untrusted — a
          // client could send a non-string (number, object) or empty
          // string; an unchecked cast would bubble a confusing jose
          // error through `auth:refresh-failure` instead of the
          // contract-named "Missing token argument" response.
          const rawArg = msg.args?.[0];
          const newToken = typeof rawArg === "string" ? rawArg : "";
          if (!newToken) {
            _safeSend({
              type: "throw",
              id: msg.id,
              error: { name: "Error", message: "Missing token argument" },
            });
            return;
          }
          // Reject concurrent refreshes rather than interleave their
          // rollback paths. See `refreshInFlight` declaration above for
          // the ordering hazard this avoids.
          if (refreshInFlight) {
            _safeSend({
              type: "throw",
              id: msg.id,
              error: {
                name: "Error",
                message: "Token refresh already in progress",
              },
            });
            return;
          }
          // Per-connection rate limit (SPEC-REMOTE §3.4.1 — defensive
          // depth against a client that loops on refresh). `refreshInFlight`
          // already serialises concurrent refreshes; this gate adds a
          // minimum gap BETWEEN them so a tight loop "refresh -> wait for
          // return -> refresh again" cannot sustain hot JWKS / CPU traffic
          // on the server. Reject BEFORE running `verifyAuth0Token` and
          // BEFORE flipping `refreshInFlight` to true — the rejection is a
          // pure protocol-level decision; no async work needs to happen and
          // a successful first refresh's deadline must not be touched by a
          // refused follow-up. `minRefreshIntervalMs <= 0` disables the
          // gate (legacy behaviour for tests / deployments that rely on
          // synthetic back-to-back refreshes).
          if (
            minRefreshIntervalMs > 0 &&
            lastRefreshAt > 0 &&
            Date.now() - lastRefreshAt < minRefreshIntervalMs
          ) {
            const remainingMs =
              minRefreshIntervalMs - (Date.now() - lastRefreshAt);
            const rateErr = new Error(
              `Token refresh rate limit exceeded; retry after ${remainingMs}ms`,
            );
            onEvent({ type: "auth:refresh-failure", error: rateErr });
            _safeSend({
              type: "throw",
              id: msg.id,
              error: { name: "Error", message: rateErr.message },
            });
            return;
          }
          refreshInFlight = true;
          verifyAuth0Token(newToken, {
            domain: options.auth0Domain,
            audience: options.auth0Audience,
            rolesClaim: options.rolesClaim,
          })
            .then(async (newUser) => {
              // The connection ended while the token was being verified.
              if (disposed) return;
              // The Core was built for one user in one organization. A token
              // of another organization is as foreign to it as a token of
              // another user, even though `sub` is the same.
              const mismatch = newUser.sub !== initialSub
                ? { message: "Token subject mismatch", code: CODE_SUBJECT_MISMATCH }
                : newUser.orgId !== initialOrgId
                  ? { message: "Token organization mismatch", code: CODE_ORGANIZATION_MISMATCH }
                  : null;
              if (mismatch) {
                onEvent({
                  type: "auth:refresh-failure",
                  error: new Error(mismatch.message),
                });
                // Send a structured `throw` response BEFORE closing the
                // socket so the client's `refreshToken()` promise rejects
                // with a specific "Token subject mismatch" message rather
                // than the generic "WebSocket closed before token refresh
                // completed" that the close handler would otherwise
                // synthesise. Without this, downstream code cannot
                // distinguish a subject-mismatch (a policy failure the
                // application might want to surface explicitly) from a
                // transport-level close triggered by network loss / server
                // restart. `_safeSend` swallows the case where the socket
                // is already CLOSING/CLOSED so the subsequent `close()`
                // remains the authoritative teardown step.
                _safeSend({
                  type: "throw",
                  id: msg.id,
                  error: { name: "Error", ...mismatch },
                });
                socket.close?.(4403, mismatch.message);
                return;
              }
              // Pre-extend the session expiry BEFORE awaiting the hook.
              // The token has already passed JWT verification and the sub
              // check, so it is provably acceptable; the hook only decides
              // whether to publish the new claims into the Core, not
              // whether the connection is allowed to live longer. Without
              // this pre-extension, a slow async hook (external I/O,
              // policy lookup) can be killed mid-execution by the old
              // expiry timer firing 4401 against a legitimate refresh.
              // On hook failure we roll the expiry back so the deadline
              // the server actually honoured still applies.
              const oldExpiresAt = sessionExpiresAt;
              let refreshExpParseFailed = false;
              sessionExpiresAt = _getExpFromToken(newToken, sessionGraceMs, (e) => {
                refreshExpParseFailed = true;
                onEvent(e);
              });

              if (refreshExpParseFailed && expParseFailurePolicy === "close") {
                // Reject the refresh and keep the previously honoured
                // deadline. We deliberately do NOT close the whole
                // socket here — the old deadline is finite and will
                // still fire because we `return` BEFORE calling
                // `scheduleExpiryCheck()`, so the original timer
                // scheduled at connection setup remains untouched.
                // That preserves the "no unbounded session" invariant
                // that `expParseFailurePolicy: "close"` is meant to
                // uphold, without tearing down a session that was
                // otherwise still legitimate up to its original exp.
                sessionExpiresAt = oldExpiresAt;
                onEvent({
                  type: "auth:refresh-failure",
                  error: new Error(
                    "JWT exp claim unparseable under 'close' policy; refresh rejected.",
                  ),
                });
                _safeSend({
                  type: "throw",
                  id: msg.id,
                  error: {
                    name: "Error",
                    message: "Token refresh failed: exp claim unparseable",
                  },
                });
                return;
              }

              scheduleExpiryCheck();

              // Run the hook as part of the commit path: if it throws
              // (sync) or rejects (async), the refreshed session must
              // NOT be applied, otherwise the connection silently moves
              // forward while the client thinks the refresh failed and
              // the Core stays stale. `await` covers both cases — sync
              // throws are converted to a rejected microtask by async,
              // and `await undefined` is a no-op when no hook is wired.
              if (!options.onTokenRefresh && !refreshNoHandlerWarned) {
                refreshNoHandlerWarned = true;
                console.warn(
                  `${ERROR_PREFIX} auth:refresh accepted without an \`onTokenRefresh\` handler. ` +
                  "Session expiry has been extended, but the per-connection Core's UserContext " +
                  "(permissions, roles, custom claims) is frozen at the initial handshake token. " +
                  "Wire `onTokenRefresh: (core, user) => core.updateUser(user)` (or equivalent) " +
                  "on createAuthenticatedWSS / handleConnection to propagate refreshed claims.",
                );
              }
              try {
                await options.onTokenRefresh?.(core, newUser);
              } catch (hookErr) {
                // Roll back the session expiry so the connection still
                // respects the previously honoured deadline, matching
                // the rollback of `user` / refresh event publication.
                sessionExpiresAt = oldExpiresAt;
                scheduleExpiryCheck();
                onEvent({
                  type: "auth:refresh-failure",
                  error: hookErr instanceof Error ? hookErr : new Error(String(hookErr)),
                });
                _safeSend({
                  type: "throw",
                  id: msg.id,
                  error: { name: "Error", message: "Token refresh hook failed" },
                });
                return;
              }
              // The connection ended while the hook was running.
              if (disposed) return;
              user = newUser;
              // sessionExpiresAt + timer are already at the new value.
              // Record the commit timestamp BEFORE sending the success
              // response so a client racing the response with another
              // `auth:refresh` (the `refreshInFlight` flag flips to
              // false in `.finally`, then the rate-limit gate runs)
              // observes the just-completed refresh's wall-clock time.
              // Only updated on the success path — a rolled-back hook
              // failure / sub mismatch / exp parse failure does NOT
              // count as a "successful" refresh and must not start the
              // rate-limit clock.
              lastRefreshAt = Date.now();
              onEvent({ type: "auth:refresh", user: newUser });
              _safeSend({ type: "return", id: msg.id, value: undefined });
            })
            .catch((err) => {
              if (disposed) return;
              onEvent({
                type: "auth:refresh-failure",
                error: _normalizeError(err),
              });
              _safeSend({
                type: "throw",
                id: msg.id,
                error: {
                  name: "Error",
                  message: "Token refresh failed",
                  ...(_isTokenRejection(err) ? { code: CODE_TOKEN_REJECTED } : {}),
                },
              });
            })
            .finally(() => {
              // Release the re-entrancy guard whether we committed, rolled
              // back, or failed verification. A subsequent `auth:refresh`
              // on the same connection starts fresh against the now-stable
              // `sessionExpiresAt` / `user` state.
              refreshInFlight = false;
            });
          return; // Do not forward to RemoteShellProxy
        }
        // Declarative authorization (SPEC-REMOTE §5.3.1). Checked against
        // `user`, which a successful `auth:refresh` replaces, so a
        // permission that was taken away stops working with the next
        // refresh whether or not `onTokenRefresh` is wired.
        const permission = msg.type === "cmd" ? requiredPermissions.get(msg.name) : undefined;
        if (permission !== undefined && !user.permissions.includes(permission)) {
          _safeSend({
            type: "throw",
            id: msg.id,
            error: {
              name: "ForbiddenError",
              message: `Missing permission: ${permission}`,
              code: CODE_FORBIDDEN,
            },
          });
          return; // Never reaches the Core
        }
        // Forward all other messages to the proxy
        handler(msg);
      };
      rawTransport.onMessage(deliver);
    },
    onClose: rawTransport.onClose?.bind(rawTransport),
    // Called once: `RemoteShellProxy.dispose()` guards against a second run.
    dispose() {
      disposed = true;
      if (expiryTimer !== null) clearTimeout(expiryTimer);
      onEvent({ type: "connection:close", user });
      rawTransport.dispose?.();
      closeCore();
    },
  };

  let shell: RemoteShellProxy;
  try {
    requiredPermissions = _requiredPermissions(core);
    shell = new RemoteShellProxy(core, interceptingTransport, options.proxyOptions);
  } catch (err) {
    // e.g. the Core's class declares no `static wcBindable`.
    disposed = true;
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    closeCore();
    failSetup(err);
  }
  for (const message of earlyMessages) deliver!(message);
  return shell;
}

/**
 * Extract `exp` from a JWT payload and add the configured grace period.
 *
 * Returns `Infinity` when the payload cannot be decoded or has no numeric
 * `exp` claim, and reports the failure through `onEvent` as
 * `auth:exp-parse-failure`. How the caller reacts to that event is
 * governed by `expParseFailurePolicy`: `"allow"` keeps the connection
 * alive with expiry enforcement effectively disabled, while `"close"`
 * rejects the initial handshake (and rejects in-band refreshes) — see
 * `HandleConnectionOptions.expParseFailurePolicy` and the `AuthEvent`
 * doc. The regression this observability hook prevents: before it was
 * wired up, any non-Node runtime without global `Buffer` would throw
 * inside the decoder, hit the catch, and disable expiry silently.
 *
 * The decoder is runtime-agnostic: `atob` (available in browsers, Deno,
 * Bun, Cloudflare Workers, and Node 16+) is preferred; `Buffer` is only
 * used as a fallback for older Node where `atob` is absent.
 */
function _getExpFromToken(
  token: string,
  graceMs: number,
  onEvent?: (event: AuthEvent) => void,
): number {
  // Compose `parseJwtPayload` so the segment-count / decode / JSON.parse /
  // null-or-primitive guard logic lives in a single place
  // (`src/jwtPayload.ts`). The wrapper here only adds the
  // `auth:exp-parse-failure` observability emission and the grace-period
  // arithmetic. The try/catch is preserved at the wrapper level — even
  // though `parseJwtPayload` already returns `null` on decode/parse
  // failure, we re-run a minimal decode in the failure branch to
  // surface the underlying error message (e.g. an `atob` polyfill that
  // throws a non-Error string), matching the legacy contract that
  // exposed the cause via `auth:exp-parse-failure.error.message`.
  try {
    const payload = parseJwtPayload(token);
    if (payload) {
      const exp = payload.exp;
      if (typeof exp === "number") {
        return exp * 1000 + graceMs;
      }
      onEvent?.({
        type: "auth:exp-parse-failure",
        error: new Error("JWT payload has no numeric `exp` claim"),
      });
      return Infinity;
    }
    // `parseJwtPayload` returned null without throwing — the token was
    // structurally broken (missing payload segment, non-object payload,
    // or a swallowed decode error). Re-run JSON.parse on the raw segment
    // to surface a meaningful error to the observer.
    const parts = token.split(".");
    if (parts.length < 2) {
      onEvent?.({
        type: "auth:exp-parse-failure",
        error: new Error("Invalid JWT format: missing payload segment"),
      });
      return Infinity;
    }
    // Rerun decode → JSON.parse so any thrown error propagates to the
    // catch below with its original message preserved. Reuses
    // `base64UrlDecode` from the shared jwtPayload module so the
    // decode behaviour stays identical to the happy path.
    //
    // The post-decode shape check (`decoded` not a plain object) is
    // the only structural failure mode `parseJwtPayload` swallows
    // silently — every other reason it returns `null` (decode throw,
    // JSON.parse throw) re-throws here and lands in the outer catch.
    // After this branch there is no remaining reachable case, so a
    // tail-emit was previously unreachable in practice and has been
    // removed; the outer `return Infinity` covers any control-flow
    // path that drops through.
    const decoded: unknown = JSON.parse(base64UrlDecode(parts[1]));
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      onEvent?.({
        type: "auth:exp-parse-failure",
        error: new Error("JWT payload is not an object"),
      });
      return Infinity;
    }
  } catch (err) {
    onEvent?.({
      type: "auth:exp-parse-failure",
      error: _normalizeError(err),
    });
  }
  return Infinity;
}


/**
 * Convenience factory that creates a `ws.WebSocketServer` with built-in
 * Auth0 token verification, Core construction, in-band refresh, and
 * session expiry enforcement.
 *
 * Requires the `ws` package as a peer dependency.
 *
 * **Server ownership — `port` vs `server`.**
 * Provide exactly one:
 * - `port`: the factory creates and owns an `http.Server` bound to that
 *   port (the classic standalone mode).
 * - `server`: the factory attaches to an existing `http.Server` /
 *   `https.Server` you own (ws `{ server }` mode). Use this to mount the
 *   WebSocket alongside your own HTTP routes (`/auth-config`, `/_shared/`,
 *   `/healthz`) on the same port. The pre-handshake `verifyClient` token
 *   check still runs — `{ server }` keeps the same security ordering as
 *   `{ port }` (only ws's `{ noServer }` mode skips `verifyClient`; if you
 *   need per-path WebSocket routing, drop to `handleConnection` + manual
 *   `handleUpgrade`). Passing both `port` and `server` throws.
 *
 * **`exposeAuthConfig`** (sugar, `port` mode only): when set, the factory
 * creates the `http.Server` itself, mounts a `GET {path}` endpoint that
 * serves the non-secret client config via `createAuthConfigHandler`, and
 * 426s every other path. Combining it with `server` throws — when you own
 * the server, mount `createAuthConfigHandler()` in your own request
 * handler instead (a second `request` listener would race yours).
 *
 * **`heartbeatMs`** (opt-in): when `> 0`, runs a WS-level ping/pong
 * keepalive across `wss.clients`, terminating any client that did not
 * pong since the previous tick. Defends against intermediaries with idle
 * timeouts (e.g. AWS ALB's 60s) silently dropping an otherwise-idle
 * authenticated session. Unset / `0` disables it (default — backward
 * compatible). Lives at the server level, not in `handleConnection`,
 * which stays transport-agnostic.
 *
 * **Token-refresh / Core user propagation contract.**
 * `createCores(user)` is invoked exactly ONCE per WebSocket connection,
 * with the `UserContext` derived from the initial handshake token.
 * Subsequent `auth:refresh` commands re-verify the token and update
 * the server-side `user` binding used for `auth:refresh` event
 * payloads and the `sub` consistency check — but the `EventTarget`
 * returned by `createCores` is NOT reconstructed and does NOT
 * automatically learn the refreshed claims. Any per-connection Core
 * state derived from `UserContext.permissions` / `UserContext.roles`
 * / custom claims is therefore **frozen at the initial token's
 * claims** unless `onTokenRefresh` is wired.
 *
 * Wire `onTokenRefresh: (core, user) => core.updateUser(user)` (for
 * the reference `UserCore`) whenever the Core surfaces
 * token-derived bindable state that can change across refreshes.
 * See SPEC-REMOTE §3.4.1 for the full contract and rollback
 * semantics.
 */
export async function createAuthenticatedWSS(
  options: AuthenticatedConnectionOptions & {
    port?: number;
    server?: import("node:http").Server | import("node:https").Server;
    onEvent?: (event: AuthEvent) => void;
    sessionGraceMs?: number;
    expParseFailurePolicy?: "allow" | "close";
    heartbeatMs?: number;
    exposeAuthConfig?: ExposeAuthConfigOptions;
  },
) {
  assertAllowedOrigins(options.allowedOrigins);
  assertMaxPayload(options.maxPayload);
  assertDuration("sessionGraceMs", options.sessionGraceMs);
  assertDuration("minRefreshIntervalMs", options.minRefreshIntervalMs);
  assertDuration("heartbeatMs", options.heartbeatMs, MAX_TIMER_MS);
  assertExpParseFailurePolicy(options.expParseFailurePolicy);
  const onEvent = _safeObserver(options.onEvent);

  const { WebSocketServer } = await import("ws");
  let attachedServer:
    | import("node:http").Server
    | import("node:https").Server
    | undefined;
  let ownedServer: import("node:http").Server | undefined;

  // `port` (factory owns an http.Server) and `server` (attach to one you
  // own) are mutually exclusive — passing both is ambiguous about which
  // port actually binds, so fail fast.
  if (options.server && options.port != null) {
    throw new Error(
      `${ERROR_PREFIX} createAuthenticatedWSS: pass either \`server\` or \`port\`, not both.`,
    );
  }
  // `exposeAuthConfig` mounts a config route on a server the factory
  // owns. When you bring your own `server` we must NOT attach a second
  // `request` listener (it would race yours and double-write `res`);
  // mount `createAuthConfigHandler()` in your own handler instead.
  if (options.server && options.exposeAuthConfig) {
    throw new Error(
      `${ERROR_PREFIX} createAuthenticatedWSS: \`exposeAuthConfig\` is only valid when the ` +
        "factory owns the HTTP server (use `port`, not `server`). When you provide your own " +
        "`server`, mount `createAuthConfigHandler()` inside your request handler instead.",
    );
  }

  // Plumb the pre-handshake Auth0 verify result to the connection
  // handler. A WeakMap keyed on the request avoids mutating the
  // HTTP IncomingMessage and lets GC reclaim entries if a request
  // never reaches the `connection` event (e.g. upgrade aborted).
  const preVerifiedUsers = new WeakMap<object, UserContext>();

  // 256 KiB default — see `AuthenticatedConnectionOptions.maxPayload`
  // in src/types.ts for the full rationale (sized for typical RPC
  // commands while still cutting `ws`'s permissive 100 MiB default
  // by ~400x).
  const maxPayload = options.maxPayload ?? 256 * 1024;

  const heartbeatMs = options.heartbeatMs ?? 0;

  const wssOptions: Record<string, unknown> = {
    maxPayload,
    handleProtocols(protocols: Set<string>) {
      for (const proto of protocols) {
        if (proto.startsWith(PROTOCOL_PREFIX)) {
          return proto;
        }
      }
      return false;
    },
    // Verify the Auth0 token (and origin) BEFORE the upgrade response
    // is sent. ws runs `verifyClient` synchronously with the upgrade
    // request: `cb(false, ...)` rejects with an HTTP error status
    // BEFORE `101 Switching Protocols`, so the client never sees an
    // `open` event for an unauthorized token. This closes the window
    // where `AuthShell.connect()` would commit the new token at `open`
    // only to learn via a 1008 close moments later that the server had
    // not actually accepted it — `token-changed` / `getTokenExpiry()`
    // subscribers no longer observe a token the server rejected.
    //
    // Origin check is inlined here so origin rejection is ALSO
    // pre-handshake; the legacy `on("connection")` origin check is
    // kept below as a defense-in-depth guard for direct users who
    // might bypass `verifyClient` via their own upgrade plumbing.
    verifyClient(info: { origin: string; secure: boolean; req: any }, cb: (result: boolean, code?: number, message?: string) => void): void {
      if (options.allowedOrigins && options.allowedOrigins.length > 0) {
        const origin = info.req.headers.origin;
        if (!origin || !options.allowedOrigins.includes(origin)) {
          onEvent({
            type: "auth:failure",
            error: new Error(`${ERROR_PREFIX} Forbidden origin: ${origin ?? "(none)"}`),
          });
          cb(false, 403, "Forbidden origin");
          return;
        }
      }
      const protocolHeader = info.req.headers["sec-websocket-protocol"];
      let token: string;
      try {
        token = extractTokenFromProtocol(protocolHeader);
      } catch (err) {
        onEvent({
          type: "auth:failure",
          error: _normalizeError(err),
        });
        cb(false, 401, "Unauthorized");
        return;
      }
      verifyAuth0Token(token, {
        domain: options.auth0Domain,
        audience: options.auth0Audience,
        rolesClaim: options.rolesClaim,
      })
        .then((user) => {
          preVerifiedUsers.set(info.req, user);
          cb(true);
        })
        .catch((err) => {
          onEvent({
            type: "auth:failure",
            error: _normalizeError(err),
          });
          cb(false, 401, "Unauthorized");
        });
    },
  };

  // Decide how the WebSocketServer binds. Three paths:
  //   - `server`: attach to the caller's http(s).Server (ws `{ server }`).
  //   - `exposeAuthConfig`: the factory creates its own http.Server,
  //     mounts the config route, 426s everything else, then attaches ws
  //     via `{ server }`. The server is started AFTER `new
  //     WebSocketServer` so the upgrade listener is in place before the
  //     first connection can arrive.
  //   - otherwise: classic `{ port }` mode (ws owns and listens).
  let startListening: (() => void) | undefined;
  if (options.server) {
    wssOptions.server = options.server;
    attachedServer = options.server;
  } else if (options.exposeAuthConfig) {
    const { createServer } = await import("node:http");
    const serveConfig = createAuthConfigHandler({
      domain: options.auth0Domain,
      audience: options.auth0Audience,
      clientId: options.exposeAuthConfig.clientId,
      remoteUrl: options.exposeAuthConfig.remoteUrl,
      path: options.exposeAuthConfig.path,
      cacheControl: options.exposeAuthConfig.cacheControl,
      extend: options.exposeAuthConfig.extend,
      allowedOrigins: options.allowedOrigins,
    });
    const ownServer = createServer((req, res) => {
      if (serveConfig(req, res)) return;
      const body = "Upgrade Required";
      res.writeHead(426, {
        "Content-Type": "text/plain",
        "Content-Length": String(body.length),
      });
      res.end(body);
    });
    ownedServer = ownServer;
    attachedServer = ownServer;
    wssOptions.server = ownServer;
    startListening = () => ownServer.listen(options.port);
  } else {
    wssOptions.port = options.port;
  }

  const wss = new WebSocketServer(wssOptions as any);

  if (ownedServer) {
    // `ws` treats `{ server }` as caller-owned and does not close it when
    // `wss.close()` runs. For the `exposeAuthConfig` sugar path the factory
    // created that http.Server itself, so close ownership needs to be wired
    // back explicitly to preserve parity with classic `{ port }` mode.
    let ownedServerClosed = false;
    ownedServer.once("close", () => {
      ownedServerClosed = true;
    });
    ownedServer.on("error", (err) => {
      (wss as { emit?: (event: string, error: Error) => void }).emit?.("error", err);
    });
    wss.on("close", () => {
      if (ownedServerClosed) return;
      ownedServer!.close((err) => {
        if (!err || (err as NodeJS.ErrnoException).code === "ERR_SERVER_NOT_RUNNING") return;
        (wss as { emit?: (event: string, error: Error) => void }).emit?.("error", err);
      });
    });
  }

  wss.on("connection", async (socket, req) => {
    // WS-level keepalive bookkeeping (opt-in via `heartbeatMs`). Mark
    // the socket alive on connect and on every pong; the interval below
    // terminates any socket still flagged dead at the next tick.
    if (heartbeatMs > 0) {
      (socket as { isAlive?: boolean }).isAlive = true;
      socket.on?.("pong", () => {
        (socket as { isAlive?: boolean }).isAlive = true;
      });
    }

    // Origin check retained as defense-in-depth. When verifyClient runs
    // (the normal path under this factory), a disallowed origin has
    // already been rejected pre-handshake, so this branch is a no-op.
    // Direct users that compose `WebSocketServer` differently still
    // get origin enforcement here.
    if (options.allowedOrigins && options.allowedOrigins.length > 0) {
      const origin = req.headers.origin;
      if (!origin || !options.allowedOrigins.includes(origin)) {
        socket.close(1008, "Forbidden origin");
        return;
      }
    }

    try {
      const preVerifiedUser = preVerifiedUsers.get(req);
      preVerifiedUsers.delete(req);
      await handleConnection(
        socket as unknown as WebSocketLike,
        req.headers["sec-websocket-protocol"],
        {
          auth0Domain: options.auth0Domain,
          auth0Audience: options.auth0Audience,
          rolesClaim: options.rolesClaim,
          createCores: options.createCores,
          proxyOptions: options.proxyOptions,
          onConnectionClose: options.onConnectionClose,
          onEvent: options.onEvent,
          onTokenRefresh: options.onTokenRefresh,
          sessionGraceMs: options.sessionGraceMs,
          expParseFailurePolicy: options.expParseFailurePolicy,
          minRefreshIntervalMs: options.minRefreshIntervalMs,
          preVerifiedUser,
        },
      );
    } catch (err) {
      // `1008` makes the client drop its token as refused. A Core that
      // could not be built says nothing about the token.
      if (err instanceof SessionSetupError) socket.close(1011, "Session setup failed");
      else socket.close(1008, "Unauthorized");
    }
  });

  // WS-level ping/pong heartbeat (opt-in). Neither `handleConnection` /
  // RemoteShellProxy nor `ws` runs a heartbeat by default, so an idle
  // authenticated session (no application traffic) can be silently
  // dropped by an intermediary with an idle timeout (AWS ALB defaults to
  // 60s) while the server keeps a half-open socket until OS-level TCP
  // keepalive notices (~2h). Ping every client each tick and terminate
  // any that did not pong since the previous one. `terminate()` fires the
  // socket's `close`, so handleConnection's teardown (and the
  // connection:close event) still runs. Lives here, not in
  // `handleConnection`, because it iterates `wss.clients` — a
  // server-level concept — keeping the per-connection handler
  // transport-agnostic.
  if (heartbeatMs > 0) {
    const heartbeat = setInterval(() => {
      for (const client of wss.clients as Set<{
        isAlive?: boolean;
        terminate: () => void;
        ping: () => void;
      }>) {
        if (client.isAlive === false) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, heartbeatMs);
    // Don't let the heartbeat timer alone keep the process alive.
    heartbeat.unref?.();
    const clearHeartbeat = () => clearInterval(heartbeat);
    wss.on("close", clearHeartbeat);
    attachedServer?.on?.("close", clearHeartbeat);
  }

  // For the `exposeAuthConfig` path, start listening only AFTER the
  // WebSocketServer has attached its upgrade handler to `ownServer`.
  startListening?.();

  return wss;
}
