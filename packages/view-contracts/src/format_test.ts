import { assert, assertEquals, assertFalse, assertInstanceOf, assertThrows } from "@std/assert";
import {
  FORMAT_CURRENCIES,
  FORMAT_DEFAULT_SIG,
  FORMAT_ERROR_CODES,
  FORMAT_MAX_DECIMALS,
  formatCurrency,
  type FormatCurrencyCode,
  formatDuration,
  FormatError,
  type FormatErrorCode,
  formatExtent,
  formatFixed,
  formatQuantity,
  type FormatQuantityOptions,
  formatScientific,
  type FormatSig,
  humanizeLabel,
} from "./format.ts";
// Test-only import: every FormatError context must be a valid tool error context.
import { clipValue, ToolError } from "./tool-error.ts";

/** `~` stands for U+202F (narrow no-break space) in expected strings. */
function n(text: string): string {
  return text.replaceAll("~", "\u202f");
}

/** An argument of the wrong type, for runtime validation tests. */
function bad<T>(value: unknown): T {
  return value as T;
}

function expectError(fn: () => unknown, code: FormatErrorCode): FormatError {
  const error = assertThrows(fn, FormatError);
  assertEquals(error.code, code);
  return error;
}

const MINUS = "\u2212";
const SIGS: readonly FormatSig[] = [1, 2, 3, 4, 5, 6];

/** Deterministic pseudo-random numbers (mulberry32) with a fixed seed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 1 500 positive values over 36 decades, one in seven an exact integer, plus edge values. */
const SAMPLES: readonly number[] = (() => {
  const random = seeded(20261205);
  const values: number[] = [
    1e-30,
    1e-12,
    9.99e-10,
    1e-9,
    0.0999,
    0.09996,
    0.1,
    0.5,
    1,
    9.995,
    9.9996,
    10,
    99.95,
    999,
    999.4,
    999.5,
    999.95,
    1000,
    999_999,
    1e6,
    999e9,
    1e12,
    5e15,
    1e21,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
  ];
  for (let index = 0; index < 1500; index++) {
    if (index % 7 === 0) {
      values.push(1 + Math.floor(random() * 2_000_000));
    } else {
      const exponent = Math.floor(random() * 36) - 18;
      values.push((1 + random() * 9) * 10 ** exponent);
    }
  }
  return values;
})();

// ---------------------------------------------------------------------------------------------
// Constants and oracle

Deno.test("constants are frozen and hold the documented values", () => {
  assertEquals(FORMAT_DEFAULT_SIG, 3);
  assertEquals(FORMAT_MAX_DECIMALS, 20);
  assertEquals(FORMAT_ERROR_CODES, [
    "FORMAT_INVALID_NUMBER",
    "FORMAT_INVALID_SIG",
    "FORMAT_INVALID_ARGUMENT",
  ]);
  assertEquals(Object.keys(FORMAT_CURRENCIES), ["CHF", "EUR", "GBP", "JPY", "USD"]);
  assertEquals(FORMAT_CURRENCIES.EUR, { prefix: "€", decimals: 2 });
  assertEquals(FORMAT_CURRENCIES.CHF, { prefix: n("CHF~"), decimals: 2 });
  assertEquals(FORMAT_CURRENCIES.JPY, { prefix: "¥", decimals: 0 });
  for (const value of [FORMAT_ERROR_CODES, FORMAT_CURRENCIES]) assert(Object.isFrozen(value));
  for (const currency of Object.values(FORMAT_CURRENCIES)) assert(Object.isFrozen(currency));
});

interface Oracle {
  excluded: Record<string, number>;
  excludedReasons: Record<string, string>;
  dictionaries: Record<string, Record<string, string>>;
  quantity: { value: number; options: FormatQuantityOptions; expected: string }[];
  scientific: { value: number; sig: number; expected: string }[];
  fixed: { value: number; decimals: number; expected: string }[];
  currency: { value: number; currency: string; expected: string }[];
  humanize: { id: string; dictionary: string; expected: string }[];
}

const oracle: Oracle = JSON.parse(
  await Deno.readTextFile(`${import.meta.dirname}/fixtures/format-oracle.json`),
);

Deno.test("every row of the Python reference oracle matches", () => {
  const failures: string[] = [];
  const check = (label: string, actual: () => string, expected: string) => {
    let output: string;
    try {
      output = actual();
    } catch (error) {
      output = `threw ${(error as Error).message}`;
    }
    if (output !== expected) {
      failures.push(`${label}: ${JSON.stringify(output)} != ${JSON.stringify(expected)}`);
    }
  };
  for (const row of oracle.quantity) {
    check(
      `formatQuantity(${row.value}, ${JSON.stringify(row.options)})`,
      () => formatQuantity(row.value, row.options),
      row.expected,
    );
  }
  for (const row of oracle.scientific) {
    check(
      `formatScientific(${row.value}, ${row.sig})`,
      () => formatScientific(row.value, row.sig as FormatSig),
      row.expected,
    );
  }
  for (const row of oracle.fixed) {
    check(
      `formatFixed(${row.value}, ${row.decimals})`,
      () => formatFixed(row.value, row.decimals),
      row.expected,
    );
  }
  for (const row of oracle.currency) {
    check(
      `formatCurrency(${row.value}, ${row.currency})`,
      () => formatCurrency(row.value, row.currency as FormatCurrencyCode),
      row.expected,
    );
  }
  for (const row of oracle.humanize) {
    check(
      `humanizeLabel(${row.id})`,
      () => humanizeLabel(row.id, oracle.dictionaries[row.dictionary]),
      row.expected,
    );
  }
  assertEquals(failures, []);
});

