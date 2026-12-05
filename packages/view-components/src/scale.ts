/**
 * Axis scales for charts drawn by hand: linear ticks on round steps, tick labels, label thinning,
 * vertical label placement without overlap, log ticks, and the symmetric log transform.
 *
 * Every function is pure and deterministic: the same arguments give the same result, with no
 * locale, clock or random input. Every returned array is frozen. Invalid arguments throw a
 * {@linkcode ViewComponentError} before any computation.
 *
 * This module has no runtime dependency besides `./errors.ts`.
 *
 * @module
 */

import { describeObserved, isPlainRecord, ViewComponentError } from "./errors.ts";

/** A linear scale: its bounds, its step and its ticks in ascending order. */
export interface NiceScale {
  /** Lower bound of the axis. */
  readonly min: number;
  /** Upper bound of the axis. */
  readonly max: number;
  /** Distance between two ticks: 1, 2, 2.5 or 5 times a power of ten. */
  readonly step: number;
  /** Multiples of `step` between `min` and `max`, both included, ascending. */
  readonly ticks: readonly number[];
}

/** How {@linkcode niceScale} sets `min` and `max`. */
export type NiceScaleBounds = "data" | "nice";

/** Accepted values of {@linkcode NiceScaleOptions.bounds}. */
export const NICE_SCALE_BOUNDS: readonly ["data", "nice"] = Object.freeze(
  ["data", "nice"] as const,
);

/** Smallest accepted {@linkcode NiceScaleOptions.maxTicks}. */
export const NICE_SCALE_MIN_TICKS = 3;
/** Largest accepted {@linkcode NiceScaleOptions.maxTicks}. */
export const NICE_SCALE_MAX_TICKS = 100;

/** Options of {@linkcode niceScale}. Both are required. */
export interface NiceScaleOptions {
  /** Most ticks returned: an integer from 3 to 100. */
  readonly maxTicks: number;
  /**
   * `data` keeps the domain as `min` and `max`, and the ticks are the multiples of the step inside
   * it. `nice` widens `min` and `max` to the nearest multiples of the step around the domain.
   */
  readonly bounds: NiceScaleBounds;
}

/** One step `mantissa x 10^exponent`. The mantissa is 25 for the 2.5 steps, never below 25. */
interface Step {
  readonly mantissa: 1 | 2 | 5 | 25;
  readonly exponent: number;
}

const TICK_TOLERANCE = 1e-9;

/**
 * A linear scale with round steps.
 *
 * The step is 1, 2, 2.5 or 5 times a power of ten, and 2.5 times a power of ten only when the step
 * is an integer (25, 250, 2 500), never 0.25 or 2.5. The step starts as the allowed value nearest
 * `(max - min) / (maxTicks - 1)`, the smaller one on a tie. While the domain would carry more than
 * `maxTicks` ticks, the step moves to the next allowed value. Ticks are exact multiples of the step,
 * parsed from their decimal form, so `0.1 + 0.2` noise never appears.
 *
 * With `bounds: "data"` every tick lies inside the domain. With `bounds: "nice"` the ticks cover
 * the domain: `min` and `max` are the first and last ticks.
 *
 * A domain with `min === max` is widened before anything else. Writing the value `v` as
 * `s x 10^e` with `1 <= |s| < 10`, the domain becomes `[(s - 1) x 10^e, (s + 1) x 10^e]`: 42 gives
 * `[32, 52]`, 0.3 gives `[0.2, 0.4]`, 1 gives `[0, 2]`. Zero becomes `[-1, 1]`. A positive value
 * never widens below zero.
 *
 * @example
 * ```ts
 * niceScale([34.2, 147.1], { maxTicks: 6, bounds: "data" });
 * // { min: 34.2, max: 147.1, step: 25, ticks: [50, 75, 100, 125] }
 * ```
 */
