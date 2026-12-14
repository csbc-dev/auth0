/**
 * What the server does when something other than the happy path happens
 * around a connection: options that make no sense, an application callback
 * that fails, a client that talks (or leaves) too early, a token that
 * outlives a timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jose = vi.hoisted(() => ({ jwtVerify: null as any }));
vi.mock("jose", () => ({
  createRemoteJWKSet: () => () => {},
  jwtVerify: (token: string) => jose.jwtVerify(token),
}));

import { createAuthConfigHandler } from "../../src/server/createAuthConfigHandler";
import { createAuthenticatedWSS, handleConnection, type AuthEvent } from "../../src/server/createAuthenticatedWSS";
import type { IWcBindableCommand, UserContext } from "../../src/types";

const HOUR = 3600;
const now = (): number => Math.floor(Date.now() / 1000);

function jwt(claims: Record<string, unknown> = {}): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub: "auth0|A", exp: now() + HOUR, ...claims })}.sig`;
}
const header = (claims?: Record<string, unknown>): string => `auth0-gate.bearer.${jwt(claims)}`;

function createSocket() {
  const listeners: Record<string, ((event: any) => void)[]> = {};
  const socket = {
    readyState: 1,
    sent: [] as any[],
    send: (data: string) => { socket.sent.push(JSON.parse(data)); },
    close: vi.fn(),
    addEventListener: (type: string, fn: (event: any) => void) => { (listeners[type] ??= []).push(fn); },
    removeEventListener: () => {},
    emit: (type: string, event: any = {}) => { for (const fn of [...(listeners[type] ?? [])]) fn(event); },
    receive: (message: unknown) => socket.emit("message", { data: JSON.stringify(message) }),
  };
  return socket;
}

class Core extends EventTarget {
  static wcBindable: { protocol: "wc-bindable"; version: number; properties: []; commands?: IWcBindableCommand[] } =
    { protocol: "wc-bindable", version: 1, properties: [] };
}

const refresh = (claims?: Record<string, unknown>, id = "r1") =>
  ({ type: "cmd", name: "auth:refresh", id, args: [jwt(claims)] });
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

let events: AuthEvent[];
let consoleError: ReturnType<typeof vi.spyOn>;

function connect(socket: ReturnType<typeof createSocket>, options: Record<string, unknown> = {}, claims?: Record<string, unknown>) {
  return handleConnection(socket as any, header(claims), {
    auth0Domain: "t.example",
    auth0Audience: "api",
    createCores: () => new Core(),
    onEvent: (e) => { events.push(e); },
    ...options,
  });
}

beforeEach(() => {
  events = [];
  jose.jwtVerify = async (token: string) => ({
    payload: JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()),
  });
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("options that make no sense are refused at startup", () => {
  const start = (options: Record<string, unknown>) => createAuthenticatedWSS({
    auth0Domain: "t.example",
    auth0Audience: "api",
    createCores: () => new Core(),
    port: 0,
    ...options,
  } as any);

  it.each([
    ["sessionGraceMs", NaN], ["sessionGraceMs", -1], ["sessionGraceMs", "60000"],
    ["minRefreshIntervalMs", NaN], ["minRefreshIntervalMs", -5],
    ["heartbeatMs", -1], ["heartbeatMs", 2 ** 31],
    ["maxPayload", 0], ["maxPayload", NaN], ["maxPayload", 1.5],
    ["expParseFailurePolicy", "Close"],
    ["allowedOrigins", []], ["allowedOrigins", "https://app.example.com"], ["allowedOrigins", [undefined]],
  ])("%s: %j", async (name, value) => {
    await expect(start({ [name]: value })).rejects.toThrow(`\`${name}\` must be`);
  });

  it("handleConnection() checks its own the same way", async () => {
    await expect(connect(createSocket(), { sessionGraceMs: NaN })).rejects.toThrow("`sessionGraceMs` must be");
  });

  it("createAuthConfigHandler() refuses a string, and keeps reading [] as any origin", () => {
    const base = { domain: "d", clientId: "c", audience: "a" };
    expect(() => createAuthConfigHandler({ ...base, allowedOrigins: "https://a.example" as any })).toThrow("`allowedOrigins` must be");
    expect(() => createAuthConfigHandler({ ...base, allowedOrigins: [] })).not.toThrow();
  });
});

describe("onEvent", () => {
  it.each([
    ["throws", () => { throw new Error("logger down"); }],
    ["returns a promise that rejects", () => Promise.reject(new Error("logger down"))],
  ])("that %s affects neither the connection nor the process", async (_name, fail) => {
    const socket = createSocket();
    await connect(socket, { onEvent: fail });
    socket.receive(refresh());
    await flush();

    expect(socket.sent).toContainEqual({ type: "return", id: "r1" });
    expect(socket.close).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('onEvent failed for "auth:success"'), expect.objectContaining({ message: "logger down" }));
  });

  it("is told about a refused origin", async () => {
    const wss = await createAuthenticatedWSS({
      auth0Domain: "t.example", auth0Audience: "api", createCores: () => new Core(), port: 0,
      allowedOrigins: ["https://app.example.com"], onEvent: (e) => { events.push(e); },
    });
    const verdict = vi.fn();
    const verify = (wss as any).options.verifyClient;
    verify({ req: { headers: { origin: "https://evil.example" } } }, verdict);
    verify({ req: { headers: {} } }, verdict);
    wss.close();

    expect(verdict.mock.calls).toEqual([[false, 403, "Forbidden origin"], [false, 403, "Forbidden origin"]]);
    expect(events.map((e) => [e.type, e.error?.message])).toEqual([
      ["auth:failure", expect.stringContaining("Forbidden origin: https://evil.example")],
      ["auth:failure", expect.stringContaining("Forbidden origin: (none)")],
    ]);
  });
});

describe("createCores", () => {
  it.each([
    ["throws", () => { throw "DB down"; }, "DB down"],
    ["returns a Promise", async () => new Core(), "got a Promise"],
    ["returns null", () => null, "got null"],
    ["returns the Core wrapped in an object", () => ({ core: new Core() }), "got object"],
  ])("that %s is reported as what it is", async (_name, createCores, message) => {
    const socket = createSocket();
    const onConnectionClose = vi.fn();
    await expect(connect(socket, { createCores, onConnectionClose })).rejects.toThrow(message);

    expect(events.map((e) => e.type)).toEqual(["auth:success", "connection:open", "core:failure", "connection:close"]);
    expect(events[2].error!.message).toContain(message);
    expect(consoleError).toHaveBeenCalled();
    expect(onConnectionClose).not.toHaveBeenCalled();
  });

  it.each([
    ["has no wcBindable declaration", () => new EventTarget(), "wcBindable"],
    ["declares an empty requiresPermission", () => {
      class Sloppy extends Core {
        static wcBindable = { ...Core.wcBindable, commands: [{ name: "remove", requiresPermission: "" }] };
      }
      return new Sloppy();
    }, "`requiresPermission` must be a non-empty string"],
  ])("whose Core %s: the Core is released again", async (_name, createCores, message) => {
    // A plain EventTarget inherits whatever another test file left on the class.
    delete (EventTarget as any).wcBindable;
    vi.useFakeTimers();
    const onConnectionClose = vi.fn();
    await expect(connect(createSocket(), { createCores, onConnectionClose })).rejects.toThrow(message);
    expect(onConnectionClose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a Core without timers to clear is released as well when expiry is off", async () => {
    delete (EventTarget as any).wcBindable;
    await expect(connect(createSocket(), { createCores: () => new EventTarget(), sessionGraceMs: 0 })).rejects.toThrow("wcBindable");
  });

  it("closes the socket with 1011, not as unauthorized", async () => {
    const wss: any = await createAuthenticatedWSS({
      auth0Domain: "t.example", auth0Audience: "api", port: 0,
      createCores: () => { throw new Error("DB down"); },
    });
    const socket = createSocket();
    wss.emit("connection", socket, { headers: { "sec-websocket-protocol": header() } });
    await flush();
    wss.close();
    expect(socket.close).toHaveBeenCalledWith(1011, "Session setup failed");
  });
});

describe("onConnectionClose", () => {
  it("runs once, with the Core and the latest user", async () => {
    const core = new Core();
    const onConnectionClose = vi.fn();
    const socket = createSocket();
    const shell = await connect(socket, { createCores: () => core, onConnectionClose });
    socket.receive(refresh({ permissions: ["p"] }));
    await flush();
    socket.emit("close");
    shell.dispose();

    expect(onConnectionClose).toHaveBeenCalledOnce();
    expect(onConnectionClose).toHaveBeenCalledWith(core, expect.objectContaining({ permissions: ["p"] }));
    expect(events.filter((e) => e.type === "connection:close")).toHaveLength(1);
  });

  it.each([
    ["throws", () => { throw new Error("cleanup"); }],
    ["rejects", () => Promise.reject(new Error("cleanup"))],
  ])("that %s is reported", async (_name, onConnectionClose) => {
    const socket = createSocket();
    await connect(socket, { onConnectionClose });
    socket.emit("close");
    await flush();
    expect(events.at(-1)).toMatchObject({ type: "core:failure", error: { message: "cleanup" } });
  });
});

describe("a token that is verified after the upgrade", () => {
  /** Holds the verification until `finish()`. */
  function slowVerification() {
    const verify = jose.jwtVerify;
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    jose.jwtVerify = async (t: string) => { await gate; return verify(t); };
    return () => { finish(); };
  }

  it("answers the messages that arrived in the meantime", async () => {
    const finish = slowVerification();
    const socket = createSocket();
    const connected = connect(socket);
    socket.receive({ type: "sync" });
    finish();
    await connected;
    expect(socket.sent).toEqual([expect.objectContaining({ type: "sync" })]);
  });

  it("closes on a client that keeps sending", async () => {
    const finish = slowVerification();
    const socket = createSocket();
    const connected = connect(socket);
    for (let i = 0; i < 17; i++) socket.receive({ type: "sync" });
    expect(socket.close).toHaveBeenCalledWith(1008, "Too many messages before authentication");
    finish();
    await connected;
  });

  it("builds no Core for a client that has left", async () => {
    const finish = slowVerification();
    const socket = createSocket();
    const createCores = vi.fn();
    const connected = connect(socket, { createCores });
    socket.emit("close");
    finish();
    await expect(connected).rejects.toThrow("closed while its token was being verified");
    expect(createCores).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe("expiry of a token that outlives a timer", () => {
  it("closes at the deadline, not at once", async () => {
    vi.useFakeTimers();
    const socket = createSocket();
    await connect(socket, {}, { exp: now() + 30 * 24 * HOUR });

    await vi.advanceTimersByTimeAsync(30 * 24 * HOUR * 1000);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(socket.close).toHaveBeenCalledWith(4401, "Session expired");
  });
});

describe("auth:refresh", () => {
  it.each([
    ["ERR_JWT_EXPIRED", true], ["ERR_JWS_SIGNATURE_VERIFICATION_FAILED", true], ["ERR_JWKS_NO_MATCHING_KEY", true],
    ["ERR_JWKS_TIMEOUT", false], [undefined, false],
  ])("a verification that fails with %s is final: %s", async (code, final) => {
    const socket = createSocket();
    await connect(socket);
    jose.jwtVerify = async () => { throw Object.assign(new Error("no"), { code }); };
    socket.receive(refresh());
    await flush();
    expect(socket.sent[0].error).toEqual({
      name: "Error", message: "Token refresh failed", ...(final ? { code: "AUTH0_GATE_TOKEN_REJECTED" } : {}),
    });
  });

  it.each([
    ["verified", async () => {}],
    ["refused", async () => { throw new Error("no"); }],
  ])("does nothing when the connection ended before the token was %s", async (_name, outcome) => {
    const onTokenRefresh = vi.fn();
    const socket = createSocket();
    await connect(socket, { onTokenRefresh });
    const verify = jose.jwtVerify;
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    jose.jwtVerify = async (t: string) => { await gate; await outcome(); return verify(t); };
    socket.receive(refresh());
    socket.emit("close");
    const before = events.length;
    finish();
    await flush();

    expect(onTokenRefresh).not.toHaveBeenCalled();
    expect(events).toHaveLength(before);
    expect(socket.sent).toEqual([]);
  });

  it.each([
    ["succeeds", (finish: Promise<void>) => finish],
    ["fails", (finish: Promise<void>) => finish.then(() => { throw new Error("late"); })],
  ])("a hook that %s after the connection ended leaves nothing behind", async (_name, hook) => {
    vi.useFakeTimers();
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    const socket = createSocket();
    await connect(socket, { onTokenRefresh: (_c: EventTarget, _u: UserContext) => hook(gate) });
    socket.receive(refresh());
    await vi.advanceTimersByTimeAsync(1);
    socket.emit("close");
    finish();
    await vi.advanceTimersByTimeAsync(1);

    expect(events.map((e) => e.type)).not.toContain("auth:refresh");
    expect(vi.getTimerCount()).toBe(0);
  });
});