Deno.test("the oracle covers every function and names a reason for each exclusion", () => {
  assert(oracle.quantity.length >= 400);
  assert(oracle.scientific.length >= 200);
  assert(oracle.fixed.length >= 100);
  assert(oracle.currency.length >= 40);
  assert(oracle.humanize.length >= 20);
  for (const [reason, count] of Object.entries(oracle.excluded)) {
    assert(/^[a-z]+(_[a-z]+)*$/.test(reason), reason);
    assert(count > 0);
    assert(oracle.excludedReasons[reason].length > 0, reason);
  }
  const options = oracle.quantity.map((row) => row.options);
  for (const sig of SIGS) assert(options.some((item) => item.sig === sig), `sig ${sig}`);
  assert(options.some((item) => item.si === true));
  assert(options.some((item) => item.si === false));
  assert(options.some((item) => item.signed === true));
  assert(oracle.quantity.some((row) => row.value < 0));
  // si: true without a unit is refused (si_without_unit), so the oracle has no such row.
  assert(oracle.excluded.si_without_unit > 0);
  assert(oracle.quantity.every((row) => !row.options.si || (row.options.unit ?? "") !== ""));
});

// ---------------------------------------------------------------------------------------------
// formatQuantity

Deno.test("formatQuantity writes 3 significant digits by default", () => {
  assertEquals(formatQuantity(6.94169, { unit: "mm" }), n("6.94~mm"));
  assertEquals(formatQuantity(112.8878, { unit: "cm³" }), n("113~cm³"));
  assertEquals(formatQuantity(5, {}), "5.00");
  assertEquals(formatQuantity(0.5, {}), "0.500");
  assertEquals(formatQuantity(0.1735, {}), "0.174");
  assertEquals(formatQuantity(493914.2758, { unit: "J" }), n("494~000~J"));
  for (const value of SAMPLES.slice(0, 300)) {
    assertEquals(formatQuantity(value, {}), formatQuantity(value, { sig: 3 }));
    assertEquals(
      formatQuantity(value, { unit: "W", si: true }),
      formatQuantity(value, { unit: "W", si: true, sig: 3 }),
    );
  }
});

Deno.test("formatQuantity adds an SI prefix outside [0.1, 1000) when si is true", () => {
  const cases: [number, string, string][] = [
    [-0.001238, "A", "−1.24~mA"],
    [493914.2758, "J", "494~kJ"],
    [0.4158, "s", "0.416~s"],
    [2512, "N", "2.51~kN"],
    [125.6, "N·m", "126~N·m"],
    [11.39, "J", "11.4~J"],
    [1500, "W", "1.50~kW"],
    [55e6, "Pa", "55.0~MPa"],
    [7.2e-7, "s", "720~ns"],
    [1.47413e-5, "A", "14.7~µA"],
    [0.1, "V", "0.100~V"],
    [0.0999, "V", "99.9~mV"],
    [999, "V", "999~V"],
    [1e-9, "W", "1.00~nW"],
    [999e9, "W", "999~GW"],
  ];
  for (const [value, unit, expected] of cases) {
    assertEquals(formatQuantity(value, { unit, si: true }), n(expected), `${value} ${unit}`);
  }
  // U+00B5 MICRO SIGN, as in the reference.
  assert(formatQuantity(1e-6, { unit: "m", si: true }).includes("µ"));
});

Deno.test("formatQuantity decides the notation on the rounded value", () => {
  assertEquals(formatQuantity(999.95, { unit: "V", si: true }), n("1.00~kV"));
  assertEquals(formatQuantity(999.95, { unit: "V" }), n("1~000~V"));
  assertEquals(formatQuantity(0.09996, { unit: "V", si: true }), n("0.100~V"));
  assertEquals(formatQuantity(999_949.9, { unit: "W", si: true }), n("1.00~MW"));
  assertEquals(formatQuantity(0.009996, {}), "0.0100");
  assertEquals(formatQuantity(9.9996, {}), "10.0");
  assertEquals(formatQuantity(99.95, {}), "100");
});

Deno.test("formatQuantity writes 0 and -0 as 0", () => {
  for (const value of [0, -0]) {
    assertEquals(formatQuantity(value, {}), "0");
    assertEquals(formatQuantity(value, { unit: "W", si: true, sig: 6 }), n("0~W"));
    assertEquals(formatQuantity(value, { signed: true }), "0");
    assertEquals(formatQuantity(value, { unit: "V", si: true }), n("0~V"));
    assertEquals(formatQuantity(value, { clampedAt: "min" }), n("≤~0"));
  }
});

Deno.test("formatQuantity switches to x 10^n outside the plain and prefix ranges", () => {
  assertEquals(formatQuantity(1e-30, {}), n("1.00~×~10⁻³⁰"));
  assertEquals(formatQuantity(1e-30, { unit: "A", si: true }), n("1.00~×~10⁻³⁰~A"));
  assertEquals(formatQuantity(-1e-30, { unit: "A", si: true }), n("−1.00~×~10⁻³⁰~A"));
  assertEquals(formatQuantity(9.99e-10, { unit: "W", si: true }), n("9.99~×~10⁻¹⁰~W"));
  assertEquals(formatQuantity(1e12, { unit: "W", si: true }), n("1.00~×~10¹²~W"));
  assertEquals(formatQuantity(5e15, { unit: "W", si: true }), n("5.00~×~10¹⁵~W"));
  assertEquals(formatQuantity(1.5e6, {}), n("1.50~×~10⁶"));
  assertEquals(formatQuantity(0.005, {}), n("5.00~×~10⁻³"));
  assertEquals(formatQuantity(0.00999, { unit: "mm" }), n("9.99~×~10⁻³~mm"));
  assertEquals(formatQuantity(0.01, {}), "0.0100");
  assertEquals(formatQuantity(Number.MAX_VALUE, {}), n("1.80~×~10³⁰⁸"));
  // The shortest decimal form of Number.MIN_VALUE is 5e-324.
  assertEquals(formatQuantity(Number.MIN_VALUE, {}), n("5.00~×~10⁻³²⁴"));
});

