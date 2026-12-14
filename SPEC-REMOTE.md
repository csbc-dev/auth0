# auth0-gate Remote CSBC Specification

## 1. Overview

Adapt `auth0-gate` to the remote **CSBC (Core/Shell Bindable Component)** architecture. Map the inherent two-layer structure of the Auth0 authentication flow — **"browser-dependent parts"** and **"server-completable parts"** — precisely onto the remote CSBC **Shell/Core boundary**.

### Design Principles

- **Shell (browser)**: Auth0 SPA SDK calls, redirect navigation, token acquisition, login UI control
- **Core (server)**: Token verification, user context retention, permission/role evaluation, session management
- **Junction points**: Access token handoff at the WebSocket handshake, plus in-band `auth:refresh` messages on the existing connection (§3.4.1). No application-level frame carries the token.

### Fundamental Difference from s3-uploader

s3-uploader follows the pattern "Shell connects to Core and delegates operations." The Shell acts as a proxy for the Core and subscribes to Core property changes.

auth0-gate remote follows the pattern **"Cores are constructed only after authentication succeeds."** The Auth0 Shell functions as a **gatekeeper** to other Cores, responsible for establishing an authenticated WebSocket connection. The Core itself contains no authentication logic — **it already holds an authenticated user context at the time of construction**.

---

## 2. Architecture

### 2.1 System Diagram

```
┌─────────────────────────────────────────────────────┐
│                  BROWSER (Shell side)                 │
│                                                       │
│  ┌───────────┐    ┌──────────────────┐               │
│  │ Auth0 SPA │    │  AuthShell       │               │
│  │   SDK     │◄──►│  (EventTarget)   │               │
│  └───────────┘    │                  │               │
│                   │  - authenticated │               │
│                   │  - user          │               │
│                   │  - loading       │               │
│                   │  - error         │               │
│                   │  - connected     │               │
│                   └───────┬──────────┘               │
│                           │ token                     │
│                           ▼                           │
│                   ┌──────────────────┐               │
│                   │  WebSocket       │               │
│                   │  (bearer.{token})│               │
│                   └───────┬──────────┘               │
│                           │                           │
│  ┌────────────────────────┼─────────────────────┐    │
│  │ RemoteCoreProxy(s)     │                     │    │
│  │                        │                     │    │
│  │  proxy.currentUser ◄───┘ (available after    │    │
│  │  proxy.permissions       sync)               │    │
│  │  proxy.someBusinessProp                      │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────────────┬───────────────────────────┘
                           │ wss://
                           ▼
┌──────────────────────────────────────────────────────┐
│                  SERVER (Core side)                    │
│                                                       │
│  ┌──────────────────────────────────────────────┐    │
│  │  Connection Handler                           │    │
│  │  1. Extract token (Sec-WebSocket-Protocol)    │    │
│  │  2. Verify JWT (jose / JWKS)                  │    │
│  │  3. Build UserContext                         │    │
│  │  4. Instantiate Cores (inject user)           │    │
│  │  5. Wrap with RemoteShellProxy                │    │
│  └──────────────────────────────────────────────┘    │
│                                                       │
│  ┌─────────────┐  ┌─────────────┐  ┌────────────┐   │
│  │  UserCore    │  │  S3Core     │  │ OtherCore  │   │
│  │  (user ctx)  │  │  (user ctx) │  │ (user ctx) │   │
│  └─────────────┘  └─────────────┘  └────────────┘   │
│         ▲                ▲                ▲           │
│         └────────────────┼────────────────┘           │
│                    AppCore (aggregate)                 │
│                          ▲                            │
│                   RemoteShellProxy                    │
└──────────────────────────────────────────────────────┘
```

### 2.2 State Transitions

```
[Unauthenticated] ──login()──► [Auth0 Redirect] ──callback──► [Token Acquired]
    │                                                               │
    │                                                               ▼
    │                                                      [WebSocket Connect]
    │                                                      (token verified)
    │                                                               │
    │                                                               ▼
    │                                                      [Core Build & Sync]
    │                                                               │
    │                                                               ▼
    ◄──────────── logout() ◄──────────────────────── [Authenticated & Operable]
                                                           │        ▲
                                                           │        │
                                                      token expired  │
                                                           │        │
                                                           ▼        │
                                                   [refreshToken]   │
                                                           │        │
                                                           ▼        │
                                                    [reconnect()] ──┘
```

---

## 3. Shell Side Specification

### 3.1 AuthShell Class

A thin wrapper around the Auth0 SPA SDK that exposes state via the wc-bindable protocol.
Retains the browser-dependent parts of the local `AuthCore` while adding **remote connection establishment** as a responsibility.

```typescript
export class AuthShell extends EventTarget {
  static wcBindable: IWcBindable = {
    protocol: "wc-bindable",
    version: 1,
    properties: [
      { name: "authenticated", event: "auth0-gate:authenticated-changed" },
      { name: "user",          event: "auth0-gate:user-changed" },
      { name: "loading",       event: "auth0-gate:loading-changed" },
      { name: "error",         event: "auth0-gate:error" },
      { name: "connected",     event: "auth0-gate:connected-changed" },
    ],
  };
}
```

#### Properties

| Property        | Type                    | Description                                    |
|----------------|-------------------------|------------------------------------------------|
| `authenticated`| `boolean`               | Authentication state from Auth0                |
| `user`         | `AuthUser \| null`      | User profile retrieved from Auth0              |
| `loading`      | `boolean`               | Authentication in progress flag                |
| `error`        | `AuthError \| null`     | Most recent error                              |
| `connected`    | `boolean`               | WebSocket connection is open (transport layer ready) |

> **Note**: In remote mode the element's `token` property (JS getter) returns `null` and `getToken()` throws. The token is held only within the browser and is sent on the wire only at the WebSocket handshake and during in-band `auth:refresh` (§3.4.1) — application-level frames never carry it, and the element's own surface does not hand it out (the raw SDK client behind `authEl.client` does; see §9.0). This minimizes the risk of token leakage via framework state or XSS-readable properties. (In local mode `token` / `getToken()` remain reachable so applications can attach `Authorization: Bearer` headers; see `README-LOCAL.md`.)

#### Semantics of `connected`

`connected` reflects the **transport-layer** state: it becomes `true` when the WebSocket `open` event fires (i.e., the TCP + TLS handshake and the HTTP Upgrade have completed), and returns to `false` when the WebSocket `close` event fires.

This is a deliberate choice. AuthShell is a **gatekeeper**, not a proxy — it does not own a `RemoteCoreProxy` and therefore cannot observe the application-level sync exchange. The three stages of readiness are:

| Stage | What happened | Who knows | Signal |
|-------|---------------|-----------|--------|
| 1. WebSocket open | TCP/TLS + HTTP Upgrade completed | **AuthShell** | `connected = true` |
| 2. Token verified, Core built | Server accepted the token, constructed Cores, sent sync response | **RemoteCoreProxy** | Sync callback fires; proxy properties populated |
| 3. UI bindable | Application called `createRemoteCoreProxy()` + `bind()` | **Application** | Application-specific |

**Recommendation for application code:** Do not use `connected` alone to gate UI rendering. Instead, wait for the proxy's sync to complete before showing the authenticated view. A typical pattern:

```typescript
const transport = await authShell.connect(url);
// connected=true fires here (stage 1)

const proxy = createRemoteCoreProxy(AppCore.wcBindable, transport);
// stage 2 happens asynchronously inside the proxy

bind(proxy, (name, value) => {
  // First callback batch = sync response (stage 2 complete)
  // Safe to render UI now (stage 3)
});
```

`<auth0-gate>` itself does **not** auto-connect — `connect()` must be invoked by someone. The two supported ways are described in §3.7 "Connection Ownership"; in either case `connected=true` emits after the WebSocket opens, and the application must still wait for the proxy sync to complete before rendering Core-dependent UI.

#### Commands

| Command               | Arguments                      | Return Type              | Description                                     |
|-----------------------|--------------------------------|--------------------------|-------------------------------------------------|
| `initialize(options)` | `AuthShellOptions`             | `Promise<void>`          | Initialize Auth0 client + handle callback       |
| `login(options?)`     | `LoginOptions?`                | `Promise<void>`          | Redirect to Auth0 login page                    |
| `loginWithPopup(options?)` | `LoginOptions?`           | `Promise<void>`          | Login via popup window                          |
| `logout(options?)`    | `LogoutOptions?`               | `Promise<void>`          | Logout + close WebSocket                        |
| `connect(url)`        | `string`                       | `Promise<ClientTransport>` | Establish authenticated WebSocket connection  |
| `reconnect()`         | none                           | `Promise<ClientTransport>` | Refresh token and establish new connection     |
| `refreshToken()`      | none                           | `Promise<void>`          | In-band refresh over the existing WebSocket     |
| `getTokenExpiry()`    | none                           | `number \| null`         | Current token's `exp` in ms epoch (no token material exposed) |
| `disconnect()`        | none                           | `void`                   | Close the WebSocket without logging out. Synchronous. `<auth0-gate>` calls it when it leaves the DOM and does not expose it |

JS-only accessors, not part of `wcBindable`: `closeInfo` (§3.4.3), and `appState` — what `login({ appState })` was given, after the redirect callback returned it.

### 3.2 AuthShellOptions (initialize argument)

```typescript
interface AuthShellOptions {
  /** Auth0 tenant domain */
  domain: string;
  /** Auth0 application Client ID */
  clientId: string;
  /**
   * Auth0 API identifier (audience for the access token).
   *
   * Optional at the type level so purely local integrations (no API
   * backend, no remote WebSocket, no RBAC claim consumption) can omit
   * it. **Effectively required** in three cases:
   *   (a) application code attaches `Authorization: Bearer` headers to
   *       a backend API,
   *   (b) `mode: "remote"` — the server's `verifyAuth0Token` enforces
   *       an `aud` match, so a missing audience makes
   *       `AuthShell.connect()` reject before the handshake is even
   *       attempted,
   *   (c) application code reads Auth0 RBAC `permissions` / `roles`
   *       claims from the access token.
   */
  audience?: string;
  /** OAuth scope (default: "openid profile email") */
  scope?: string;
  /** Redirect URI after login. No default: when omitted, `redirect_uri` is not sent to Auth0 */
  redirectUri?: string;
  /** Cache location (default: "memory") */
  cacheLocation?: "memory" | "localstorage";
  /** Whether to use Refresh Tokens (default: true — recommended) */
  useRefreshTokens?: boolean;
  /**
   * Deployment mode (default: `"local"`).
   *
   * - `"local"`: Auth0-only. `.token` / `getToken()` are JS-reachable so
   *   the application can attach `Authorization: Bearer` headers.
   * - `"remote"`: access token is held inside AuthShell and sent on the
   *   wire only at the WebSocket handshake and during in-band
   *   `auth:refresh`. `.token` returns `null`, `getToken()` throws.
   *
   * See the note below for why `audience` is required in remote mode.
   */
  mode?: "local" | "remote";
}
```

> **Note**: In `mode: "remote"` the `audience` field is effectively
> required. `AuthShell.connect()` / `reconnect()` reject when it is
> missing, before anything is opened: the server would refuse the
> handshake on `aud` mismatch, and a browser does not tell a page why a
> handshake was refused (§3.4.3).

### 3.3 connect() Detailed Specification

`connect()` establishes an authenticated WebSocket connection.

```typescript
async connect(url: string): Promise<ClientTransport> {
  // 1. Obtain access token from Auth0 SPA SDK (fetch-then-commit: the
  //    token is published to AuthCore only after the server accepts it
  //    via the WebSocket handshake — see §3.4 for the invariant).
  const token = await this._core.fetchToken();
  if (!token) raiseError("Failed to obtain access token.");

  this._closeWebSocket();

  // 2. Open WebSocket with token in Sec-WebSocket-Protocol.
  //    Store `_ws` and `_url` — refreshToken() (§3.4.1) and reconnect()
  //    (§3.4.2) both depend on these being set.
  this._url = url;
  const ws = new WebSocket(url, [`auth0-gate.bearer.${token}`]);
  this._ws = ws;

  // 3. Track close events up front (covers failure paths too)
  ws.addEventListener("close", () => {
    if (this._ws === ws) this._setConnected(false);
  });

  // 4. Wait for the transport to actually be ready.
  //    `connected` reflects the WebSocket `open` event (§3.1) — it must
  //    NOT be set true on construction, otherwise subscribers observe
  //    a window in which `connected === true` while no bytes can flow.
  try {
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => {
        reject(new Error(`[@csbc-dev/auth0] WebSocket connection failed: ${url}`));
      }, { once: true });
    });
  } catch (err) {
    this._setConnected(false);
    throw err;
  }

  // 5. Server accepted the token at handshake — safe to commit and
  //    publish connected=true. Wrap the raw WebSocket in an
  //    InterceptingClientTransport (§3.3.1) so refreshToken() can hook
  //    id-keyed response interception on the same transport.
  this._core.commitToken(token);
  this._setConnected(true);
  return this._createTransport(ws);
}
```

