/**
 * Pure formatting of quantities, fixed-point numbers, durations, currency amounts, ranges and
 * labels, for view components and for the text of server tool results.
 *
 * Every function returns the same string for the same arguments. No function reads the process
 * locale, the clock or a random source. Rounding is half up on the shortest decimal form of the
 * number (the digits of `String(value)`), so `formatFixed(2.675, 2)` gives `2.68`, not the `2.67` of
 * `toFixed`.
 *
 * Typography:
 *
 * - negative numbers use the minus sign U+2212, never the ASCII hyphen;
 * - a narrow no-break space U+202F separates a number from its unit, groups integer digits by three
 *   (`1 232`), and is the only space in a formatted number;
 * - powers of ten use `×` and superscript digits (`1.47 × 10⁻⁵`).
 *
 * Every function validates its arguments and throws a {@linkcode FormatError} with a stable
 * `code`, a frozen `context` object and a `recovery` string.
 *
 * @module
 */

import type { ToolErrorContext } from "./tool-error.ts";

const NNBSP = "\u202f";
const MINUS = "\u2212";
const TIMES = "\u00d7";
const EN_DASH = "\u2013";
const AT_MOST = "\u2264";
const AT_LEAST = "\u2265";

/** Number of significant digits accepted by {@linkcode formatQuantity}, from 1 to 6. */
export type FormatSig = 1 | 2 | 3 | 4 | 5 | 6;

/** Significant digits used by {@linkcode formatQuantity} and {@linkcode formatExtent} when `sig` is omitted. */
export const FORMAT_DEFAULT_SIG = 3;

/** Largest `decimals` accepted by {@linkcode formatFixed}. */
export const FORMAT_MAX_DECIMALS = 20;

const SIG_VALUES: readonly FormatSig[] = Object.freeze([1, 2, 3, 4, 5, 6] as const);

/** Currency codes accepted by {@linkcode formatCurrency}. */
export type FormatCurrencyCode = "CHF" | "EUR" | "GBP" | "JPY" | "USD";

/**
 * Currencies accepted by {@linkcode formatCurrency}: the text written before the amount and the
 * number of minor digits. Other ISO 4217 codes are refused.
 */
export const FORMAT_CURRENCIES: Readonly<
  Record<FormatCurrencyCode, { readonly prefix: string; readonly decimals: 0 | 2 }>
> = Object.freeze({
  CHF: Object.freeze({ prefix: `CHF${NNBSP}`, decimals: 2 as const }),
  EUR: Object.freeze({ prefix: "€", decimals: 2 as const }),
  GBP: Object.freeze({ prefix: "£", decimals: 2 as const }),
  JPY: Object.freeze({ prefix: "¥", decimals: 0 as const }),
  USD: Object.freeze({ prefix: "$", decimals: 2 as const }),
});

const CURRENCY_CODES: readonly string[] = Object.freeze(Object.keys(FORMAT_CURRENCIES));

/**
 * Options of {@linkcode formatQuantity}. Every field is optional; an omitted field has the value
 * given in its description.
 */
export interface FormatQuantityOptions {
  /** Unit symbol written after the number, for example `V`, `mm` or `°C`. Omitted: no unit. */
  readonly unit?: string;
  /** Significant digits, from 1 to 6. Omitted: {@linkcode FORMAT_DEFAULT_SIG} (3). */
  readonly sig?: FormatSig;
  /**
   * Add an SI prefix (n, µ, m, k, M, G) when the rounded magnitude is outside [0.1, 1000). Set it
   * only for a unit without a prefix (`V`, `A`, `W`, `J`, `s`, `N`, `Hz`), never for `mm`, `kg`,
   * `°C` or `%`. Omitted: `false`.
   */
  readonly si?: boolean;
  /** Write `+` before a positive number. Zero never has a sign. Omitted: `false`. */
  readonly signed?: boolean;
  /**
   * The source clamped the value at the lower (`min`) or upper (`max`) end of its range, so the
   * true value is at or below it (`≤`) or at or above it (`≥`). Omitted: no comparator.
   */
  readonly clampedAt?: "min" | "max";
}

/** Options of {@linkcode formatExtent}: the options of {@linkcode formatQuantity} without `clampedAt`. */
export type FormatExtentOptions = Omit<FormatQuantityOptions, "clampedAt">;

/** Options of {@linkcode formatFixed}. */
export interface FormatFixedOptions {
  /** Unit symbol written after the number. Omitted: no unit. */
  readonly unit?: string;
}