Deno.test("formatQuantity writes exact integers of 10 or more in full inside the plain range", () => {
  assertEquals(formatQuantity(20, {}), "20");
  assertEquals(formatQuantity(138, {}), "138");
  assertEquals(formatQuantity(1232, {}), n("1~232"));
  assertEquals(formatQuantity(999_999, {}), n("999~999"));
  assertEquals(formatQuantity(1_000_000, {}), n("1.00~×~10⁶"));
  assertEquals(formatQuantity(138, { sig: 1 }), "138");
  assertEquals(formatQuantity(1232, { unit: "W", si: true }), n("1.23~kW"));
  assertEquals(formatQuantity(5, {}), "5.00");
});

Deno.test("formatQuantity honours sig from 1 to 6", () => {
  assertEquals(SIGS.map((sig) => formatQuantity(Math.PI, { sig })), [
    "3",
    "3.1",
    "3.14",
    "3.142",
    "3.1416",
    "3.14159",
  ]);
  assertEquals(formatQuantity(12345.678, { sig: 6 }), n("12~345.7"));
  assertEquals(formatQuantity(12345.678, { unit: "W", sig: 6, si: true }), n("12.3457~kW"));
  assertEquals(formatQuantity(123456, { unit: "W", sig: 1, si: true }), n("100~kW"));
});

Deno.test("formatQuantity signs, clamps and places the unit", () => {
  assertEquals(formatQuantity(1500, { unit: "W", si: true, signed: true }), n("+1.50~kW"));
  assertEquals(formatQuantity(-3.5, { signed: true }), "−3.50");
  assertEquals(formatQuantity(5, { clampedAt: "min" }), n("≤~5.00"));
  assertEquals(formatQuantity(130, { unit: "°C", clampedAt: "max" }), n("≥~130~°C"));
  assertEquals(formatQuantity(-1, { unit: "V", clampedAt: "max" }), n("≥~−1.00~V"));
  assertEquals(formatQuantity(2, { signed: true, clampedAt: "min" }), n("≤~+2.00"));
  assertEquals(formatQuantity(2, { unit: "" }), "2.00");
  assertEquals(formatQuantity(2, { unit: undefined }), "2.00");
});

// ---------------------------------------------------------------------------------------------
// formatScientific, formatFixed

Deno.test("formatScientific writes a mantissa with sig digits and a superscript exponent", () => {
  assertEquals(formatScientific(1.47413e-5, 3), n("1.47~×~10⁻⁵"));
  assertEquals(formatScientific(1.47413e-5, 1), n("1~×~10⁻⁵"));
  assertEquals(formatScientific(9.996e-5, 3), n("1.00~×~10⁻⁴"));
  assertEquals(formatScientific(-2.5e8, 2), n("−2.5~×~10⁸"));
  assertEquals(formatScientific(5, 3), n("5.00~×~10⁰"));
  assertEquals(formatScientific(123456, 6), n("1.23456~×~10⁵"));
  assertEquals(formatScientific(1e21, 3), n("1.00~×~10²¹"));
  assertEquals(formatScientific(0, 3), "0");
  assertEquals(formatScientific(-0, 3), "0");
  assertEquals(formatScientific(1e-300, 2), n("1.0~×~10⁻³⁰⁰"));
});

Deno.test("formatFixed rounds half up on the shortest decimal representation", () => {
  assertEquals(formatFixed(0.233625, 2), "0.23");
  assertEquals(formatFixed(0.226949, 2), "0.23");
  assertEquals(formatFixed(0.233625, 3), "0.234");
  assertEquals(formatFixed(0.226949, 3), "0.227");
  assertEquals(formatFixed(0.1735, 3), "0.174");
  // (2.675).toFixed(2) gives "2.67" because the binary value is below 2.675.
  assertEquals(formatFixed(2.675, 2), "2.68");
  assertEquals(formatFixed(1.005, 2), "1.01");
  assertEquals(formatFixed(2.5, 0), "3");
  assertEquals(formatFixed(-1.5, 0), "−2");
  assertEquals(formatFixed(5e-7, 6), "0.000001");
  assertEquals(formatFixed(1e-7, 6), "0.000000");
});

Deno.test("formatFixed keeps the decimals for zero, drops the sign of a rounded zero, groups", () => {
  assertEquals(formatFixed(0, 2), "0.00");
  assertEquals(formatFixed(-0, 2), "0.00");
  assertEquals(formatFixed(-0.001, 2), "0.00");
  assertEquals(formatFixed(-0.4, 0), "0");
  assertEquals(formatFixed(12345.678, 2), n("12~345.68"));
  assertEquals(formatFixed(1e21, 0), n("1~000~000~000~000~000~000~000"));
  assertEquals(formatFixed(3.14159, 2, { unit: "K/W" }), n("3.14~K/W"));
  assertEquals(formatFixed(3.14159, 2, {}), "3.14");
  assertEquals(formatFixed(0.1, FORMAT_MAX_DECIMALS), "0.10000000000000000000");
});

// ---------------------------------------------------------------------------------------------
// formatDuration, formatCurrency, formatExtent

Deno.test("formatDuration with precision s writes d, h, min and s", () => {
  const cases: [number, string][] = [
    [0, "0~s"],
    [-0, "0~s"],
    [0.4158, "0~s"],
    [-0.4, "0~s"],
    [5, "5~s"],
    [59.4, "59~s"],
    [59.5, "1~min~00~s"],
    [65, "1~min~05~s"],
    [-65, "−1~min~05~s"],
    [3600, "1~h~00~min~00~s"],
    [3725, "1~h~02~min~05~s"],
    [86400, "1~d~00~h~00~min~00~s"],
    [90061, "1~d~01~h~01~min~01~s"],
    [1e15, "11~574~074~074~d~01~h~46~min~40~s"],
  ];
  for (const [seconds, expected] of cases) {
    assertEquals(formatDuration(seconds, { precision: "s" }), n(expected), String(seconds));
  }
});

