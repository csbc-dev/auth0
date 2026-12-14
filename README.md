# @csbc-dev/auth0

`@csbc-dev/auth0` is a headless authentication component for the wc-bindable ecosystem.

It is not a visual UI widget. It is an **I/O node** that connects Auth0 authentication to reactive state:

- **`<auth0-config>`**: fetches public boot config (`domain`, `clientId`, `audience`, `remoteUrl`) from a JSON endpoint and exposes it as bindable state
- **`<auth0-gate>` input / command surface**: `domain`, `client-id`, `trigger`, login/logout/token/connect commands
- **`<auth0-gate>` output state surface**: `authenticated`, `user`, `loading`, `error` (+ `connected` in remote mode)

Authentication state can be expressed declaratively in HTML, without writing OAuth flows, token management, or login/logout glue code in your UI layer.

`@csbc-dev/auth0` follows the **CSBC (Core/Shell Bindable Component)** architecture:

- **Core** (`AuthCore`) handles Auth0 SDK interaction, token management, and auth state
- **Shells** (`<auth0-config>`, `<auth0-gate>`, `<auth0-session>`) connect config, auth state, and remote readiness to the DOM
- frameworks and binding systems consume it through [wc-bindable-protocol](https://github.com/wc-bindable-protocol/wc-bindable-protocol)

`@csbc-dev/auth0` spans two CSBC shapes. In **local mode** it is the **Case A** shape: the Core itself is browser-anchored because the Auth0 SPA SDK and redirect callback flow require browser globals. In **remote mode** the element becomes a thin browser-side gatekeeper for authenticated access to server-side Cores, typically paired with `<auth0-session>`.

## Two deployment modes

`<auth0-gate>` supports two distinct modes. They share the same element and the same bindable surface, but they differ in **where the access token lives** and **what application code can do with it**.

### Local mode — [README-LOCAL.md](README-LOCAL.md)

Auth0 runs in the browser. Your application reads the token from the element to attach `Authorization: Bearer` headers to outbound HTTP requests.

- `authEl.token` returns the current access token.
- `await authEl.getToken()` returns the current one, refreshing it first when it has expired.
- Token is still omitted from the wcBindable surface (not reachable via `data-wcs` / `bind()`).

Selected when no `mode` attribute is set and `remote-url` is either absent or the empty string `""`, or explicitly via `mode="local"`. This is the default.

### Remote mode — [README-REMOTE.md](README-REMOTE.md) · [SPEC-REMOTE.md](SPEC-REMOTE.md)

`<auth0-gate>` acts as a gatekeeper to server-side Cores over an authenticated WebSocket. The token is sent only at the WebSocket handshake and during in-band `auth:refresh`. **Application code does not see the token.**

- `authEl.token` returns `null`.
- `authEl.getToken()` throws.
- `authEl.getTokenExpiry()` returns the `exp` claim for refresh scheduling without exposing token material.
- `connected` is added to the wcBindable surface (WebSocket transport state).

Selected by `mode="remote"`, or implicitly by setting `remote-url` to a **non-empty** value. An empty `remote-url=""` is treated as unset (see "Empty vs unset `remote-url`" in [README-REMOTE.md](README-REMOTE.md#mode)), so dynamic bindings that initially resolve to an empty string do not flip the element into remote mode prematurely. `mode="remote"` overrides this and forces remote mode even when `remote-url` is empty.

Paired with `<auth0-session target="auth">`, which owns the three-stage readiness sequence (authenticated → connected → initial sync) and exposes a single `ready` signal for `data-wcs`. The server-side Core is described by the payload element nested inside it.

## Install

```bash
npm install @csbc-dev/auth0 @auth0/auth0-spa-js
```

Remote deployments additionally need `@wc-bindable/remote`.

> **`@wc-bindable/*` version:** this package depends on `@wc-bindable/core` and `@wc-bindable/remote` `^0.14.0`, resolved from the npm registry (a plain `npm install` is enough to work on it from source), and needs Node.js 22 or later, as they do. Since 0.10, `@wc-bindable/remote` only puts JSON values on the wire — command arguments, command return values and Core property values must be JSON (no `undefined` fields, `Date`s, class instances or DOM `Event`s). See [README-REMOTE.md §Wire values must be JSON](README-REMOTE.md#wire-values-must-be-json).

## Which doc should I read?

| If you… | Read |
|---------|------|
| Call `fetch('/api/...')` from browser JS with a Bearer token | [README-LOCAL.md](README-LOCAL.md) |
| Connect to a WebSocket backend that constructs server-side Cores after auth | [README-REMOTE.md](README-REMOTE.md) |
| Need the full remote protocol / server handler / error codes / threat model | [SPEC-REMOTE.md](SPEC-REMOTE.md) |
| Need to serve Auth0 tenant values from the backend at boot | [docs/patterns/server-config-discovery.md](docs/patterns/server-config-discovery.md) |

## Error contract (at a glance)

- Auth0 SDK failures (`initialize` / `login` / `logout` / `getToken`) **do not reject** — they publish to `error` / `auth0-gate:error` and clear `loading`. Bind the state; do not `try / catch` these.
- WebSocket I/O failures in remote mode (`connect` / `reconnect` / `refreshToken`) **do reject**. Wrap these calls, or use `<auth0-session>` which surfaces failures through its own state.
- Precondition violations (missing `domain` / `client-id`, `getToken()` in remote mode, etc.) reject as well: every method of the element is async. They are mistakes in the calling code and do not show up in `error`.

See [README-LOCAL.md §Error contract](README-LOCAL.md#error-contract) and [README-REMOTE.md §Error contract](README-REMOTE.md#error-contract) for details.
