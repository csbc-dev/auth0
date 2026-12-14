# @csbc-dev/auth0 — Local mode

This document covers **local mode**: `<auth0-gate>` drives Auth0 in the browser and exposes the access token to application JS so it can attach `Authorization: Bearer` headers to outbound HTTP requests.

In the **CSBC (Core/Shell Bindable Component)** taxonomy this is the **Case A** shape: the Core remains in the browser because the Auth0 SPA SDK, redirect callback handling, and token lifecycle are browser-anchored.

For WebSocket-backed remote deployments where the token stays inside the element and is never handed to application code, see [README-REMOTE.md](README-REMOTE.md).

For the protocol / server-side details of the remote variant, see [SPEC-REMOTE.md](SPEC-REMOTE.md).

## Mode

Local mode is the default. It is selected when:

- no `mode` attribute is set **and** `remote-url` is absent **or** the empty string `""` (empty is treated as unset — see [README-REMOTE.md §Mode](README-REMOTE.md#mode)), or
- `mode="local"` is set explicitly.

In local mode:

- `authEl.token` returns the current access token (or `null`).
- `await authEl.getToken()` returns the current access token via Auth0's `getTokenSilently()` — the SDK serves the cached token when one is available and only performs a silent network refresh when the cache is empty or stale. Use this in your outbound-request bridge; the Auth0 SDK handles the cache-vs-refresh decision internally.
- The token is **still omitted** from the wcBindable surface — it is JS-only, never reachable via `data-wcs` / `bind()`.

## Why this exists

Authentication is one of the most common cross-cutting concerns in SPAs. Login flows, token refresh, user profile retrieval, and route protection require significant imperative code.

`@csbc-dev/auth0` moves authentication logic into a reusable component and exposes the result as bindable state.

With `@wcstack/state`, the flow becomes:

1. `<auth0-gate>` initializes the Auth0 client on connect
2. redirect callback is handled automatically
3. auth results return as `authenticated`, `user`, `loading`, `error`
4. UI binds to those paths with `data-wcs` (access token is JS-only — see §State Surface)

## Install

```bash
npm install @csbc-dev/auth0
```

### Peer dependency

`@csbc-dev/auth0` requires the Auth0 SPA SDK:

```bash
npm install @auth0/auth0-spa-js
```

## Quick Start

### 1. Basic authentication with state binding

When `<auth0-gate>` connects to the DOM, it initializes the Auth0 client, handles any pending redirect callback, and syncs authentication state.

```html
<script type="module" src="https://esm.run/@wcstack/state/auto"></script>
<script type="module" src="https://esm.run/@csbc-dev/auth0/auto"></script>

<wcs-state>
  <script type="module">
    export default {
      isLoggedIn: false,
      currentUser: null,
      authLoading: true,
    };
  </script>

  <auth0-gate
    id="auth"
    domain="example.auth0.com"
    client-id="your-client-id"
    redirect-uri="https://app.example.com/callback"
    audience="https://api.example.com"
    data-wcs="
      authenticated: isLoggedIn;
      user: currentUser;
      loading: authLoading
    ">
  </auth0-gate>

  <template data-wcs="if: authLoading">
    <p>Authenticating...</p>
  </template>

  <template data-wcs="if: isLoggedIn">
    <p data-wcs="textContent: currentUser.name"></p>
    <auth0-logout target="auth">Sign Out</auth0-logout>
  </template>

  <template data-wcs="if: !isLoggedIn">
    <button data-authtarget="auth">Sign In</button>
  </template>
</wcs-state>
```

### 2. Login trigger from state

Use `trigger` to initiate login from a state method:

```html
<wcs-state>
  <script type="module">
    export default {
      isLoggedIn: false,
      currentUser: null,
      shouldLogin: false,

      login() {
        this.shouldLogin = true;
      },
    };
  </script>

  <auth0-gate
    domain="example.auth0.com"
    client-id="your-client-id"
    data-wcs="
      authenticated: isLoggedIn;
      user: currentUser;
      trigger: shouldLogin
    ">
  </auth0-gate>

  <template data-wcs="if: !isLoggedIn">
    <button data-wcs="onclick: login">Sign In</button>
  </template>
</wcs-state>
```

`trigger` is a **one-way command surface**:

- writing `true` starts `login()`
- it resets itself to `false` after completion
- both transitions emit `auth0-gate:trigger-changed`, so a bound spinner can follow the login

```
external write:  false → true   Dispatches auth0-gate:trigger-changed, starts login
auto-reset:      true  → false  Dispatches auth0-gate:trigger-changed
```

### 3. Popup login mode

Use the `popup` attribute to open a popup window instead of redirecting:

```html
<auth0-gate
  domain="example.auth0.com"
  client-id="your-client-id"
  popup
  data-wcs="authenticated: isLoggedIn; user: currentUser">
</auth0-gate>
```

### 4. Authenticated API requests

This is the core reason to use local mode. The access token is omitted from the bindable surface (security — see §State Surface), so you drive outbound fetches from an imperative bridge: the `authenticated` state plus the `getToken()` method.

```html
<auth0-gate
  id="auth"
  domain="example.auth0.com"
  client-id="your-client-id"
  audience="https://api.example.com">
</auth0-gate>

<script type="module">
  import { bind } from "https://esm.run/@wc-bindable/core";

  const auth = document.getElementById("auth");

  // bind() delivers the current value first, then every change. A bare
  // event listener is easy to register too late: after a redirect login the
  // user is signed in by the time initialization has finished.
  bind(auth, async (name, value) => {
    if (name !== "authenticated" || !value) return;
    const token = await auth.getToken();
    if (!token) return; // no token to be had — see auth.error
    const res = await fetch("/api/users", {
      headers: { Authorization: `Bearer ${token}` },
    });
    // ... render res into your UI / framework state of choice
  });
</script>
```

Two things this example deliberately does NOT do, because no public contract of this package supports it today:

- It does not bind `token` through `data-wcs` — the bindable surface omits `token` by design.
- It does not invoke a state method from a bindable property change. If you wire this through a state-binding system, surface `getToken()` from a button-driven `onclick:` handler (the convention shown in §2 above) or from your own listener registered on the auth element.

> **Remote mode note:** if your deployment uses remote mode, `authEl.token` returns `null` and `authEl.getToken()` throws by design — application code does not see the token. See [README-REMOTE.md](README-REMOTE.md).

## State Surface vs Command Surface

`<auth0-gate>` exposes two different kinds of properties.

### Output state (bindable auth state)

These properties represent the current authentication state and are the main CSBC surface:

| Property | Type | Description |
|----------|------|-------------|
| `authenticated` | `boolean` | `true` when the user is logged in |
| `user` | `AuthUser \| null` | User profile from Auth0 |
| `loading` | `boolean` | `true` during initialization or login |
| `error` | `AuthError \| Error \| null` | Authentication error |

> In remote mode, `connected` is also part of the bindable surface (WebSocket transport state). See [README-REMOTE.md](README-REMOTE.md).

The access **token** is intentionally NOT in the bindable surface. In local mode it is exposed as a JS-only getter (`authEl.token`) and via `await authEl.getToken()` for code paths that genuinely need to attach it to outbound requests.

### Input / command surface

These properties control authentication from HTML, JS, or `@wcstack/state` bindings:

| Property | Type | Description |
|----------|------|-------------|
| `domain` | `string` | Auth0 tenant domain |
| `client-id` | `string` | Auth0 application client ID |
| `redirect-uri` | `string` | Redirect URI after login |
| `audience` | `string` | API audience identifier. Optional; when omitted, Auth0 issues an opaque access token usable only for the ID-token flow. Set this whenever application code attaches `Authorization: Bearer` headers to a backend, or when RBAC `permissions` / `roles` are needed. |
| `scope` | `string` | OAuth scopes (default: `openid profile email`) |
| `trigger` | `boolean` | One-way login trigger |
| `popup` | `boolean` | Use popup instead of redirect |

## Error contract

`@csbc-dev/auth0` follows an **observable error** contract: errors raised by the Auth0 SDK surface as state you bind to, not as rejected promises. This keeps UI code declarative — you render from `error` / `loading`, rather than wrapping every call in `try / catch`.

### Default: Auth0 SDK failures resolve, not reject

`await` on the following methods **resolves** even when the underlying Auth0 SDK call fails. The error is published to the `error` property and dispatched as `auth0-gate:error`, and `loading` is reliably cleared:

| Method | On Auth0 SDK failure |
|--------|----------------------|
| `authEl.initialize()` | resolves; `error` set, `loading` cleared |
| `authEl.login(options?)` | resolves; `error` set, `loading` cleared |
| `authEl.logout(options?)` | resolves; `error` set |
| `authEl.getToken(options?)` | resolves with `null`; `error` set |

```js
await authEl.login();          // does NOT throw on Auth0 errors
if (authEl.error) { ... }      // observe via state instead
```

The `trigger` one-way command follows the same contract — triggering a failed login leaves the failure in `authEl.error` and still resets `trigger` / dispatches `auth0-gate:trigger-changed`.

### Exceptions: these paths DO reject

A small set of failures are programmer / I/O errors that cannot be meaningfully represented as UI state, so they reject. Nothing on the element throws synchronously: `await` the call, or use `.catch()`.

- **Precondition violations**: missing `domain` / `client-id`, calling `login()` / `logout()` / `getToken()` on an element whose initialization has failed, calling `getToken()` in remote mode, missing `remote-url` or `audience` for `connect()`. An initialization that failed leaves its cause in `error`.
- **WebSocket I/O** (remote mode only): `connect()` / `reconnect()` reject on handshake failure; `refreshToken()` rejects on timeout, close, or send error. See [README-REMOTE.md](README-REMOTE.md).

### Practical rule

- Binding to UI → read `error` / `loading` / `authenticated`. Never rely on `await authEl.login()` throwing.
- Calling `connect()` / `reconnect()` / `refreshToken()` directly → wrap in `try / catch` or `.catch()`. The same error is also visible via `error`, so UI and caller-side handling can co-exist without double-reporting (pick one as authoritative in your code).

## Architecture

`@csbc-dev/auth0` follows the CSBC architecture.

### Core: `AuthCore`

`AuthCore` is a pure `EventTarget` class. It contains:

- Auth0 SPA SDK client initialization
- redirect callback handling
- login / logout / token management
- auth state transitions
- `wc-bindable-protocol` declaration

"Headless" here means **without the Shell element**, not without a browser. `AuthCore` depends on `@auth0/auth0-spa-js`, `globalThis.location`, and `globalThis.history`, so it requires a browser-like environment — it will not run under bare Node.js / Deno / Cloudflare Workers. The CSBC pattern is runtime-agnostic; this particular Core implementation is bound to the browser by its Auth0 SDK and redirect-callback dependencies. See §Headless Usage and the Design Notes at the end of this file for the full caveat.

### Shell: `<auth0-gate>`

`<auth0-gate>` is a thin `HTMLElement` wrapper around `AuthShell` (which itself wraps `AuthCore`). It adds:

- attribute / property mapping
- DOM lifecycle integration
- automatic initialization on connect
- declarative execution helpers such as `trigger` and `popup`

This split keeps the auth logic portable while allowing DOM-based binding systems such as `@wcstack/state` to interact with it naturally.

### Target injection

The Core dispatches events directly on the Shell via **target injection**, so no event re-dispatch is needed.

## Headless Usage (Core only)

`AuthCore` can be used without the Shell element. Since it declares `static wcBindable`, you can use `@wc-bindable/core`'s `bind()` to subscribe to its state:

```typescript
import { AuthCore } from "@csbc-dev/auth0";
import { bind } from "@wc-bindable/core";

const core = new AuthCore();

const unbind = bind(core, (name, value) => {
  console.log(`${name}:`, value);
});

await core.initialize({
  domain: "example.auth0.com",
  clientId: "your-client-id",
});

if (!core.authenticated) {
  await core.login();
}

unbind();
```

> **Note:** `AuthCore` requires browser globals (`location`, `history`) for redirect callback handling, and depends on `@auth0/auth0-spa-js` which itself requires a browser environment. "Headless" here means **without the Shell element**, not without a browser.

## Staying signed in across page reloads

With the defaults, **reloading the page signs the user out of the page**: `cache-location="memory"` drops the tokens, and with `use-refresh-tokens` the Auth0 SDK does not look for the Auth0 session either. The Auth0 session itself is still there, so the next `login()` usually returns at once without asking for a password.

| You want | Set | Price |
|----------|-----|-------|
| Nothing persisted in the browser | the defaults | One `login()` after every reload |
| A reload that keeps the user signed in | `cache-location="localstorage"` | Tokens survive in `localStorage`, where an XSS can read them |
| The same without `localStorage` | `use-refresh-tokens="false"` | The SDK asks Auth0 through an iframe. Browsers that block third-party cookies break it unless the tenant uses a custom domain on your own site |

## Redirect Callback

When the user returns from Auth0's login page, the URL contains `code` and `state` query parameters. `<auth0-gate>` automatically detects and processes this callback during initialization:

1. Calls `handleRedirectCallback()` on the Auth0 client
2. Removes `code` and `state` from the URL via `history.replaceState()`
3. Syncs authentication state (`authenticated`, `user`, `token`)

No additional configuration or route handling is required.

### Returning to where the user was

Auth0 brings the user back to `redirect-uri`, not to the page they came from. Pass `appState` to `login()`; it comes back with the callback:

```js
await auth.login({ appState: { returnTo: location.pathname } });

// after the redirect
await auth.connectedCallbackPromise;
if (auth.appState?.returnTo) router.replace(auth.appState.returnTo);
```

`appState` is a JS-only property, and `null` on every page load that processed no callback. The other options of `login()` are Auth0 authorization parameters. In `popup` mode the page is never left, so `appState` is ignored.

### Caveats

- **Another OAuth flow on the same page.** A URL with both `code` and `state` is taken for Auth0's. If it is not, `error` reports `Invalid state`, the parameters stay in the URL, and a user who already has a session stays signed in.
- **One `<auth0-gate>` per page.** Only one of them can redeem the `code`. A second one ends up signed out with the same error.

- **Only `code` and `state` are stripped.** Auth0 may also append `session_state` on success or `error` / `error_description` on failure. Those parameters are intentionally **left in place** so application code can inspect them — `error` / `error_description` in particular are useful for surfacing OIDC-level failures that never reach `handleRedirectCallback()`. If you don't want them visible in the address bar, strip them yourself after `await authEl.connectedCallbackPromise`.
- **SPA routers may not see the URL change.** `history.replaceState()` does not fire a `popstate` event, so React Router / Vue Router / TanStack Router will not re-evaluate routes after the strip. In practice this is fine — the strip only removes query parameters, not the path — but if your route depends on `useSearchParams()` / `useRoute().query`, force a re-read after `connectedCallbackPromise` resolves, or take ownership of the redirect URL yourself by intercepting before `<auth0-gate>` initializes.

## Programmatic Usage

```javascript
const authEl = document.querySelector("auth0-gate");

// Wait for initialization
await authEl.connectedCallbackPromise;

// Read state
console.log(authEl.authenticated); // boolean
console.log(authEl.user);          // user profile or null
console.log(authEl.token);         // access token or null (local mode only)
console.log(authEl.loading);       // boolean
console.log(authEl.error);         // error or null
console.log(authEl.appState);      // what login({ appState }) was given, after the redirect

// Access underlying Auth0 client
console.log(authEl.client);        // Auth0Client instance

// Methods
await authEl.login();
await authEl.logout();
const token = await authEl.getToken();  // local mode only
```

## Optional DOM Triggering

If `autoTrigger` is enabled (default), clicking an element with `data-authtarget` triggers the corresponding `<auth0-gate>` element's login:

```html
<button data-authtarget="auth">Sign In</button>
<auth0-gate id="auth" domain="example.auth0.com" client-id="your-client-id"></auth0-gate>
```

Event delegation is used — works with dynamically added elements. The `closest()` API handles nested elements (e.g., icon inside a button).

If the target id does not match any element, or the matched element is not a `<auth0-gate>`, the click is silently ignored.

This is a convenience feature. In wc-bindable applications, **state-driven triggering via `trigger`** is usually the primary pattern.

## Elements

### `<auth0-gate>`

| Attribute | Type | Default | Description |
|-----------|------|---------|-------------|
| `domain` | `string` | — | Auth0 tenant domain |
| `client-id` | `string` | — | Auth0 application client ID |
| `redirect-uri` | `string` | — | Redirect URI after login. An absolute URL, exactly as listed under **Allowed Callback URLs** in the Auth0 application — it is sent as written |
| `audience` | `string` | — | API audience identifier (optional — omit for ID-token-only flows; required for Bearer-token API calls and for remote mode) |
| `scope` | `string` | `openid profile email` | OAuth scopes |
| `cache-location` | `"memory" \| "localstorage"` | `memory` | Token cache location. Decides what a [page reload](#staying-signed-in-across-page-reloads) does |
| `use-refresh-tokens` | `boolean` | `true` | Use refresh tokens for silent renewal. Set `use-refresh-tokens="false"` to opt out |
| `popup` | `boolean` | `false` | Use popup instead of redirect for login. `popup="false"` is the same as leaving it out |
| `mode` | `"local" \| "remote"` | inferred | Explicit deployment mode. Defaults to `local` unless `remote-url` is set to a non-empty value (empty `remote-url=""` is treated as unset — see [README-REMOTE.md](README-REMOTE.md)) |

| Property | Type | Bindable? | Description |
|----------|------|-----------|-------------|
| `authenticated` | `boolean` | yes | `true` when logged in |
| `user` | `AuthUser \| null` | yes | User profile |
| `loading` | `boolean` | yes | `true` during initialization or login |
| `error` | `AuthError \| Error \| null` | yes | Error info |
| `trigger` | `boolean` | yes | Set to `true` to execute login |
| `token` | `string \| null` | **no — JS only** | Access token. Reachable as `authEl.token`; absent from the `data-wcs` bindable surface for security. **Remote mode: always `null`.** |
| `client` | `Auth0Client` | no — JS only | Underlying Auth0 client instance |
| `appState` | `unknown` | no — JS only | The `appState` given to `login()`, once the [redirect callback](#returning-to-where-the-user-was) brought it back; otherwise `null` |
| `mode` | `"local" \| "remote"` | no | Resolved mode (see attribute) |

| Method | Description |
|--------|-------------|
| `initialize()` | Initialize the Auth0 client (called automatically on connect) |
| `login(options?)` | Start login (redirect or popup based on `popup` attribute) |
| `logout(options?)` | Logout from Auth0 |
| `getToken(options?)` | Get access token silently. **Remote mode: throws.** |

### `<auth0-logout>`

Declarative logout element. Clicking it triggers logout on the associated `<auth0-gate>`.

| Attribute | Type | Default | Description |
|-----------|------|---------|-------------|
| `target` | `string` | — | ID of the `<auth0-gate>` element |
| `return-to` | `string` | — | URL to redirect after logout |

Target resolution:
- If `target` is set: resolve by ID only — there is no fallback. If the ID does not match a `<auth0-gate>`, the click is ignored **and `console.warn` is emitted** so the misconfiguration is visible (mistyped ID, target removed from the DOM, etc.). The fallback chain is intentionally suppressed in this branch so a typo silently logging out the wrong element cannot happen.
- If `target` is not set: closest ancestor `<auth0-gate>`, then first `<auth0-gate>` in the document. When even those return nothing the click is silently ignored — the page legitimately has no auth element on screen (SSR, unrelated routes that still load the script), and warning would noise up unrelated logs.

## wc-bindable-protocol

Both `AuthCore` and `<auth0-gate>` declare `wc-bindable-protocol` compliance, making them interoperable with any framework or component that supports the protocol.

### Core (`AuthCore`)

`AuthCore` declares the bindable auth state that any runtime can subscribe to:

```typescript
static wcBindable = {
  protocol: "wc-bindable",
  version: 1,
  properties: [
    { name: "authenticated", event: "auth0-gate:authenticated-changed" },
    { name: "user",          event: "auth0-gate:user-changed" },
    { name: "token",         event: "auth0-gate:token-changed" },
    { name: "loading",       event: "auth0-gate:loading-changed" },
    { name: "error",         event: "auth0-gate:error" },
  ],
};
```

Headless consumers call `core.login()` / `core.logout()` directly — no `trigger` needed.

> Note: `AuthCore.wcBindable` includes `token`, but `AuthShell.wcBindable` and the `<auth0-gate>` element intentionally omit it (security). Binding systems work against the Shell, not the Core.

### Shell (`<auth0-gate>`)

The Shell deliberately **omits `token`** from the bindable surface and **adds `connected`** for remote-transport state. The custom element extends that with `trigger` so binding systems can execute login declaratively:

```typescript
// AuthShell.wcBindable — the shape exposed to remote / DOM binding.
// Note: no `token`; instead `connected` is included.
static wcBindable = {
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

// <auth0-gate> custom element extends the Shell with `trigger`.
static wcBindable = {
  ...AuthShell.wcBindable,
  properties: [
    ...AuthShell.wcBindable.properties,
    { name: "trigger", event: "auth0-gate:trigger-changed" },
  ],
};
```

## TypeScript Types

```typescript
import type {
  AuthUser, AuthError,
  AuthCoreValues, AuthShellValues, AuthValues,
  Auth0ClientOptions,
  AuthMode,
} from "@csbc-dev/auth0";
```

```typescript
// User profile
interface AuthUser {
  sub: string;
  name?: string;
  email?: string;
  picture?: string;
  [key: string]: any;
}

// Auth error
interface AuthError {
  error: string;
  error_description?: string;
  [key: string]: any;
}

// Core (headless) — includes `token` because the Core is the local-only
// JS API; consumers are expected to read it directly.
interface AuthCoreValues {
  authenticated: boolean;
  user: AuthUser | null;
  token: string | null;
  loading: boolean;
  error: AuthError | Error | null;
}
```

> `AuthShellValues` and `AuthValues` are used by the remote-capable Shell — see [README-REMOTE.md](README-REMOTE.md).

## Why this works well with `@wcstack/state`

`@wcstack/state` uses path strings as the only contract between UI and state. `<auth0-gate>` fits this model naturally:

- `<auth0-gate>` initializes and manages the Auth0 lifecycle
- auth results return as `authenticated`, `user`, `loading`, `error`
- UI binds to those paths without writing auth glue code

This makes authentication look like ordinary state updates.

## Framework Integration

Since `<auth0-gate>` is CSBC + `wc-bindable-protocol`, it works with any framework through thin adapters from `@wc-bindable/*`.

### TypeScript: declaring the custom elements in JSX / templates

Custom elements are not in the default JSX / Vue intrinsic-element table, so TypeScript flags `<auth0-gate ref={ref}>` as "no such element" even though the runtime works. Add a one-time module augmentation per project — typically in `src/types/auth0-gate.d.ts`:

```ts
// React 18.3+ / 19: augment the `react` module's JSX namespace.
// @types/react 19 no longer reads the global `JSX` namespace.
import type { DetailedHTMLProps, HTMLAttributes } from "react";
import type { Auth, AuthLogout, AuthSession } from "@csbc-dev/auth0";

type Custom<T> = DetailedHTMLProps<HTMLAttributes<T>, T> & {
  // Attribute-style props you intend to write in JSX. All optional.
  domain?: string;
  "client-id"?: string;
  "redirect-uri"?: string;
  audience?: string;
  scope?: string;
  "remote-url"?: string;
  mode?: "local" | "remote";
  "cache-location"?: "memory" | "localstorage";
  // "false", not {false}: React leaves an attribute out when its value is
  // `false`, and leaving these two out means `true`.
  "use-refresh-tokens"?: "true" | "false";
  popup?: boolean;
};

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "auth0-gate": Custom<Auth>;
      "auth0-logout": Custom<AuthLogout> & { target?: string; "return-to"?: string };
      "auth0-session": Custom<AuthSession> & {
        target?: string;
        core?: string;
        url?: string;
        "auto-connect"?: "true" | "false";
      };
    }
  }
}
```

For Vue, augment `@vue/runtime-core`'s `GlobalComponents` instead:

```ts
import type { Auth, AuthLogout, AuthSession } from "@csbc-dev/auth0";

declare module "@vue/runtime-core" {
  interface GlobalComponents {
    "auth0-gate": Auth;
    "auth0-logout": AuthLogout;
    "auth0-session": AuthSession;
  }
}
```

Without this, the JSX / template type checker rejects the element at compile time even though the browser-side behaviour is correct. The augmentation file ships once per app, not per component.

### React

```tsx
import { useWcBindable } from "@wc-bindable/react";
import type { Auth, AuthValues } from "@csbc-dev/auth0";

function AuthGuard() {
  // ref is a callback ref; auth is the element itself (null until attached).
  const [ref, { authenticated, user, loading }, auth] =
    useWcBindable<Auth, AuthValues>();

  return (
    <>
      <auth0-gate ref={ref}
        domain="example.auth0.com"
        client-id="your-client-id" />
      {loading && <p>Loading...</p>}
      {authenticated ? (
        <p>Welcome, {user?.name}</p>
      ) : (
        <button onClick={() => auth?.login()}>Sign In</button>
      )}
    </>
  );
}
```

### Vue

```vue
<script setup lang="ts">
import { useWcBindable } from "@wc-bindable/vue";
import type { Auth, AuthValues } from "@csbc-dev/auth0";

// Keep the pair in one object. A ref that is a top-level binding of its own
// is unwrapped in the template, so `:ref="ref"` would pass its value (null).
const gate = useWcBindable<Auth, AuthValues>();
</script>

<template>
  <auth0-gate :ref="gate.ref"
    domain="example.auth0.com"
    client-id="your-client-id" />
  <p v-if="gate.values.loading">Loading...</p>
  <p v-else-if="gate.values.authenticated">Welcome, {{ gate.values.user?.name }}</p>
  <button v-else @click="gate.ref.value?.login()">Sign In</button>
</template>
```

### Svelte

```svelte
<script>
import { wcBindable } from "@wc-bindable/svelte";

let authenticated = $state(false);
let user = $state(null);
let loading = $state(true);
</script>

<auth0-gate domain="example.auth0.com" client-id="your-client-id"
  use:wcBindable={{ onUpdate: (name, v) => {
    if (name === "authenticated") authenticated = v;
    if (name === "user") user = v;
    if (name === "loading") loading = v;
  }}} />

{#if loading}
  <p>Loading...</p>
{:else if authenticated}
  <p>Welcome, {user?.name}</p>
{:else}
  <p>Please sign in</p>
{/if}
```

### Solid

```tsx
import { createWcBindable } from "@wc-bindable/solid";
import type { Auth, AuthValues } from "@csbc-dev/auth0";

function AuthGuard() {
  const [values, directive] = createWcBindable<AuthValues>();

  return (
    <>
      <auth0-gate ref={directive}
        domain="example.auth0.com"
        client-id="your-client-id" />
      <Show when={!values.loading} fallback={<p>Loading...</p>}>
        <Show when={values.authenticated}
          fallback={<button onClick={() => document.querySelector<Auth>("auth0-gate")?.login()}>Sign In</button>}>
          <p>Welcome, {values.user?.name}</p>
        </Show>
      </Show>
    </>
  );
}
```

### Vanilla — `bind()` directly

```javascript
import { bind } from "@wc-bindable/core";

const authEl = document.querySelector("auth0-gate");

bind(authEl, (name, value) => {
  console.log(`${name} changed:`, value);
});
```

## Configuration

```javascript
import { bootstrapAuth } from "@csbc-dev/auth0";

bootstrapAuth({
  autoTrigger: true,
  triggerAttribute: "data-authtarget",
  tagNames: {
    auth: "auth0-gate",
    authLogout: "auth0-logout",
  },
});
```

## Design Notes

- `authenticated`, `user`, `loading`, `error` are **bindable output state**
- `token` is **JS-only** in local mode (`authEl.token` / `await authEl.getToken()`) and is intentionally absent from the bindable surface for security
- `domain`, `client-id`, `trigger` are **input / command surface**
- `trigger` is intentionally one-way: writing `true` executes login, reset emits completion
- initialization happens once, as soon as the element is connected and both `domain` and `client-id` are set — they may arrive after `connectedCallback`, e.g. from `<auth0-config>`. Changing them after that does not re-initialize. `null` and `undefined` written to a property remove the attribute
- another user signing in on the same page (`popup`) is published as `authenticated` `false`, then `true`
- redirect callback is automatically detected and processed during initialization
- `<auth0-logout>` with explicit `target` resolves by ID only (no fallback); without `target`, it falls back to closest ancestor, then first-in-document
- `popup` mode uses `loginWithPopup` — no redirect required, state syncs after popup closes. **Failure modes** (popup blocked by browser, user closes the popup without authenticating, popup times out) all surface the same way: `error` is set to the raw `loginWithPopup` rejection (typically a `PopupCancelledError`, `PopupTimeoutError`, or `Error("Unable to open a popup for loginWithPopup")`) and `loading` is cleared. The promise from `authEl.login()` does **not** reject — the contract is observable via `error` / `auth0-gate:error`. Inspect `error.message` / `error.error` if you need to branch on the specific cause
- Shell methods (`login()`, `logout()`, `getToken()`) await initialization before executing — safe to call immediately after connect
- `@auth0/auth0-spa-js` is a peer dependency — bring your own version
- `AuthCore` requires browser globals — "headless" means without the Shell, not without a browser. The CSBC architecture's general claim that "Core is runtime-agnostic" is a property of the *pattern*, not a guarantee of every Core implementation: `AuthCore` depends on `@auth0/auth0-spa-js`, `globalThis.location`, and `globalThis.history`, so it will **not** run under Node.js / Deno / Cloudflare Workers. A different authentication backend with a Node-compatible SDK could be wrapped as a Core that does cross runtimes; this particular Core does not
- `connectedCallbackPromise` (also exposed on `<auth0-session>`) is a wc-bindable-protocol convention, not part of the Web Components standard. The element opts in via the `static hasConnectedCallbackPromise = true` marker, and the promise resolves once `initialize()` has settled. Treat it as a stable part of this package's public API; do not assume other custom-element libraries expose the same property