Deno.test("formatDuration with precision ms writes ms below one second", () => {
  const cases: [number, string][] = [
    [0, "0~ms"],
    [0.0004, "0~ms"],
    [0.0005, "1~ms"],
    [0.25, "250~ms"],
    [-0.25, "−250~ms"],
    [0.9995, "1.000~s"],
    [5.25, "5.250~s"],
    [65.25, "1~min~05.250~s"],
    [59.9996, "1~min~00.000~s"],
    [3600, "1~h~00~min~00.000~s"],
    [1.0005, "1.001~s"],
  ];
  for (const [seconds, expected] of cases) {
    assertEquals(formatDuration(seconds, { precision: "ms" }), n(expected), String(seconds));
  }
});

Deno.test("formatCurrency uses the symbol and minor digits of the currency", () => {
  assertEquals(formatCurrency(493914.2758, "EUR"), n("€493~914.28"));
  assertEquals(formatCurrency(-5, "EUR"), "−€5.00");
  assertEquals(formatCurrency(0, "EUR"), "€0.00");
  assertEquals(formatCurrency(-0.001, "EUR"), "€0.00");
  assertEquals(formatCurrency(1234.5, "USD"), n("$1~234.50"));
  assertEquals(formatCurrency(2.675, "GBP"), "£2.68");
  assertEquals(formatCurrency(1234.5, "JPY"), n("¥1~235"));
  assertEquals(formatCurrency(12.5, "CHF"), n("CHF~12.50"));
  assertEquals(formatCurrency(-12.5, "CHF"), n("−CHF~12.50"));
});

Deno.test("formatExtent writes a range and shares the unit when both ends agree", () => {
  assertEquals(formatExtent(1.2, 3.4, { unit: "mm" }), n("1.20~–~3.40~mm"));
  assertEquals(formatExtent(0.00095, 0.0012, { unit: "V", si: true }), n("950~µV~–~1.20~mV"));
  assertEquals(formatExtent(0, 0.005, { unit: "V", si: true }), n("0~–~5.00~mV"));
  assertEquals(formatExtent(-0.005, 0, { unit: "V", si: true }), n("−5.00~–~0~mV"));
  assertEquals(formatExtent(0, 0, { unit: "V" }), n("0~–~0~V"));
  assertEquals(formatExtent(-5, 5, {}), n("−5.00~–~5.00"));
  assertEquals(formatExtent(1500, 2500, { unit: "W", si: true }), n("1.50~–~2.50~kW"));
  assertEquals(formatExtent(500, 1500, { unit: "W", si: true }), n("500~W~–~1.50~kW"));
  assertEquals(formatExtent(-1, 1, { signed: true }), n("−1.00~–~+1.00"));
  assertEquals(formatExtent(2, 2, { sig: 2 }), n("2.0~–~2.0"));
  assertEquals(
    formatExtent(1e-30, 2e-30, { unit: "A", si: true }),
    n("1.00~×~10⁻³⁰~–~2.00~×~10⁻³⁰~A"),
  );
});

// ---------------------------------------------------------------------------------------------
// humanizeLabel

Deno.test("humanizeLabel turns snake_case, kebab-case and camelCase into sentence case", () => {
  const cases: [string, string][] = [
    ["water_temperature_max", "Water temperature max"],
    ["WATER_TEMPERATURE_MAX", "Water temperature max"],
    ["PAYMENT_SENT", "Payment sent"],
    ["heaterPowerPeak", "Heater power peak"],
    ["HeaterPowerPeak", "Heater power peak"],
    ["cad-geometry", "Cad geometry"],
    ["already Sentence case", "Already sentence case"],
    ["layer2Thickness", "Layer2 thickness"],
    ["__x__", "X"],
    ["", ""],
    ["toString", "To string"],
  ];
  for (const [id, expected] of cases) assertEquals(humanizeLabel(id), expected, id);
});

Deno.test("humanizeLabel keeps acronyms inside mixed-case identifiers", () => {
  assertEquals(humanizeLabel("userID"), "User ID");
  assertEquals(humanizeLabel("user_ID"), "User ID");
  // An identifier with no lower-case letter is read as words, even a single one.
  assertEquals(humanizeLabel("ID"), "Id");
  assertEquals(humanizeLabel("DELIVERED"), "Delivered");
  assertEquals(humanizeLabel("ID", { ID: "ID" }), "ID");
  assertEquals(humanizeLabel("maxFEAStress"), "Max FEA stress");
  assertEquals(humanizeLabel("max_FEA_stress"), "Max FEA stress");
  assertEquals(humanizeLabel("HTTPServer"), "HTTP server");
  assertEquals(humanizeLabel("3DModel"), "3D model");
  assertEquals(humanizeLabel("pointX"), "Point x");
});

Deno.test("humanizeLabel gives the dictionary priority, on own keys only", () => {
  const dictionary = { "cad-geometry": "CAD geometry", water_temperature_max: "Max water temp" };
  assertEquals(humanizeLabel("cad-geometry", dictionary), "CAD geometry");
  assertEquals(humanizeLabel("water_temperature_max", dictionary), "Max water temp");
  assertEquals(humanizeLabel("heater_energy", dictionary), "Heater energy");
  assertEquals(humanizeLabel("toString", {}), "To string");
  assertEquals(humanizeLabel("__proto__", {}), "Proto");
  assertEquals(humanizeLabel("x", Object.create({ x: "Inherited" })), "X");
});