/** Options of {@linkcode formatDuration}. `precision` is required. */
export interface FormatDurationOptions {
  /** Round to whole seconds (`s`) or to milliseconds (`ms`). */
  readonly precision: "s" | "ms";
}

// ---------------------------------------------------------------------------------------------
// Errors

/** Every code a format function can throw. Codes are API: never rename one. */
export const FORMAT_ERROR_CODES: readonly [
  "FORMAT_INVALID_NUMBER",
  "FORMAT_INVALID_SIG",
  "FORMAT_INVALID_ARGUMENT",
] = Object.freeze(
  ["FORMAT_INVALID_NUMBER", "FORMAT_INVALID_SIG", "FORMAT_INVALID_ARGUMENT"] as const,
);
/** One of {@linkcode FORMAT_ERROR_CODES}. */
export type FormatErrorCode = typeof FORMAT_ERROR_CODES[number];

/** Plain fields of a {@linkcode FormatError}, as returned by `toJSON()`. */
export interface FormatErrorFields {
  /** Always `FormatError`. */
  readonly name: "FormatError";
  /** Stable error code. */
  readonly code: FormatErrorCode;
  /** Code, detail and recovery in one line, for logs. */
  readonly message: string;
  /** Facts about the refused argument, such as `field`, `observed`, `allowed` or `reason`. */
  readonly context: ToolErrorContext;
  /** One corrective action. */
  readonly recovery: string;
}

/**
 * Argument refused by a format function. Match on `code`, read `context` for the facts, and apply
 * `recovery`. The message repeats the code and the recovery for logs.
 *
 * | Code                      | Raised when                                                                  |
 * | ------------------------- | ---------------------------------------------------------------------------- |
 * | `FORMAT_INVALID_NUMBER`   | a number argument is NaN, ±Infinity or not a number (`context.observed`)     |
 * | `FORMAT_INVALID_SIG`      | `sig` is not an integer from 1 to 6 (`context.allowed`)                      |
 * | `FORMAT_INVALID_ARGUMENT` | another argument or option is invalid (`context.field`, `context.reason`)    |
 *
 * `context` is a {@linkcode ToolErrorContext} and uses the reserved context keys of the tool error
 * contract, so it can be passed on as the context of a `ToolError`:
 *
 * - `field` is a JSON Pointer that starts with the parameter name: `/value`, `/sig`,
 *   `/options/unit`, `/dictionary/<id>`;
 * - `observed` holds the refused scalar. NaN and ±Infinity appear as the strings `NaN`,
 *   `Infinity` and `-Infinity`. A string longer than 64 characters keeps its last 63 characters
 *   after `…` (as `clipValue` does), with `truncated: ["observed"]`;
 * - `observedType` replaces `observed` for `null`, arrays, objects and `undefined`;
 * - `allowed` is a list of strings, `expected` a string, `limit` and `maxAllowed` numbers.
 *
 * `context.reason` of `FORMAT_INVALID_ARGUMENT` is one of:
 *
 * - `wrong_type`: the argument has the wrong type (`expected`);
 * - `not_allowed`: the value is not in a closed list (`allowed`);
 * - `out_of_range`: `decimals` is not an integer from 0 to 20 (`expected`, `maxAllowed`);
 * - `unknown_option`: the options object has a key the function does not define (`allowed`);
 * - `si_without_unit`: `si` is `true` and `unit` is omitted or empty;
 * - `min_greater_than_max`: `formatExtent` received `min > max` (`observed` is `min`, `limit` is
 *   `max`).
 */
export class FormatError extends TypeError {
  /** Always `FormatError`. */
  override readonly name: "FormatError" = "FormatError";
  /** Stable error code. Match on it, not on the message. */
  readonly code: FormatErrorCode;
  /** Frozen facts about the refused argument, such as `field`, `observed`, `allowed` or `reason`. */
  readonly context: ToolErrorContext;
  /** One corrective action. */
  readonly recovery: string;