**Token transmission method**: Uses the `Sec-WebSocket-Protocol` subprotocol header.

- Format: `auth0-gate.bearer.{JWT}`
- Reason: The browser WebSocket API cannot attach arbitrary HTTP headers (`Authorization`)
- The server must echo back the same value in the `Sec-WebSocket-Protocol` response header

**Alternative methods (not recommended)**:
- Query parameter `?token=...` — risk of URL being logged
- First message after connection — socket is open before verification

#### 3.3.1 The returned `ClientTransport` is `InterceptingClientTransport`

`connect()` and `reconnect()` MUST NOT return a bare `WebSocketClientTransport`. They wrap the WebSocket in an `InterceptingClientTransport` — the `ClientTransport` the application receives is the same object `AuthShell` holds as `this._transport`, which is a load-bearing prerequisite for `refreshToken()` (§3.4.1).

`InterceptingClientTransport` behaves identically to `WebSocketClientTransport` for the application (`send`, `onMessage`, `onClose`, `dispose`) but additionally exposes `interceptResponse(id, handler)`: an id-keyed, one-shot response interceptor. When a `return` / `throw` frame with the registered id arrives, the interceptor consumes it and the application-level `onMessage` handler is NOT invoked for that frame. `AuthShell` uses this to consume its own `auth:refresh` reply without leaking it to the `RemoteCoreProxy`.

```typescript
// AuthShell-internal helper — single point where the transport is created
// and saved. Both connect() and reconnect() funnel through this.
private _createTransport(ws: WebSocket): InterceptingClientTransport {
  const transport = new InterceptingClientTransport(ws);
  this._transport = transport;
  return transport;
}

// The interceptor API added on top of WebSocketClientTransport.
class InterceptingClientTransport implements ClientTransport {
  // ... send / onMessage / onClose / dispose delegate to WebSocketClientTransport

  interceptResponse(
    id: string,
    handler: (message: { type: "return" | "throw"; id: string; /* ... */ }) => void,
  ): () => void {
    // Register id-keyed one-shot interceptor. Returns a release function
    // that unregisters it (used by refreshToken's cleanup path).
  }
}
```

Implementations MAY expose `InterceptingClientTransport` publicly or keep it internal — only the invariant "the transport returned by `connect()` / `reconnect()` is the same object stored in `this._transport`, and it supports `interceptResponse()`" is required. The reference implementation keeps it internal.

### 3.4 Token Refresh Strategies

Access tokens expire (typically 300–900 seconds). Two strategies exist for keeping the session alive without losing Core state.

#### 3.4.1 Strategy A: In-Band Refresh (Recommended)

The WebSocket connection stays open. The client periodically obtains a fresh token from Auth0 and sends it to the server over the **existing** connection as a protocol-level command. The server re-verifies the token and updates the session's expiry without reconstructing Cores.

**Why this is preferred:**
- **Core instance is continuous.** No destruction, no reconstruction. An in-flight upload, a streaming AI response, or a multi-step wizard all survive the refresh.
- **No in-flight command loss.** Pending `invoke()` / `setWithAck()` calls are unaffected.
- **No UI flicker from reconnection.** `bind()` subscribers only see property changes that the refreshed claims explicitly imply (see `onTokenRefresh` below); application-layer state is otherwise untouched.

**Shell side:**

`AuthShell` is a gatekeeper and does **not** own a `RemoteCoreProxy` (§3.1). It therefore cannot and must not go through `proxy.invoke(...)`. Instead, the transport `AuthShell` returns from `connect()` / `reconnect()` is an `InterceptingClientTransport` (§3.3.1), which wraps the WebSocket: the proxy uses it as its normal `ClientTransport`, and `AuthShell` additionally registers a one-shot, id-keyed **response interceptor** for `auth:refresh` via the same object it retained as `this._transport`. When the matching `return` / `throw` frame arrives, the interceptor consumes it and the proxy's `onMessage` handler is **never called for that frame**, so the proxy's unknown-id warning is not triggered.

Two invariants of this code are load-bearing — copy them as-is:

1. The new token is fetched via `_core.fetchFreshToken()` so it is **not** committed to `AuthCore` until the server returns success (otherwise `getTokenExpiry()` would advance ahead of the session the server actually enforces).
2. The cleanup runs on every exit path — server reply, socket close, socket error, timeout, **and** synchronous `transport.send` failure — so the timer and the response interceptor never outlive the request.

```typescript
async refreshToken(): Promise<void> {
  const token = await this._core.fetchFreshToken();
  if (!token) raiseError("Failed to refresh access token.");

  const id = `auth-refresh-${nextId++}`;
  const ws = this._ws;
  const transport = this._transport; // InterceptingClientTransport retained by connect()/reconnect(), see §3.3.1

  await new Promise<void>((resolve, reject) => {
    let releaseIntercept = () => {};
    const cleanup = () => {
      clearTimeout(timer);
      releaseIntercept();
      ws.removeEventListener("close", onClose);
      ws.removeEventListener("error", onError);
    };

    const onResponse = (msg: { type: "return" | "throw"; error?: { message?: string } }) => {
      cleanup();
      if (msg.type === "return") resolve();
      else reject(new Error(msg.error?.message ?? "Token refresh failed"));
    };
    const onClose = () => { cleanup(); reject(new Error("WebSocket closed before token refresh completed")); };
    const onError = () => { cleanup(); reject(new Error("WebSocket error during token refresh")); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("Token refresh timed out")); }, 30_000);

    // Register the id-keyed interceptor BEFORE sending so the response cannot race past us.
    releaseIntercept = transport.interceptResponse(id, onResponse);
    ws.addEventListener("close", onClose, { once: true });
    ws.addEventListener("error", onError, { once: true });

    try {
      transport.send({ type: "cmd", name: "auth:refresh", id, args: [token] });
    } catch (sendErr) {
      // ws.send can throw synchronously if the socket transitioned out of OPEN.
      cleanup();
      reject(sendErr instanceof Error ? sendErr : new Error(String(sendErr)));
    }
  });

  // Server returned success — safe to publish the new token to AuthCore.
  this._core.commitToken(token);
}
```

This keeps the gatekeeper / proxy split clean: `AuthShell` owns only the transport and the auth-level commands that travel over it. The `auth:refresh` reply still arrives on the same WebSocket, but the `InterceptingClientTransport` consumes that specific `return` / `throw` frame before the application's `RemoteCoreProxy` sees it, so the proxy's unknown-id warning path is not triggered.

> `auth:refresh` is a reserved command name on the server-side connection handler, not on individual Cores. By default it only re-verifies the token and updates the session's expiry — Core instances are never reconstructed. However, **if token claims such as `permissions` or `roles` can change across refreshes and the Core exposes them as bindable state, the integrator must wire an `onTokenRefresh` hook to propagate the new claims into the Core**. Without the hook, server authorization and bindable state drift from the latest token.

**Server side (connection handler):**

```typescript
// Inside the connection handler, before delegating to RemoteShellProxy:
// Intercept "auth:refresh" commands at the transport layer
transport.onMessage((msg) => {
  if (msg.type === "cmd" && msg.name === "auth:refresh") {
    const newToken = msg.args[0] as string;
    verifyAuth0Token(newToken, { domain, audience })
      .then(async (user) => {
        // Pre-extend session expiry BEFORE awaiting the hook —
        // verification + sub match already prove the new token is
        // acceptable, so the connection is allowed to live to the new
        // exp. Without this, a slow async hook (external I/O, policy
        // lookup) can be killed mid-execution by the old expiry timer
        // firing 4401 against a legitimate refresh. Roll back if the
        // hook fails so the previously honoured deadline still applies.
        const prevExpiresAt = session.expiresAt;
        // `exp` lives on the decoded JWT payload, not on UserContext.
        // In the shipped impl this is `_getExpFromToken(newToken, sessionGraceMs)`.
        session.expiresAt = _getExpFromToken(newToken, sessionGraceMs);
        rescheduleExpiryTimer();

        try {
          await onTokenRefresh?.(core, user);
        } catch (err) {
          // Rollback: restore the deadline the server actually honoured.
          session.expiresAt = prevExpiresAt;
          rescheduleExpiryTimer();
          transport.send({ type: "throw", id: msg.id, error: { name: "Error", message: "Token refresh hook failed" } });
          return;
        }
        session.user = user;
        // session.expiresAt + timer are already at the new value.
        transport.send({ type: "return", id: msg.id, value: undefined });
      })
      .catch(() => {
        transport.send({ type: "throw", id: msg.id, error: { name: "Error", message: "Token refresh failed" } });
      });
    return; // Do not forward to RemoteShellProxy
  }
  // Forward all other messages to the proxy normally
  shellProxy.handleMessage(msg);
});
```

**When to wire `onTokenRefresh`:**

- **Required** when the Core surfaces any token-derived claim as bindable state (e.g. `UserCore.permissions`, `roles`) and those claims can change across refreshes. Omitting the hook leaves the Core holding the claims from the initial token indefinitely, even though the server session has advanced.
- **Not required** when the Core only depends on the identity (`sub`, and `org_id` for Auth0 Organizations) and the server only uses the token for session expiry enforcement. A refresh with a token of another user or another organization is already rejected (`4403 Token subject mismatch` / `Token organization mismatch`): the Core was built for the first one.
- For the reference `UserCore`, wire it as `(core, user) => core.updateUser(user)`. `updateUser` dispatches `auth0-gate-user:permissions-changed` / `roles-changed` / `user-changed` only when the corresponding field actually changed, so the client sees exactly the deltas the new token implies and nothing more. The `auth0-gate-user:` prefix separates UserCore's server-side events from `AuthCore`'s `auth0-gate:user-changed` (which carries the client-side ID-token profile).
- **Async hooks are supported.** The handler may return `Promise<void>` (e.g. to consult an external authorization service before publishing new claims). The connection handler awaits it; commit only proceeds on resolve. A rejection rolls the refresh back exactly like a sync throw and is reported as `auth:refresh-failure`.

**Usage pattern (exp-based scheduling):**

Do NOT use a fixed `setInterval`. The access token's `exp` claim is the authoritative source of when the token expires. Decode it and schedule the refresh relative to `exp`, with a safety margin (default 30 seconds before expiry). This handles:
- Auth0 tenant-side changes to token lifetime — the schedule adapts automatically
- Network stalls or suspended tabs — `setTimeout` fires when the tab resumes, and if `exp` has already passed, the refresh runs immediately

Two lifetimes need care. A token that lives shorter than the margin would make the delay `0` after every refresh, so the margin shrinks with it. A token that lives longer than a timer can hold (2³¹−1 ms, about 24.8 days; Auth0 allows 30) would overflow `setTimeout` and fire at once, so the delay is capped.