/** Sentence case of the words of `id` split at `_` and `-`, with no other rule. */
function plainSentenceCase(id: string): string {
  const words = id.split(/[_-]+/).filter((word) => word !== "").map((word) => word.toLowerCase());
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

Deno.test("humanizeLabel splits the reference labels that the reference did not reword", () => {
  // The reference label of an identifier is a choice of the reference (reworded, or with an
  // acronym) unless it equals the plain sentence case of its words. Those rows must come out of
  // the splitting rules alone, without the dictionary.
  const derivable = oracle.humanize.filter((row) => row.expected === plainSentenceCase(row.id));
  assert(derivable.length >= 15, `${derivable.length} rows`);
  for (const row of derivable) assertEquals(humanizeLabel(row.id), row.expected, row.id);
  const reworded = oracle.humanize.filter((row) => !derivable.includes(row));
  assertEquals(reworded.map((row) => row.id), [
    "water_temperature_max",
    "heater_power_peak",
    "setpoint_temperature",
    "cad-geometry",
    "structural-fea",
  ]);
});

// ---------------------------------------------------------------------------------------------
// Errors

Deno.test("FormatError has a stable code, frozen context, recovery and toJSON", () => {
  const error = expectError(() => formatQuantity(Number.NaN, {}), "FORMAT_INVALID_NUMBER");
  assertInstanceOf(error, TypeError);
  assertEquals(error.name, "FormatError");
  assertEquals(error.context, { field: "/value", observed: "NaN", expected: "finite number" });
  assert(Object.isFrozen(error.context));
  assert(error.recovery.length > 0);
  assert(error.message.startsWith("FORMAT_INVALID_NUMBER: "));
  assert(error.message.endsWith(`Recovery: ${error.recovery}`));
  const json = JSON.parse(JSON.stringify(error));
  assertEquals(json, {
    name: "FormatError",
    code: "FORMAT_INVALID_NUMBER",
    message: error.message,
    context: error.context,
    recovery: error.recovery,
  });
  assertEquals(error.toJSON().code, error.code);
});

Deno.test("NaN and ±Infinity give FORMAT_INVALID_NUMBER with context.observed in every function", () => {
  for (
    const [value, observed] of [[NaN, "NaN"], [Infinity, "Infinity"], [-Infinity, "-Infinity"]]
  ) {
    const calls: [string, () => unknown][] = [
      ["/value", () => formatQuantity(value as number, {})],
      ["/value", () => formatFixed(value as number, 2)],
      ["/value", () => formatScientific(value as number, 3)],
      ["/seconds", () => formatDuration(value as number, { precision: "s" })],
      ["/value", () => formatCurrency(value as number, "EUR")],
      ["/min", () => formatExtent(value as number, 1, {})],
      ["/max", () => formatExtent(0, value as number, {})],
    ];
    for (const [field, call] of calls) {
      const error = expectError(call, "FORMAT_INVALID_NUMBER");
      assertEquals(error.context.observed, observed);
      assertEquals(error.context.field, field);
    }
  }
  const typed = expectError(() => formatQuantity(bad("5"), {}), "FORMAT_INVALID_NUMBER");
  assertEquals(typed.context, { field: "/value", observed: "5", expected: "finite number" });
  const missing = expectError(() => formatQuantity(bad(undefined), {}), "FORMAT_INVALID_NUMBER");
  assertEquals(missing.context.observedType, "undefined");
});

Deno.test("sig outside 1..6 gives FORMAT_INVALID_SIG", () => {
  for (const sig of [0, 7, 2.5, -1, "3", null, NaN]) {
    const fromOptions = expectError(
      () => formatQuantity(1, { sig: bad(sig) }),
      "FORMAT_INVALID_SIG",
    );
    assertEquals(fromOptions.context.field, "/options/sig");
    assertEquals(fromOptions.context.allowed, ["1", "2", "3", "4", "5", "6"]);
    assertEquals(
      expectError(() => formatScientific(1, bad(sig)), "FORMAT_INVALID_SIG").context.field,
      "/sig",
    );
    assertEquals(
      expectError(() => formatExtent(0, 1, { sig: bad(sig) }), "FORMAT_INVALID_SIG").context.field,
      "/options/sig",
    );
  }
  const error = expectError(() => formatScientific(1, bad(undefined)), "FORMAT_INVALID_SIG");
  assertEquals(error.context.observedType, "undefined");
  assertEquals(
    expectError(() => formatQuantity(1, { sig: bad(null) }), "FORMAT_INVALID_SIG").context
      .observedType,
    "null",
  );
  assertEquals(
    expectError(() => formatQuantity(1, { sig: bad(7) }), "FORMAT_INVALID_SIG").context,
    {
      field: "/options/sig",
      observed: 7,
      allowed: ["1", "2", "3", "4", "5", "6"],
    },
  );
});

Deno.test("other bad arguments give FORMAT_INVALID_ARGUMENT with a reason", () => {
  const cases: [() => unknown, Record<string, unknown>][] = [
    [() => formatQuantity(1, bad(undefined)), {
      field: "/options",
      reason: "wrong_type",
      expected: "object",
      observedType: "undefined",
    }],
    [() => formatQuantity(1, bad([])), {
      field: "/options",
      reason: "wrong_type",
      expected: "object",
      observedType: "array",
    }],
    [() => formatQuantity(1, bad({ sigs: 2 })), {
      field: "/options/sigs",
      reason: "unknown_option",
      allowed: ["unit", "sig", "si", "signed", "clampedAt"],
    }],
    [() => formatQuantity(1, { unit: bad(5) }), {
      field: "/options/unit",
      reason: "wrong_type",
      expected: "string",
      observed: 5,
    }],
    [() => formatQuantity(1, { si: bad("yes") }), {
      field: "/options/si",
      reason: "wrong_type",
      expected: "boolean",
      observed: "yes",
    }],
    [() => formatQuantity(1, { signed: bad(1) }), {
      field: "/options/signed",
      reason: "wrong_type",
      expected: "boolean",
      observed: 1,
    }],
    [() => formatQuantity(1, { clampedAt: bad("low") }), {
      field: "/options/clampedAt",
      reason: "not_allowed",
      allowed: ["min", "max"],
      observed: "low",
    }],
    [() => formatFixed(1, -1), {
      field: "/decimals",
      reason: "out_of_range",
      expected: "integer from 0 to 20",
      maxAllowed: 20,
      observed: -1,
    }],
    [() => formatFixed(1, 21), {
      field: "/decimals",
      reason: "out_of_range",
      expected: "integer from 0 to 20",
      maxAllowed: 20,
      observed: 21,
    }],
    [() => formatFixed(1, 1.5), {
      field: "/decimals",
      reason: "out_of_range",
      expected: "integer from 0 to 20",
      maxAllowed: 20,
      observed: 1.5,
    }],
    [() => formatFixed(1, bad("2")), {
      field: "/decimals",
      reason: "wrong_type",
      expected: "integer from 0 to 20",
      observed: "2",
    }],
    [() => formatFixed(1, 2, bad({ unit: "V", sig: 3 })), {
      field: "/options/sig",
      reason: "unknown_option",
      allowed: ["unit"],
    }],
    [() => formatFixed(1, 2, bad(null)), {
      field: "/options",
      reason: "wrong_type",
      expected: "object",
      observedType: "null",
    }],
    [() => formatDuration(1, bad({})), {
      field: "/options/precision",
      reason: "not_allowed",
      allowed: ["s", "ms"],
      observedType: "undefined",
    }],
    [() => formatDuration(1, bad({ precision: "min" })), {
      field: "/options/precision",
      reason: "not_allowed",
      allowed: ["s", "ms"],
      observed: "min",
    }],
    [() => formatCurrency(1, bad("SEK")), {
      field: "/currency",
      reason: "not_allowed",
      allowed: ["CHF", "EUR", "GBP", "JPY", "USD"],
      observed: "SEK",
    }],
    [() => formatCurrency(1, bad("toString")), {
      field: "/currency",
      reason: "not_allowed",
      allowed: ["CHF", "EUR", "GBP", "JPY", "USD"],
      observed: "toString",
    }],
    [() => formatCurrency(1, bad(978)), {
      field: "/currency",
      reason: "wrong_type",
      expected: "string",
      observed: 978,
    }],
    [() => formatExtent(2, 1, {}), {
      field: "/min",
      reason: "min_greater_than_max",
      observed: 2,
      limit: 1,
    }],
    [() => formatExtent(0, 1, bad({ clampedAt: "min" })), {
      field: "/options/clampedAt",
      reason: "unknown_option",
      allowed: ["unit", "sig", "si", "signed"],
    }],
    [() => humanizeLabel(bad(42)), {
      field: "/id",
      reason: "wrong_type",
      expected: "string",
      observed: 42,
    }],
    [() => humanizeLabel("x", bad("nope")), {
      field: "/dictionary",
      reason: "wrong_type",
      expected: "object",
      observed: "nope",
    }],
    [() => humanizeLabel("x", bad({ x: 1 })), {
      field: "/dictionary/x",
      reason: "wrong_type",
      expected: "string",
      observed: 1,
    }],
  ];
  for (const [call, context] of cases) {
    const error = expectError(call, "FORMAT_INVALID_ARGUMENT");
    assertEquals(error.context, context);
    assert(error.recovery.length > 0);
  }
  const long = expectError(
    () => formatCurrency(1, bad("A".repeat(150) + "Z".repeat(50))),
    "FORMAT_INVALID_ARGUMENT",
  );
  // A long string keeps its end after an ellipsis, like clipValue, and is listed in truncated.
  assertEquals(long.context.observed, "…" + "A".repeat(13) + "Z".repeat(50));
  assertEquals(long.context.observed, clipValue("A".repeat(150) + "Z".repeat(50)));
  assertEquals(long.context.truncated, ["observed"]);
  const pair = expectError(
    () => formatCurrency(1, bad("😀".repeat(40))),
    "FORMAT_INVALID_ARGUMENT",
  );
  assertEquals(pair.context.observed, clipValue("😀".repeat(40)));
  assertFalse(/^\u2026[\udc00-\udfff]/.test(String(pair.context.observed)), "no half pair");
});

Deno.test("an unknown option with a very long name gives bounded field, message and recovery", () => {
  const key = "k".repeat(1_000_000) + "/~end";
  const error = expectError(() => formatQuantity(1, bad({ [key]: 1 })), "FORMAT_INVALID_ARGUMENT");
  assertEquals(error.context.reason, "unknown_option");
  assertEquals(
    error.context.field,
    `/options/${clipValue(key.replace("~", "~0").replace("/", "~1"))}`,
  );
  assert(String(error.context.field).length <= 80);
  assert(error.recovery.length <= 200, `${error.recovery.length}`);
  assert(error.message.length <= 400, `${error.message.length}`);
  assertFalse(error.message.includes("k".repeat(65)));
});

Deno.test("si without a unit is refused, since a bare prefix reads as a unit", () => {
  for (
    const call of [
      () => formatQuantity(0.001, { si: true }),
      () => formatQuantity(1500, { si: true, unit: "" }),
      () => formatExtent(1500, 2500, { si: true }),
    ]
  ) {
    const error = expectError(call, "FORMAT_INVALID_ARGUMENT");
    assertEquals(error.context, { field: "/options/si", reason: "si_without_unit" });
    assertEquals(
      error.recovery,
      'Pass the unit with si: true, for example { unit: "V", si: true }, or omit si.',
    );
  }
  assertEquals(formatQuantity(1500, { si: false }), n("1~500"));
  assertEquals(formatQuantity(1500, { unit: "W", si: true }), n("1.50~kW"));
});

Deno.test("options must be a plain object", () => {
  for (const options of [new Date(0), new Map(), /x/]) {
    const error = expectError(() => formatQuantity(1, bad(options)), "FORMAT_INVALID_ARGUMENT");
    assertEquals(error.context, {
      field: "/options",
      reason: "wrong_type",
      expected: "object",
      observedType: "object",
    });
  }
  assertEquals(formatQuantity(1, Object.create(null)), "1.00");
});

Deno.test("currency and sig parameters are typed as their closed sets", () => {
  // @ts-expect-error SEK is not in FORMAT_CURRENCIES.
  expectError(() => formatCurrency(1, "SEK"), "FORMAT_INVALID_ARGUMENT");
  // @ts-expect-error 7 is not a FormatSig.
  expectError(() => formatScientific(1, 7), "FORMAT_INVALID_SIG");
  const code: FormatCurrencyCode = "JPY";
  assertEquals(formatCurrency(1234.5, code), n("¥1~235"));
});

/** One call per code and reason, with the expected JSON Pointer of the refused argument. */
const ERROR_PRODUCERS: readonly [string, () => unknown][] = [
  ["/value", () => formatQuantity(NaN, {})],
  ["/value", () => formatQuantity(bad("x".repeat(500)), {})],
  ["/options/sig", () => formatQuantity(1, { sig: bad(9) })],
  ["/sig", () => formatScientific(1, bad(null))],
  ["/options", () => formatQuantity(1, bad(null))],
  ["/options/x~1y", () => formatQuantity(1, bad({ "x/y": 1 }))],
  ["/options/unit", () => formatQuantity(1, { unit: bad(5) })],
  ["/options/si", () => formatQuantity(1, { si: true })],
  ["/options/signed", () => formatQuantity(1, { signed: bad("yes") })],
  ["/options/clampedAt", () => formatQuantity(1, { clampedAt: bad(null) })],
  ["/decimals", () => formatFixed(1, 99)],
  ["/decimals", () => formatFixed(1, bad([2]))],
  ["/options/precision", () => formatDuration(1, bad({ precision: "h" }))],
  ["/currency", () => formatCurrency(1, bad("XXX"))],
  ["/currency", () => formatCurrency(1, bad(undefined))],
  ["/min", () => formatExtent(3, 1, { unit: "mm" })],
  ["/id", () => humanizeLabel(bad(null))],
  ["/dictionary", () => humanizeLabel("x", bad([]))],
  ["/dictionary/a~1b", () => humanizeLabel("a/b", bad({ "a/b": 1 }))],
];

Deno.test("every FormatError context is a valid tool error context with a JSON Pointer field", () => {
  for (const [field, call] of ERROR_PRODUCERS) {
    const error = assertThrows(call, FormatError);
    assertEquals(error.context.field, field);
    // The ToolError constructor refuses null, nested objects, number arrays, a reserved key of
    // the wrong type and a reason that is not snake_case; it keeps a conforming context as is.
    const rebuilt = new ToolError({
      code: error.code,
      message: "Formatting failed.",
      context: error.context,
      recovery: error.recovery,
      retryable: false,
      effects: "none",
    });
    assertEquals(rebuilt.context, error.context, field);
  }
});

Deno.test("arguments are checked in parameter order", () => {
  expectError(() => formatQuantity(NaN, bad(null)), "FORMAT_INVALID_NUMBER");
  expectError(() => formatExtent(NaN, NaN, bad(null)), "FORMAT_INVALID_NUMBER");
  expectError(() => formatExtent(2, 1, { sig: bad(0) }), "FORMAT_INVALID_SIG");
  expectError(() => formatScientific(NaN, bad(0)), "FORMAT_INVALID_NUMBER");
});

Deno.test("error contexts use only the reserved keys and snake_case reasons", () => {
  const reserved = new Set([
    "field",
    "observed",
    "observedType",
    "expected",
    "limit",
    "maxAllowed",
    "allowed",
    "reason",
    "truncated",
  ]);
  const calls: (() => unknown)[] = [
    () => formatQuantity(NaN, {}),
    () => formatQuantity(1, { sig: bad(9) }),
    () => formatQuantity(1, bad({ x: 1 })),
    () => formatFixed(1, 99),
    () => formatExtent(3, 1, {}),
    () => formatCurrency(1, bad("XXX")),
    () => humanizeLabel(bad(null)),
  ];
  for (const call of calls) {
    const error = assertThrows(call, FormatError);
    assert(FORMAT_ERROR_CODES.includes(error.code));
    for (const key of Object.keys(error.context)) assert(reserved.has(key), key);
    const reason = error.context.reason;
    if (reason !== undefined) assert(/^[a-z]+(_[a-z]+)*$/.test(String(reason)), String(reason));
  }
});

// ---------------------------------------------------------------------------------------------
// Invariants

/** Every formatted string of the module for one value, with the value's sign. */
function allOutputs(value: number): string[] {
  return [
    formatQuantity(value, { unit: "V", si: true }),
    formatQuantity(value, { unit: "mm" }),
    formatScientific(value, 3),
    formatFixed(value, 3),
    formatCurrency(value, "EUR"),
    formatDuration(value, { precision: "ms" }),
    formatExtent(value, Math.abs(value), { unit: "V", si: true }),
  ];
}

Deno.test("no output ever contains an ASCII hyphen, a plain space or a no-break space", () => {
  for (const value of SAMPLES) {
    for (const output of allOutputs(-value)) {
      assertFalse(output.includes("-"), output);
      assertFalse(output.includes(" "), output);
      assertFalse(output.includes("\u00a0"), output);
    }
  }
});

Deno.test("formatQuantity(-x) is the minus sign followed by formatQuantity(x)", () => {
  for (const value of SAMPLES) {
    for (const options of [{}, { si: true, unit: "V" }, { sig: 1 as const }, { sig: 6 as const }]) {
      assertEquals(formatQuantity(-value, options), MINUS + formatQuantity(value, options));
    }
    assertEquals(formatScientific(-value, 4), MINUS + formatScientific(value, 4));
    const fixed = formatFixed(value, 2);
    if (/[1-9]/.test(fixed)) assertEquals(formatFixed(-value, 2), MINUS + fixed);
  }
});

const PREFIX_POWER: Readonly<Record<string, number>> = {
  "n": -9,
  "µ": -6,
  "m": -3,
  "": 0,
  "k": 3,
  "M": 6,
  "G": 9,
};
const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** Parse an output of formatQuantity with unit "V": magnitude, displayed digits, and the unit in the last place. */
function parseVolts(
  text: string,
): { magnitude: number; digits: string; pointed: boolean; ulp: number } {
  const match = text.match(
    /^[+\u2212]?(\d{1,3}(?:\u202f\d{3})*(?:\.\d+)?)(?:\u202f\u00d7\u202f10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+))?\u202f(n|\u00b5|m|k|M|G)?V$/u,
  );
  if (!match) throw new Error(`unparsable ${JSON.stringify(text)}`);
  const [, number, exponent, prefix = ""] = match;
  let power = PREFIX_POWER[prefix];
  if (exponent !== undefined) {
    const digits = [...exponent].map((char) =>
      char === "⁻" ? "-" : String(SUPERSCRIPTS.indexOf(char))
    );
    power += Number(digits.join(""));
  }
  const plain = number.replaceAll("\u202f", "");
  const pointed = plain.includes(".");
  const decimals = pointed ? plain.length - plain.indexOf(".") - 1 : 0;
  const trailing = pointed ? 0 : plain.length - plain.replace(/0+$/, "").length;
  return {
    // Parse the decimal text, so that no power of ten is computed in binary floating point.
    magnitude: Number(`${plain}e${power}`),
    digits: plain.replace(".", "").replace(/^0+/, ""),
    pointed,
    ulp: Number(`1e${power - decimals + trailing}`),
  };
}