  /** Build an error. `context` is copied and frozen. */
  constructor(
    code: FormatErrorCode,
    detail: string,
    recovery: string,
    context: ToolErrorContext,
  ) {
    super(`${code}: ${detail} Recovery: ${recovery}`);
    this.code = code;
    this.recovery = recovery;
    this.context = deepFreeze({ ...context });
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps the code, context and recovery. */
  toJSON(): FormatErrorFields {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

type Facts = Record<string, string | number | boolean | readonly string[]>;

/** Longest caller string quoted in a context or a text, as `clipValue` of the tool error module. */
const QUOTE_MAX_CHARS = 64;

/** `text` when it has at most 64 characters, otherwise `…` and its last 63, never half a pair. */
function clip(text: string): string {
  if (text.length <= QUOTE_MAX_CHARS) return text;
  let start = text.length - (QUOTE_MAX_CHARS - 1);
  const unit = text.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff) start += 1;
  return `\u2026${text.slice(start)}`;
}

/** RFC 6901 escaping of one reference token. */
function escapePointer(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** JSON-safe description of a refused argument, with the reserved key types. */
function observedFact(value: unknown): Facts {
  if (typeof value === "number") {
    return { observed: Number.isFinite(value) ? value : String(value) };
  }
  if (typeof value === "string") {
    const clipped = clip(value);
    return clipped === value ? { observed: value } : { observed: clipped, truncated: ["observed"] };
  }
  if (typeof value === "boolean") return { observed: value };
  if (value === null) return { observedType: "null" };
  return { observedType: Array.isArray(value) ? "array" : typeof value };
}

function invalidArgument(
  field: string,
  reason: string,
  detail: string,
  recovery: string,
  facts: Facts,
): FormatError {
  return new FormatError("FORMAT_INVALID_ARGUMENT", detail, recovery, { field, reason, ...facts });
}

/** A plain object: not an array, a date, a map or another built-in object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null &&
    Object.prototype.toString.call(value) === "[object Object]";
}

/** Own-property check. The ES2022 helper would make dnt add a global polyfill to the npm build. */
function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

// ---------------------------------------------------------------------------------------------
// Argument readers

function readFinite(value: unknown, name: string): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new FormatError(
    "FORMAT_INVALID_NUMBER",
    `The ${name} is not a finite number.`,
    "Pass a finite number. Handle NaN, Infinity and missing values before formatting.",
    { field: `/${name}`, ...observedFact(value), expected: "finite number" },
  );
}

const SIG_ALLOWED: readonly string[] = Object.freeze(SIG_VALUES.map(String));

function readSig(value: unknown, field: string): FormatSig {
  if ((SIG_VALUES as readonly unknown[]).includes(value)) return value as FormatSig;
  throw new FormatError(
    "FORMAT_INVALID_SIG",
    "The number of significant digits is not an integer from 1 to 6.",
    "Pass sig as an integer from 1 to 6. formatQuantity and formatExtent use 3 when sig is omitted.",
    { field, ...observedFact(value), allowed: SIG_ALLOWED },
  );
}

function readOptions(options: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(options)) {
    throw invalidArgument(
      "/options",
      "wrong_type",
      "The options must be an object.",
      `Pass an object with any of: ${keys.join(", ")}.`,
      { expected: "object", ...observedFact(options) },
    );
  }
  for (const key of Object.keys(options)) {
    if (!keys.includes(key)) {
      throw invalidArgument(
        `/options/${clip(escapePointer(key))}`,
        "unknown_option",
        `The option "${clip(key)}" is not defined.`,
        `Remove "${clip(key)}". Defined options: ${keys.join(", ")}.`,
        { allowed: keys },
      );
    }
  }
  return options;
}

function readUnit(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  throw invalidArgument(
    "/options/unit",
    "wrong_type",
    "The unit must be a string.",
    "Pass the unit symbol as a string, or omit it.",
    { expected: "string", ...observedFact(value) },
  );
}

function readFlag(name: string, value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value === "boolean") return value;
  throw invalidArgument(
    `/options/${name}`,
    "wrong_type",
    `The option ${name} must be a boolean.`,
    `Pass ${name} as true or false, or omit it for false.`,
    { expected: "boolean", ...observedFact(value) },
  );
}

const CLAMP_VALUES: readonly string[] = Object.freeze(["min", "max"]);

function readClampedAt(value: unknown): "min" | "max" | undefined {
  if (value === undefined || value === "min" || value === "max") return value;
  throw invalidArgument(
    "/options/clampedAt",
    "not_allowed",
    "The option clampedAt is not min or max.",
    'Pass clampedAt as "min" or "max", or omit it.',
    { allowed: CLAMP_VALUES, ...observedFact(value) },
  );
}

