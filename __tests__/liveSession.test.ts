/**
 * `<auth0-gate>` + `<auth0-session>` against the REAL `RemoteCoreProxy`, the
 * real `AuthShell` transport and the real `handleConnection()`, joined by an
 * in-memory WebSocket pair. Only the Auth0 SDK and the signature check are
 * stand-ins.
 *
 * `authSession.test.ts` replaces the proxy (and `proxy.reconnect`) to control
 * timing. That hid how the pieces behave together: a proxy that is never told
 * about a close, a server that keeps serving the previous user. What can only
 * be seen across those boundaries is tested here, and so is the code that
 * SPEC-REMOTE and README-REMOTE tell applications to copy.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import { bind } from "@wc-bindable/core";

const auth0 = vi.hoisted(() => ({
  user: null as null | { sub: string; org_id?: string },
  nextUser: null as null | { sub: string; org_id?: string },
  permissions: [] as string[],
  ttl: 3600,
  tokenError: null as null | Error,
  tokens: 0,
  refusedTokens: 0,
  logouts: 0,
}));

function jwt(payload: Record<string, unknown>): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(payload)}.sig`;
}

vi.mock("@auth0/auth0-spa-js", () => ({
  createAuth0Client: vi.fn(async () => ({
    isAuthenticated: async () => auth0.user !== null,
    getUser: async () => auth0.user ?? undefined,
    getTokenSilently: async () => {
      if (auth0.tokenError) {
        auth0.refusedTokens++;
        throw auth0.tokenError;
      }
      const { sub, org_id } = auth0.user!;
      const n = ++auth0.tokens;
      return jwt({ sub, org_id, permissions: auth0.permissions, n, exp: Math.floor(Date.now() / 1000) + auth0.ttl });
    },
    loginWithPopup: async () => { auth0.user = auth0.nextUser; },
    logout: async () => { auth0.logouts++; auth0.user = null; },
  })),
}));

const jose = vi.hoisted(() => ({ jwtVerify: null as any }));
vi.mock("jose", () => ({
  createRemoteJWKSet: () => () => {},
  jwtVerify: (token: string) => jose.jwtVerify(token),
}));

import { Auth } from "../src/components/Auth";
import { AuthSession } from "../src/components/AuthSession";
import { registerComponents } from "../src/registerComponents";
import { handleConnection, type AuthEvent, type HandleConnectionOptions } from "../src/server/createAuthenticatedWSS";
import type { UserContext } from "../src/types";

registerComponents();

// --- In-memory WebSocket pair ----------------------------------------------

type Listener = (event: any) => void;

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  peer!: FakeSocket;
  private listeners: Record<string, Listener[]> = {};

  addEventListener(type: string, fn: Listener): void { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  emit(type: string, event: any = {}): void {
    // Like the DOM: a listener removed while the event is being dispatched
    // is not called any more.
    for (const fn of [...(this.listeners[type] ?? [])]) if (this.listeners[type].includes(fn)) fn(event);
  }
  send(data: string): void {
    if (this.readyState !== 1) throw new Error("not open");
    setTimeout(() => { if (this.peer.readyState === 1) this.peer.emit("message", { data }); }, 0);
  }
  close(code = 1005, reason = ""): void {
    if (this.readyState >= 2) return;
    const opening = this.readyState === 0;
    this.readyState = 2;
    setTimeout(() => {
      for (const side of [this, this.peer]) {
        if (side.readyState === 3) continue;
        side.readyState = 3;
        if (opening && side === this) side.emit("error");
        side.emit("close", { code: opening ? 1006 : code, reason });
      }
    }, 0);
  }
}

class FakeWebSocket extends FakeSocket {
  static refuse = false;
  static instances: FakeWebSocket[] = [];
  constructor(public url: string, protocols: string[]) {
    super();
    if (!/^wss?:/.test(url)) throw new SyntaxError(`Invalid URL: ${url}`);
    FakeWebSocket.instances.push(this);
    const server = new FakeSocket();
    this.peer = server;
    server.peer = this;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (FakeWebSocket.refuse) {
        this.readyState = server.readyState = 3;
        this.emit("error");
        this.emit("close", { code: 1006, reason: "" });
        return;
      }
      this.readyState = server.readyState = 1;
      serverSockets.push(server);
      accept(server, protocols[0]);
      this.emit("open");
    }, 0);
  }
}

let serverSockets: FakeSocket[] = [];
let accept: (socket: FakeSocket, protocol: string) => void;

// --- Server ----------------------------------------------------------------

const DECLARATION = {
  protocol: "wc-bindable" as const,
  version: 1,
  properties: [
    { name: "who", event: "app:who-changed" },
    { name: "count", event: "app:count-changed" },
  ],
  commands: [
    { name: "increment", async: true },
    { name: "slow", async: true },
    { name: "remove", async: true, requiresPermission: "storage:delete" },
  ],
};

class AppCore extends EventTarget {
  static wcBindable = DECLARATION;
  count = 0;
  removed = 0;
  constructor(readonly user: UserContext) { super(); }
  get who(): string { return this.user.sub; }
  async increment(): Promise<string> {
    this.count++;
    this.dispatchEvent(new CustomEvent("app:count-changed", { detail: this.count }));
    return this.user.sub;
  }
  slow(): Promise<void> { return new Promise(() => {}); }
  async remove(): Promise<void> { this.removed++; }
}

let cores: AppCore[];
let closedCores: EventTarget[];
let events: AuthEvent[];

function serve(options: Partial<HandleConnectionOptions> = {}): void {
  accept = (socket, protocol) => {
    handleConnection(socket as any, protocol, {
      auth0Domain: "t.example",
      auth0Audience: "api",
      createCores: (user) => {
        const core = new AppCore(user);
        cores.push(core);
        return core;
      },
      onConnectionClose: (core) => { closedCores.push(core); },
      onEvent: (e) => events.push(e),
      ...options,
    }).catch((err) => socket.close(err.constructor.name === "SessionSetupError" ? 1011 : 1008, "refused"));
  };
}

// --- Page --------------------------------------------------------------------

let tagSeq = 0;
function definePayload(declaration: object): string {
  const tag = `live-payload-${++tagSeq}`;
  customElements.define(tag, class extends HTMLElement { static wcBindable = declaration; });
  return tag;
}

const settle = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Until `done`, whether or not `setTimeout` is faked. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1);
    await new Promise((r) => setImmediate(r));
    if (!vi.isFakeTimers()) await settle(5);
  }
  expect(done()).toBe(true);
}

async function mount(declaration: object = DECLARATION, ready: (s: AuthSession) => boolean = (s) => s.ready || s.error !== null) {
  const gate = document.createElement("auth0-gate") as Auth;
  gate.id = "auth";
  gate.setAttribute("domain", "t.example");
  gate.setAttribute("client-id", "c");
  gate.setAttribute("audience", "api");
  gate.setAttribute("remote-url", "wss://t.example/ws");
  gate.setAttribute("popup", "");
  const session = document.createElement("auth0-session") as AuthSession;
  session.target = "auth";
  const payload = document.createElement(definePayload(declaration)) as any;
  session.append(payload);
  document.body.append(gate, session);
  await until(() => ready(session));
  return { gate, session, payload };
}

const state = (s: AuthSession) => ({ ready: s.ready, connecting: s.connecting, error: s.error });
const READY = { ready: true, connecting: false, error: null };
const IDLE = { ready: false, connecting: false, error: null };

beforeEach(() => {
  Object.assign(auth0, { user: { sub: "auth0|A" }, nextUser: null, permissions: [], ttl: 3600, tokenError: null, tokens: 0, refusedTokens: 0, logouts: 0 });
  jose.jwtVerify = async (token: string) => ({ payload: JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()) });
  serverSockets = [];
  cores = [];
  closedCores = [];
  events = [];
  FakeWebSocket.instances = [];
  FakeWebSocket.refuse = false;
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  serve();
});

afterEach(async () => {
  vi.useRealTimers();
  document.body.replaceChildren();
  await settle(5);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("live session: readiness", () => {
  it("stays `connecting` until the initial sync has arrived, not just until the handshake", async () => {
    let letGo!: () => void;
    const verify = jose.jwtVerify;
    // `handleConnection()` verifies after the upgrade here, so the socket
    // is open while the server is still busy.
    jose.jwtVerify = async (t: string) => { await new Promise<void>((r) => { letGo = r; }); return verify(t); };
    const { gate, session, payload } = await mount(DECLARATION, (s) => s.proxy !== null);
    await settle();

    expect(gate.connected).toBe(true);
    expect(state(session)).toEqual({ ready: false, connecting: true, error: null });

    // The `sync` the client sent during the verification is answered too.
    letGo();
    await settle();
    expect(state(session)).toEqual(READY);
    expect(payload.who).toBe("auth0|A");
  });

  it("is ready once the server answered, for a Core that declares commands only", async () => {
    class CommandCore extends EventTarget {
      static wcBindable = { protocol: "wc-bindable" as const, version: 1, properties: [], commands: [{ name: "ping", async: true }] };
      async ping(): Promise<string> { return "pong"; }
    }
    serve({ createCores: () => new CommandCore() });
    const { session, payload } = await mount(CommandCore.wcBindable);

    expect(state(session)).toEqual(READY);
    await expect(payload.ping()).resolves.toBe("pong");
  });

  it("fails when the server never answers the sync, and can be started again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    accept = () => {};
    const { gate, session } = await mount(DECLARATION, (s) => s.proxy !== null);
    expect(state(session)).toEqual({ ready: false, connecting: true, error: null });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.error?.message).toContain("did not complete the initial sync");
    expect(session.connecting).toBe(false);
    expect(gate.connected).toBe(false);

    serve();
    void session.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(state(session)).toEqual(READY);
  });
});

describe("live session: another user signs in on the same page", () => {
  it.each([
    ["another user", { sub: "auth0|B" }],
    ["the same user in another organization", { sub: "auth0|A", org_id: "org_2" }],
  ])("%s: the previous connection is closed and a new one opened", async (_name, nextUser) => {
    const { gate, session, payload } = await mount();
    const seen: unknown[] = [];
    gate.addEventListener("auth0-gate:authenticated-changed", (e) => seen.push((e as CustomEvent).detail));

    auth0.nextUser = nextUser;
    await gate.login();
    await until(() => cores.length === 2 && session.ready);

    expect(seen).toEqual([false, true]);
    expect(cores).toHaveLength(2);
    expect(cores[1].user).toMatchObject({ sub: nextUser.sub, orgId: (nextUser as any).org_id });
    expect(closedCores).toEqual([cores[0]]);
    expect(state(session)).toEqual(READY);
    await expect(payload.increment()).resolves.toBe(nextUser.sub);
    expect(cores[0].count).toBe(0);
  });

  it("keeps the connection when the same user signs in again (step-up)", async () => {
    const { gate, session } = await mount();
    auth0.nextUser = { sub: "auth0|A" };
    await gate.login({ acr_values: "mfa" });
    await settle();

    expect(cores).toHaveLength(1);
    expect(state(session)).toEqual(READY);
  });

  it("the server refuses a refresh with a token of another organization", async () => {
    const { gate, session } = await mount();
    auth0.user = { sub: "auth0|A", org_id: "org_2" };

    await expect(gate.refreshToken()).rejects.toMatchObject({ code: "AUTH0_GATE_TOKEN_ORGANIZATION_MISMATCH" });
    await until(() => session.error !== null);
    expect(gate.closeInfo).toEqual({ code: 4403, reason: "Token organization mismatch" });
    expect(session.error).toMatchObject({ closeCode: 4403 });
  });
});

describe("live session: a lost connection", () => {
  it("is published as `error`, and start() connects again", async () => {
    const { gate, session, payload } = await mount();
    serverSockets[0].close(1012, "restart");
    await until(() => session.error !== null);

    expect(gate.closeInfo).toEqual({ code: 1012, reason: "restart" });
    expect(session.ready).toBe(false);
    expect(session.connecting).toBe(false);
    expect(session.error).toMatchObject({ closeCode: 1012, closeReason: "restart" });
    expect(session.error!.message).toContain("start()");

    await session.start();
    await until(() => session.ready);
    expect(state(session)).toEqual(READY);
    expect(gate.closeInfo).toBeNull();
    expect(payload.who).toBe("auth0|A");
  });

  it("is published when <auth0-gate> itself left the DOM and came back", async () => {
    const { gate, session } = await mount();
    gate.remove();
    await settle();
    document.body.prepend(gate);
    await until(() => session.error !== null);

    expect(session.error).toMatchObject({ closeCode: 1000 });
    await session.start();
    await until(() => session.ready);
    expect(state(session)).toEqual(READY);
  });

  it("a login after a logout, without leaving the page, gives the payload its values and commands back", async () => {
    const { gate, session, payload } = await mount();
    await gate.logout();
    expect(payload.increment).toBeUndefined();

    auth0.nextUser = { sub: "auth0|A" };
    await gate.login();
    await until(() => session.ready);

    expect(state(session)).toEqual(READY);
    expect(session.payload).toBe(payload);
    expect(payload.who).toBe("auth0|A");
    await expect(payload.increment()).resolves.toBe("auth0|A");
  });

  it("a logout is not an error, and takes back the one of a lost connection", async () => {
    const { gate, session } = await mount();
    await gate.logout();
    await settle();
    expect(state(session)).toEqual(IDLE);
    expect(gate.closeInfo).toBeNull();

    auth0.nextUser = { sub: "auth0|A" };
    await gate.login();
    await until(() => session.ready);
    serverSockets.at(-1)!.close(1012);
    await until(() => session.error !== null);
    await gate.logout();
    await settle();
    expect(state(session)).toEqual(IDLE);
  });

  it("reports a socket that fails under the very first message", async () => {
    const send = vi.spyOn(FakeSocket.prototype, "send").mockImplementationOnce(() => { throw new Error("socket gone"); });
    const { gate, session } = await mount();
    expect(session.error?.message).toContain("socket gone");
    expect(session.connecting).toBe(false);
    expect(gate.connected).toBe(false);

    send.mockRestore();
    await session.start();
    await until(() => session.ready);
    expect(state(session)).toEqual(READY);
  });

  it("a createCores failure on the server reaches both sides", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    serve({ createCores: () => { throw new Error("DB down"); } });
    const { session } = await mount();

    expect(session.error).toMatchObject({ closeCode: 1011 });
    expect(events.map((e) => e.type)).toEqual(["auth:success", "connection:open", "core:failure", "connection:close"]);
    expect(events[2].error!.message).toBe("DB down");
    expect(log).toHaveBeenCalled();
    expect(closedCores).toEqual([]);
  });
});

describe("live session: commands in flight", () => {
  it.each<[string, (x: { gate: Auth; session: AuthSession }) => unknown]>([
    ["the server closes", () => serverSockets[0].close(1012)],
    ["logout()", ({ gate }) => gate.logout()],
    ["the session element is removed", ({ session }) => session.remove()],
    ["start() restarts the session", ({ session }) => session.start()],
    ["gate.reconnect() replaces the connection", ({ gate }) => gate.reconnect().catch(() => {})],
  ])("reject at once when %s", async (_name, end) => {
    const page = await mount();
    const outcome = page.payload.slow().then(() => "resolved", (e: Error) => e.message);
    await settle();
    void end(page);
    await expect(Promise.race([outcome, settle(200).then(() => "still pending")])).resolves.toMatch(/Transport closed/);
  });
});

describe("live session: Strategy B on a connection that is still open", () => {
  it("proxy.reconnect() takes the transport gate.reconnect() returned", async () => {
    const { gate, session, payload } = await mount();
    const transport = await gate.reconnect();
    (session.proxy as any).reconnect(transport);
    await until(() => cores.length === 2);

    expect(state(session)).toEqual(READY);
    await payload.increment();
    await until(() => payload.count === 1);
    expect(cores[1].count).toBe(1);
    expect(payload.count).toBe(1);
  });
});

describe("live session: what is bound to the payload", () => {
  it("is told that the values are gone, after `ready` turned false", async () => {
    const { gate, session, payload } = await mount();
    const ui: Record<string, unknown> = {};
    const order: string[] = [];
    bind(payload, (name, value) => { ui[name] = value; order.push(name); });
    session.addEventListener("auth0-session:ready-changed", () => order.push("ready"));
    expect(ui).toEqual({ who: "auth0|A", count: 0 });
    order.length = 0;

    await gate.logout();

    // A CustomEvent carries `undefined` as `null`.
    expect(ui).toEqual({ who: null, count: null });
    expect(payload.who).toBeUndefined();
    expect(order).toEqual(["ready", "who", "count"]);
  });

  it("may restart the session from that event", async () => {
    const { session, payload } = await mount();
    let restarted = false;
    payload.addEventListener("app:who-changed", (e: CustomEvent) => {
      if (e.detail !== null || restarted) return;
      restarted = true;
      void session.start();
    });
    void session.start();
    await until(() => restarted && session.ready);
    expect(state(session)).toEqual(READY);
  });
});

describe("live session: requiresPermission", () => {
  it("refuses the command before it reaches the Core, and follows the refreshed token", async () => {
    serve({ minRefreshIntervalMs: 0 });
    const { gate, payload } = await mount();
    await expect(payload.remove()).rejects.toMatchObject({
      name: "ForbiddenError",
      message: "Missing permission: storage:delete",
      code: "AUTH0_GATE_FORBIDDEN",
    });
    expect(cores[0].removed).toBe(0);

    auth0.permissions = ["storage:delete"];
    await gate.refreshToken();
    await payload.remove();
    expect(cores[0].removed).toBe(1);

    auth0.permissions = [];
    await gate.refreshToken();
    await expect(payload.remove()).rejects.toMatchObject({ code: "AUTH0_GATE_FORBIDDEN" });
    expect(cores[0].removed).toBe(1);
    // Commands without the declaration are open to every signed-in user.
    await expect(payload.increment()).resolves.toBe("auth0|A");
  });
});

// --- The code the documents tell applications to copy ------------------------

function codeBlock(file: string, marker: string): string {
  const blocks = readFileSync(file, "utf8").matchAll(/```(?:typescript|ts|js|html)\r?\n([\s\S]*?)```/g);
  const found = [...blocks].map((m) => m[1]).filter((b) => b.includes(marker));
  expect(found, `${file}: code block with "${marker}"`).toHaveLength(1);
  return ts.transpileModule(found[0], { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

describe("SPEC-REMOTE §3.4.1 scheduleTokenRefresh, as written", () => {
  const { scheduleTokenRefresh } = new Function(
    `${codeBlock("SPEC-REMOTE.md", "function scheduleTokenRefresh(")}; return { scheduleTokenRefresh };`,
  )() as { scheduleTokenRefresh: (gate: Auth, proxy: unknown, options?: object) => () => void };
  let stop: () => void = () => {};
  afterEach(() => stop());

  // Due after half a second, so that no test has to fake the clock.
  const SOON = { initialBackoffMs: 10 };

  it("one refresh that fails on a healthy connection costs one reconnection, not the login", async () => {
    let runs = 0;
    serve({ onTokenRefresh: () => { if (++runs === 1) throw new Error("authz service blip"); } });
    auth0.ttl = 1;
    const { gate, session, payload } = await mount();
    auth0.ttl = 3600;
    stop = scheduleTokenRefresh(gate, session.proxy, SOON);
    await until(() => cores.length === 2);
    await settle(100);

    expect(runs).toBe(1);
    expect(cores).toHaveLength(2);
    expect(auth0.logouts).toBe(0);
    await expect(payload.increment()).resolves.toBe("auth0|A");
  });

  it("recovers a session that lost its connection, with the `recover` shown for <auth0-session>", async () => {
    auth0.ttl = 1;
    const { gate, session } = await mount();
    auth0.ttl = 3600;
    stop = new Function(
      "scheduleTokenRefresh", "authEl", "session",
      `${codeBlock("SPEC-REMOTE.md", "recover: async () => {")}; return stopRefresh;`,
    )((g: Auth, p: unknown, o: object) => scheduleTokenRefresh(g, p, { ...SOON, ...o }), gate, session);
    serverSockets[0].close(4401, "Session expired");
    await until(() => session.error !== null);
    await until(() => session.ready);

    expect(state(session)).toEqual(READY);
    expect(auth0.logouts).toBe(0);
  });

  it("goes straight to logout when the refresh token is dead", async () => {
    auth0.ttl = 1;
    const { gate, session } = await mount();
    auth0.tokenError = Object.assign(new Error("Unknown or invalid refresh token."), { error: "invalid_grant" });
    stop = scheduleTokenRefresh(gate, session.proxy, SOON);
    await until(() => auth0.logouts > 0);
    await settle(50);

    expect(auth0.logouts).toBe(1);
    // Not after a round of retries that cannot succeed either.
    expect(auth0.refusedTokens).toBe(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it.each([
    ["30 days, more than a timer holds", 30 * 86_400, 2_147_483_647],
    ["20 seconds, less than the margin", 20, 10_000],
  ])("a token that lives %s is not refreshed in a loop", async (_name, ttl, expected) => {
    auth0.ttl = ttl;
    const { gate, session } = await mount();
    const delays: unknown[] = [];
    const real = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (fn: () => void, ms: number) => { delays.push(ms); return real(fn, 1e6); });
    stop = scheduleTokenRefresh(gate, session.proxy);
    vi.stubGlobal("setTimeout", real);

    expect(delays).toHaveLength(1);
    expect(Math.abs((delays[0] as number) - expected)).toBeLessThan(1_500);
  });
});

describe("README-REMOTE 'Recovering a lost session', as written", () => {
  const run = (): void => { new Function(codeBlock("README-REMOTE.md", "let attempt = 0;"))(); };

  it("brings the session back after a server restart", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { session } = await mount();
    run();

    FakeWebSocket.refuse = true;
    serverSockets[0].close(1012, "restart");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(session.ready).toBe(false);
    expect(session.error).toMatchObject({ closeCode: 1006 });

    FakeWebSocket.refuse = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state(session)).toEqual(READY);
  });

  it("asks for a new login when the server refused the identity", async () => {
    const { gate, session } = await mount();
    const login = vi.spyOn(gate, "login").mockResolvedValue();
    const start = vi.spyOn(session, "start");
    run();
    serverSockets[0].close(4403, "Token subject mismatch");
    await until(() => login.mock.calls.length > 0);
    await settle();

    expect(login).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });
});
