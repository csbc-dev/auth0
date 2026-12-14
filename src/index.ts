export { bootstrapAuth } from "./bootstrapAuth.js";
export { getConfig } from "./config.js";
export { AuthCore } from "./core/AuthCore.js";
export { AuthShell } from "./shell/AuthShell.js";
export { Auth } from "./components/Auth.js";
export { AuthConfig } from "./components/AuthConfig.js";
export { AuthLogout } from "./components/AuthLogout.js";
export { AuthSession } from "./components/AuthSession.js";
export {
  registerCoreDeclaration,
  getCoreDeclaration,
  unregisterCoreDeclaration,
} from "./coreRegistry.js";

export type {
  IWritableConfig, IWritableTagNames,
  AuthUser, AuthError, AuthConfigValues, AuthCoreValues, AuthValues,
  Auth0ClientOptions,
  AuthShellValues, AuthShellOptions, AuthMode, ConnectionCloseInfo,
  UserContext, AuthenticatedConnectionOptions, VerifyTokenOptions,
  IWcBindable, IWcBindableProperty, IWcBindableInput, IWcBindableCommand,
  // Deprecated — kept for backward compatibility, see types.ts
  WcsAuthUser, WcsAuthError, WcsAuthCoreValues, WcsAuthValues,
} from "./types.js";