function readDecimals(value: unknown): number {
  const expected = `integer from 0 to ${FORMAT_MAX_DECIMALS}`;
  const recovery = `Pass decimals as an integer from 0 to ${FORMAT_MAX_DECIMALS}.`;
  if (typeof value !== "number") {
    throw invalidArgument("/decimals", "wrong_type", "The decimals must be a number.", recovery, {
      expected,
      ...observedFact(value),
    });
  }
  if (!Number.isInteger(value) || value < 0 || value > FORMAT_MAX_DECIMALS) {
    throw invalidArgument(
      "/decimals",
      "out_of_range",
      `The decimals are not an ${expected}.`,
      recovery,
      { expected, maxAllowed: FORMAT_MAX_DECIMALS, ...observedFact(value) },
    );
  }
  return value;
}

interface QuantitySettings {
  readonly unit: string;
  readonly sig: FormatSig;
  readonly si: boolean;
  readonly signed: boolean;
}

function readQuantitySettings(source: Record<string, unknown>): QuantitySettings {
  const settings = {
    unit: readUnit(source.unit),
    sig: source.sig === undefined ? FORMAT_DEFAULT_SIG : readSig(source.sig, "/options/sig"),
    si: readFlag("si", source.si),
    signed: readFlag("signed", source.signed),
  };
  if (settings.si && settings.unit === "") {
    // A bare prefix reads as a unit: 0.001 would give "1.00 m", read as metres.
    throw invalidArgument(
      "/options/si",
      "si_without_unit",
      "The option si is true but no unit is given.",
      'Pass the unit with si: true, for example { unit: "V", si: true }, or omit si.',
      {},
    );
  }
  return settings;
}

const QUANTITY_KEYS: readonly string[] = Object.freeze([
  "unit",
  "sig",
  "si",
  "signed",
  "clampedAt",
]);
const EXTENT_KEYS: readonly string[] = Object.freeze(["unit", "sig", "si", "signed"]);
const FIXED_KEYS: readonly string[] = Object.freeze(["unit"]);
const DURATION_KEYS: readonly string[] = Object.freeze(["precision"]);
const DURATION_PRECISIONS: readonly string[] = Object.freeze(["s", "ms"]);

// ---------------------------------------------------------------------------------------------
// Decimal digits

/**
 * A non-negative decimal number: `digits` without leading or trailing zeros, and the power of ten
 * of the first digit. Zero has empty digits.
 */
interface Decimal {
  readonly digits: string;
  readonly exponent: number;
}

const ZERO: Decimal = Object.freeze({ digits: "", exponent: 0 });

/** Decimal digits of a positive finite number, from its shortest round-trip form. */
function decimalOf(magnitude: number): Decimal {
  const text = String(magnitude);
  const e = text.indexOf("e");
  const mantissa = e === -1 ? text : text.slice(0, e);
  const shift = e === -1 ? 0 : Number(text.slice(e + 1));
  const point = mantissa.indexOf(".");
  const integer = point === -1 ? mantissa : mantissa.slice(0, point);
  const all = point === -1 ? mantissa : integer + mantissa.slice(point + 1);
  let first = 0;
  while (all[first] === "0") first++;
  let last = all.length - 1;
  while (all[last] === "0") last--;
  return { digits: all.slice(first, last + 1), exponent: integer.length - first - 1 + shift };
}

function trimmed(digits: string, exponent: number): Decimal {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return end === 0 ? ZERO : { digits: digits.slice(0, end), exponent };
}

/** Round half up so that the last kept digit has the place value 10^power. */
function roundAt(value: Decimal, power: number): Decimal {
  if (value.digits === "") return ZERO;
  const keep = value.exponent - power + 1;
  if (keep < 0) return ZERO;
  if (keep === 0) return value.digits[0] >= "5" ? { digits: "1", exponent: power } : ZERO;
  if (keep >= value.digits.length) return value;
  const head = value.digits.slice(0, keep);
  if (value.digits[keep] < "5") return trimmed(head, value.exponent);
  const chars = [...head];
  let index = chars.length - 1;
  while (index >= 0 && chars[index] === "9") {
    chars[index] = "0";
    index--;
  }
  if (index < 0) return { digits: "1", exponent: value.exponent + 1 };
  chars[index] = String(Number(chars[index]) + 1);
  return trimmed(chars.join(""), value.exponent);
}

function roundSignificant(value: Decimal, sig: number): Decimal {
  return roundAt(value, value.exponent - sig + 1);
}

/** Group integer digits by three with U+202F, from 4 digits on. */
function group(integer: string): string {
  if (integer.length <= 3) return integer;
  const head = integer.length % 3 || 3;
  const parts = [integer.slice(0, head)];
  for (let index = head; index < integer.length; index += 3) {
    parts.push(integer.slice(index, index + 3));
  }
  return parts.join(NNBSP);
}

