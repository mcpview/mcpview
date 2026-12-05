/**
 * @internal Panel ID rules shared by `layout.ts` and `layout-runs.ts`. Not an entry point.
 *
 * @module
 */

/** Longest panel ID, in characters, a layout snapshot can hold. */
export const MAX_PANEL_ID_LENGTH = 256;

/** Longest caller string copied into an error context as `observed` or `expected`. */
export const MAX_CONTEXT_STRING = 64;

/** A non-blank string of at most {@linkcode MAX_PANEL_ID_LENGTH} characters, without controls. */
export function isValidPanelId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 &&
    value.length <= MAX_PANEL_ID_LENGTH &&
    !Array.from(value).some((ch) => ch.charCodeAt(0) < 32);
}

/** `key` as one JSON Pointer reference token (RFC 6901): `~` becomes `~0`, `/` becomes `~1`. */
export function pointerToken(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** `{ [key]: value }` for a short JSON scalar, otherwise nothing. */
export function shortScalar(
  key: "observed" | "expected",
  value: unknown,
): { observed?: unknown; expected?: unknown } {
  if (
    value === null || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.length <= MAX_CONTEXT_STRING)
  ) {
    return { [key]: value };
  }
  return {};
}