export function niceScale(domain: readonly [number, number], options: NiceScaleOptions): NiceScale {
  const [rawMin, rawMax] = readDomain(domain);
  if (!isPlainRecord(options)) {
    throw invalidArgument("/options", "an object with maxTicks and bounds", options);
  }
  const { maxTicks, bounds } = options;
  if (
    typeof maxTicks !== "number" || !Number.isInteger(maxTicks) ||
    maxTicks < NICE_SCALE_MIN_TICKS || maxTicks > NICE_SCALE_MAX_TICKS
  ) {
    throw invalidArgument(
      "/options/maxTicks",
      `an integer from ${NICE_SCALE_MIN_TICKS} to ${NICE_SCALE_MAX_TICKS}`,
      maxTicks,
    );
  }
  if (!(NICE_SCALE_BOUNDS as readonly unknown[]).includes(bounds)) {
    throw invalidArgument("/options/bounds", "one of: data, nice", bounds, {
      allowed: NICE_SCALE_BOUNDS,
    });
  }
  const [min, max] = rawMin === rawMax ? widenPoint(rawMin) : [rawMin, rawMax];
  const target = (max - min) / (maxTicks - 1);
  if (!Number.isFinite(target) || target <= 0) {
    throw new ViewComponentError(
      "SCALE_DOMAIN_PRECISION",
      "The domain span is out of the range a number can step through.",
      { field: "/domain", min, max },
    );
  }
  let step = nearestStep(target);
  for (;;) {
    const scale = scaleFor(min, max, step, bounds);
    if (scale.count <= maxTicks) return scale.build();
    step = nextStep(step);
  }
}

/** Options of {@linkcode tickFormatter}. */
export interface TickFormatterOptions {
  /** Unit written after the number, separated by a narrow no-break space. Non-empty. */
  readonly unit?: string;
  /**
   * Write values with an SI prefix (k, M, m, µ...) chosen once for the whole axis from the largest
   * absolute bound of the scale. Default `false`.
   */
  readonly si?: boolean;
}

const SI_PREFIXES: Readonly<Record<string, string>> = Object.freeze({
  "-24": "y",
  "-21": "z",
  "-18": "a",
  "-15": "f",
  "-12": "p",
  "-9": "n",
  "-6": "µ",
  "-3": "m",
  "0": "",
  "3": "k",
  "6": "M",
  "9": "G",
  "12": "T",
  "15": "P",
  "18": "E",
  "21": "Z",
  "24": "Y",
});
const NARROW_NO_BREAK_SPACE = " ";
const MINUS_SIGN = "−";
/** Largest number of decimals `Number#toFixed` writes. */
const MAX_LABEL_DECIMALS = 100;

/**
 * A label writer for the ticks of one scale. Every label has the same number of decimals, derived
 * from the step: step 0.2 gives one decimal (`0.0`, `0.2`), step 25 gives none. Thousands are
 * grouped with a comma, negative values use the minus sign U+2212, and a value that rounds to zero
 * is written without a sign. No `Intl` or locale is involved.
 *
 * With `si: true` the values are divided by the SI prefix of the largest absolute bound, and the
 * decimals follow the step in that unit: a 0 to 13 871 axis with step 2 500 gives `2.5k`, or
 * `2.5 kN` with `unit: "N"`. Without a unit the prefix is written directly after the number.
 *
 * Throws `SCALE_INVALID_ARGUMENT` when the step needs more than 100 decimals in the label unit
 * (a step below about 1e-100). The returned function throws `SCALE_INVALID_ARGUMENT` for a
 * non-finite value.
 */
export function tickFormatter(
  scale: NiceScale,
  options: TickFormatterOptions = {},
): (value: number) => string {
  const { min, max, step } = readScale(scale, "/scale");
  if (!isPlainRecord(options)) {
    throw invalidArgument("/options", "an object with optional unit and si", options);
  }
  const { unit, si } = options;
  if (unit !== undefined && (typeof unit !== "string" || unit.length === 0)) {
    throw invalidArgument("/options/unit", "a non-empty string", unit);
  }
  if (si !== undefined && typeof si !== "boolean") {
    throw invalidArgument("/options/si", "a boolean", si);
  }
  const prefixExponent = si === true ? siExponent(Math.max(Math.abs(min), Math.abs(max))) : 0;
  const prefix = SI_PREFIXES[String(prefixExponent)];
  const decimals = decimalsOf(step, prefixExponent);
  if (decimals > MAX_LABEL_DECIMALS) {
    throw invalidArgument(
      "/scale/step",
      `a step written with at most ${MAX_LABEL_DECIMALS} decimals in the label unit`,
      step,
    );
  }
  const suffix = unit !== undefined ? `${NARROW_NO_BREAK_SPACE}${prefix}${unit}` : prefix;
  return (value: number): string => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw invalidArgument("/value", "a finite number", value);
    }
    const scaled = prefixExponent === 0 ? value : shiftDecimal(value, -prefixExponent);
    return `${formatFixed(scaled, decimals)}${suffix}`;
  };
}

