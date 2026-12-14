// JSX intrinsic-element augmentation for the @csbc-dev/auth0 custom elements.
// Without this, TypeScript flags <auth0-gate /> / <auth0-session /> as unknown.
//
// This shim covers the FULL @csbc-dev/auth0 element set for completeness and
// copy-paste reuse. Not every element is used by this particular app — e.g.
// `<auth0-logout>` is declared but unused here (this example logs out via a
// plain button calling `auth.logout()`). The vue example's auth0-gate.d.ts
// keeps the same full set for parity.
//
// React 19 (@types/react@19) moved the JSX namespace under `React.JSX` and no
// longer reads the *global* `namespace JSX`. With the automatic `react-jsx`
// runtime the type-checker resolves intrinsic elements from the `react`
// module's JSX namespace, so we augment that instead of `global`.

import type { DetailedHTMLProps, HTMLAttributes } from "react";
import type { Auth, AuthLogout, AuthSession } from "@csbc-dev/auth0";

type Custom<T> = DetailedHTMLProps<HTMLAttributes<T>, T> & {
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
        // `core` selects a string-registered Core declaration
        // (registerCoreDeclaration). This example uses the payload-child
        // pattern instead — the <app-core-facade> child carries the schema —
        // so `core` is intentionally NOT set here. It stays in the type only
        // because it is a valid attribute of the real <auth0-session> element.
        core?: string;
        url?: string;
        "auto-connect"?: "true" | "false";
      };
      "app-core-facade": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