```typescript
/**
 * Schedule token refresh based on the access token's `exp` claim.
 * Refreshes `marginMs` before expiry (default 30s).
 *
 * Failure handling follows the escalation ladder below rather than
 * dropping straight to logout on any error:
 *   1. `refreshToken()` fails → `recover()` with exponential backoff.
 *      By default that is Strategy B (§3.4.2): `reconnect()`, then
 *      attach the proxy to the new transport. Transient network issues,
 *      a restarted server, or a sleeping tab waking up mid-refresh are
 *      all covered here.
 *   2. Attempts exhaust → `logout()`. At that point the session cannot
 *      be rescued — either the network is durably down, or the server is
 *      refusing connections; forcing the user back through the login
 *      flow is the only correct recovery.
 *
 * An auth error (the refresh token is dead, or the server refused the
 * token or the identity) does NOT retry — it would fail the same way.
 * Treat it as a terminal signal and go straight to logout.
 */
function scheduleTokenRefresh(
  authShell: AuthShell,
  proxy: RemoteCoreProxy,
  options: {
    /** Open a connection to replace the current one. Must reject when it cannot. */
    recover?: () => Promise<void>;
    marginMs?: number;
    maxReconnectAttempts?: number;
    initialBackoffMs?: number;
    maxBackoffMs?: number;
    isAuthError?: (err: unknown) => boolean;
  } = {},
): () => void {
  const marginMs             = options.marginMs ?? 30_000;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
  const initialBackoffMs     = options.initialBackoffMs ?? 1_000;
  const maxBackoffMs         = options.maxBackoffMs ?? 30_000;
  const isAuthError          = options.isAuthError ?? _defaultIsAuthError;
  const recover              = options.recover ?? (async () => {
    proxy.reconnect(await authShell.reconnect());
  });

  let timerId: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  async function refresh() {
    if (disposed) return;
    try {
      await authShell.refreshToken();
      scheduleNext();
    } catch (err) {
      if (isAuthError(err)) {
        // Revoked refresh token, a token or identity the server refused —
        // the session is done. No amount of reconnecting will fix it.
        await authShell.logout();
        return;
      }
      await recoverByReconnect();
    }
  }

  async function recoverByReconnect() {
    for (let attempt = 0; attempt < maxReconnectAttempts; attempt++) {
      if (disposed) return;
      const backoff = Math.min(initialBackoffMs * 2 ** attempt, maxBackoffMs);
      await _sleep(backoff);
      if (disposed) return;
      try {
        await recover();
        // Server-side Core state was rebuilt from scratch (§3.4.2).
        // Resume the exp-based schedule against the new token.
        scheduleNext();
        return;
      } catch (err) {
        if (isAuthError(err)) {
          await authShell.logout();
          return;
        }
        // Transient failure — continue backoff loop.
      }
    }
    // All reconnect attempts exhausted — surrender.
    await authShell.logout();
  }

  function scheduleNext() {
    if (disposed) return;

    // Only read the `exp` claim — do NOT touch the raw token string.
    // The remote deployment's policy is that the access token stays
    // inside AuthShell (§3.1, token is intentionally not exposed).
    const expiresAt = authShell.getTokenExpiry();
    if (expiresAt === null) return;

    const remaining = Math.max(0, expiresAt - Date.now());
    const margin = Math.min(marginMs, remaining / 2);
    timerId = setTimeout(refresh, Math.min(remaining - margin, 2_147_483_647));
  }

  scheduleNext();

  return () => {
    disposed = true;
    if (timerId !== null) clearTimeout(timerId);
  };
}

function _sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Default classifier for what `connect()` / `reconnect()` /
 * `refreshToken()` reject with (§3.4.3). Terminal are:
 *
 *   - `error`: the Auth0 SDK could not issue a token without the user;
 *   - `code`: the server refused the new token or its identity;
 *   - `closeCode` 4403: the same, seen as the close of the connection.
 *
 * `4401` is NOT among them: it says that the session expired before a
 * refresh arrived (a laptop that slept), and a fresh token opens a new one.
 *
 * Applications with custom error shapes should pass their own
 * `isAuthError`. Anything not matched is treated as transient and
 * retried.
 */
function _defaultIsAuthError(err: unknown): boolean {
  const e = (err ?? {}) as { error?: unknown; code?: unknown; closeCode?: unknown };
  return (
    ["login_required", "consent_required", "interaction_required", "invalid_grant", "missing_refresh_token"]
      .includes(e.error as string) ||
    (typeof e.code === "string" && e.code.startsWith("AUTH0_GATE_TOKEN_")) ||
    e.closeCode === 4403
  );
}
```

The `proxy` argument is required because Strategy B needs `proxy.reconnect(newTransport)` to swap the proxy onto the rebuilt connection (§3.4.2).

**With `<auth0-session>`, recover through the session.** A session ends when its connection is lost, and `reconnect()` cannot bring it back: it opens a connection that belongs to its caller (§3.7). Pass `start()` instead, and stop the scheduler when the session element goes away:

```typescript
const stopRefresh = scheduleTokenRefresh(authEl, session.proxy, {
  recover: async () => {
    await session.start();
    if (session.error) throw session.error;
  },
});
```

The scheduler only acts when a refresh is due. A connection lost in between is reported by the session's `error`; see "Recovering a lost session" in `README-REMOTE.md`.

#### 3.4.2 Strategy B: WebSocket Reconnection (Fallback)

Close the old WebSocket and open a new one with a fresh token. Use `RemoteCoreProxy.reconnect(newTransport)` to attach the new transport to the existing proxy.

**What is preserved:** `bind()` subscriber registrations, proxy object identity.

**What is NOT preserved:** Server-side Core state. The server constructs fresh Cores on the new connection. The proxy receives a new `sync` response, which may differ from the previous state. This means:
- Upload progress resets to zero
- In-flight async commands are rejected (transport closed), and so is every command called before `proxy.reconnect()`
- UI may briefly show stale-then-updated values as the new sync arrives

This makes Strategy B unsuitable during active operations. It is appropriate for:
- Recovery from unexpected WebSocket disconnection (network failure, server restart)
- Environments where in-band refresh is not supported

```typescript
async reconnect(): Promise<ClientTransport> {
  // Same fetch-then-commit invariant as connect() / refreshToken():
  // the new token is published to AuthCore only after the server
  // accepts it at the handshake.
  const token = await this._core.fetchFreshToken();
  if (!token) raiseError("Failed to refresh access token.");

  this._closeWebSocket();

  const ws = new WebSocket(this._url, [`auth0-gate.bearer.${token}`]);
  this._ws = ws;
  ws.addEventListener("close", () => {
    if (this._ws === ws) this._setConnected(false);
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(
        new Error(`[@csbc-dev/auth0] WebSocket reconnection failed: ${this._url}`)
      ), { once: true });
    });
  } catch (err) {
    this._setConnected(false);
    throw err;
  }

  // Server accepted at handshake → commit, publish connected=true, and
  // return an InterceptingClientTransport (§3.3.1). The same object is
  // stored as `this._transport` so a subsequent refreshToken() can
  // register its id-keyed interceptor on it.
  this._core.commitToken(token);
  this._setConnected(true);
  return this._createTransport(ws);
}
```

**Usage pattern (reconnection after disconnect):**

```typescript
async function handleDisconnect(authShell: AuthShell, proxy: RemoteCoreProxy) {
  const newTransport = await authShell.reconnect();
  proxy.reconnect(newTransport);
  // bind() subscriptions survive, but Core state is re-synced from scratch
}
```

#### 3.4.3 Failure shapes

What the three calls reject with, beyond `message`. At most one of the fields is set.

| Field | Set when | Values |
|-------|----------|--------|
| `error` | the Auth0 SDK could not issue the token. `cause` is the SDK's own error | the OAuth / OIDC code: `login_required`, `invalid_grant`, `missing_refresh_token`, … |
| `code` | the server refused an `auth:refresh` for a reason that will not go away | `AUTH0_GATE_TOKEN_REJECTED` (signature, issuer, audience, expiry), `AUTH0_GATE_TOKEN_SUBJECT_MISMATCH`, `AUTH0_GATE_TOKEN_ORGANIZATION_MISMATCH` |
| `closeCode`, `closeReason` | the connection was closed while the call was running, or the handshake failed (`1006`) | see below |

A refused refresh without a `code` (rate limit, one already in progress, a failed `onTokenRefresh`, an unreachable JWKS endpoint) is worth a retry.

A browser does not tell a page why a WebSocket handshake failed. A token the server refuses at the handshake (HTTP 401) and an unreachable server both arrive as `closeCode: 1006`; the server's `onEvent` reports `auth:failure` for the former.

How an open connection ended is available from `authShell.closeInfo` / `authEl.closeInfo` as `{ code, reason }`. It is `null` while a connection is open, after `logout()`, and after another user signed in.

| Close code | Meaning | What to do |
|------------|---------|------------|
| `4401` | The session expired before a refresh arrived | Connect again with a fresh token |
| `4403` | The refreshed token belongs to another user or organization | Sign in again |
| `1008` | The token was refused after the upgrade. Only servers that call `handleConnection()` without `preVerifiedUser` | Sign in again |
| `1011` | `createCores` failed on the server | Look at the server's log; retrying rarely helps |
| `1006`, `1012`, … | Network failure, server restart | Connect again |

#### 3.4.4 Recommended Approach

Use **in-band refresh** (Strategy A) for routine token renewal. Reserve **WebSocket reconnection** (Strategy B) for recovery from unexpected disconnections. This hybrid gives full state continuity during normal operation while still handling network failures gracefully.

### 3.5 HTMLElement Wrapper (`<auth0-gate>`)

```typescript
export class Auth extends HTMLElement {
  static wcBindable: IWcBindable = {
    ...AuthShell.wcBindable,
    properties: [
      ...AuthShell.wcBindable.properties,
      { name: "trigger", event: "auth0-gate:trigger-changed" },
    ],
  };

  static get observedAttributes(): string[] {
    return [
      "domain", "client-id", "redirect-uri", "audience", "scope",
      "remote-url", "mode", "cache-location", "use-refresh-tokens",
    ];
  }
}
```

**Additional attributes**:

| Attribute     | Description                            | Example                        |
|---------------|----------------------------------------|--------------------------------|
| `remote-url`  | WebSocket URL of the Core server. **Setting this does NOT make `<auth0-gate>` auto-connect** — it only provides the default URL used by `connect()` / `<auth0-session>`. See §3.7. For mode inference, only a **non-empty** value implies `mode="remote"`; `remote-url=""` is treated as unset so a transient empty binding does not flip the element into a broken remote state (use explicit `mode="remote"` to override). | `wss://api.example.com/CSBC` |
| `mode`        | Deployment mode. Accepts `"local"` or `"remote"`; default is `"local"`. In `"remote"` mode both `audience` and `remote-url` are effectively required — `AuthShell.connect()` / `reconnect()` reject when `audience` is missing (§3.2), and the default connect URL is taken from `remote-url`. An empty `remote-url` attribute is treated as unset for mode inference; set `mode="remote"` explicitly to override. | `local` / `remote` |

### 3.7 Connection Ownership (mutual exclusion)

`<auth0-gate>` does not open a WebSocket on its own. A connection is only created when something calls `authShell.connect(url)` (or `authEl.connect(url)`). There are exactly **two supported patterns**, and they MUST NOT be combined on the same `<auth0-gate>` instance:

**Pattern A — declarative session element (recommended):**

```html
<auth0-gate id="auth" remote-url="wss://..."></auth0-gate>
<auth0-session target="auth">
  <app-core-facade></app-core-facade>
</auth0-session>
```

`<auth0-session>` observes `auth0-gate:authenticated-changed`, calls `authEl.connect()` when the target becomes authenticated, wraps the transport with `createRemoteCoreProxy`, and owns the proxy lifecycle and the connection it opened (see "Connection lifetime" below). This is the path whose `ready` signal is correct for gating UI (§3.1, §11).

The `wcBindable` declaration is sourced from the **first wc-bindable child** (`<app-core-facade>` here — a user-defined custom element whose class declares `static wcBindable`). Property events from the proxy are mirrored onto that child as own data properties + the user-declared event names, and each declared command is installed on the child as an own-property forwarder that delegates to `proxy.invoke(...)`. A declared command name that the application has locked on the child (a non-configurable own property, or no own property on a non-extensible child) cannot take a forwarder; the session then fails with an `error` that names the command and the lock rather than skip it — unlike a locked mirrored property, which is skipped — since calls to it would never reach the server. Forwarders pass their arguments through unchanged, so the wire-value contract of §5.0 applies to every call: under `@wc-bindable/remote` 0.10+ an argument that is not a JSON value — `undefined`, a `Date`, a class instance, a DOM `Event` handed over by an event handler wired straight to the forwarder — rejects with `WC_BINDABLE_INVALID_JSON_VALUE` before anything is sent, and a non-JSON return value rejects with `WC_BINDABLE_INVALID_RETURN_VALUE`. The `core="..."` attribute + `registerCoreDeclaration()` registry path is preserved as a fallback for elements with no wc-bindable child but is not preferred for new code.

**Pattern B — fully imperative:**

```ts
const auth = document.querySelector("auth0-gate");
await auth.login();
const transport = await auth.connect();
const proxy = createRemoteCoreProxy(AppCore.wcBindable, transport);
```

The application owns the transport and the proxy. No session element is mounted. The connection stays open until the application calls `logout()`, `<auth0-gate>` leaves the DOM, the server closes it, or another user signs in through a popup. After the last two the application connects again itself.

**Why they must not be combined.** `AuthShell.connect()` closes the current WebSocket before it opens the new one, once it holds a token (so a failed handshake cannot leak a previous socket; a token that cannot be obtained leaves the current connection alone). This means a second `connect()` call from the application closes the WebSocket that `<auth0-session>` just opened, leaving the session's `RemoteCoreProxy` bound to a transport that will never deliver another frame. The session keeps `ready=true` but property updates silently stop. There is no way for the session element to "take over" a transport it did not create. **Pick one pattern per `<auth0-gate>` instance.**