/**
 * The ticks that keep a label when the axis is too short to label them all.
 *
 * `pixelLength` is the length in CSS pixels of the axis from `scale.min` to `scale.max`, and
 * `minGapPx` the smallest distance wanted between two label positions. One tick in `k` keeps its
 * label, with `k` the smallest integer that spaces labels at least `minGapPx` apart. Labels stay on
 * round values: a tick keeps its label when its index from zero (`tick / step`) is a multiple of
 * `k`, so a zero tick is always labelled. When no tick of the scale is such a multiple, the first
 * tick and every `k`-th after it keep their labels.
 *
 * The scale is taken whole rather than its ticks alone: the step and the domain give the pixel
 * distance between two ticks, which the ticks alone do not when `bounds` is `data`.
 */
export function thinLabels(
  scale: NiceScale,
  pixelLength: number,
  minGapPx: number,
): readonly number[] {
  const { min, max, step, ticks } = readScale(scale, "/scale");
  if (typeof pixelLength !== "number" || !Number.isFinite(pixelLength) || pixelLength <= 0) {
    throw invalidArgument("/pixelLength", "a finite number greater than 0", pixelLength);
  }
  if (typeof minGapPx !== "number" || !Number.isFinite(minGapPx) || minGapPx < 0) {
    throw invalidArgument("/minGapPx", "a finite number of at least 0", minGapPx);
  }
  const stepPx = pixelLength * step / (max - min);
  const every = Math.max(1, Math.ceil(minGapPx / stepPx - TICK_TOLERANCE));
  if (every === 1) return Object.freeze([...ticks]);
  const onRoundValues = ticks.filter((tick) => modulo(Math.round(tick / step), every) === 0);
  if (onRoundValues.length > 0) return Object.freeze(onRoundValues);
  return Object.freeze(ticks.filter((_, index) => index % every === 0));
}

/** One label to place: its wanted vertical centre and its height, in CSS pixels. */
export interface LabelPlacementInput {
  /** Wanted vertical centre. The y axis points down, as in SVG and CSS. */
  readonly y: number;
  /** Height of the label. Greater than 0. */
  readonly height: number;
}

/** The vertical band labels must stay in, in CSS pixels. */
export interface LabelPlacementBounds {
  /** Top edge of the band. */
  readonly top: number;
  /** Bottom edge of the band. At least `top`. */
  readonly bottom: number;
}

/**
 * Vertical centres for labels so that no two overlap and all stay between `bounds.top` and
 * `bounds.bottom`. The result is in the input order.
 *
 * Labels are sorted by wanted centre (input order on a tie), pushed down from the top so that each
 * clears the previous one, then pulled up from the bottom so that the last one stays inside the
 * band. A label moves only as far as needed. Two labels do not overlap when the distance between
 * their centres is at least half the sum of their heights.
 *
 * Throws `SCALE_LABELS_OVERFLOW` when the heights add up to more than the band.
 */