/** Write a value already rounded at 10^-decimals with exactly `decimals` decimals. */
function renderFixed(value: Decimal, decimals: number): string {
  let integer = "0";
  let fraction = "";
  if (value.digits !== "" && value.exponent >= 0) {
    integer = value.digits.slice(0, value.exponent + 1).padEnd(value.exponent + 1, "0");
    fraction = value.digits.slice(value.exponent + 1);
  } else if (value.digits !== "") {
    fraction = "0".repeat(-value.exponent - 1) + value.digits;
  }
  return decimals === 0 ? group(integer) : `${group(integer)}.${fraction.padEnd(decimals, "0")}`;
}

/** Write a value already rounded to `sig` significant digits, keeping trailing zeros. */
function renderSignificant(value: Decimal, sig: number): string {
  return renderFixed(value, Math.max(0, sig - 1 - value.exponent));
}

const SUPERSCRIPT: Readonly<Record<string, string>> = Object.freeze({
  "-": "\u207b",
  "0": "\u2070",
  "1": "\u00b9",
  "2": "\u00b2",
  "3": "\u00b3",
  "4": "\u2074",
  "5": "\u2075",
  "6": "\u2076",
  "7": "\u2077",
  "8": "\u2078",
  "9": "\u2079",
});

/** Write a value already rounded to `sig` significant digits as `m × 10ⁿ`. */
function renderScientific(value: Decimal, sig: number): string {
  const mantissa = renderFixed({ digits: value.digits, exponent: 0 }, sig - 1);
  const exponent = [...String(value.exponent)].map((char) => SUPERSCRIPT[char]).join("");
  return `${mantissa}${NNBSP}${TIMES}${NNBSP}10${exponent}`;
}

/** SI prefixes by power of ten. Outside n..G, a quantity switches to `× 10ⁿ`. */
const SI_PREFIXES: Readonly<Record<string, string>> = Object.freeze({
  "-9": "n",
  "-6": "\u00b5",
  "-3": "m",
  "3": "k",
  "6": "M",
  "9": "G",
});

/** Integers of 10 or more below this bound are written in full: 1 000 with SI prefixes, 10^6 without. */
const SI_INTEGER_LIMIT = 1_000;
const PLAIN_INTEGER_LIMIT = 1_000_000;

/** Unsigned number and SI prefix of a positive magnitude. */
function magnitudeParts(
  magnitude: number,
  sig: FormatSig,
  si: boolean,
): { readonly number: string; readonly prefix: string } {
  const limit = si ? SI_INTEGER_LIMIT : PLAIN_INTEGER_LIMIT;
  if (Number.isInteger(magnitude) && magnitude >= 10 && magnitude < limit) {
    return { number: group(String(magnitude)), prefix: "" };
  }
  const rounded = roundSignificant(decimalOf(magnitude), sig);
  const exponent = rounded.exponent;
  if (si) {
    // Plain from 0.1 to 999.., prefixed from n to G, decided on the rounded value.
    if (exponent >= -1 && exponent <= 2) {
      return { number: renderSignificant(rounded, sig), prefix: "" };
    }
    const power = Math.floor(exponent / 3) * 3;
    const key = String(power);
    if (hasOwn(SI_PREFIXES, key)) {
      const shifted = { digits: rounded.digits, exponent: exponent - power };
      return { number: renderSignificant(shifted, sig), prefix: SI_PREFIXES[key] };
    }
  } else if (exponent >= -2 && exponent <= 5) {
    // Plain from 0.01 to 999 999.., decided on the rounded value.
    return { number: renderSignificant(rounded, sig), prefix: "" };
  }
  return { number: renderScientific(rounded, sig), prefix: "" };
}

interface QuantityParts {
  readonly sign: string;
  readonly number: string;
  readonly unit: string;
  readonly zero: boolean;
}

function quantityParts(value: number, settings: QuantitySettings): QuantityParts {
  if (value === 0) return { sign: "", number: "0", unit: settings.unit, zero: true };
  const { number, prefix } = magnitudeParts(Math.abs(value), settings.sig, settings.si);
  const sign = value < 0 ? MINUS : settings.signed ? "+" : "";
  return { sign, number, unit: prefix + settings.unit, zero: false };
}

function withUnit(number: string, unit: string): string {
  return unit === "" ? number : `${number}${NNBSP}${unit}`;
}

