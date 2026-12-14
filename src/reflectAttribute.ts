/**
 * Write a string property through to its attribute; `null` / `undefined`
 * remove it.
 *
 * A binding often starts out as `undefined` or `null` (a config still being
 * fetched). A bare `setAttribute()` turns that into the string
 * `"undefined"` / `"null"`, which then counts as a value: `<auth0-gate>`
 * initialised itself against the tenant `https://undefined/`, once, and
 * ignored the real `domain` that arrived later.
 */
export function reflectAttribute(el: Element, name: string, value: string | null | undefined): void {
  if (value === null || value === undefined) el.removeAttribute(name);
  else el.setAttribute(name, value);
}