export function placeLabels(
  labels: readonly LabelPlacementInput[],
  bounds: LabelPlacementBounds,
): readonly number[] {
  if (!Array.isArray(labels)) {
    throw invalidArgument("/labels", "an array of { y, height }", labels);
  }
  const items: LabelPlacementInput[] = [];
  for (let index = 0; index < labels.length; index++) {
    const label: unknown = labels[index];
    if (!isPlainRecord(label)) {
      throw invalidArgument(`/labels/${index}`, "an object with y and height", label);
    }
    if (typeof label.y !== "number" || !Number.isFinite(label.y)) {
      throw invalidArgument(`/labels/${index}/y`, "a finite number", label.y);
    }
    if (typeof label.height !== "number" || !Number.isFinite(label.height) || label.height <= 0) {
      throw invalidArgument(
        `/labels/${index}/height`,
        "a finite number greater than 0",
        label.height,
      );
    }
    items.push({ y: label.y, height: label.height });
  }
  if (!isPlainRecord(bounds)) {
    throw invalidArgument("/bounds", "an object with top and bottom", bounds);
  }
  const { top, bottom } = bounds;
  if (typeof top !== "number" || !Number.isFinite(top)) {
    throw invalidArgument("/bounds/top", "a finite number", top);
  }
  if (typeof bottom !== "number" || !Number.isFinite(bottom) || bottom < top) {
    throw invalidArgument("/bounds/bottom", "a finite number of at least bounds.top", bottom);
  }
  const total = items.reduce((sum, item) => sum + item.height, 0);
  if (total > bottom - top) {
    throw new ViewComponentError(
      "SCALE_LABELS_OVERFLOW",
      "The labels are taller together than the band between bounds.top and bounds.bottom.",
      { observed: total, limit: bottom - top, unit: "px" },
    );
  }
  const order = items.map((_, index) => index).sort((a, b) => items[a].y - items[b].y);
  const placed = order.map((index) => items[index].y);
  for (let k = 0; k < order.length; k++) {
    const height = items[order[k]].height;
    let y = Math.max(placed[k], top + height / 2);
    if (k > 0) y = Math.max(y, placed[k - 1] + (items[order[k - 1]].height + height) / 2);
    placed[k] = y;
  }
  for (let k = order.length - 1; k >= 0; k--) {
    const height = items[order[k]].height;
    const limit = k === order.length - 1
      ? bottom - height / 2
      : placed[k + 1] - (height + items[order[k + 1]].height) / 2;
    placed[k] = Math.min(placed[k], limit);
  }
  const result = new Array<number>(items.length);
  order.forEach((index, k) => result[index] = placed[k]);
  return Object.freeze(result);
}

/**
 * The powers of ten inside a domain, both bounds included, ascending: `[0.5, 200]` gives
 * `[1, 10, 100]`. A domain inside one decade, such as `[2, 8]`, gives an empty array. Intermediate
 * ticks (2 to 9 times a power of ten) are not returned.
 *
 * Throws `SCALE_LOG_NON_POSITIVE` when `min <= 0`.
 */
export function logTicks(domain: readonly [number, number]): readonly number[] {
  const [min, max] = readDomain(domain);
  if (min <= 0) {
    throw new ViewComponentError(
      "SCALE_LOG_NON_POSITIVE",
      "A log scale needs a domain above 0.",
      { field: "/domain/0", ...describeObserved(min), expected: "a number greater than 0" },
    );
  }
  const ticks: number[] = [];
  for (let exponent = decimalExponent(min); exponent <= decimalExponent(max); exponent++) {
    const tick = Number(`1e${exponent}`);
    if (tick >= min && tick <= max) ticks.push(tick);
  }
  return Object.freeze(ticks);
}

/**
 * Symmetric log transform: `sign(v) x log10(1 + |v| / constant)`. It is linear near 0 (slope
 * `1 / (constant x ln 10)`), continuous through 0, odd, and logarithmic far from 0, so one axis can
 * show values of both signs and of several magnitudes. `constant` sets where the linear part ends.
 */
export function symlog(value: number, constant: number): number {
  assertFiniteValue(value);
  assertConstant(constant);
  if (value === 0) return 0;
  return Math.sign(value) * Math.log1p(Math.abs(value) / constant) / Math.LN10;
}

/** Inverse of {@linkcode symlog}: `sign(y) x constant x (10^|y| - 1)`. */
export function symlogInverse(value: number, constant: number): number {
  assertFiniteValue(value);
  assertConstant(constant);
  if (value === 0) return 0;
  return Math.sign(value) * constant * Math.expm1(Math.abs(value) * Math.LN10);
}