// ---------------------------------------------------------------------------------------------
// Public functions

/**
 * Format a measured or computed value with its unit.
 *
 * Rules, applied to the absolute value:
 *
 * 1. Zero, positive or negative, is `0`.
 * 2. An exact integer of 10 or more is written in full, with digit grouping, when it is below 1000
 *    (`si: true`) or below 10^6 (`si: false`): `20`, `138`, `1 232`.
 * 3. Any other value is rounded half up to `sig` significant digits (3 when omitted), and trailing
 *    zeros are kept: 5 gives `5.00`, 0.5 gives `0.500`, 94.04 gives `94.0`.
 * 4. With `si: true`, a rounded value from 0.1 to below 1000 is written without a prefix, and a
 *    value outside that range takes an SI prefix from n to G: `1.24 mA`, `494 kJ`. Outside the
 *    prefix range the value is written as `m × 10ⁿ` with the bare unit.
 * 5. With `si: false`, a rounded value from 0.01 to below 10^6 is written in positional notation,
 *    and any other value as `m × 10ⁿ`: `494 000 J`, `5.00 × 10⁻³`.
 *
 * The notation is chosen on the rounded value: `999.95 V` gives `1.00 kV`, not `1 000 V`. A negative
 * value starts with U+2212, `signed` adds `+` before a positive value, and `clampedAt` adds `≤` or
 * `≥` and U+202F before the sign. The unit follows U+202F.
 *
 * @example
 * ```ts
 * formatQuantity(-0.001238, { unit: "A", si: true }); // "−1.24 mA"
 * formatQuantity(493914.2758, { unit: "J" }); // "494 000 J"
 * formatQuantity(1e-30, {}); // "1.00 × 10⁻³⁰"
 * formatQuantity(0, { clampedAt: "min" }); // "≤ 0"
 * ```
 */
export function formatQuantity(value: number, options: FormatQuantityOptions): string {
  const checked = readFinite(value, "value");
  const source = readOptions(options, QUANTITY_KEYS);
  const settings = readQuantitySettings(source);
  const clampedAt = readClampedAt(source.clampedAt);
  const parts = quantityParts(checked, settings);
  const comparator = clampedAt === undefined
    ? ""
    : `${clampedAt === "min" ? AT_MOST : AT_LEAST}${NNBSP}`;
  return comparator + parts.sign + withUnit(parts.number, parts.unit);
}

/**
 * Format a value with exactly `decimals` decimals (0 to 20), rounded half up. Use it when the
 * values of one column must share the same number of decimals. With 2 decimals, 0.233625 and
 * 0.226949 both give `0.23`; with 3 they give `0.234` and `0.227`.
 *
 * Zero keeps its decimals (`0.00`), and a negative value that rounds to zero has no sign. The
 * integer part is grouped from 4 digits on.
 *
 * @example
 * ```ts
 * formatFixed(2.675, 2); // "2.68"
 * formatFixed(12345.678, 2, { unit: "K/W" }); // "12 345.68 K/W"
 * ```
 */
export function formatFixed(value: number, decimals: number, options?: FormatFixedOptions): string {
  const checked = readFinite(value, "value");
  const places = readDecimals(decimals);
  const unit = options === undefined ? "" : readUnit(readOptions(options, FIXED_KEYS).unit);
  const rounded = checked === 0 ? ZERO : roundAt(decimalOf(Math.abs(checked)), -places);
  const sign = checked < 0 && rounded.digits !== "" ? MINUS : "";
  return sign + withUnit(renderFixed(rounded, places), unit);
}

/**
 * Format a value as `m × 10ⁿ`: a mantissa from 1 to below 10 with `sig` significant digits (1 to
 * 6, required) and a superscript exponent. Zero is `0`.
 *
 * @example
 * ```ts
 * formatScientific(1.47413e-5, 3); // "1.47 × 10⁻⁵"
 * formatScientific(-2.5e8, 2); // "−2.5 × 10⁸"
 * ```
 */
export function formatScientific(value: number, sig: FormatSig): string {
  const checked = readFinite(value, "value");
  const digits = readSig(sig, "/sig");
  if (checked === 0) return "0";
  const sign = checked < 0 ? MINUS : "";
  return sign + renderScientific(roundSignificant(decimalOf(Math.abs(checked)), digits), digits);
}

const SECONDS_PER_DAY = 86_400n;
const SECONDS_PER_HOUR = 3_600n;
const SECONDS_PER_MINUTE = 60n;

function pad2(value: bigint): string {
  return String(value).padStart(2, "0");
}

