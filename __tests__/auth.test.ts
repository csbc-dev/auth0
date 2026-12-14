import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Auth } from "../src/components/Auth";
import { AuthLogout } from "../src/components/AuthLogout";
import { registerComponents } from "../src/registerComponents";
import { bootstrapAuth } from "../src/bootstrapAuth";
import { config, setConfig, getConfig } from "../src/config";
import { raiseError } from "../src/raiseError";
import { registerAutoTrigger, unregisterAutoTrigger } from "../src/autoTrigger";

// registerComponents経由でカスタム要素を登録
registerComponents();

function createMockAuth0Client(overrides: Record<string, any> = {}) {
  return {
    isAuthenticated: vi.fn().mockResolvedValue(false),
    getUser: vi.fn().mockResolvedValue(null),
    getTokenSilently: vi.fn().mockResolvedValue("test-token"),
    loginWithRedirect: vi.fn().mockResolvedValue(undefined),
    loginWithPopup: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
    handleRedirectCallback: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

// @auth0/auth0-spa-jsのモック
vi.mock("@auth0/auth0-spa-js", () => ({
  createAuth0Client: vi.fn(),
}));

describe("raiseError", () => {
  it("[@wcstack/auth0]プレフィックス付きのエラーをスローする", () => {
    expect(() => raiseError("test error")).toThrow("[@csbc-dev/auth0] test error");
  });
});

describe("config", () => {
  it("デフォルト設定を取得できる", () => {
    expect(config.tagNames.authConfig).toBe("auth0-config");
    expect(config.tagNames.auth).toBe("auth0-gate");
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    expect(config.autoTrigger).toBe(true);
    expect(config.triggerAttribute).toBe("data-authtarget");
  });

  it("getConfig()でフリーズされたコピーを取得できる", () => {
    const frozen = getConfig();
    expect(frozen.tagNames.authConfig).toBe("auth0-config");
    expect(frozen.tagNames.auth).toBe("auth0-gate");
    expect(Object.isFrozen(frozen)).toBe(true);
    const frozen2 = getConfig();
    expect(frozen).toBe(frozen2);
  });

  it("setConfig()で部分的に設定を変更できる", () => {
    setConfig({ autoTrigger: false });
    expect(config.autoTrigger).toBe(false);
    setConfig({ autoTrigger: true });
    expect(config.autoTrigger).toBe(true);
  });

  it("setConfig()でtagNamesを変更できる", () => {
    setConfig({ tagNames: { authConfig: "my-auth-config" } });
    expect(config.tagNames.authConfig).toBe("my-auth-config");
    setConfig({ tagNames: { authConfig: "auth0-config" } });
    setConfig({ tagNames: { auth: "my-auth" } });
    expect(config.tagNames.auth).toBe("my-auth");
    setConfig({ tagNames: { auth: "auth0-gate" } });
  });

  it("setConfig()でtriggerAttributeを変更できる", () => {
    setConfig({ triggerAttribute: "data-trigger" });
    expect(config.triggerAttribute).toBe("data-trigger");
    setConfig({ triggerAttribute: "data-authtarget" });
  });

  it("setConfig()後にgetConfig()のキャッシュがリセットされる", () => {
    const frozen1 = getConfig();
    setConfig({ autoTrigger: false });
    const frozen2 = getConfig();
    expect(frozen1).not.toBe(frozen2);
    setConfig({ autoTrigger: true });
  });

  // Cycle 7 (I-002): empty / whitespace-only string fields in
  // `setConfig()` previously slipped through and produced opaque
  // downstream failures — `target.closest("[]")` throws SyntaxError,
  // `customElements.define("")` throws on its own. Both errors fired
  // far from the configuration call site, making them hard to trace.
  // These assertions lock in the "fail fast at the configuration
  // boundary" contract so the ERROR_PREFIX-wrapped message points
  // at the offending field.
  it("setConfig()で triggerAttribute に空文字列を渡すと raiseError する", () => {
    expect(() => setConfig({ triggerAttribute: "" }))
      .toThrow(/triggerAttribute.*non-empty/);
    expect(() => setConfig({ triggerAttribute: "   " }))
      .toThrow(/triggerAttribute.*non-empty/);
    // Default must remain intact after the rejected call.
    expect(config.triggerAttribute).toBe("data-authtarget");
  });

  it("setConfig()で tagNames.auth に空文字列を渡すと raiseError する", () => {
    expect(() => setConfig({ tagNames: { authConfig: "" } }))
      .toThrow(/tagNames\.authConfig.*non-empty/);
    expect(() => setConfig({ tagNames: { auth: "" } }))
      .toThrow(/tagNames\.auth.*non-empty/);
    expect(() => setConfig({ tagNames: { authLogout: "  " } }))
      .toThrow(/tagNames\.authLogout.*non-empty/);
    expect(() => setConfig({ tagNames: { authSession: "" } }))
      .toThrow(/tagNames\.authSession.*non-empty/);
    // Defaults intact — no partial mutation leaked through a throw.
    expect(config.tagNames.authConfig).toBe("auth0-config");
    expect(config.tagNames.auth).toBe("auth0-gate");
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    expect(config.tagNames.authSession).toBe("auth0-session");
  });

  // Cycle 8 (J-001): sibling fields (`autoTrigger`, `triggerAttribute`)
  // naturally skip explicit `undefined` via their
  // `typeof === "boolean" | "string"` guards. The `tagNames` branch used
  // to be asymmetric: its empty-string check guarded `typeof === "string"`,
  // but then `Object.assign(_config.tagNames, partialConfig.tagNames)`
  // copied the own-enumerable `undefined` onto the real config, silently
  // clobbering the default tag names. A later `registerComponents()`
  // would then call `customElements.define(undefined, ...)` — or
  // autoTrigger / querySelector comparisons would silently miss.
  // This test locks in the "explicit undefined is a no-op, symmetric
  // with the other fields" contract.
  it("setConfig()で tagNames の値に undefined を渡しても既定値が破壊されない", () => {
    // Explicit undefined on each tagNames key must be a no-op.
    // Cast through `any` because `IWritableTagNames.auth?: string` accepts
    // omission but some strict callers may still ship `{ auth: undefined }`
    // (e.g. spread from an optional field that happens to be unset).
    setConfig({ tagNames: { authConfig: undefined } as any });
    expect(config.tagNames.authConfig).toBe("auth0-config");
    setConfig({ tagNames: { auth: undefined } as any });
    expect(config.tagNames.auth).toBe("auth0-gate");
    setConfig({ tagNames: { authLogout: undefined } as any });
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    setConfig({ tagNames: { authSession: undefined } as any });
    expect(config.tagNames.authSession).toBe("auth0-session");

    // Mixed: a valid key + an undefined key in the same call. The valid
    // key takes effect; the undefined key does not clobber its default.
    setConfig({ tagNames: { auth: "my-auth", authLogout: undefined } as any });
    expect(config.tagNames.auth).toBe("my-auth");
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    // Restore default for subsequent tests.
    setConfig({ tagNames: { auth: "auth0-gate" } });
    expect(config.tagNames.auth).toBe("auth0-gate");
  });

  // Cycle 9 (K-002): the tagNames loop previously only rejected
  // `undefined` and whitespace-only strings. Non-string values
  // (null, numbers, objects, booleans) were assigned straight onto
  // `_config.tagNames[key]` and surfaced as TypeErrors inside
  // `customElements.define` at registration time — far from the
  // offending `setConfig` call. This locks in symmetric rejection
  // at the configuration boundary for every non-string type the
  // caller might plausibly leak through (JSON-sourced config with
  // a wrong field type, optional chaining that evaluates to null,
  // etc.).
  it("setConfig()で tagNames の値に非 string を渡すと raiseError する", () => {
    expect(() => setConfig({ tagNames: { authConfig: null as any } }))
      .toThrow(/tagNames\.authConfig.*must be a string.*null/);
    // null
    expect(() => setConfig({ tagNames: { auth: null as any } }))
      .toThrow(/tagNames\.auth.*must be a string.*null/);
    // number
    expect(() => setConfig({ tagNames: { authLogout: 42 as any } }))
      .toThrow(/tagNames\.authLogout.*must be a string.*number/);
    // object
    expect(() => setConfig({ tagNames: { authSession: {} as any } }))
      .toThrow(/tagNames\.authSession.*must be a string.*object/);
    // boolean
    expect(() => setConfig({ tagNames: { auth: false as any } }))
      .toThrow(/tagNames\.auth.*must be a string.*boolean/);

    // Defaults intact — no partial mutation leaked through a throw.
  expect(config.tagNames.authConfig).toBe("auth0-config");
    expect(config.tagNames.auth).toBe("auth0-gate");
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    expect(config.tagNames.authSession).toBe("auth0-session");
  });

  // Custom-element name shape validation. The downstream
  // `tagName.toLowerCase() === config.tagNames.<…>` comparisons in
  // AuthLogout / AuthSession / autoTrigger silently miss when the
  // configured name has any uppercase character or no hyphen; the
  // misconfig only surfaces as "<auth0-logout> button does nothing"
  // far from the setConfig call. Catching the shape at the
  // configuration boundary keeps the diagnostic next to the cause.
  it("setConfig()で tagNames に不正な custom element 名を渡すと raiseError する", () => {
    expect(() => setConfig({ tagNames: { authConfig: "Auth0-Config" } }))
      .toThrow(/tagNames\.authConfig.*valid lower-case custom element name/);
    // Uppercase
    expect(() => setConfig({ tagNames: { auth: "Auth0-Gate" } }))
      .toThrow(/tagNames\.auth.*valid lower-case custom element name/);
    // No hyphen — required by the spec for any custom element
    expect(() => setConfig({ tagNames: { authLogout: "logout" } }))
      .toThrow(/tagNames\.authLogout.*valid lower-case custom element name/);
    // Starts with a digit
    expect(() => setConfig({ tagNames: { authSession: "1session-x" } }))
      .toThrow(/tagNames\.authSession.*valid lower-case custom element name/);
    // Trailing hyphen
    expect(() => setConfig({ tagNames: { auth: "auth-" } }))
      .toThrow(/tagNames\.auth.*valid lower-case custom element name/);

    // Defaults intact — no partial mutation leaked through any throw.
  expect(config.tagNames.authConfig).toBe("auth0-config");
    expect(config.tagNames.auth).toBe("auth0-gate");
    expect(config.tagNames.authLogout).toBe("auth0-logout");
    expect(config.tagNames.authSession).toBe("auth0-session");
  });
});

describe("bootstrapAuth", () => {
  it("設定なしで呼び出せる", () => {
    expect(() => bootstrapAuth()).not.toThrow();
  });

  it("設定付きで呼び出せる", () => {
    expect(() => bootstrapAuth({ autoTrigger: false })).not.toThrow();
    setConfig({ autoTrigger: true });
  });
});

describe("registerComponents（重複登録の検出）", () => {
  afterEach(() => {
    setConfig({ tagNames: { authConfig: "auth0-config", auth: "auth0-gate" } });
  });

  it("同じタグに別のコンストラクタが登録済みなら（パッケージ重複など）黙って無視せず throw する", () => {
    // 別コピーの @csbc-dev/auth0 や手動 define が先に同じタグを取っている状況
    class ForeignConfig extends HTMLElement {}
    customElements.define("dup-auth0-config", ForeignConfig);
    setConfig({ tagNames: { authConfig: "dup-auth0-config" } });

    expect(() => registerComponents()).toThrow(
      /tag "dup-auth0-config" is already registered with a different constructor/,
    );
    // 既存の登録は上書きされない
    expect(customElements.get("dup-auth0-config")).toBe(ForeignConfig);
  });

  it("このパッケージのコンストラクタが別タグで登録済みなら（bootstrap 後の tagNames 変更）throw する", () => {
    // Auth は既に "auth0-gate" で登録済み。後からタグ名だけ変えて再登録しようとするケース
    setConfig({ tagNames: { auth: "renamed-auth0-gate" } });

    expect(() => registerComponents()).toThrow(
      /constructor for "renamed-auth0-gate" is already registered under a different tag "auth0-gate"/,
    );
    // 新しいタグで二重定義されていない
    expect(customElements.get("renamed-auth0-gate")).toBeUndefined();
    expect(customElements.get("auth0-gate")).toBe(Auth);
  });

  it("customElements.getName を持たない古いレジストリ shim でも、既存登録の再検証は throw せずに通る", () => {
    // getName は任意 API。無い環境では逆引きチェックだけを省略し、
    // 登録処理そのものを TypeError で止めない。
    const registry = customElements as unknown as { getName?: unknown };
    const original = Object.getOwnPropertyDescriptor(registry, "getName");
    Object.defineProperty(registry, "getName", { value: undefined, configurable: true, writable: true });
    try {
      expect(registry.getName).toBeUndefined();
      expect(() => registerComponents()).not.toThrow();
      expect(customElements.get("auth0-gate")).toBe(Auth);
    } finally {
      if (original) {
        Object.defineProperty(registry, "getName", original);
      } else {
        delete registry.getName;
      }
    }
    expect(typeof registry.getName).toBe("function");
  });
});

describe("Auth (auth0-gate)", () => {
  let createAuth0Client: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const mod = await import("@auth0/auth0-spa-js");
    createAuth0Client = (mod as any).createAuth0Client;
    createAuth0Client.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("カスタム要素として登録されている", () => {
    expect(customElements.get("auth0-gate")).toBeDefined();
  });

  it("wcBindableプロパティにtriggerが含まれる", () => {
    expect(Auth.wcBindable.properties).toHaveLength(6);
    expect(Auth.wcBindable.properties[5].name).toBe("trigger");
  });

  it("wcBindable inputs が属性マッピング付きで宣言されている", () => {
    const inputs = Auth.wcBindable.inputs ?? [];
    expect(inputs.map((i) => [i.name, i.attribute])).toEqual([
      ["domain", "domain"],
      ["clientId", "client-id"],
      ["audience", "audience"],
      ["scope", "scope"],
      ["redirectUri", "redirect-uri"],
      ["cacheLocation", "cache-location"],
      ["useRefreshTokens", "use-refresh-tokens"],
      ["remoteUrl", "remote-url"],
      ["mode", "mode"],
      // trigger は settable プロパティで対応する属性を持たない
      ["trigger", undefined],
    ]);
    // popup は observedAttributes ではなくクリック時読み取りなので含まない
    expect(inputs.some((i) => i.name === "popup")).toBe(false);
  });

  it("wcBindable commands が要素の公開メソッド面を宣言している", () => {
    const commands = Auth.wcBindable.commands ?? [];
    expect(commands.map((c) => c.name)).toEqual([
      "login",
      "logout",
      "getToken",
      "connect",
      "refreshToken",
      "reconnect",
    ]);
    expect(commands.every((c) => c.async === true)).toBe(true);
    // login() が内部で popup/redirect を切り替えるため loginWithPopup は出さない
    expect(commands.some((c) => c.name === "loginWithPopup")).toBe(false);
    // disconnect() は disconnectedCallback 駆動の内部メソッド
    expect(commands.some((c) => c.name === "disconnect")).toBe(false);
  });

  it("hasConnectedCallbackPromiseがtrueである", () => {
    expect(Auth.hasConnectedCallbackPromise).toBe(true);
  });

  it("observedAttributesが正しい", () => {
    expect(Auth.observedAttributes).toEqual([
      "domain", "client-id", "redirect-uri", "audience", "scope",
      "remote-url", "mode", "cache-location", "use-refresh-tokens",
    ]);
  });

  describe("属性", () => {
    it("domain属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.domain).toBe("");
      el.domain = "test.auth0.com";
      expect(el.domain).toBe("test.auth0.com");
    });

    it("clientId属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.clientId).toBe("");
      el.clientId = "my-client-id";
      expect(el.clientId).toBe("my-client-id");
    });

    it("redirectUri属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.redirectUri).toBe("");
      el.redirectUri = "/callback";
      expect(el.redirectUri).toBe("/callback");
    });

    it("audience属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.audience).toBe("");
      el.audience = "https://api.example.com";
      expect(el.audience).toBe("https://api.example.com");
    });

    it("scope属性のデフォルト値はopenid profile email", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.scope).toBe("openid profile email");
      el.scope = "openid email";
      expect(el.scope).toBe("openid email");
    });

    it("cacheLocation属性のデフォルト値はmemory", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.cacheLocation).toBe("memory");
      el.cacheLocation = "localstorage";
      expect(el.cacheLocation).toBe("localstorage");
    });

    it("useRefreshTokens属性のデフォルト値はtrue（属性未指定時）", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.useRefreshTokens).toBe(true);
      el.useRefreshTokens = false;
      expect(el.useRefreshTokens).toBe(false);
      el.useRefreshTokens = true;
      expect(el.useRefreshTokens).toBe(true);
    });

    it("popup属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.popup).toBe(false);
      el.popup = true;
      expect(el.popup).toBe(true);
      el.popup = false;
      expect(el.popup).toBe(false);
    });

    it("remoteUrl属性を取得・設定できる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.remoteUrl).toBe("");
      el.remoteUrl = "ws://localhost:3000";
      expect(el.remoteUrl).toBe("ws://localhost:3000");
    });
  });

  describe("connectedCallback", () => {
    it("DOM追加時に非表示になる", () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      expect(el.style.display).toBe("none");
    });

    it("domain/clientIdが設定されていれば自動初期化する", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      await el.connectedCallbackPromise;

      expect(createAuth0Client).toHaveBeenCalledWith(expect.objectContaining({
        domain: "test.auth0.com",
        clientId: "client-id",
      }));
    });

    it("domain未設定時は自動初期化しない", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      expect(createAuth0Client).not.toHaveBeenCalled();
    });

    it("再接続時に初期化が二重に走らない", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");

      // 初回接続
      document.body.appendChild(el);
      await el.connectedCallbackPromise;
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      // 切断→再接続
      el.remove();
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      // 2回目のcreateAuth0Client呼び出しがないことを確認
      expect(createAuth0Client).toHaveBeenCalledTimes(1);
    });

    it("初期化未完了中に切断→再接続してもcreateAuth0Clientが二重起動しない", async () => {
      // Regression: previously connectedCallback's guard only checked
      // `_shell.client`, which stays null during the in-flight await
      // for createAuth0Client. A disconnect→reconnect in that window
      // re-entered initialize() and raced two Auth0 client constructions.
      const mockClient = createMockAuth0Client();
      // Hold createAuth0Client pending so the first initialize() is
      // still mid-await when we disconnect / reconnect.
      let resolveFirst!: (v: unknown) => void;
      const pending = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      createAuth0Client.mockReturnValue(pending);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");

      document.body.appendChild(el);
      // Flush the dynamic import() microtask so createAuth0Client is
      // actually invoked; still do NOT await connectedCallbackPromise —
      // we want to race inside the pending createAuth0Client() window.
      await new Promise((r) => setTimeout(r, 0));
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      el.remove();
      document.body.appendChild(el);
      await new Promise((r) => setTimeout(r, 0));

      // Guard must have suppressed the second initialize().
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      // Resolve the pending call and ensure the element finishes init
      // exactly once without the reconnect producing a second race.
      resolveFirst(mockClient);
      await el.connectedCallbackPromise;
      expect(createAuth0Client).toHaveBeenCalledTimes(1);
    });

    it("初期化失敗後にremove→appendすると自動で再初期化が走る", async () => {
      // Regression: the in-flight double-init guard added
      // `!_shell.initPromise` to the connectedCallback gate. Without
      // clearing `_initPromise` on failure, that gate would stay
      // permanently false after a transient Auth0 / network failure,
      // so the element could not auto-recover on reconnect — users
      // would be stuck unless they called `initialize()` imperatively.
      const failure = new Error("transient auth0 outage");
      createAuth0Client.mockRejectedValueOnce(failure);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");

      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      // First attempt failed — error is published, client stays null.
      expect(el.error).toBe(failure);
      expect((el as any)._shell.client).toBeNull();
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      // Reconnect should re-arm initialize() with a fresh Auth0 client.
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValueOnce(mockClient);

      el.remove();
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(createAuth0Client).toHaveBeenCalledTimes(2);
      expect((el as any)._shell.client).toBe(mockClient);
    });

    it("AuthCore.initializeの並走呼び出しは同じPromiseを返す（in-flight coalescing）", async () => {
      // Defense-in-depth: programmatic callers (or a racing lifecycle
      // path bypassing the outer guard) must not produce two parallel
      // createAuth0Client() attempts.
      const { AuthCore } = await import("../src/core/AuthCore");
      const mockClient = createMockAuth0Client();
      let resolveFirst!: (v: unknown) => void;
      createAuth0Client.mockReturnValueOnce(new Promise((resolve) => {
        resolveFirst = resolve;
      }));

      const core = new AuthCore();
      const p1 = core.initialize({
        domain: "test.auth0.com",
        clientId: "client-id",
        authorizationParams: {},
      });
      const p2 = core.initialize({
        domain: "test.auth0.com",
        clientId: "client-id",
        authorizationParams: {},
      });

      // Same promise, single underlying init.
      expect(p1).toBe(p2);

      // Flush the dynamic import() microtask so the mock registers the
      // single createAuth0Client() call.
      await new Promise((r) => setTimeout(r, 0));
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      resolveFirst(mockClient);
      await p1;

      // After settle, a new initialize() is allowed again (retry
      // semantics preserved).
      createAuth0Client.mockResolvedValueOnce(mockClient);
      const p3 = core.initialize({
        domain: "test.auth0.com",
        clientId: "client-id",
        authorizationParams: {},
      });
      expect(p3).not.toBe(p1);
      await p3;
    });
  });

  describe("出力状態（Coreへの委譲）", () => {
    it("authenticated, user, token, loading, errorがCoreから委譲される", async () => {
      const mockUser = { sub: "auth0|123", name: "Test" };
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue(mockUser),
        getTokenSilently: vi.fn().mockResolvedValue("access-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.authenticated).toBe(true);
      expect(el.user).toEqual(mockUser);
      expect(el.token).toBe("access-token");
      expect(el.loading).toBe(false);
      expect(el.error).toBeNull();
    });

    it("connectedがShellから委譲される", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.connected).toBe(false);
    });

    it("getTokenExpiry()がShellから委譲される", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const expirySpy = vi.spyOn((el as any)._shell, "getTokenExpiry").mockReturnValue(123456);
      expect(el.getTokenExpiry()).toBe(123456);
      expect(expirySpy).toHaveBeenCalled();
    });
  });

  describe("trigger", () => {
    it("trigger=trueでloginが実行される", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const triggerEvents: boolean[] = [];
      el.addEventListener("auth0-gate:trigger-changed", (e: Event) => {
        triggerEvents.push((e as CustomEvent).detail);
      });

      el.trigger = true;
      // loginWithRedirect完了を待つ
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(mockClient.loginWithRedirect).toHaveBeenCalled();
      expect(el.trigger).toBe(false);
      expect(triggerEvents).toContain(false);
    });

    it("trigger=falseでは何も起きない", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      el.trigger = false;

      expect(mockClient.loginWithRedirect).not.toHaveBeenCalled();
      expect(el.trigger).toBe(false);
    });

    it("login() 実行中の trigger=true 再設定は無視され、login は1回だけ・true 遷移も1回だけ", async () => {
      let finishLogin!: () => void;
      const mockClient = createMockAuth0Client({
        loginWithRedirect: vi.fn(() => new Promise<void>((resolve) => { finishLogin = resolve; })),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const triggerEvents: boolean[] = [];
      el.addEventListener("auth0-gate:trigger-changed", (e: Event) => {
        triggerEvents.push((e as CustomEvent).detail);
      });

      el.trigger = true;
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mockClient.loginWithRedirect).toHaveBeenCalledTimes(1);

      // 2回目の true は in-flight 中なので無視される（並行リダイレクトを起こさない）
      el.trigger = true;
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mockClient.loginWithRedirect).toHaveBeenCalledTimes(1);
      expect(el.trigger).toBe(true);
      expect(triggerEvents).toEqual([true]);

      finishLogin();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(el.trigger).toBe(false);
      expect(triggerEvents).toEqual([true, false]);
    });

    it("login()がrejectしてもunhandled rejectionにならず、_triggerリセットとイベント発火が行われる", async () => {
      const mockClient = createMockAuth0Client({
        loginWithRedirect: vi.fn().mockRejectedValue(new Error("auth0 login failed")),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const unhandled: unknown[] = [];
      const handler = (e: PromiseRejectionEvent) => {
        unhandled.push(e.reason);
        e.preventDefault();
      };
      window.addEventListener("unhandledrejection", handler);

      const triggerEvents: boolean[] = [];
      el.addEventListener("auth0-gate:trigger-changed", (e: Event) => {
        triggerEvents.push((e as CustomEvent).detail);
      });

      try {
        el.trigger = true;
        // microtask/macrotaskを複数回待ってrejection伝搬を確実にする
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(mockClient.loginWithRedirect).toHaveBeenCalled();
        expect(el.trigger).toBe(false);
        expect(triggerEvents).toContain(false);
        expect(unhandled).toHaveLength(0);
      } finally {
        window.removeEventListener("unhandledrejection", handler);
      }
    });

    it("initialize(connectedCallbackPromise)失敗時もunhandled rejectionにならず、_triggerがリセットされる", async () => {
      // createAuth0Client自体がrejectするケース
      createAuth0Client.mockRejectedValue(new Error("auth0 init failed"));

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      // connectedCallbackPromiseはrejectするが、ここで捕捉して先に進む
      await el.connectedCallbackPromise.catch(() => { /* expected */ });

      const unhandled: unknown[] = [];
      const handler = (e: PromiseRejectionEvent) => {
        unhandled.push(e.reason);
        e.preventDefault();
      };
      window.addEventListener("unhandledrejection", handler);

      const triggerEvents: boolean[] = [];
      el.addEventListener("auth0-gate:trigger-changed", (e: Event) => {
        triggerEvents.push((e as CustomEvent).detail);
      });

      try {
        el.trigger = true;
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(el.trigger).toBe(false);
        expect(triggerEvents).toContain(false);
        expect(unhandled).toHaveLength(0);
      } finally {
        window.removeEventListener("unhandledrejection", handler);
      }
    });
  });

  describe("_buildClientOptions", () => {
    it("redirectUri/audience未設定時はauthorizationParamsに含まれない", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      // redirectUri, audienceは未設定
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const callArgs = createAuth0Client.mock.calls[0][0];
      expect(callArgs.authorizationParams.redirect_uri).toBeUndefined();
      expect(callArgs.authorizationParams.audience).toBeUndefined();
    });

    it("redirectUri/audience設定時はauthorizationParamsに含まれる", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      el.setAttribute("redirect-uri", "/callback");
      el.setAttribute("audience", "https://api.example.com");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const callArgs = createAuth0Client.mock.calls[0][0];
      expect(callArgs.authorizationParams.redirect_uri).toBe("/callback");
      expect(callArgs.authorizationParams.audience).toBe("https://api.example.com");
    });
  });

  describe("初期化完了前の操作", () => {
    it("trigger=trueが初期化完了前でもレースしない", async () => {
      const mockClient = createMockAuth0Client();
      // 初期化を遅延させる
      createAuth0Client.mockImplementation(() => new Promise(resolve => {
        setTimeout(() => resolve(mockClient), 50);
      }));

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      // 初期化完了前にtriggerを設定
      el.trigger = true;

      // 初期化完了を待つ
      await el.connectedCallbackPromise;
      await new Promise(resolve => setTimeout(resolve, 100));

      // エラーなくloginが呼ばれていることを確認
      expect(mockClient.loginWithRedirect).toHaveBeenCalled();
    });

    it("login()が初期化完了前でもレースしない", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockImplementation(() => new Promise(resolve => {
        setTimeout(() => resolve(mockClient), 50);
      }));

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      // 初期化完了前にloginを呼ぶ — エラーにならない
      await el.login();

      expect(mockClient.loginWithRedirect).toHaveBeenCalled();
    });

    it("logout()が初期化完了前でもレースしない", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockImplementation(() => new Promise(resolve => {
        setTimeout(() => resolve(mockClient), 50);
      }));

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);

      await el.logout();

      expect(mockClient.logout).toHaveBeenCalled();
    });
  });

  describe("login/logout", () => {
    it("popup属性設定時はloginWithPopupを使用する", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      el.setAttribute("popup", "");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      await el.login();

      expect(mockClient.loginWithPopup).toHaveBeenCalled();
      expect(mockClient.loginWithRedirect).not.toHaveBeenCalled();
    });

    it("logoutを呼び出せる", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      await el.logout();

      expect(mockClient.logout).toHaveBeenCalled();
    });

    it("getTokenを呼び出せる", async () => {
      const mockClient = createMockAuth0Client({
        getTokenSilently: vi.fn().mockResolvedValue("new-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const token = await el.getToken();
      expect(token).toBe("new-token");
    });

    it("connect()は引数URLをShellに委譲する", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const connectSpy = vi.spyOn((el as any)._shell, "connect").mockResolvedValue({} as any);
      await el.connect("ws://example.com");
      // Auth.connect() forwards an optional second `options` arg (may
      // be undefined when the caller does not request the ownership
      // guard). Assert by URL only so the test stays resilient to
      // future option additions.
      expect(connectSpy.mock.calls[0][0]).toBe("ws://example.com");
    });

    it("connect()はURL未指定時にremote-url属性を使う", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      el.setAttribute("remote-url", "ws://attr-url");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const connectSpy = vi.spyOn((el as any)._shell, "connect").mockResolvedValue({} as any);
      await el.connect();
      expect(connectSpy.mock.calls[0][0]).toBe("ws://attr-url");
    });

    it("connect()はoptions.failIfConnectedをShellに委譲する", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const connectSpy = vi.spyOn((el as any)._shell, "connect").mockResolvedValue({} as any);
      await el.connect("ws://example.com", { failIfConnected: true });
      expect(connectSpy).toHaveBeenCalledWith("ws://example.com", { failIfConnected: true });
    });

    it("refreshToken()を呼び出せる", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const refreshSpy = vi.spyOn((el as any)._shell, "refreshToken").mockResolvedValue(undefined);
      await el.refreshToken();
      expect(refreshSpy).toHaveBeenCalled();
    });

    it("reconnect()を呼び出せる", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      const reconnectSpy = vi.spyOn((el as any)._shell, "reconnect").mockResolvedValue({} as any);
      await el.reconnect();
      expect(reconnectSpy).toHaveBeenCalled();
    });
  });

  describe("clientプロパティ", () => {
    it("初期化後にAuth0クライアントにアクセスできる", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.client).toBe(mockClient);
    });
  });

  describe("mode", () => {
    it("属性なし・remote-url なしなら local", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.mode).toBe("local");
    });

    it("remote-url が指定されると暗黙的に remote", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("remote-url", "ws://example.com");
      expect(el.mode).toBe("remote");
    });

    it("remote-url が空文字列なら暗黙 remote にならない (local)", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("remote-url", "");
      expect(el.mode).toBe("local");
    });

    it("remote-url が空文字列でも mode=remote が明示されれば remote", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("remote-url", "");
      el.setAttribute("mode", "remote");
      expect(el.mode).toBe("remote");
    });

    it("mode 属性が明示されればそれが優先", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("remote-url", "ws://example.com");
      el.setAttribute("mode", "local");
      expect(el.mode).toBe("local");
    });

    it("mode プロパティ setter で属性を書き換えられる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.mode = "remote";
      expect(el.getAttribute("mode")).toBe("remote");
      expect(el.mode).toBe("remote");
    });

    it("未知の mode 値（typo）は暗黙解決にフォールバックし、console.warn を要素ごとに1回だけ出す", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("mode", "remot");

        // remote-url なし → local
        expect(el.mode).toBe("local");
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const message = String(warnSpy.mock.calls[0][0]);
        expect(message).toContain('unknown mode="remot"');
        expect(message).toContain('"local" | "remote"');

        // remote-url あり → remote（暗黙解決）。再読込してもラッチで再warnしない
        el.setAttribute("remote-url", "ws://example.com");
        expect(el.mode).toBe("remote");
        expect(el.mode).toBe("remote");
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("mode 属性が空文字列なら暗黙解決のみで warn しない", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("mode", "");
        expect(el.mode).toBe("local");
        el.setAttribute("remote-url", "ws://example.com");
        expect(el.mode).toBe("remote");
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("remote モードでも audience が設定されていれば audience 欠落の warn は出さない", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("remote-url", "ws://example.com");
        el.setAttribute("audience", "https://api.example.com");
        document.body.appendChild(el);
        el.setAttribute("mode", "remote");

        expect(el.mode).toBe("remote");
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("remote モードで audience 未設定なら console.warn を1回だけ出す（属性の再スタンプでは再warnしない）", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("mode", "remote");
        document.body.appendChild(el);

        const audienceWarns = () =>
          warnSpy.mock.calls.filter((c) => String(c[0]).includes("`audience` is missing"));
        expect(audienceWarns()).toHaveLength(1);
        expect(String(audienceWarns()[0][0])).toContain("close code 1008");

        // フレームワークが mode / remote-url / audience を何度スタンプしても
        // ラッチされているので同じ警告は繰り返さない
        el.setAttribute("remote-url", "ws://example.com");
        el.setAttribute("mode", "local");
        el.setAttribute("mode", "remote");
        el.setAttribute("audience", "");
        expect(audienceWarns()).toHaveLength(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("local モードでは el.token が値を返し、el.getToken() も動く", async () => {
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue({ sub: "u" }),
        getTokenSilently: vi.fn().mockResolvedValue("local-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.mode).toBe("local");
      expect(el.token).toBe("local-token");
      await expect(el.getToken()).resolves.toBe("local-token");
    });

    it("remote モードでは el.token が null、el.getToken() が throw する", async () => {
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue({ sub: "u" }),
        getTokenSilently: vi.fn().mockResolvedValue("secret-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      el.setAttribute("mode", "remote");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.mode).toBe("remote");
      expect(el.token).toBeNull();
      await expect(el.getToken()).rejects.toThrow(
        "getToken() is disabled in remote mode",
      );
    });

    it("attributeChangedCallback と disconnectedCallback は no-op で呼び出せる", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(() => el.attributeChangedCallback("mode", "local", "remote")).not.toThrow();
      expect(() => el.disconnectedCallback()).not.toThrow();
    });

    it("mount後にdomain/client-idを流し込むと遅延初期化が走る", async () => {
      // Regression: observedAttributes declares domain / client-id, but
      // the callback used to be a no-op. Framework / declarative
      // integrations that mount the element first and stamp the config
      // attributes afterwards must still auto-initialise.
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      document.body.appendChild(el);
      // Attributes absent at connect time → no init yet.
      expect(createAuth0Client).not.toHaveBeenCalled();

      el.setAttribute("domain", "late.auth0.com");
      // domain alone is not enough (microtask hasn't fired yet either).
      expect(createAuth0Client).not.toHaveBeenCalled();

      el.setAttribute("client-id", "late-client");
      // attributeChangedCallback defers via microtask — await the
      // connectedCallbackPromise which wraps the deferred init.
      await el.connectedCallbackPromise;

      expect(createAuth0Client).toHaveBeenCalledTimes(1);
      expect(createAuth0Client).toHaveBeenCalledWith(expect.objectContaining({
        domain: "late.auth0.com",
        clientId: "late-client",
      }));
    });

    it("mount後に全属性を同期的にstampするとcache-locationも反映される", async () => {
      // Regression: cache-location / use-refresh-tokens were not in
      // observedAttributes, and the old attributeChangedCallback started
      // init eagerly on domain + client-id arrival — before later attrs
      // in the same synchronous batch could land. Microtask coalescing
      // now defers init so all attrs are present.
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      document.body.appendChild(el);

      el.setAttribute("domain", "d.auth0.com");
      el.setAttribute("client-id", "c");
      el.setAttribute("cache-location", "localstorage");
      el.setAttribute("use-refresh-tokens", "false");
      await el.connectedCallbackPromise;

      expect(createAuth0Client).toHaveBeenCalledTimes(1);
      expect(createAuth0Client).toHaveBeenCalledWith(expect.objectContaining({
        cacheLocation: "localstorage",
        useRefreshTokens: false,
      }));
    });

    it("属性変更で初期化を予約したあとに detach されると初期化を中止する", async () => {
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      document.body.appendChild(el);

      el.setAttribute("domain", "late.auth0.com");
      el.setAttribute("client-id", "late-client");
      el.remove();

      await el.connectedCallbackPromise;

      expect(createAuth0Client).not.toHaveBeenCalled();
    });

    it("初期化済みの要素は以降の属性変更で再初期化されない", async () => {
      // Regression: the late-bind fix must preserve the "initialise once"
      // rule — once an Auth0 client exists, attribute mutations must not
      // spin up a second createAuth0Client() call.
      const mockClient = createMockAuth0Client();
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "d.auth0.com");
      el.setAttribute("client-id", "c");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;
      expect(createAuth0Client).toHaveBeenCalledTimes(1);

      el.setAttribute("domain", "different.auth0.com");
      el.setAttribute("audience", "https://api.example.com");
      await Promise.resolve();

      expect(createAuth0Client).toHaveBeenCalledTimes(1);
    });

    it("localモード初期化後にmode=remoteを設定するとtokenアクセスがブロックされる", async () => {
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue({ sub: "u" }),
        getTokenSilently: vi.fn().mockResolvedValue("secret-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.mode).toBe("local");
      expect(el.token).toBe("secret-token");

      el.setAttribute("mode", "remote");
      expect(el.mode).toBe("remote");
      expect(el.token).toBeNull();
      await expect(el.getToken()).rejects.toThrow(
        "getToken() is disabled in remote mode",
      );
    });

    it("remoteモード初期化後にmode=localを設定するとtokenアクセスが復帰する", async () => {
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue({ sub: "u" }),
        getTokenSilently: vi.fn().mockResolvedValue("local-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      el.setAttribute("mode", "remote");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.mode).toBe("remote");
      expect(el.token).toBeNull();
      await expect(el.getToken()).rejects.toThrow(
        "getToken() is disabled in remote mode",
      );

      el.setAttribute("mode", "local");
      expect(el.mode).toBe("local");
      expect(el.token).toBe("local-token");
      await expect(el.getToken()).resolves.toBe("local-token");
    });

    it("detach中にmodeを変更してもreattach時にshellへ同期される", async () => {
      const mockClient = createMockAuth0Client({
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getUser: vi.fn().mockResolvedValue({ sub: "u" }),
        getTokenSilently: vi.fn().mockResolvedValue("secret-token"),
      });
      createAuth0Client.mockResolvedValue(mockClient);

      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      expect(el.mode).toBe("local");
      expect(el.token).toBe("secret-token");

      // Detach → change mode while disconnected → reattach.
      el.remove();
      el.setAttribute("mode", "remote");
      document.body.appendChild(el);

      expect(el.mode).toBe("remote");
      expect(el.token).toBeNull();
      await expect(el.getToken()).rejects.toThrow(
        "getToken() is disabled in remote mode",
      );
    });
  });

  describe("post-init inert attribute mutation warn", () => {
    // Regression for the one-shot console.warn that fires when one of
    // `audience` / `scope` / `redirect-uri` / `cache-location` /
    // `use-refresh-tokens` is mutated AFTER initialize() has run. The
    // Auth0 SPA SDK is constructed once with these values and silently
    // ignores live mutations; the warn surfaces that inertness so
    // operators don't debug a "the new value didn't take effect"
    // mystery. The latch keeps the noise to one warn per element.
    it("初回属性スタンプ (oldValue===null) ではwarnを出さない", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mockClient = createMockAuth0Client();
        createAuth0Client.mockResolvedValue(mockClient);

        const el = document.createElement("auth0-gate") as Auth;
        // These setAttributes are all "first sets" — the browser
        // delivers them with oldValue === null, which the warn gate
        // explicitly skips. Initialise must come up clean.
        el.setAttribute("domain", "test.auth0.com");
        el.setAttribute("client-id", "client-id");
        el.setAttribute("audience", "https://api.example.com");
        el.setAttribute("scope", "openid profile email");
        el.setAttribute("redirect-uri", "/callback");
        document.body.appendChild(el);
        await el.connectedCallbackPromise;

        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("初期化後の audience 変更で1回だけwarnが出る", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mockClient = createMockAuth0Client();
        createAuth0Client.mockResolvedValue(mockClient);

        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("domain", "test.auth0.com");
        el.setAttribute("client-id", "client-id");
        el.setAttribute("audience", "https://api.example.com");
        document.body.appendChild(el);
        await el.connectedCallbackPromise;

        // Sanity: connection-time stamps must not have warned yet.
        expect(warnSpy).not.toHaveBeenCalled();

        // Mutation AFTER initialize() — the SDK is already constructed,
        // so this is the inert path the warn exists to surface.
        el.setAttribute("audience", "https://api.example.com/v2");

        expect(warnSpy).toHaveBeenCalledTimes(1);
        const message = String(warnSpy.mock.calls[0][0]);
        expect(message).toContain("<auth0-gate>");
        expect(message).toContain("audience");
        expect(message).toContain("mutated after initialize()");
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("warn発火後の scope 変更ではラッチで再warnしない", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mockClient = createMockAuth0Client();
        createAuth0Client.mockResolvedValue(mockClient);

        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("domain", "test.auth0.com");
        el.setAttribute("client-id", "client-id");
        el.setAttribute("audience", "https://api.example.com");
        el.setAttribute("scope", "openid profile email");
        document.body.appendChild(el);
        await el.connectedCallbackPromise;

        // Fire the one-shot via `audience` …
        el.setAttribute("audience", "https://api.example.com/v2");
        expect(warnSpy).toHaveBeenCalledTimes(1);

        // … any further inert attribute change (here `scope`) is
        // silently swallowed by the per-instance latch — the
        // remediation ("tear down and remount") is identical, so a
        // second warn would just be noise.
        el.setAttribute("scope", "openid email");
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("初期化前（client も initPromise も無い）の変更は inert ではないので warn しない", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mockClient = createMockAuth0Client();
        createAuth0Client.mockResolvedValue(mockClient);

        // domain / client-id が揃う前に接続 → まだ初期化は走らない
        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("audience", "https://api.example.com");
        document.body.appendChild(el);
        await el.connectedCallbackPromise;
        expect(createAuth0Client).not.toHaveBeenCalled();

        // oldValue !== null の変更だが、SDK はまだ構築されていない
        el.setAttribute("audience", "https://api.example.com/v2");
        expect(warnSpy).not.toHaveBeenCalled();

        // この値は後続の初期化にそのまま反映される
        el.setAttribute("domain", "test.auth0.com");
        el.setAttribute("client-id", "client-id");
        await el.connectedCallbackPromise;
        expect(createAuth0Client).toHaveBeenCalledWith(
          expect.objectContaining({
            authorizationParams: expect.objectContaining({ audience: "https://api.example.com/v2" }),
          }),
        );
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("初期化の in-flight 中（initPromise あり・client 未確定）の変更でも warn が出る", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        let resolveClient!: (client: unknown) => void;
        createAuth0Client.mockImplementation(
          () => new Promise((resolve) => { resolveClient = resolve; }),
        );

        const el = document.createElement("auth0-gate") as Auth;
        el.setAttribute("domain", "test.auth0.com");
        el.setAttribute("client-id", "client-id");
        el.setAttribute("audience", "https://api.example.com");
        document.body.appendChild(el);
        // createAuth0Client() が呼ばれた = SDK は旧 audience で構築中
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(createAuth0Client).toHaveBeenCalledTimes(1);
        expect((el as any)._shell.client).toBeNull();

        el.setAttribute("audience", "https://api.example.com/v2");
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(String(warnSpy.mock.calls[0][0])).toContain("mutated after initialize()");

        resolveClient(createMockAuth0Client());
        await el.connectedCallbackPromise;
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});

describe("AuthLogout (auth0-logout)", () => {
  let createAuth0Client: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const mod = await import("@auth0/auth0-spa-js");
    createAuth0Client = (mod as any).createAuth0Client;
    createAuth0Client.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("カスタム要素として登録されている", () => {
    expect(customElements.get("auth0-logout")).toBeDefined();
  });

  it("target属性を取得・設定できる", () => {
    const el = document.createElement("auth0-logout") as AuthLogout;
    expect(el.target).toBe("");
    el.target = "auth-id";
    expect(el.target).toBe("auth-id");
  });

  it("returnTo属性を取得・設定できる", () => {
    const el = document.createElement("auth0-logout") as AuthLogout;
    expect(el.returnTo).toBe("");
    el.returnTo = "/";
    expect(el.returnTo).toBe("/");
  });

  it("クリックでtarget IDのauth0-gateのlogoutを呼び出す", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "my-auth";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    logoutEl.target = "my-auth";
    document.body.appendChild(logoutEl);

    logoutEl.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.logout).toHaveBeenCalled();
  });

  it("return-to属性付きでログアウトできる", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "my-auth";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    logoutEl.target = "my-auth";
    logoutEl.returnTo = "http://localhost/";
    document.body.appendChild(logoutEl);

    logoutEl.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.logout).toHaveBeenCalledWith(
      expect.objectContaining({
        logoutParams: { returnTo: "http://localhost/" },
      })
    );
  });

  it("ドキュメント内の最初のauth0-gateにフォールバックする", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    document.body.appendChild(logoutEl);

    logoutEl.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.logout).toHaveBeenCalled();
  });

  it("最寄りの祖先auth0-gateにフォールバックする", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    // auth0-gateの子要素としてlogoutを配置（target未指定）
    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    authEl.appendChild(logoutEl);

    logoutEl.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.logout).toHaveBeenCalled();
  });

  it("disconnectedCallbackでイベントリスナーが解除される", () => {
    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    document.body.appendChild(logoutEl);
    logoutEl.remove();
    // disconnectedCallback後のクリックは何も起きない
    expect(() => logoutEl.click()).not.toThrow();
  });

  it("auth0-gateが見つからない場合は何もしない", async () => {
    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    logoutEl.target = "nonexistent";
    document.body.appendChild(logoutEl);

    // エラーが発生しないことを確認
    expect(() => logoutEl.click()).not.toThrow();
  });

  it("target指定で解決できない場合 console.warn を出す", () => {
    // Regression: previously the click was a silent ignore, leaving
    // integrators with no signal that target="nonexistent" misfired.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const logoutEl = document.createElement("auth0-logout") as AuthLogout;
      logoutEl.target = "nonexistent";
      document.body.appendChild(logoutEl);
      logoutEl.click();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = String(warnSpy.mock.calls[0][0]);
      expect(message).toContain("auth0-logout");
      expect(message).toContain("nonexistent");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("target未指定でフォールバックも空のときは console.warn を出さない", () => {
    // The closest()/first() fallback legitimately returns null on
    // pages with no <auth0-gate> mounted (SSR, unrelated routes that
    // still load the script). Warning there would noise up logs.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const logoutEl = document.createElement("auth0-logout") as AuthLogout;
      document.body.appendChild(logoutEl);
      logoutEl.click();

      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  describe("対象の <auth0-gate> がまだ upgrade されていない場合", () => {
    // 定義スクリプトの読み込み前（タグ名は一致するが logout メソッドがまだ無い）
    // を再現するため、auth のタグ名を未定義のタグへ一時的に切り替える。
    // クリックハンドラ内の例外は happy-dom では window の "error" イベントになるので
    // それを捕捉して「TypeError を投げていない」ことを確認する。
    let listenerErrors: unknown[];
    const onWindowError = (e: ErrorEvent) => {
      listenerErrors.push(e.error);
    };

    beforeEach(() => {
      listenerErrors = [];
      window.addEventListener("error", onWindowError);
    });

    afterEach(() => {
      window.removeEventListener("error", onWindowError);
      setConfig({ tagNames: { auth: "auth0-gate" } });
    });

    it("target ID が未 upgrade の要素を指すときは logout を呼ばず（TypeError を出さず）未解決として warn する", () => {
      const tag = "pending-gate-logout-target";
      setConfig({ tagNames: { auth: tag } });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const pending = document.createElement(tag);
      pending.id = "pending-auth";
      document.body.appendChild(pending);
      const logoutEl = document.createElement("auth0-logout") as AuthLogout;
      logoutEl.target = "pending-auth";
      document.body.appendChild(logoutEl);

      logoutEl.click();

      expect(listenerErrors).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'target="pending-auth" did not resolve to a <auth0-gate> element',
      );
    });

    it("最寄りの祖先が未 upgrade のときは logout を呼ばず、TypeError も warn も出さない", () => {
      const tag = "pending-gate-logout-closest";
      setConfig({ tagNames: { auth: tag } });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const pending = document.createElement(tag);
      const logoutEl = document.createElement("auth0-logout") as AuthLogout;
      pending.appendChild(logoutEl);
      document.body.appendChild(pending);

      logoutEl.click();

      expect(listenerErrors).toEqual([]);
      // target 未指定のフォールバック経路なので warn は出さない契約
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  it("logout()がrejectしてもunhandled rejectionにならない", async () => {
    // Regression: AuthLogout's click handler previously did
    // `authElement.logout(options)` with no .catch(). Same reject
    // path as login(): initialize() fails → `_client` stays null →
    // logout() hits `raiseError("Auth0 client is not
    // initialized...")` and the async function rejects.
    const { Auth } = await import("../src/components/Auth");
    const mod = await import("@auth0/auth0-spa-js");
    const createAuth0Client = (mod as any).createAuth0Client as ReturnType<typeof vi.fn>;
    createAuth0Client.mockRejectedValue(new Error("auth0 init failed"));

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "auth-logout-reject";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;
    expect((authEl as any)._shell.client).toBeNull();

    const logoutEl = document.createElement("auth0-logout") as AuthLogout;
    logoutEl.target = "auth-logout-reject";
    document.body.appendChild(logoutEl);

    // Listen on both window (jsdom) and process (node) — see the
    // matching autoTrigger-side test for rationale.
    const unhandled: unknown[] = [];
    const winHandler = (e: PromiseRejectionEvent) => {
      unhandled.push(e.reason);
      e.preventDefault();
    };
    const procHandler = (reason: unknown) => {
      unhandled.push(reason);
    };
    window.addEventListener("unhandledrejection", winHandler);
    process.on("unhandledRejection", procHandler);

    try {
      logoutEl.click();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 10));

      expect(unhandled).toHaveLength(0);
    } finally {
      window.removeEventListener("unhandledrejection", winHandler);
      process.off("unhandledRejection", procHandler);
    }
  });
});

describe("autoTrigger", () => {
  let createAuth0Client: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const mod = await import("@auth0/auth0-spa-js");
    createAuth0Client = (mod as any).createAuth0Client;
    createAuth0Client.mockReset();
    unregisterAutoTrigger();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    unregisterAutoTrigger();
    document.body.innerHTML = "";
  });

  it("data-authtarget属性でloginをトリガーできる", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    registerAutoTrigger();

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "auth1";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "auth1");
    document.body.appendChild(button);

    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.loginWithRedirect).toHaveBeenCalled();
  });

  it("対象がAuth要素でない場合は無視する", () => {
    registerAutoTrigger();

    const div = document.createElement("div");
    div.id = "not-auth";
    document.body.appendChild(div);

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "not-auth");
    document.body.appendChild(button);

    expect(() => button.click()).not.toThrow();
  });

  it("存在しないIDを指定した場合は無視する", () => {
    registerAutoTrigger();

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "nonexistent");
    document.body.appendChild(button);

    expect(() => button.click()).not.toThrow();
  });

  it("属性値が空の場合は無視する", () => {
    registerAutoTrigger();

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "");
    document.body.appendChild(button);

    expect(() => button.click()).not.toThrow();
  });

  it("unregisterAutoTrigger()で解除できる", async () => {
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    // autoTriggerを無効化してconnectedCallbackでの再登録を防ぐ
    setConfig({ autoTrigger: false });

    registerAutoTrigger();
    unregisterAutoTrigger();

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "auth1";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "auth1");
    document.body.appendChild(button);

    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockClient.loginWithRedirect).not.toHaveBeenCalled();

    // 設定を元に戻す
    setConfig({ autoTrigger: true });
  });

  it("registerAutoTrigger()は重複登録しない", () => {
    registerAutoTrigger();
    registerAutoTrigger();
    // エラーなく呼び出せる
    unregisterAutoTrigger();
    unregisterAutoTrigger();
  });

  it("全Auth要素がdisconnectedCallbackで破棄されるとdocumentリスナーが解除される", async () => {
    // Regression: before the refcounted cleanup, the global click
    // listener was attached once and never detached — long-lived SPAs
    // that mount/unmount <auth0-gate> (routing, dynamic toolbars)
    // accumulated a dangling listener for the session lifetime.
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    // Start clean — no external callers holding the listener.
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");

    try {
      const el1 = document.createElement("auth0-gate") as Auth;
      el1.id = "a1";
      el1.setAttribute("domain", "test.auth0.com");
      el1.setAttribute("client-id", "client-id");

      const el2 = document.createElement("auth0-gate") as Auth;
      el2.id = "a2";
      el2.setAttribute("domain", "test.auth0.com");
      el2.setAttribute("client-id", "client-id");

      document.body.appendChild(el1);
      document.body.appendChild(el2);
      await el1.connectedCallbackPromise;
      await el2.connectedCallbackPromise;

      // Listener must have been attached exactly once even with two
      // simultaneous <auth0-gate> elements.
      const clickAdds = addSpy.mock.calls.filter(
        (c: any[]) => c[0] === "click",
      );
      expect(clickAdds.length).toBe(1);

      // Removing the first element must NOT detach the listener — el2
      // is still on the page and needs the handler.
      el1.remove();
      let clickRemoves = removeSpy.mock.calls.filter(
        (c: any[]) => c[0] === "click",
      );
      expect(clickRemoves.length).toBe(0);

      // Removing the last element detaches the listener (refcount -> 0).
      el2.remove();
      clickRemoves = removeSpy.mock.calls.filter(
        (c: any[]) => c[0] === "click",
      );
      expect(clickRemoves.length).toBe(1);

      // Click on an <data-authtarget> element after teardown must NOT
      // fire login — the listener is gone.
      const danglingAuth = document.createElement("auth0-gate") as Auth;
      danglingAuth.id = "a3";
      danglingAuth.setAttribute("domain", "test.auth0.com");
      danglingAuth.setAttribute("client-id", "client-id");
      // Connect with autoTrigger disabled so this element does NOT
      // re-register. We are specifically verifying that the listener
      // stays detached in that window.
      setConfig({ autoTrigger: false });
      document.body.appendChild(danglingAuth);
      await danglingAuth.connectedCallbackPromise;
      const loginSpy = vi.spyOn(danglingAuth, "login").mockResolvedValue(undefined);

      const button = document.createElement("button");
      button.setAttribute("data-authtarget", "a3");
      document.body.appendChild(button);
      button.click();
      await new Promise((r) => setTimeout(r, 0));

      expect(loginSpy).not.toHaveBeenCalled();
      setConfig({ autoTrigger: true });
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it("autoTrigger無効で接続したAuth要素はdisconnect時にrefcountを減らさない", async () => {
    // Per-instance `_autoTriggerRegistered` flag guard: if an element
    // never registered (because `config.autoTrigger` was false at its
    // connect time), disconnect must NOT call unregister — otherwise
    // the shared refcount drifts negative and a later register could
    // re-attach a listener that nobody balances.
    const mockClient = createMockAuth0Client();
    createAuth0Client.mockResolvedValue(mockClient);

    // External caller holds the listener at refcount 1.
    registerAutoTrigger();
    const removeSpy = vi.spyOn(document, "removeEventListener");

    try {
      setConfig({ autoTrigger: false });

      const el = document.createElement("auth0-gate") as Auth;
      el.id = "a4";
      el.setAttribute("domain", "test.auth0.com");
      el.setAttribute("client-id", "client-id");
      document.body.appendChild(el);
      await el.connectedCallbackPromise;

      el.remove();

      // This element never registered, so disconnect must not fire
      // removeEventListener either directly or by draining the external
      // caller's refcount.
      const clickRemoves = removeSpy.mock.calls.filter(
        (c: any[]) => c[0] === "click",
      );
      expect(clickRemoves.length).toBe(0);

      setConfig({ autoTrigger: true });
    } finally {
      removeSpy.mockRestore();
      // External caller releases its refcount.
      unregisterAutoTrigger();
    }
  });

  it("event.targetがElementでない場合は無視する", () => {
    registerAutoTrigger();

    // テキストノードからのイベントをシミュレート
    const textNode = document.createTextNode("text");
    document.body.appendChild(textNode);

    const event = new Event("click", { bubbles: true });
    Object.defineProperty(event, "target", { value: textNode });
    document.dispatchEvent(event);

    // エラーなく処理される
  });

  it("data-authtarget属性のないクリックは無視する", () => {
    registerAutoTrigger();

    const button = document.createElement("button");
    document.body.appendChild(button);

    // data-authtarget属性なしのクリック
    expect(() => button.click()).not.toThrow();
  });

  it("対象の auth 要素がまだ upgrade されていないクリックは preventDefault せず既定動作に任せる", () => {
    // 定義スクリプト（defer）が届く前の最初のクリック。タグ名は一致するが
    // login メソッドがまだ無い。クリックを握り潰さず、TypeError も投げない。
    const tag = "pending-gate-autotrigger";
    setConfig({ tagNames: { auth: tag } });
    const listenerErrors: unknown[] = [];
    const onWindowError = (e: ErrorEvent) => {
      listenerErrors.push(e.error);
    };
    window.addEventListener("error", onWindowError);
    try {
      registerAutoTrigger();

      const pending = document.createElement(tag);
      pending.id = "pending-trigger";
      document.body.appendChild(pending);
      const link = document.createElement("a");
      link.setAttribute("data-authtarget", "pending-trigger");
      document.body.appendChild(link);

      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(false);
      expect(listenerErrors).toEqual([]);
    } finally {
      window.removeEventListener("error", onWindowError);
      setConfig({ tagNames: { auth: "auth0-gate" } });
    }
  });

  it("autoTrigger経由のlogin()がPromiseを返さなくても処理できる", () => {
    registerAutoTrigger();

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "auth-sync-login";
    document.body.appendChild(authEl);
    const loginSpy = vi.spyOn(authEl, "login").mockImplementation(() => undefined as any);

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "auth-sync-login");
    document.body.appendChild(button);

    expect(() => button.click()).not.toThrow();
    expect(loginSpy).toHaveBeenCalledTimes(1);
  });

  it("autoTrigger経由のlogin()がrejectしてもunhandled rejectionにならない", async () => {
    // Regression: the click handler previously did
    // `(authElement as any).login()` with no .catch(). The concrete
    // reject path is: initialize() fails → `_client` stays null →
    // next `login()` hits `raiseError("Auth0 client is not
    // initialized...")` and the async function rejects. Previously
    // that rejection leaked into the host page's global handler.
    createAuth0Client.mockRejectedValue(new Error("auth0 init failed"));

    registerAutoTrigger();

    const authEl = document.createElement("auth0-gate") as Auth;
    authEl.id = "auth-reject-1";
    authEl.setAttribute("domain", "test.auth0.com");
    authEl.setAttribute("client-id", "client-id");
    document.body.appendChild(authEl);
    await authEl.connectedCallbackPromise;
    // init failed — client stays null so subsequent login() will
    // reject at the raiseError() precondition.
    expect((authEl as any)._shell.client).toBeNull();

    const button = document.createElement("button");
    button.setAttribute("data-authtarget", "auth-reject-1");
    document.body.appendChild(button);

    // Listen on BOTH window (jsdom path) and process (node path) —
    // vitest's jsdom environment reports unhandled rejections through
    // the node-level `process` hook, and `window.addEventListener`
    // does not always observe them before the test body finishes.
    // Registering both makes the test fail deterministically when
    // the click handler omits its `.catch()`.
    const unhandled: unknown[] = [];
    const winHandler = (e: PromiseRejectionEvent) => {
      unhandled.push(e.reason);
      e.preventDefault();
    };
    const procHandler = (reason: unknown) => {
      unhandled.push(reason);
    };
    window.addEventListener("unhandledrejection", winHandler);
    process.on("unhandledRejection", procHandler);

    try {
      button.click();
      // Give the microtask + task queues time to drain the rejection
      // event. Multiple hops are needed because the reject travels
      // through several async boundaries
      // (Auth.login → AuthShell.login → AuthCore.login).
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 10));

      expect(unhandled).toHaveLength(0);
    } finally {
      window.removeEventListener("unhandledrejection", winHandler);
      process.off("unhandledRejection", procHandler);
    }
  });

  describe("values a binding writes", () => {
    it("null and undefined remove the attribute instead of becoming text", () => {
      const el = document.createElement("auth0-gate") as Auth;
      for (const value of [undefined, null]) {
        el.domain = "d.auth0.com";
        el.domain = value as unknown as string;
        expect(el.hasAttribute("domain")).toBe(false);
        expect(el.domain).toBe("");
      }
    });

    it('popup="false" opts out', () => {
      const el = document.createElement("auth0-gate") as Auth;
      el.setAttribute("popup", "false");
      expect(el.popup).toBe(false);
      el.setAttribute("popup", "");
      expect(el.popup).toBe(true);
    });

    it('trigger = "false" starts no login', () => {
      const el = document.createElement("auth0-gate") as Auth;
      const login = vi.spyOn(el, "login").mockResolvedValue();
      el.trigger = "false" as unknown as boolean;
      expect(el.trigger).toBe(false);
      expect(login).not.toHaveBeenCalled();
    });

    it("closeInfo and appState are null before there is anything to report", () => {
      const el = document.createElement("auth0-gate") as Auth;
      expect(el.closeInfo).toBeNull();
      expect(el.appState).toBeNull();
    });
  });
});