function readDomain(domain: unknown): [number, number] {
  if (!Array.isArray(domain) || domain.length !== 2) {
    throw new ViewComponentError(
      "SCALE_INVALID_DOMAIN",
      "The domain must be an array of two numbers.",
      {
        field: "/domain",
        reason: "shape",
        ...(Array.isArray(domain) ? { observed: domain.length } : describeObserved(domain)),
      },
    );
  }
  for (const index of [0, 1] as const) {
    const value: unknown = domain[index];
    if (typeof value !== "number") {
      throw new ViewComponentError(
        "SCALE_INVALID_DOMAIN",
        "The domain must be an array of two numbers.",
        { field: `/domain/${index}`, reason: "shape", ...describeObserved(value) },
      );
    }
    if (!Number.isFinite(value)) {
      throw new ViewComponentError(
        "SCALE_INVALID_DOMAIN",
        "The domain bounds must be finite numbers.",
        { field: `/domain/${index}`, reason: "non_finite", observed: String(value) },
      );
    }
  }
  const [min, max] = domain as [number, number];
  if (min > max) {
    throw new ViewComponentError(
      "SCALE_INVALID_DOMAIN",
      "The domain min is greater than its max.",
      { field: "/domain", reason: "inverted", min, max },
    );
  }
  return [min, max];
}

function readScale(scale: unknown, field: string): NiceScale {
  if (!isPlainRecord(scale)) {
    throw invalidArgument(field, "a NiceScale returned by niceScale", scale);
  }
  const { min, max, step, ticks } = scale;
  if (typeof min !== "number" || !Number.isFinite(min)) {
    throw invalidArgument(`${field}/min`, "a finite number", min);
  }
  if (typeof max !== "number" || !Number.isFinite(max) || max <= min) {
    throw invalidArgument(`${field}/max`, "a finite number greater than min", max);
  }
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
    throw invalidArgument(`${field}/step`, "a finite number greater than 0", step);
  }
  if (!Array.isArray(ticks) || !ticks.every((tick) => Number.isFinite(tick))) {
    throw invalidArgument(`${field}/ticks`, "an array of finite numbers", ticks);
  }
  return { min, max, step, ticks };
}

function invalidArgument(
  field: string,
  expected: string,
  value: unknown,
  extra: Record<string, string | readonly string[]> = {},
): ViewComponentError {
  return new ViewComponentError(
    "SCALE_INVALID_ARGUMENT",
    `The argument ${field} is not ${expected}.`,
    { field, expected, ...describeObserved(value), ...extra },
  );
}

function assertFiniteValue(value: number): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidArgument("/value", "a finite number", value);
  }
}

function assertConstant(constant: number): void {
  if (typeof constant !== "number" || !Number.isFinite(constant) || constant <= 0) {
    throw invalidArgument("/constant", "a finite number greater than 0", constant);
  }
}

/** Exponent of the shortest decimal form: 0.0042 gives -3, 13871 gives 4. */
function decimalExponent(value: number): number {
  return Number(Math.abs(value).toExponential().split("e")[1]);
}

/** `value x 10^shift`, rounded once from the decimal form. */
function shiftDecimal(value: number, shift: number): number {
  const [mantissa, exponent] = value.toExponential().split("e");
  return Number(`${mantissa}e${Number(exponent) + shift}`);
}

function widenPoint(value: number): [number, number] {
  if (value === 0) return [-1, 1];
  const [text, exponentText] = value.toExponential().split("e");
  const mantissa = Number(text);
  const exponent = Number(exponentText);
  // Round mantissa +/- 1 to the mantissa's own decimals: 1.1 - 1 gives 0.1, not 0.10000000000000009.
  const places = text.split(".")[1]?.length ?? 0;
  const min = Number(`${(mantissa - 1).toFixed(places)}e${exponent}`);
  const max = Number(`${(mantissa + 1).toFixed(places)}e${exponent}`);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
    throw new ViewComponentError(
      "SCALE_DOMAIN_PRECISION",
      "The domain is a single value too close to the limits of a number to widen.",
      { field: "/domain", min: value, max: value },
    );
  }
  return [min, max];
}

function stepValue(step: Step): number {
  return Number(`${step.mantissa}e${step.exponent}`);
}