/** The integer `value × 10^decimals` of a value already rounded at 10^-decimals. */
function scaledInteger(value: Decimal, decimals: number): bigint {
  if (value.digits === "") return 0n;
  return BigInt(value.digits.padEnd(value.exponent + decimals + 1, "0"));
}

/**
 * Format a duration given in seconds, rounded half up to whole seconds (`precision: "s"`) or to
 * milliseconds (`precision: "ms"`).
 *
 * The duration is split into days (`d`), hours (`h`), minutes (`min`) and seconds (`s`). The first
 * part is the largest non-zero one, and every smaller part down to seconds follows, padded to two
 * digits. With `precision: "ms"`, the seconds carry three decimals, and a duration below one second
 * is written in `ms`. A negative duration starts with U+2212; a duration that rounds to zero has no
 * sign. Every space is U+202F.
 *
 * @example
 * ```ts
 * formatDuration(3725, { precision: "s" }); // "1 h 02 min 05 s"
 * formatDuration(65.25, { precision: "ms" }); // "1 min 05.250 s"
 * formatDuration(0.25, { precision: "ms" }); // "250 ms"
 * ```
 */
export function formatDuration(seconds: number, options: FormatDurationOptions): string {
  const checked = readFinite(seconds, "seconds");
  const precision = readOptions(options, DURATION_KEYS).precision;
  if (precision !== "s" && precision !== "ms") {
    throw invalidArgument(
      "/options/precision",
      "not_allowed",
      "The precision is not s or ms.",
      'Pass precision as "s" or "ms".',
      { allowed: DURATION_PRECISIONS, ...observedFact(precision) },
    );
  }
  const decimals = precision === "ms" ? 3 : 0;
  const rounded = checked === 0 ? ZERO : roundAt(decimalOf(Math.abs(checked)), -decimals);
  const total = scaledInteger(rounded, decimals);
  const sign = checked < 0 && total !== 0n ? MINUS : "";
  if (precision === "ms" && total < 1000n) return `${sign}${String(total)}${NNBSP}ms`;
  const scale = precision === "ms" ? 1000n : 1n;
  const whole = total / scale;
  const parts: string[] = [];
  const larger: readonly [bigint, string][] = [
    [whole / SECONDS_PER_DAY, "d"],
    [(whole % SECONDS_PER_DAY) / SECONDS_PER_HOUR, "h"],
    [(whole % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE, "min"],
  ];
  for (const [amount, symbol] of larger) {
    if (parts.length === 0 && amount === 0n) continue;
    parts.push(`${parts.length === 0 ? group(String(amount)) : pad2(amount)}${NNBSP}${symbol}`);
  }
  const rest = whole % SECONDS_PER_MINUTE;
  let secondsText = parts.length === 0 ? String(rest) : pad2(rest);
  if (precision === "ms") secondsText += `.${String(total % scale).padStart(3, "0")}`;
  parts.push(`${secondsText}${NNBSP}s`);
  return sign + parts.join(NNBSP);
}

/**
 * Format an amount of money in one of {@linkcode FORMAT_CURRENCIES}: the currency prefix, then the
 * amount rounded half up to the minor digits of the currency, grouped from 4 integer digits on. A
 * negative amount starts with U+2212 before the prefix; an amount that rounds to zero has no sign.
 *
 * @example
 * ```ts
 * formatCurrency(493914.2758, "EUR"); // "€493 914.28"
 * formatCurrency(-12.5, "CHF"); // "−CHF 12.50"
 * formatCurrency(1234.5, "JPY"); // "¥1 235"
 * ```
 */
export function formatCurrency(value: number, currency: FormatCurrencyCode): string {
  const checked = readFinite(value, "value");
  if (typeof currency !== "string") {
    throw invalidArgument(
      "/currency",
      "wrong_type",
      "The currency must be a string.",
      `Pass one of: ${CURRENCY_CODES.join(", ")}.`,
      { expected: "string", ...observedFact(currency) },
    );
  }
  if (!hasOwn(FORMAT_CURRENCIES, currency)) {
    throw invalidArgument(
      "/currency",
      "not_allowed",
      "The currency is not supported.",
      `Pass one of: ${CURRENCY_CODES.join(", ")}. For another currency, use ` +
        'formatFixed(value, decimals, { unit: "<code>" }).',
      { allowed: CURRENCY_CODES, ...observedFact(currency) },
    );
  }
  const style = FORMAT_CURRENCIES[currency as FormatCurrencyCode];
  const rounded = checked === 0 ? ZERO : roundAt(decimalOf(Math.abs(checked)), -style.decimals);
  const sign = checked < 0 && rounded.digits !== "" ? MINUS : "";
  return sign + style.prefix + renderFixed(rounded, style.decimals);
}

/**
 * Format a range from `min` to `max` (`min <= max`) with the rules of {@linkcode formatQuantity}.
 * The two ends are joined by U+202F, an en dash and U+202F. When both ends have the same unit
 * after SI prefixing, the unit is written once at the end; otherwise each end has its own. A zero
 * end takes the unit of the other end.
 *
 * @example
 * ```ts
 * formatExtent(1.2, 3.4, { unit: "mm" }); // "1.20 – 3.40 mm"
 * formatExtent(0.00095, 0.0012, { unit: "V", si: true }); // "950 µV – 1.20 mV"
 * formatExtent(0, 0.005, { unit: "V", si: true }); // "0 – 5.00 mV"
 * ```
 */
export function formatExtent(min: number, max: number, options: FormatExtentOptions): string {
  const low = readFinite(min, "min");
  const high = readFinite(max, "max");
  const settings = readQuantitySettings(readOptions(options, EXTENT_KEYS));
  if (low > high) {
    throw invalidArgument(
      "/min",
      "min_greater_than_max",
      "The minimum is greater than the maximum.",
      "Pass the smaller value as min and the larger one as max.",
      { observed: low, limit: high },
    );
  }
  const start = quantityParts(low, settings);
  const end = quantityParts(high, settings);
  const startUnit = start.zero ? end.unit : start.unit;
  const endUnit = end.zero ? start.unit : end.unit;
  const head = start.sign +
    (startUnit === endUnit ? start.number : withUnit(start.number, startUnit));
  return `${head}${NNBSP}${EN_DASH}${NNBSP}${end.sign}${withUnit(end.number, endUnit)}`;
}

function isAcronym(word: string): boolean {
  return word.length >= 2 && /\p{Lu}/u.test(word) && !/\p{Ll}/u.test(word);
}

/**
 * Turn an identifier into a sentence-case label.
 *
 * When `dictionary` has `id` as an own key, its value is returned unchanged. Otherwise the
 * identifier is split at `_`, `-`, white space and camelCase boundaries, the first word is
 * capitalized, and the other words are lowercased. A word of two or more characters with upper-case
 * letters and no lower-case letter is kept as an acronym, unless the whole identifier has no
 * lower-case letter (`PAYMENT_SENT` gives `Payment sent`). Words are joined with U+0020, so a label
 * can wrap.
 *
 * @example
 * ```ts
 * humanizeLabel("water_temperature_max"); // "Water temperature max"
 * humanizeLabel("maxFEAStress"); // "Max FEA stress"
 * humanizeLabel("cad-geometry", { "cad-geometry": "CAD geometry" }); // "CAD geometry"
 * ```
 */
export function humanizeLabel(id: string, dictionary?: Readonly<Record<string, string>>): string {
  if (typeof id !== "string") {
    throw invalidArgument(
      "/id",
      "wrong_type",
      "The identifier must be a string.",
      "Pass the identifier as a string.",
      { expected: "string", ...observedFact(id) },
    );
  }
  if (dictionary !== undefined) {
    if (!isRecord(dictionary)) {
      throw invalidArgument(
        "/dictionary",
        "wrong_type",
        "The dictionary must be an object.",
        "Pass an object that maps identifiers to labels, or omit it.",
        { expected: "object", ...observedFact(dictionary) },
      );
    }
    if (hasOwn(dictionary, id)) {
      const label: unknown = dictionary[id];
      if (typeof label === "string") return label;
      throw invalidArgument(
        `/dictionary/${clip(escapePointer(id))}`,
        "wrong_type",
        "The dictionary label is not a string.",
        `Map "${clip(id)}" to a string label, or remove the entry.`,
        { expected: "string", ...observedFact(label) },
      );
    }
  }
  const spaced = id
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Ll}\p{N}+)(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  const words = spaced.split(/[\s_-]+/u).filter((word) => word !== "");
  if (words.length === 0) return "";
  const shouting = !/\p{Ll}/u.test(id);
  const cased = words.map((word) => !shouting && isAcronym(word) ? word : word.toLowerCase());
  const [first, ...rest] = cased[0];
  cased[0] = first.toUpperCase() + rest.join("");
  return cased.join(" ");
}