**Enforcement.** `<auth0-session>` fails fast: if `authEl.connected === true` at the point where the session would have called `connect()` itself, the session sets `error` to a message describing the conflict and does not build a proxy. This surfaces the mistake immediately instead of producing a silently-dead session.

**Connection lifetime (Pattern A).** The session owns exactly the connection it obtained from `authEl.connect()` and gives it back to `<auth0-gate>` — the WebSocket is closed with `1000` and `connected` returns to `false` — when the session ends:

- `authenticated` turns `false` (on `logout()` the gate has already closed the connection, so the release finds nothing to close and no second `connected-changed` is emitted);
- the transport is lost (the gate has already dropped it). The session then sets `error`, with the close code in `error.closeCode` (§3.4.3), and stays idle until `start()`: whether and how often to reconnect is the application's decision;
- the server does not answer the initial sync within 30 seconds. This too sets `error`;
- another user, or the same user in another Auth0 organization, signs in on the same page (`loginWithPopup`). `authenticated` goes `false` and then `true`; the gate closes the previous user's connection on the `false`, whoever opened it, and the session connects again on the `true`;
- the `<auth0-session>` element is removed from the DOM, including a remount or a move within it;
- `start()` restarts the session;
- setting the session up fails after the handshake (proxy construction, `bind()`'s initial sync, or a command forwarder that cannot be installed).

A handshake in flight when the session ends cannot be cancelled; its connection is closed as soon as it opens, and a run started meanwhile on the same element waits for that before calling `connect()` instead of failing the ownership guard against it.

**Replacement by `reconnect()` (Strategy B).** A `reconnect()` (§3.4.2) continues the connection it replaces: when the application replaces the session's connection — typically followed by re-attaching `session.proxy` to the returned transport (§3.4.1) — the replacement is the session's connection from then on, through any number of further `reconnect()` calls. `session.transport` returns the latest replacement, and the session's end releases it exactly as listed above. When the session ends while such a `reconnect()` is in flight, the release cannot cancel it either: `connected` turns `false` at once (during the token fetch the session's socket is closed right away; during the handshake `reconnect()` has already closed it), the replacement is closed with `1000` as soon as it opens — or never opened, if the token fetch was still pending — and that `reconnect()` rejects with `superseded by the release of the connection it was replacing`. A run started meanwhile waits for it, as above. A `reconnect()` that starts when the gate has no live connection replaces nothing and opens a connection of its caller's.

The release is identity-checked inside the package: it closes the connection only while it — or its latest `reconnect()` replacement — is still the gate's live one. It therefore never touches a connection the session did not open — Pattern B's, a take-over `connect()`, or a `reconnect()` of either — and it does not cancel another caller's in-flight handshake the way `disconnect()` does. Such a connection stays until `logout()`, until another user signs in, or until `<auth0-gate>` leaves the DOM; the session's next `connect()` reports the ownership conflict meanwhile.

---

## 4. Server Side Specification

### 4.1 Connection Handler

The server accepts WebSocket connections and constructs Cores only after token verification.

```typescript
import { WebSocketServer } from "ws";
import { RemoteShellProxy, WebSocketServerTransport } from "@wc-bindable/remote";
import { createRemoteJWKSet, jwtVerify } from "jose";

interface AuthenticatedConnectionOptions {
  /** Auth0 tenant domain */
  auth0Domain: string;
  /** Auth0 API identifier */
  auth0Audience: string;
  /**
   * JWT claim key that holds the Auth0 RBAC roles array. Forwarded
   * verbatim to `verifyAuth0Token` — see `VerifyTokenOptions.rolesClaim`
   * for the full rationale.
   *
   * Auth0's out-of-the-box RBAC "Add Permissions in the Access Token"
   * flow emits roles under a namespaced URI because Auth0 reserves
   * non-namespaced claims for its own OIDC payload. Leaving this
   * unset on such a tenant therefore leaves `UserContext.roles` empty
   * and fails every `roles.includes(...)` check closed — set this to
   * the namespaced URI (e.g. `"https://api.example.com/roles"`) to
   * surface those roles. Leave unset for tenants whose custom Action
   * already emits `roles` under the non-namespaced key.
   */
  rolesClaim?: string;
  /**
   * Core factory — generates the Core from the verified user context.
   * Synchronous. A throw, a Promise, or anything that is not an
   * EventTarget closes the connection with `1011` and is reported as
   * `core:failure`.
   */
  createCores: (user: UserContext) => EventTarget;
  /**
   * Propagate a refreshed UserContext into the Core(s) after an
   * in-band `auth:refresh`. Required when token claims
   * (permissions, roles, ...) can change across refreshes and the
   * Core exposes them as bindable state — otherwise the Core
   * keeps serving the initial token's claims.
   *
   * For the reference `UserCore`, pass `(core, user) => core.updateUser(user)`.
   * Invoked after the session expiry has been advanced (§3.4.1); if it
   * throws, the refresh is rejected and the previous expiry restored.
   */
  onTokenRefresh?: (core: EventTarget, user: UserContext) => void | Promise<void>;
  /**
   * Runs once when a connection ends, however it ends. Release here what
   * the Core holds on to (subscriptions, timers, provider handles).
   */
  onConnectionClose?: (core: EventTarget, user: UserContext) => void | Promise<void>;
  /**
   * Allowed Origin list (CSRF prevention). Left out, every origin is
   * accepted; an empty array is refused at startup.
   */
  allowedOrigins?: string[];
  /** RemoteShellProxy options */
  proxyOptions?: RemoteShellProxyOptions;
  /**
   * Maximum WebSocket message size in bytes accepted by the server.
   * Forwarded to `new WebSocketServer({ maxPayload })`. The `ws`
   * default is 100 MiB, far larger than any legitimate `auth:refresh`
   * (a JWT — a few KiB) or normal RPC frame, so a hostile or buggy
   * client could pin connection-worth memory by streaming a single
   * oversized frame. Default: `262144` (256 KiB).
   */
  maxPayload?: number;
  /**
   * Minimum interval (ms) between successful in-band `auth:refresh`
   * operations on a single connection. A refresh arriving within
   * `minRefreshIntervalMs` of the previous successful one is rejected
   * with `auth:refresh-failure` BEFORE token verification or
   * `onTokenRefresh` runs. Defends against clients that loop on
   * refresh by mistake. Failed refreshes do not count.
   * Set to `0` to disable. Default: `5000` (5 seconds).
   */
  minRefreshIntervalMs?: number;
}
```

`createAuthenticatedWSS()` takes these in addition: `port` or `server`, `onEvent`, `sessionGraceMs`, `expParseFailurePolicy`, `heartbeatMs` and `exposeAuthConfig`. `README-REMOTE.md` ("Server Side") describes them.

### 4.2 Token Verification Flow

```
WebSocket connection request
    │
    ▼
Origin check ──failure──► HTTP 403, no upgrade
    │
    │ success
    ▼
Extract token from Sec-WebSocket-Protocol
    │
    │ Parse "auth0-gate.bearer.{JWT}"
    ▼
JWT verification (jose) ──failure──► HTTP 401, no upgrade
    │
    │  - JWKS endpoint: https://{domain}/.well-known/jwks.json
    │  - issuer:   https://{domain}/
    │  - audience: {API identifier}
    │  - exp, iat, nbf checks
    ▼
Build UserContext
    │
    │  const rolesRaw = rolesClaim
    │    ? payload[rolesClaim] ?? payload.roles   // namespaced key wins; fall back for legacy tokens
    │    : payload.roles;                         // back-compat: tenants with custom Action on non-namespaced key
    │
    │  {
    │    sub:         payload.sub,
    │    email:       payload.email,
    │    name:        payload.name,
    │    permissions: normalizeStringArray(payload.permissions),
    │    roles:       normalizeStringArray(rolesRaw),
    │    orgId:       payload.org_id,
    │    raw:         payload,
    │  }
    │
    │  // `rolesClaim` corresponds to the namespaced URI Auth0's
    │  // default RBAC flow uses (e.g. `https://{namespace}/roles`).
    │  // It is opt-in so existing deployments whose custom Action
    │  // emits `roles` under the non-namespaced key keep working.
    │  // `normalizeStringArray` drops non-string / non-array claim
    │  // values (fail-closed): a misconfigured Action emitting a
    │  // bare string like `"admin_readonly"` would otherwise let
    │  // `roles.includes("admin")` substring-match and silently
    │  // grant admin access.
    ▼
HTTP 101 — the client's `open` event
    │
    ▼
Invoke Core factory ──failure──► socket.close(1011, "Session setup failed")
    │
    │  createCores(userContext) → EventTarget (AppCore)
    ▼
Construct RemoteShellProxy
    │
    │  new RemoteShellProxy(appCore, transport, options)
    ▼
Connection established
```

`createAuthenticatedWSS()` verifies before the upgrade, so the client's `open` means that the server accepted the token. `handleConnection()` called without `preVerifiedUser` can only verify after it: the client sees `open` first, and a refused token as a close with `1008`.

### 4.3 UserContext Type

```typescript
interface UserContext {
  /** Auth0 user identifier (e.g. "auth0|abc123") */
  sub: string;
  /** Email address */
  email?: string;
  /** Display name */
  name?: string;
  /** Auth0 RBAC permissions array */
  permissions: string[];
  /** Auth0 RBAC roles array */
  roles: string[];
  /** Organization ID for multi-tenancy */
  orgId?: string;
  /** Raw JWT payload (for custom claim access) */
  raw: Record<string, unknown>;
}
```

`verifyAuth0Token()` sets an optional field to `undefined` when the token lacks the claim, so a `UserContext` is not itself a valid wire value — expose a projection that omits absent claims (§5.0, §5.1).

### 4.4 Provided Helper Functions

#### `createAuthenticatedWSS(options): Promise<WebSocketServer>`

Helper to simplify WebSocket server construction. Returns a promise that
resolves to a `ws.WebSocketServer` — the underlying `ws` package is
imported lazily inside the helper, so the return value is asynchronous.
The `port` is passed in `options`; the returned `WebSocketServer` starts
listening by itself (no separate `.listen()` step). A port that cannot be
bound is not a rejection: it arrives as the server's `error` event, so
attach a listener right after the `await`.

```typescript
import { createAuthenticatedWSS } from "@csbc-dev/auth0/server";

const wss = await createAuthenticatedWSS({
  port: 3000,
  auth0Domain: "your-tenant.auth0.com",
  auth0Audience: "https://api.example.com",
  allowedOrigins: ["https://app.example.com"],
  createCores: (user) => new AppCore(user),
});
```

#### `verifyAuth0Token(token, options): Promise<UserContext>`

Utility for token verification only. Verify before you accept the upgrade; `handleConnection()` takes the result as `preVerifiedUser`.

#### `handleConnection(socket, protocolHeader, options): Promise<RemoteShellProxy>`

What `createAuthenticatedWSS()` runs per connection, for a WebSocket server of your own:

```typescript
import { extractTokenFromProtocol, handleConnection, verifyAuth0Token } from "@csbc-dev/auth0/server";

const auth = { auth0Domain: "your-tenant.auth0.com", auth0Audience: "https://api.example.com" };