function nearestStep(target: number): Step {
  const exponent = decimalExponent(target);
  let best: Step | undefined;
  let bestDistance = Infinity;
  for (const decade of [exponent - 1, exponent, exponent + 1]) {
    const candidates: Step[] = [
      { mantissa: 1, exponent: decade },
      { mantissa: 2, exponent: decade },
      ...(decade >= 1 ? [{ mantissa: 25, exponent: decade - 1 } as Step] : []),
      { mantissa: 5, exponent: decade },
    ];
    for (const candidate of candidates) {
      const distance = Math.abs(stepValue(candidate) - target);
      // Candidates come in ascending order: a tie keeps the smaller step.
      if (distance < bestDistance - target * TICK_TOLERANCE) {
        best = candidate;
        bestDistance = distance;
      }
    }
  }
  return best!;
}

function nextStep(step: Step): Step {
  switch (step.mantissa) {
    case 1:
      return { mantissa: 2, exponent: step.exponent };
    case 2:
      return step.exponent >= 1
        ? { mantissa: 25, exponent: step.exponent - 1 }
        : { mantissa: 5, exponent: step.exponent };
    case 25:
      return { mantissa: 5, exponent: step.exponent + 1 };
    case 5:
      return { mantissa: 1, exponent: step.exponent + 1 };
  }
}

function scaleFor(
  min: number,
  max: number,
  step: Step,
  bounds: NiceScaleBounds,
): { readonly count: number; build(): NiceScale } {
  const value = stepValue(step);
  const limit = Number.MAX_SAFE_INTEGER / 2 / step.mantissa;
  if (Math.abs(min) / value > limit || Math.abs(max) / value > limit) {
    throw new ViewComponentError(
      "SCALE_DOMAIN_PRECISION",
      "The domain span is too small next to its magnitude for distinct ticks.",
      { field: "/domain", min, max },
    );
  }
  const tick = (index: number): number => Number(`${index * step.mantissa}e${step.exponent}`);
  let first: number;
  let last: number;
  if (bounds === "data") {
    first = Math.ceil(min / value - TICK_TOLERANCE);
    while (tick(first) < min) first++;
    while (tick(first - 1) >= min) first--;
    last = Math.floor(max / value + TICK_TOLERANCE);
    while (tick(last) > max) last--;
    while (tick(last + 1) <= max) last++;
  } else {
    first = Math.floor(min / value + TICK_TOLERANCE);
    while (tick(first) > min) first--;
    last = Math.ceil(max / value - TICK_TOLERANCE);
    while (tick(last) < max) last++;
  }
  const count = Math.max(0, last - first + 1);
  return {
    count,
    build(): NiceScale {
      const ticks = Array.from({ length: count }, (_, offset) => tick(first + offset));
      return Object.freeze({
        min: bounds === "data" ? min : tick(first),
        max: bounds === "data" ? max : tick(last),
        step: value,
        ticks: Object.freeze(ticks),
      });
    },
  };
}

/** Decimals of `step / 10^prefixExponent` in its shortest decimal form, at least 0. */
function decimalsOf(step: number, prefixExponent: number): number {
  const [mantissa, exponent] = step.toExponential().split("e");
  const fraction = mantissa.split(".")[1]?.length ?? 0;
  return Math.max(0, fraction - (Number(exponent) - prefixExponent));
}

function siExponent(largest: number): number {
  if (largest === 0) return 0;
  const exponent = 3 * Math.floor(decimalExponent(largest) / 3);
  return Math.min(24, Math.max(-24, exponent));
}

function formatFixed(value: number, decimals: number): string {
  const magnitude = Math.abs(value);
  const fixed = magnitude < 1e21
    ? magnitude.toFixed(decimals)
    : `${integerDigits(magnitude)}${decimals > 0 ? `.${"0".repeat(decimals)}` : ""}`;
  const [integer, fraction] = fixed.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  const zero = !/[1-9]/.test(fixed);
  return value < 0 && !zero ? `${MINUS_SIGN}${text}` : text;
}

/**
 * Integer digits of a value of at least 1e21, from its shortest decimal form: 1.234e25 gives
 * 1234 followed by 22 zeros, where `BigInt` would write the binary value (…226,492,416).
 */
function integerDigits(magnitude: number): string {
  const [mantissa, exponent] = magnitude.toExponential().split("e");
  const digits = mantissa.replace(".", "");
  return digits + "0".repeat(Number(exponent) - (digits.length - 1));
}

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