Deno.test("formatQuantity shows at most sig significant digits, within half a unit in the last place", () => {
  let index = 0;
  for (const value of SAMPLES) {
    for (const si of [false, true]) {
      const sig = SIGS[index++ % SIGS.length];
      const output = formatQuantity(value, { unit: "V", si, sig });
      const parsed = parseVolts(output);
      const written = Number.isInteger(value) && value >= 10 && value < (si ? 1000 : 1e6);
      if (written) {
        assertEquals(parsed.magnitude, value, output);
        continue;
      }
      const significant = parsed.pointed ? parsed.digits : parsed.digits.replace(/0+$/, "");
      assert(significant.length <= sig, `${value} sig ${sig}: ${output}`);
      if (parsed.pointed) assertEquals(significant.length, sig, `${value} sig ${sig}: ${output}`);
      // Number.MAX_VALUE displays as 1.80 × 10³⁰⁸, beyond the largest double.
      if (!Number.isFinite(parsed.magnitude)) continue;
      const error = Math.abs(parsed.magnitude - value);
      assert(
        error <= (parsed.ulp / 2) * (1 + 1e-9) + value * 1e-15,
        `${value} sig ${sig}: ${output} is off by ${error}`,
      );
    }
  }
});

Deno.test("outputs are deterministic and do not call any locale API", () => {
  const sample = SAMPLES.filter((_, index) => index % 10 === 0);
  const run = () =>
    sample.flatMap((value) => [
      ...allOutputs(value),
      ...allOutputs(-value),
      humanizeLabel("maxFEAStress"),
      humanizeLabel("ÉTAT_INITIAL"),
    ]);
  const baseline = run();
  assertEquals(run(), baseline);
  const trap = () => {
    throw new Error("locale API called");
  };
  const intl = Object.getOwnPropertyDescriptor(globalThis, "Intl")!;
  const saved = {
    numberLocale: Number.prototype.toLocaleString,
    lower: String.prototype.toLocaleLowerCase,
    upper: String.prototype.toLocaleUpperCase,
    compare: String.prototype.localeCompare,
  };
  let stubbed: string[];
  try {
    Object.defineProperty(globalThis, "Intl", {
      value: new Proxy({}, { get: trap }),
      configurable: true,
      writable: true,
    });
    Number.prototype.toLocaleString = trap;
    String.prototype.toLocaleLowerCase = trap;
    String.prototype.toLocaleUpperCase = trap;
    String.prototype.localeCompare = trap;
    stubbed = run();
  } finally {
    Object.defineProperty(globalThis, "Intl", intl);
    Number.prototype.toLocaleString = saved.numberLocale;
    String.prototype.toLocaleLowerCase = saved.lower;
    String.prototype.toLocaleUpperCase = saved.upper;
    String.prototype.localeCompare = saved.compare;
  }
  assertEquals(stubbed, baseline);
  assertEquals(humanizeLabel("ÉTAT_INITIAL"), "État initial");
});

Deno.test("format.ts has no runtime import and no DOM, SDK, locale, clock or random API", async () => {
  const source = await Deno.readTextFile(`${import.meta.dirname}/format.ts`);
  assertFalse(/CONTRAT/.test(source), "the published JSDoc refers to the README");
  // The only import is the context type of the tool error module, erased at build time.
  const code = source
    .replace(/^import type \{ ToolErrorContext \} from "\.\/tool-error\.ts";$/m, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const forbidden = [
    /^\s*import\s/m,
    /\bimport\(/,
    /@modelcontextprotocol\/ext-apps/,
    /@modelcontextprotocol\/sdk/,
    /\bwindow\./,
    /\bdocument\./,
    /\bIntl\b/,
    /toLocale/,
    /localeCompare/,
    /\bDate\b/,
    /Math\.random/,
    /\bperformance\./,
    /\bcrypto\./,
    /\bDeno\./,
    // Object.hasOwn makes dnt add a global polyfill to the npm entry point.
    /\bObject\.hasOwn\b/,
  ];
  for (const pattern of forbidden) assertFalse(pattern.test(code), String(pattern));
});