httpServer.on("upgrade", async (req, socket, head) => {
  const protocol = req.headers["sec-websocket-protocol"];
  let preVerifiedUser;
  try {
    preVerifiedUser = await verifyAuth0Token(extractTokenFromProtocol(protocol), {
      domain: auth.auth0Domain,
      audience: auth.auth0Audience,
    });
  } catch {
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    handleConnection(ws, protocol, {
      ...auth,
      preVerifiedUser,
      createCores: (user) => new AppCore(user),
    }).catch(() => ws.close(1011, "Session setup failed"));
  });
});
```

Do not `await` anything between the upgrade and `handleConnection()`: the client sends its `sync` as soon as the socket is open, and a socket without a listener drops it. (`handleConnection()` itself keeps the messages that arrive while it verifies.)

#### `extractTokenFromProtocol(protocolHeader: string | string[] | undefined): string`

Parses the `Sec-WebSocket-Protocol` header to extract the token from `auth0-gate.bearer.{JWT}`.

---

## 5. Core Side Patterns

### 5.0 Wire Value Contract (JsonValue)

Everything a Core exchanges with the client crosses the WebSocket through `RemoteShellProxy` / `RemoteCoreProxy`, and from `@wc-bindable/remote` 0.10 both sides validate it as a strict `JsonValue`: `null`, booleans, strings, finite numbers, plain arrays and plain objects, recursively. Nothing is coerced — `undefined`, `NaN` / `±Infinity`, `BigInt`, `Date`, `Map` / `Set`, class instances (`Error` included), DOM `Event`s, cycles and sparse arrays are rejected rather than reshaped by `JSON.stringify` as before 0.10. A Core hosted by `createAuthenticatedWSS` / `handleConnection` MUST therefore follow these rules:

| Direction | Value | Requirement | On violation |
|-----------|-------|-------------|--------------|
| client → server | `invoke` arguments (including payload-child forwarders, §3.7) | Each argument is a `JsonValue`. `undefined` is not sent as `null` any more. | Consumer rejects the call before sending: `err.code === "WC_BINDABLE_INVALID_JSON_VALUE"`. |
| server → client | command return value | A `JsonValue`, or `undefined`. | The call rejects with `err.code === "WC_BINDABLE_INVALID_RETURN_VALUE"`. |
| server → client | property value (`sync` snapshot, `update` from a `*-changed` event) | A `JsonValue`, or `undefined` as the whole value. An object field whose value is `undefined` makes the **whole** value invalid — omit the key. | Dropped with a producer-side warning (`RemoteShellProxy: dropped …`). An `update` is discarded; in `sync` the name is listed under `getterFailures` and the client keeps its last value (`RemoteCoreProxy: the producer could not read or transmit property …`). The client sees no error. |

Errors: a rejected call carries the producer's `err.code` (an application error's own string `code` passes through, except that codes in the reserved `WC_BINDABLE_` namespace become `WC_BINDABLE_REMOTE_THROW`). A Core that throws a non-`Error` value surfaces on the client as an `Error` named `NonErrorThrow`; Cores SHOULD throw `Error` instances.

Consequences for this package:

- **`UserContext` is not a wire value.** `verifyAuth0Token()` (§4.4) sets `email` / `name` / `orgId` to `undefined` when the token lacks the claim — the default for Auth0 access tokens — and `raw` holds the full payload. Cores MUST expose a projection that omits absent claims, as `UserCore.currentUser` does (§5.1).
- **`ready` requires at least one delivered property.** `<auth0-session>` flips `ready` on the first property event after sync (§3.7). A `sync` in which every declared property was dropped as non-JSON dispatches nothing, so `ready` stays `false` with no `error` until a later update delivers a JSON value. (A property that is `undefined` at sync time is still dispatched — only non-JSON values, and getters that throw, are withheld.)
- **The in-band `auth:refresh` command (§3.4.1) is not affected:** it is intercepted at the transport layer on both sides and never passes through the proxies' validation.

### 5.1 UserCore — Exposing Authenticated User Information

A Core constructed server-side that exposes user information as wc-bindable properties.

```typescript
export class UserCore extends EventTarget {
  static wcBindable: IWcBindable = {
    protocol: "wc-bindable",
    version: 1,
    properties: [
      // `auth0-gate-user:` namespace disambiguates these events from
      // `AuthCore`'s `auth0-gate:user-changed` (client-side ID-token
      // profile), whose payload shape differs from the server-side
      // `UserContext` projection that UserCore exposes.
      { name: "currentUser", event: "auth0-gate-user:user-changed" },
      { name: "permissions", event: "auth0-gate-user:permissions-changed" },
      { name: "roles",       event: "auth0-gate-user:roles-changed" },
    ],
  };

  private _user: UserContext;

  constructor(user: UserContext) {
    super();
    this._user = user;
  }

  // Absent claims are OMITTED, never `email: undefined` / `name: undefined`
  // — an `undefined` field makes the whole value non-JSON and it would never
  // reach the client (§5.0). Auth0 access tokens carry neither claim by
  // default, so this is the common case, not an edge case.
  get currentUser(): { sub: string; email?: string; name?: string } {
    const user: { sub: string; email?: string; name?: string } = { sub: this._user.sub };
    if (this._user.email !== undefined) user.email = this._user.email;
    if (this._user.name !== undefined) user.name = this._user.name;
    return user;
  }

  get permissions(): string[] {
    return [...this._user.permissions];
  }

  get roles(): string[] {
    return [...this._user.roles];
  }

  /**
   * Apply a refreshed `UserContext` after a successful in-band
   * `auth:refresh` (§3.4.1). Dispatches only the `*-changed` events
   * whose value actually differs from the previous token — so clients
   * observe exactly the deltas the new token implies and nothing more.
   *
   * Wire this as `onTokenRefresh: (core, user) => core.updateUser(user)`
   * in `createAuthenticatedWSS` options (§4.1).
   */
  updateUser(user: UserContext): void {
    const prev = this._user;
    this._user = user;

    const identityChanged =
      prev.sub   !== user.sub ||
      prev.email !== user.email ||
      prev.name  !== user.name;
    if (identityChanged) {
      this.dispatchEvent(new CustomEvent("auth0-gate-user:user-changed", {
        detail: this.currentUser,
      }));
    }

    if (!_sameStringSet(prev.permissions, user.permissions)) {
      this.dispatchEvent(new CustomEvent("auth0-gate-user:permissions-changed", {
        detail: this.permissions,
      }));
    }

    if (!_sameStringSet(prev.roles, user.roles)) {
      this.dispatchEvent(new CustomEvent("auth0-gate-user:roles-changed", {
        detail: this.roles,
      }));
    }
  }
}

/** Order-insensitive equality on string arrays, duplicates included. */
function _sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}
```

### 5.2 AppCore Pattern — Aggregating Multiple Cores

An aggregate Core that bundles multiple Cores onto a single WebSocket connection.

```typescript
import type { IWcBindable } from "@csbc-dev/auth0/server"; // also exported from "@csbc-dev/auth0"

export class AppCore extends EventTarget {
  static wcBindable: IWcBindable = {
    protocol: "wc-bindable",
    version: 1,
    properties: [
      // Forward UserCore properties (server-side namespace)
      { name: "currentUser", event: "auth0-gate-user:user-changed" },
      { name: "permissions", event: "auth0-gate-user:permissions-changed" },
      // Forward other Core properties similarly
    ],
    commands: [
      // Expose commands from each Core
      { name: "requestUpload", async: true },
      // ...
    ],
  };

  private _userCore: UserCore;
  private _s3Core: S3Core;

  constructor(user: UserContext) {
    super();
    this._userCore = new UserCore(user);
    this._s3Core   = new S3Core(new AwsS3Provider({ region: "us-east-1" }));
    // Forward child Core events to self
    this._forwardEvents(this._userCore);
    this._forwardEvents(this._s3Core);
  }

  // `RemoteShellProxy` answers `sync` by reading `core[prop.name]` directly,
  // so every forwarded property also needs a delegating getter. Forwarding
  // keeps the child Core's value as-is — it must already satisfy §5.0, as
  // `UserCore.currentUser` does by omitting absent claims.
  get currentUser() { return this._userCore.currentUser; }
  get permissions() { return this._userCore.permissions; }
}
```

> **Design decision**: 1 connection = 1 user session = 1 AppCore. Separate connections per Core would multiply authentication verification overhead. The recommended pattern is the **"user session = connection = AppCore" trinity**.

### 5.3 Authorization Patterns

Authorization in the remote CSBC architecture operates at two levels: **declarative** (metadata-driven, enforced before the command reaches the Core) and **imperative** (hand-written logic inside the Core method). Both are needed; neither alone is sufficient.

#### 5.3.1 Declarative Authorization (Before the Core)

Simple permission gates — "this command requires permission X" — are pure metadata. Repeating them as `if (!user.permissions.includes(...))` in every method is error-prone boilerplate. Instead, declare the required permission in the `wcBindable.commands` metadata:

```typescript
static wcBindable: IWcBindable = {
  protocol: "wc-bindable",
  version: 1,
  properties: [ /* ... */ ],
  commands: [
    { name: "requestUpload",   async: true, requiresPermission: "storage:upload" },
    { name: "requestDownload", async: true, requiresPermission: "storage:read" },
    { name: "deleteObject",    async: true, requiresPermission: "storage:delete" },
    { name: "listObjects",     async: true },  // no permission required
  ],
};
```

`handleConnection()` — and with it `createAuthenticatedWSS()` — intercepts `cmd` messages **before** they reach `RemoteShellProxy` and checks the declared permission against the session's `UserContext.permissions`. If the check fails, it sends a `throw` response immediately and the Core method is never invoked:

```json
{ "type": "throw", "id": "…", "error": { "name": "ForbiddenError", "message": "Missing permission: storage:delete", "code": "AUTH0_GATE_FORBIDDEN" } }
```

Rules:

- The check uses the user of the **latest accepted token**. A permission that was taken away stops working with the next successful `auth:refresh`, whether or not `onTokenRefresh` is wired.
- It is always on. There is no option to enable, and a Core without `requiresPermission` declarations is not affected.
- `requiresPermission` MUST be a non-empty string. Anything else fails the connection (`1011`, `core:failure`) instead of leaving the command open.
- It covers commands. Writable `inputs` have no declarative check; validate them in the Core, or do not declare any.
- It applies to Cores served through this package. A Core wrapped in a `RemoteShellProxy` by hand is **not** protected by its declaration: the field means nothing to `@wc-bindable/remote`.

**Benefits:**
- Single point of enforcement — no boilerplate in Core methods
- Impossible to forget — if the metadata says `requiresPermission`, it is enforced
- Auditable — scan `wcBindable.commands` to see the entire permission surface

> **Protocol impact:** `requiresPermission` is an extension field on this package's `IWcBindableCommand`. It is optional and ignored by vanilla `RemoteShellProxy`, so it is not a breaking change to `@wc-bindable/remote`. If `@wc-bindable/remote` later adopts a built-in authorization hook, this check can move there.

#### 5.3.2 Imperative Authorization (Inside the Core)

Not all authorization decisions can be expressed as a single permission string. Examples:
- **Resource-level checks:** "User can only delete objects they own"
- **Conditional logic:** "Upload allowed only if quota is not exceeded"
- **Multi-field checks:** "Requires `admin` role AND `org_id` matches the target tenant"

These remain inside the Core method:

```typescript
async deleteObject(key: string): Promise<void> {
  // Declarative check (requiresPermission: "storage:delete") already passed.
  // Now do the resource-level check:
  const metadata = await this._provider.headObject(key, this._requestOptions());
  if (metadata.owner !== this._user.sub) {
    throw new Error("Forbidden: you can only delete your own objects.");
  }
  await this._provider.deleteObject(key, this._requestOptions());
}
```

#### 5.3.3 Hybrid Summary

| Check type | Where | Example | Mechanism |
|------------|-------|---------|-----------|
| Simple permission gate | `handleConnection()` (before the Core) | "requires storage:upload" | `requiresPermission` in wcBindable metadata |
| Resource-level ownership | Core method | "owner === user.sub" | Imperative `if` + `throw` |
| Quota / rate limit | Core method | "upload count < plan limit" | Imperative |
| Role-based | Either | "requires admin role" | `requiresRole` metadata (future) or imperative |

The declarative layer handles the common case (80%+). The imperative layer handles the rest. Neither replaces the other.

---

## 6. Lifecycle Flows

### 6.1 Login → Core Usage

```
1. App startup
   └─ AuthShell.initialize(options)
      └─ Initialize Auth0 SPA SDK
      └─ If callback URL: handleRedirectCallback()
      └─ If isAuthenticated() → false:
         └─ Emit authenticated=false, connected=false
         └─ UI: Show <LoggedOutView>
         └─ * Do NOT connect WebSocket, do NOT create Core

2. User clicks login button
   └─ AuthShell.login()
      └─ Redirect to Auth0 login page

3. Authentication succeeds at Auth0 → return to callback URL
   └─ AuthShell.initialize() handles callback
      └─ handleRedirectCallback()
      └─ isAuthenticated() → true
      └─ Emit authenticated=true

4. Establish WebSocket connection
   └─ Call AuthShell.connect(url) — either directly or via <auth0-session> (§3.7)
      └─ getTokenSilently() to obtain access token
      └─ WebSocket(url, ["auth0-gate.bearer.{token}"])
      └─ WebSocket open event fires
      └─ Emit connected=true          ← transport layer ready
      └─ Return transport

5. Server-side connection verification
   └─ Extract token → Verify JWT → Build UserContext
   └─ createCores(user) → AppCore
   └─ new RemoteShellProxy(appCore, transport)

6. Client-side Core proxy construction
   └─ createRemoteCoreProxy(AppCore.wcBindable, transport)
   └─ sync message → receive initial values  ← application layer ready
   └─ bind() callbacks fire with initial property values
   └─ UI: Show <LoggedInView>
```

### 6.2 Token Refresh (In-Band — Recommended)

```
1. Token expiry approaches (detected client-side via timer)
   └─ AuthShell.refreshToken()
      └─ getTokenSilently({ cacheMode: "off" })  → fresh access token
      └─ transport.send({ type:"cmd", name:"auth:refresh", id, args:[token] })
        (AuthShell registers a one-shot interceptor so the matching reply
         is consumed before application-level transport consumers see it)

2. Server side
   └─ Connection handler intercepts "auth:refresh" command
   └─ Verify new token via JWKS
   └─ Same user, same organization? Otherwise respond failure, close 4403
   └─ Advance session expiry
   └─ If onTokenRefresh is wired: propagate refreshed claims into Core(s)
      (throw here → restore the previous expiry, respond failure)
   └─ Return success

3. Result
   └─ WebSocket connection unchanged
   └─ Core instance unchanged — no destruction, no reconstruction
   └─ Bindable state sees only the deltas implied by refreshed claims
      (or nothing at all when no hook is wired and claims don't change)
   └─ In-flight commands continue uninterrupted
```

### 6.2.1 Recovery from Disconnection (WebSocket Reconnection)

```
1. WebSocket close event fires (network failure, server restart)
   └─ connected=false emitted
   └─ Application detects disconnection

2. Application calls authShell.reconnect()
   └─ getTokenSilently({ cacheMode: "off" })
   └─ New WebSocket with fresh token
   └─ connected=true emitted

3. Application calls proxy.reconnect(newTransport)
   └─ New sync message sent
   └─ Proxy receives fresh Core state (may differ from previous)
   └─ bind() subscriptions survive, but property values may change

4. Server side
   └─ Old RemoteShellProxy was already disposed, if the server noticed the
      loss. A client that vanished without closing is noticed at the next
      heartbeat (`heartbeatMs`), or else when its token expires; until
      then both Cores exist
   └─ New connection → new token verification → new Cores
   └─ Core state starts fresh (stateless)

⚠ Note: In-flight commands from the old connection are rejected.
   UI may see state reset (e.g., upload progress → 0). This is
   expected for crash recovery, not routine token renewal.
```

### 6.3 Logout

```
1. AuthShell.logout()
   └─ Close WebSocket
      └─ Server side: RemoteShellProxy disposed, onConnectionClose(core) runs
   └─ Call Auth0 SPA SDK logout()
      └─ Auth0-side session also cleared
   └─ Emit authenticated=false, connected=false
   └─ UI: Return to <LoggedOutView>
```

---

## 7. Type Definitions

### 7.1 Public Types

```typescript
// --- Shell side ---

/** AuthShell wc-bindable property value types */
export interface AuthShellValues {
  authenticated: boolean;
  user: AuthUser | null;
  loading: boolean;
  error: AuthError | Error | null;
  connected: boolean;
}

/** Auth0 user profile (scope exposed by Shell) */
export interface AuthUser {
  sub: string;
  name?: string;
  email?: string;
  picture?: string;
  [key: string]: unknown;
}

/** Authentication error */
export interface AuthError {
  error: string;
  error_description?: string;
  [key: string]: unknown;
}

/** initialize() options */
export interface AuthShellOptions {
  domain: string;
  clientId: string;
  /** Auth0 API identifier. Optional at the type level, effectively
   *  required in remote mode and when the application attaches
   *  `Authorization: Bearer` headers or reads RBAC claims. See §3.2. */
  audience?: string;
  scope?: string;
  redirectUri?: string;
  cacheLocation?: "memory" | "localstorage";
  useRefreshTokens?: boolean;
  /** Deployment mode (default: `"local"`). See {@link AuthMode} and §3.2. */
  mode?: "local" | "remote";
}

// --- Server side ---

/** User context built after JWT verification */
export interface UserContext {
  sub: string;
  email?: string;
  name?: string;
  permissions: string[];
  roles: string[];
  orgId?: string;
  raw: Record<string, unknown>;
}

/** Server-side connection handler options */
export interface AuthenticatedConnectionOptions {
  auth0Domain: string;
  auth0Audience: string;
  allowedOrigins?: string[];
  /** JWT claim key that holds the Auth0 RBAC roles array.
   *  Forwarded to `verifyAuth0Token`; set to the namespaced URI
   *  (e.g. `"https://api.example.com/roles"`) for Auth0's default
   *  RBAC flow. Leave unset for tenants whose custom Action emits
   *  `roles` under the non-namespaced key. */
  rolesClaim?: string;
  createCores: (user: UserContext) => EventTarget;
  /** Propagate refreshed claims into the Core after `auth:refresh`.
   *  Required when claims the Core exposes can change across refreshes. */
  onTokenRefresh?: (core: EventTarget, user: UserContext) => void | Promise<void>;
  /** Runs once when a connection ends. See §4.1. */
  onConnectionClose?: (core: EventTarget, user: UserContext) => void | Promise<void>;
  proxyOptions?: import("@wc-bindable/remote").RemoteShellProxyOptions;
  /** Maximum WebSocket message size in bytes. Forwarded to
   *  `new WebSocketServer({ maxPayload })`. Defaults to 256 KiB
   *  (262144) — caps the per-frame memory a single client can pin,
   *  vs. the `ws` default of 100 MiB. */
  maxPayload?: number;
  /** Minimum interval (ms) between successful in-band `auth:refresh`
   *  operations on a single connection. Refreshes arriving inside
   *  the window are rejected with `auth:refresh-failure` before
   *  `verifyAuth0Token` / `onTokenRefresh` run. Set to `0` to
   *  disable. Default: `5000`. */
  minRefreshIntervalMs?: number;
}

/** Token verification options */
export interface VerifyTokenOptions {
  domain: string;
  audience: string;
  /** JWT claim key that holds the Auth0 RBAC roles array.
   *  When set, `verifyAuth0Token` reads roles from this key first
   *  and falls back to the non-namespaced `payload.roles` only if
   *  the configured key is absent. When unset, the legacy
   *  `payload.roles` lookup is used. Set to a namespaced URI
   *  (e.g. `"https://api.example.com/roles"`) for Auth0's default
   *  RBAC "Add Permissions in the Access Token" flow — the
   *  non-namespaced key is reserved for Auth0's OIDC payload, so
   *  default-RBAC tenants otherwise see `UserContext.roles === []`
   *  and every `roles.includes(...)` check fails closed. */
  rolesClaim?: string;
  /** Clock tolerance forwarded to `jose`'s `jwtVerify` for `exp` /
   *  `iat` / `nbf` checks. Accepts seconds (number) or a duration
   *  string (`"30s"`, `"2m"`). Without it, normal NTP drift between
   *  the issuer and the verifying server surfaces as spurious
   *  timestamp-check rejections. Default: `"30s"`. */
  clockTolerance?: string | number;
}
```

---

## 8. Export Structure

### 8.1 Package Entry Points

```json
{
  "name": "@csbc-dev/auth0",
  "exports": {
    ".": {
      "import": "./dist/index.js",
      "types": "./dist/index.d.ts"
    },
    "./server": {
      "import": "./dist/server/index.js",
      "types": "./dist/server/index.d.ts"
    },
    "./auto": {
      "types": "./src/auto/auto.d.ts",
      "default": "./src/auto/auto.min.js"
    }
  }
}
```

### 8.2 Client-Side Exports (`index.js`)

```typescript
// Shell
export { AuthShell } from "./shell/AuthShell.js";

// HTMLElement wrapper
export { Auth } from "./components/Auth.js";

// Bootstrap
export { bootstrapAuth } from "./bootstrapAuth.js";
export { getConfig } from "./config.js";

// Types
export type {
  AuthShellValues, AuthShellOptions, AuthUser, AuthError,
  IWritableConfig, IWritableTagNames,
} from "./types.js";
```

### 8.3 Server-Side Exports (`server/index.js`)

```typescript
// Helpers
export { createAuthenticatedWSS, handleConnection } from "./createAuthenticatedWSS.js";
export { createAuthConfigHandler } from "./createAuthConfigHandler.js";
export { verifyAuth0Token } from "./verifyAuth0Token.js";
export { extractTokenFromProtocol } from "./extractTokenFromProtocol.js";

// Reference implementation
export { UserCore } from "./UserCore.js";

// Types
export type {
  UserContext, AuthenticatedConnectionOptions, VerifyTokenOptions,
} from "./types.js";
```

---

## 9. Security Considerations

### 9.0 Threat Model and Honest Boundaries

This section defines what this specification's security measures **do and do not protect against**. Readers should not assume that omitting `token` from wcBindable or using `cacheLocation: "memory"` constitutes a complete XSS defense.

#### What this design protects against

| Threat | Mitigation | Effectiveness |
|--------|-----------|---------------|
| Accidental token exposure via `bind()` / framework state | `token` not in wcBindable — never appears in React state, Vue reactive data, etc. | **Effective.** Eliminates the most common accidental leakage vector in SPA frameworks. |
| Token in DevTools component tree | Token not a public property on `<auth0-gate>` — won't show in React DevTools, Vue Devtools property panels | **Effective** for casual inspection. The Auth0 SDK still holds it internally. |
| Token persisted across sessions | `cacheLocation: "memory"` (default) — token is lost on page reload | **Effective.** Prevents token surviving in `localStorage` across tabs/sessions. |
| Token sent repeatedly over the wire | Token sent only at the WebSocket handshake; the only documented exception is the in-band `auth:refresh` command (§3.4.1), which carries a fresh token as a single message at refresh time. Application-level frames never carry the token. | **Effective.** Reduces interception surface to handshake + occasional refresh, versus per-request `Authorization` headers. |

#### What this design does NOT protect against

| Threat | Why not | Real mitigation |
|--------|---------|-----------------|
| **XSS with arbitrary JS execution** | If an attacker can run `await auth0Client.getTokenSilently()`, they get the token regardless of whether auth0-gate exposes it. The Auth0 SPA SDK holds the token in a JS-reachable closure/cache. `cacheLocation: "memory"` does NOT mean "inaccessible to JS" — it means "not in `localStorage`". | **Prevent XSS in the first place.** CSP, input sanitization, dependency auditing. Once XSS is achieved, all in-browser secrets are compromised — this is a fundamental browser security boundary. |
| **Compromised browser extension** | Extensions with `webRequest` permissions can read all HTTP headers including `Sec-WebSocket-Protocol`. | Short token lifetime (300–900s) limits the damage window. There is no browser-side defense against a malicious extension with full permissions. |
| **Token theft via DevTools Network tab** | The `Sec-WebSocket-Protocol` header is visible in the Network tab. Any user (or attacker with physical access) can see it. | This is identical to the threat model of `Authorization: Bearer` headers on HTTP requests. Short token lifetime is the primary mitigation. |

#### The honest summary

Omitting `token` from wcBindable is a **defense-in-depth measure**, not a security boundary. It reduces the **surface area** — the number of places where token values appear in application code, framework state, and developer tooling — without eliminating the fundamental risk that any JavaScript running in the same origin can obtain the token from the Auth0 SPA SDK.

The phrase "minimize leakage risk" in §9.1 means exactly this: **minimize**, not eliminate. The true security boundary is XSS prevention. Everything in this specification operates **inside** that boundary, assuming XSS has not occurred. If XSS has occurred, all bets are off — the attacker has the same capabilities as the legitimate application code.

### 9.1 Required

| Item                                     | Measure                                                                  |
|------------------------------------------|--------------------------------------------------------------------------|
| Minimize token leakage risk              | Token held only inside Shell internals; not exposed as a public property |
| WebSocket Origin check                   | Set `allowedOrigins`; the server then refuses every other origin, and a request without one. Left out, any origin is accepted |
| Prevent access token / ID token confusion| Always specify `audience`; use only API access tokens                    |
| JWT signature verification               | Retrieve public keys from JWKS endpoint; verify RS256 signature          |
| Token expiration checks                  | Always verify `exp`, `iat`, `nbf` claims                                |

### 9.2 Recommended

| Item                                     | Measure                                                                  |
|------------------------------------------|--------------------------------------------------------------------------|
| Refresh Token Rotation                   | Enable in Auth0 tenant settings; avoids iframe-based silent renewal dependency |
| Shorten token lifetime                   | Set short access token expiration (recommended: 300–900 seconds)         |
| Permissions in token                     | Enable Auth0 RBAC and include permissions in the access token            |
| HTTPS / WSS required                     | Always use TLS in production                                             |

### 9.3 Subprotocol Header — Risks and Mitigations

Carrying a JWT directly in `Sec-WebSocket-Protocol` is the most common browser-compatible approach, but it introduces exposure surfaces that must be understood.

#### 9.3.1 Protocol-Level Requirements

- The server **must echo back the same subprotocol string** in the `Sec-WebSocket-Protocol` response header (per WebSocket spec, the connection is closed if the server does not return one of the client's requested subprotocols).

#### 9.3.2 Client-Side Exposure

The `Sec-WebSocket-Protocol` header is **visible in browser DevTools** (Network tab → WS frames → Headers) and accessible to **browser extensions** with `webRequest` permissions. This is the same exposure level as cookies and `Authorization` headers on HTTP requests — it is not unique to the subprotocol approach, but it must be acknowledged.

**Mitigations:**
- Keep access token lifetime **short** (300–900 seconds). Even if captured, the token expires quickly.
- Use `cacheLocation: "memory"` (default) so tokens are not persisted to `localStorage`/`sessionStorage`, reducing the window for XSS-based extraction.
- The token is sent **only at the WebSocket handshake**, with one documented exception: the in-band `auth:refresh` command (§3.4.1) carries a fresh token as a single message at refresh time so the server can extend the session without reconstructing the connection. Application-level frames never carry the token, and post-handshake the connection itself is the session.

#### 9.3.3 Infrastructure Logging

CDNs and reverse proxies may log the `Sec-WebSocket-Protocol` header in access logs. Behaviour varies by provider:

| Provider         | Default behaviour                                                         | Mitigation                                        |
|------------------|---------------------------------------------------------------------------|---------------------------------------------------|
| **nginx**        | `$http_sec_websocket_protocol` is available but NOT logged by default in `access_log`. Custom log formats that include `$http_*` wildcards will capture it. | Audit `log_format` directives. Use `map` to redact the header in logs. |
| **Cloudflare**   | Enterprise log fields include request headers. Free/Pro plans do not log arbitrary headers by default.        | Disable `RequestHeaders` in Logpush field selection, or apply a log redaction rule. |
| **AWS ALB**      | ALB access logs include limited fields; `Sec-WebSocket-Protocol` is **not** among them. However, if WAF is configured with header inspection rules, the value may appear in WAF logs. | Review WAF logging rules if header inspection is enabled. |
| **Envoy / Istio**| Request headers can be logged via `%REQ(...)%` in access log format. Not included by default.                | Remove or mask `Sec-WebSocket-Protocol` from access log format strings. |

**General guidance:** When TLS termination occurs at a load balancer or CDN edge, audit the access log configuration of that layer. The header travels in plaintext only between the TLS termination point and the origin — ensure no logging occurs in that segment.

#### 9.3.4 Alternative: Short-Lived Ticket Pattern

For deployments where subprotocol header exposure is unacceptable (e.g., strict compliance environments, shared infrastructure with broad log access), a **short-lived ticket** pattern avoids placing the real access token in the WebSocket handshake entirely:

```
1. Client calls POST /auth/ws-ticket with Authorization: Bearer {access_token}
   (standard HTTPS request — token is in the Authorization header, not the URL)

2. Server verifies the access token, generates a single-use ticket (e.g., random UUID),
   stores it in a short-TTL cache (e.g., 30 seconds), and returns the ticket.

3. Client opens WebSocket with the ticket instead of the token:
   new WebSocket(url, ["auth0-gate.ticket.{ticket}"])

4. Server looks up the ticket in the cache, retrieves the associated UserContext,
   deletes the ticket (single-use), and proceeds normally.
```

**Advantages:**
- The real access token never appears in WebSocket headers or logs.
- Tickets are single-use and expire in seconds — replay is effectively impossible.
- The access token is only ever sent over standard HTTPS (with full header protection).

**Trade-offs:**
- Requires an additional HTTP endpoint (`/auth/ws-ticket`).
- Adds one round-trip before the WebSocket connection.
- Server needs a short-TTL store (in-memory `Map` with TTL, Redis, etc.).

This pattern is listed as an **opt-in alternative**, not the default. The subprotocol approach remains the primary method for its simplicity and zero-infrastructure overhead. Implementations that support the ticket pattern should accept both `auth0-gate.bearer.*` and `auth0-gate.ticket.*` prefixes in `extractTokenFromProtocol`.

---

## 10. Auth0 Tenant Prerequisites

The following Auth0 tenant settings are required for this specification to function correctly.

### 10.1 Define an API (Resource Server)

1. Auth0 Dashboard → Applications → APIs → Create a new API
2. Set the **Identifier (audience)** (e.g., `https://api.example.com`)
3. **Signing Algorithm**: RS256

### 10.2 Enable RBAC

1. API settings → RBAC Settings
2. Turn **Enable RBAC** ON
3. Turn **Add Permissions in the Access Token** ON
4. Define required permissions (e.g., `storage:upload`, `storage:delete`)

### 10.3 Refresh Token Rotation

1. Auth0 Dashboard → Applications → Target app → Settings
2. Turn **Refresh Token Rotation** ON
3. Set **Refresh Token Expiration** (recommended: Absolute Lifetime 2592000s = 30 days)

### 10.4 Allowed Callback URLs / Origins

1. **Allowed Callback URLs**: Set the application URL
2. **Allowed Web Origins**: Set the same (required for silent renewal)
3. **Allowed Logout URLs**: Set the post-logout redirect destination

---

## 11. Usage Examples

### 11.1 Minimal Setup (React + useWcBindable)

This is the imperative pattern (Pattern B of §3.7): the component calls `connect()` and owns the proxy. Do not mount `<auth0-session>` on the same `<auth0-gate>`.

TypeScript needs a JSX declaration for `<auth0-gate>`; the one in `README-LOCAL.md` ("TypeScript: declaring the custom elements in JSX / templates") covers the attributes used here.

```tsx
// App.tsx
import { useEffect, useRef, useState, type ReactNode } from "react";
import { bind } from "@wc-bindable/core";
import { useWcBindable } from "@wc-bindable/react";
import { createRemoteCoreProxy, type RemoteCoreProxy } from "@wc-bindable/remote";
import type { Auth, AuthShellValues } from "@csbc-dev/auth0";
import { MainApp } from "./MainApp"; // Defined in §11.2
import "@csbc-dev/auth0/auto"; // Register custom elements

// --- AppCore wcBindable declaration (shared with server) ---
const AppCoreDeclaration = {
  protocol: "wc-bindable" as const,
  version: 1 as const,
  properties: [
    { name: "currentUser", event: "auth0-gate-user:user-changed" },
    { name: "permissions", event: "auth0-gate-user:permissions-changed" },
    { name: "objects",     event: "s3-uploader:objects-changed" },
  ],
  commands: [
    { name: "requestUpload", async: true },
    { name: "deleteObject",  async: true },
  ],
};

export interface AppCoreValues {
  currentUser: { sub: string; email?: string; name?: string } | null;
  permissions: string[];
  objects: string[];
}

const NO_APP_VALUES: AppCoreValues = { currentUser: null, permissions: [], objects: [] };

function App() {
  // --- 1. Subscribe to <auth0-gate> element via useWcBindable ---
  //
  // The hook returns a callback ref, the mirrored values, and the element
  // itself (`null` until React attaches it). Commands go through the
  // element: a callback ref has no `.current`.
  const [authRef, auth, authEl] = useWcBindable<Auth, AuthShellValues>({
    authenticated: false,
    user: null,
    loading: false,
    error: null,
    connected: false,
  });

  // --- 2. Remote Core proxy after authentication ---
  //
  // `synced` tracks whether the proxy has received its initial sync
  // response from the server. This is the true "ready" signal — not
  // `auth.connected`, which only means the WebSocket is open (transport
  // layer). See §3.1 "Semantics of connected" for details.
  const [synced, setSynced] = useState(false);
  const [connectFailed, setConnectFailed] = useState(false);
  const [appValues, setAppValues] = useState<AppCoreValues>(NO_APP_VALUES);
  const proxyRef = useRef<RemoteCoreProxy | null>(null);

  // --- 3. On authentication success: WebSocket connect → build Core proxy ---
  //
  // Runs once per sign-in. `auth.connected` is deliberately not a
  // dependency: it turns `true` inside connect(), and re-running the effect
  // at that point would cancel the very run that is building the proxy.
  // Recovering from a connection that is lost later is a separate step
  // (§6.2.1) and is not shown here.
  useEffect(() => {
    if (!authEl || !auth.authenticated) return;

    let cancelled = false;
    let release: (() => void) | undefined;

    (async () => {
      // connect() resolves after WebSocket open (connected=true). With no
      // argument the URL is the element's `remote-url`. It rejects when the
      // token cannot be obtained or the handshake fails. A failed handshake
      // is not published as `auth.error`, so it is recorded here.
      const transport = await authEl.connect().catch(() => {
        if (!cancelled) setConnectFailed(true);
        return null;
      });
      if (!transport || cancelled) return;

      const proxy = createRemoteCoreProxy(AppCoreDeclaration, transport);
      proxyRef.current = proxy;

      // bind() fires the callback with initial values once sync completes.
      // The first batch of callbacks signals that the Core is ready.
      let firstBatch = true;
      const unbind = bind(proxy, (name, value) => {
        setAppValues((prev) => ({ ...prev, [name]: value }));
        if (firstBatch) {
          firstBatch = false;
          // Defer so all sync properties are applied before rendering
          queueMicrotask(() => { if (!cancelled) setSynced(true); });
        }
      });
      release = () => { unbind(); proxy.dispose(); };
    })();

    // On logout or unmount, <auth0-gate> closes the WebSocket itself (§3.7).
    // Drop the proxy and the values that came through it.
    return () => {
      cancelled = true;
      release?.();
      proxyRef.current = null;
      setSynced(false);
      setConnectFailed(false);
      setAppValues(NO_APP_VALUES);
    };
  }, [authEl, auth.authenticated]);

  // --- 4. UI ---
  let view: ReactNode;
  if (auth.loading) {
    view = <div>Loading...</div>;
  } else if (!auth.authenticated) {
    view = <button onClick={() => authEl?.login()}>Log in</button>;
  } else if (connectFailed) {
    view = <div>Could not connect to the server.</div>;
  } else if (!synced) {
    // Gate on `synced`, not `auth.connected`.
    // connected=true means WebSocket is open; synced=true means the
    // server has verified the token, built Cores, and returned initial values.
    view = <div>Connecting to server...</div>;
  } else {
    view = (
      <MainApp
        user={appValues.currentUser}
        permissions={appValues.permissions}
        objects={appValues.objects}
        onUpload={(file) => proxyRef.current?.invoke("requestUpload", file.name, file.size)}
        onDelete={(key) => proxyRef.current?.invoke("deleteObject", key)}
      />
    );
  }

  // <auth0-gate> (hidden, manages auth state) stays mounted in every state.
  // Removing it from the DOM closes the WebSocket (§3.7) and ends the
  // subscription above. A non-empty `remote-url` puts it in remote mode.
  return (
    <>
      <auth0-gate
        ref={authRef}
        domain="your-tenant.auth0.com"
        client-id="your-client-id"
        audience="https://api.example.com"
        remote-url="wss://api.example.com/CSBC"
      />
      {view}
    </>
  );
}
```

### 11.2 Subscribing to Remote Core with useWcBindable

A Remote Core Proxy is an EventTarget with a `wcBindable` declaration, so it can be subscribed to via `useWcBindable` if wrapped in an HTMLElement. However, since the proxy is not an HTMLElement, a **simple adapter hook** is provided instead.

```tsx
// useRemoteCore.ts — Convert RemoteCoreProxy to React state
import { useState, useEffect } from "react";
import { bind } from "@wc-bindable/core";
import type { RemoteCoreProxy } from "@wc-bindable/remote";

export function useRemoteCore<V extends object>(
  proxy: RemoteCoreProxy | null,
  initialValues: V,
): V {
  const [values, setValues] = useState<V>(initialValues);

  useEffect(() => {
    if (!proxy) return;
    return bind(proxy, (name, value) => {
      setValues((prev) => ({ ...prev, [name]: value }));
    });
  }, [proxy]);

  return values;
}
```

`<MainApp>` is the component §11.1 renders. It takes plain props and knows nothing about the proxy:

```tsx
// MainApp.tsx — The component §11.1 renders
interface MainAppProps {
  user: { sub: string; email?: string; name?: string } | null;
  permissions: string[];
  objects: string[];
  onUpload: (file: File) => void;
  onDelete: (key: string) => void;
}

export function MainApp({ user, permissions, objects, onUpload, onDelete }: MainAppProps) {
  return (
    <div>
      <h1>Welcome, {user?.name ?? "User"}</h1>
      <p>Permissions: {permissions.join(", ")}</p>
      <ul>
        {objects.map((obj) => (
          <li key={obj}>
            {obj}
            <button onClick={() => onDelete(obj)}>Delete</button>
          </li>
        ))}
      </ul>
      <input
        type="file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onUpload(file);
        }}
      />
    </div>
  );
}
```

§11.1 mirrors the proxy's values in `App` and passes them down. A component that is handed the proxy can instead subscribe by itself with the hook, and render the same `<MainApp>`:

```tsx
// RemoteMainApp.tsx — Subscribe to proxy via useRemoteCore
import { useRemoteCore } from "./useRemoteCore";
import { MainApp } from "./MainApp";
import type { RemoteCoreProxy } from "@wc-bindable/remote";
import type { AppCoreValues } from "./App";

export function RemoteMainApp({ proxy }: { proxy: RemoteCoreProxy }) {
  const app = useRemoteCore<AppCoreValues>(proxy, {
    currentUser: null,
    permissions: [],
    objects: [],
  });

  return (
    <MainApp
      user={app.currentUser}
      permissions={app.permissions}
      objects={app.objects}
      onUpload={(file) => proxy.invoke("requestUpload", file.name, file.size)}
      onDelete={(key) => proxy.invoke("deleteObject", key)}
    />
  );
}
```

To pass the proxy as a prop, `App` keeps it in state (`useState`) instead of the ref used in §11.1.

### 11.3 Minimal Setup (Server)

```typescript
// server.ts
import { createAuthenticatedWSS } from "@csbc-dev/auth0/server";
import { AppCore } from "./AppCore.js";

const wss = await createAuthenticatedWSS({
  port: 3000,
  auth0Domain: "your-tenant.auth0.com",
  auth0Audience: "https://api.example.com",
  allowedOrigins: ["https://app.example.com"],
  createCores: (user) => new AppCore(user),
});
console.log("CSBC Auth0 server listening on :3000");
```

### 11.4 With Token Refresh (In-Band)

```typescript
// In-band refresh scheduled from the token's `exp` claim.
// See §3.4.1 for the full scheduleTokenRefresh() implementation.

// After connect + proxy setup:
const transport = await authShell.connect("wss://api.example.com/CSBC");
const proxy = createRemoteCoreProxy(AppCoreDeclaration, transport);

// Start exp-based refresh scheduler (refreshes 30s before expiry)
const stopRefresh = scheduleTokenRefresh(authShell, proxy);

// On logout or unmount:
stopRefresh();
```

```typescript
// Reconnection after unexpected disconnect (recovery, not routine refresh):
async function handleDisconnect(authShell: AuthShell, proxy: RemoteCoreProxy) {
  try {
    const newTransport = await authShell.reconnect();
    proxy.reconnect(newTransport);
    // ⚠ Core state is re-synced from scratch — values may change
  } catch {
    await authShell.logout();
  }
}
```

### 11.5 Step-Up Authentication

```typescript
// Client side
try {
  await proxy.invoke("deleteAllObjects");
} catch (e) {
  if (e instanceof Error && e.message === "STEP_UP_REQUIRED") {
    // Re-authentication flow
    await authShell.login({
      acr_values: "http://schemas.openid.net/pape/policies/2007/06/multi-factor",
    });
    // Retry after redirect
  }
}

// Server-side Core
async deleteAllObjects(): Promise<void> {
  const amr = this._user.raw["https://api.example.com/amr"];
  if (!Array.isArray(amr) || !amr.includes("mfa")) {
    throw new Error("STEP_UP_REQUIRED");
  }
  // ... actual deletion logic
}
```

The server reads a namespaced custom claim, not `amr`. Auth0 documents `amr` as an ID token claim and lists it among the claim names an Action cannot set, so an access token is not expected to carry it. The tenant's post-login Action has to do two things: require MFA when the request carries the `acr_values` above, and add the claim (here `https://api.example.com/amr`) to the access token once the session has completed MFA. See Auth0's [step-up authentication](https://auth0.com/docs/secure/multi-factor-authentication/step-up-authentication/configure-step-up-authentication-for-web-apps) and [custom claims](https://auth0.com/docs/secure/tokens/json-web-tokens/create-custom-claims) documentation.

---

## 12. Comparison with s3-uploader

| Aspect              | s3-uploader (remote)                           | auth0-gate (remote)                              |
|---------------------|--------------------------------------------|--------------------------------------------------|
| Core responsibility | S3 operations (presign, progress, complete)| User context retention + authorization decisions  |
| Shell responsibility| File selection + XHR upload                | Auth0 SDK operations + WebSocket connection setup |
| Connection timing   | At app startup (immediately per config)    | **Only after authentication succeeds**            |
| Token handling      | None (connection requires no auth)         | Access token sent during connection handshake     |
| Core construction trigger | On WebSocket connection (unconditional) | On WebSocket connection (**after token verification**) |
| reconnect() purpose | Recovery from network disconnection        | Token refresh + network recovery                  |
| Shell's wcBindable  | Proxy of Core properties                   | Auth state (authenticated, user, connected)       |

---

## 13. File Structure (Implementation)

```
packages/auth0/src/
├── shell/
│   └── AuthShell.ts          # EventTarget-based auth Shell
├── components/
│   ├── Auth.ts               # HTMLElement wrapper (extend existing)
│   └── AuthLogout.ts         # Logout button (existing)
├── server/
│   ├── index.ts              # Server-side exports
│   ├── createAuthenticatedWSS.ts  # WSS factory
│   ├── verifyAuth0Token.ts   # JWT verification utility
│   ├── extractTokenFromProtocol.ts # Protocol header parser
│   └── UserCore.ts           # Reference implementation
├── core/
│   └── AuthCore.ts           # Local version (existing, no changes)
├── types.ts                  # Type definitions (extend existing)
├── config.ts                 # Configuration (add remote settings)
├── bootstrapAuth.ts          # Initialization helper
├── exports.ts                # Client-side exports
└── raiseError.ts             # Error utility (existing)
```

---

## 14. Dependencies

### Client-Side (`dependencies`)
- `@auth0/auth0-spa-js` — Auth0 SPA SDK (dynamic import)
- `@wc-bindable/core` (`^0.14.0`) — `bind()`, `isWcBindable()`
- `@wc-bindable/remote` (`^0.14.0`) — `RemoteCoreProxy`, `WebSocketClientTransport`. 0.10 was the first version that enforces the JsonValue wire contract (§5.0)

### Server-Side (`dependencies`)
- `jose` — JWT verification, JWKS retrieval
- `@wc-bindable/remote` (`^0.14.0`) — `RemoteShellProxy`, `WebSocketServerTransport`. 0.13 fixed two ways a peer could end the other side's process, which matters here because the server faces untrusted browsers
- `ws` — WebSocket server (may also be listed as `peerDependencies`)

---

## 15. Open Questions & Future Considerations

### 15.1 Architecture & Protocol

| Item                          | Options                                              | Recommended            |
|-------------------------------|------------------------------------------------------|------------------------|
| Server WebSocket library      | `ws` / Deno native / Node 22+ native                | `ws` (WebSocketLike compatible) |
| Session continuity            | Stateless (fresh Core on reconnect) / session store  | Stateless (initial)    |
| Multi-tenancy support         | `org_id` claim / per-tenant connections              | `org_id` (Auth0 Organizations) |
| Multiple Core bundling        | Single AppCore / namespaced multiplexing             | Single AppCore (initial) |

### 15.2 Token & Authentication

| Item                          | Options                                              | Recommended            |
|-------------------------------|------------------------------------------------------|------------------------|
| Token refresh strategy        | In-band refresh (§3.4.1) / WS reconnection (§3.4.2)   | In-band refresh; WS reconnection for crash recovery only |
| Token handshake method        | Subprotocol bearer (default) / short-lived ticket (§9.3.4) | Subprotocol bearer (initial); ticket for strict compliance |
| Silent renewal vs. in-band refresh | Auth0 SPA SDK's iframe-based silent renewal keeps the Auth0 session alive and rotates the access token in background. In-band refresh (§3.4.1) sends the new token to the WS server. These are complementary, not alternatives: silent renewal feeds `getTokenSilently()`, which `refreshToken()` then forwards. However, in environments where iframe silent renewal is blocked (Safari ITP, third-party cookie restrictions), `useRefreshTokens: true` with Refresh Token Rotation is the only reliable path. | Enable `useRefreshTokens: true` (default). Do not depend on iframe-based silent renewal. |

### 15.3 Authorization

| Item                          | Options                                              | Recommended            |
|-------------------------------|------------------------------------------------------|------------------------|
| Declarative authorization     | `handleConnection()` (§5.3.1, shipped) / native `RemoteShellProxy` hook | Propose `onBeforeCommand` hook upstream to `@wc-bindable/remote` later |
| `requiresRole` metadata       | Extend `IWcBindableCommand` with `requiresRole: string` | Future — after `requiresPermission` is validated in practice |

### 15.4 Multi-Tab & Concurrency

| Item                          | Description                                          | Considerations         |
|-------------------------------|------------------------------------------------------|------------------------|
| Concurrent tab token conflict | When multiple tabs share the same Auth0 SPA SDK session, simultaneous `getTokenSilently({ cacheMode: "off" })` calls can race. With Refresh Token Rotation enabled, the first call consumes the refresh token and the second may fail with `invalid_grant`. | Auth0 SPA SDK v2 mitigates this via internal locking (`useRefreshTokens` + `cacheLocation: "memory"`). Verify behavior with your Auth0 tenant. If still problematic, consider a `BroadcastChannel`-based coordinator that ensures only one tab refreshes at a time and shares the result. |
| Cross-tab state sync          | If one tab logs out, other tabs' WebSocket connections remain open until their token expires or the server detects staleness. | Options: (1) `BroadcastChannel` to propagate logout across tabs immediately. (2) Server-initiated close (§15.5). (3) Accept eventual consistency — in-band refresh will fail on the next cycle, triggering logout. Recommendation: option (3) for simplicity initially; add `BroadcastChannel` if users report confusion. |

### 15.5 Server-Initiated Actions

| Item                          | Description                                          | Considerations         |
|-------------------------------|------------------------------------------------------|------------------------|
| Server-initiated logout       | An admin force-revokes a user's session (e.g., via Auth0 Dashboard or Management API). The server needs to notify the client. | Options: (1) Close the WebSocket with a specific close code (e.g., `4401`). The client's `connected=false` handler checks the code and triggers `logout()`. (2) Send a custom `update` message (e.g., `{ type: "update", name: "auth:revoked", value: true }`) and let the client react. (3) Rely on in-band refresh failure — the next `auth:refresh` will fail because the token was revoked. Recommendation: (1) is cleanest. Close with `4403`: clients read it as "sign in again", while `4401` means that the session merely expired and makes them reconnect (§3.4.3). `createAuthenticatedWSS()` offers no way to find the connection of a given user yet; use `handleConnection()` and keep the sockets yourself. |
| Server-side token expiry enforcement | If in-band refresh is late (client timer drift, suspended tab), the server holds a stale session. | Shipped: the server closes the WebSocket (code `4401`) if no refresh arrives within `exp + sessionGraceMs` (default 60 seconds). |

### 15.6 Operational Concerns

| Item                          | Description                                          | Considerations         |
|-------------------------------|------------------------------------------------------|------------------------|
| Connection rate limiting      | After login, the client immediately attempts `connect()`. A malicious or buggy client could flood the server with connection attempts. | Apply rate limiting at the WebSocket server level: per-IP connection rate, per-token connection rate. `createAuthenticatedWSS` has no hook for it. In production, this is typically handled by the reverse proxy (nginx `limit_req`, Cloudflare rate rules) rather than application code. |
| Observability hooks           | Authentication failures, token verification errors, and connection lifecycle events need to be observable for monitoring and alerting. | Shipped as `onEvent` on `createAuthenticatedWSS` and `handleConnection`; `README-REMOTE.md` lists the event types. |
| Health check endpoint         | Load balancers need a way to verify the server is healthy without authenticating. | Reserve a subprotocol `auth0-gate.healthcheck` that the server responds to with an immediate close (code 1000). Alternatively, expose a separate HTTP `/health` endpoint alongside the WebSocket server. Recommendation: HTTP `/health` is simpler and more conventional. |
