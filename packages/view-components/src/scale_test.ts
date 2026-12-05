import { assert, assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import oracle from "./fixtures/scale-oracle.json" with { type: "json" };
import { ViewComponentError } from "./errors.ts";
import {
  logTicks,
  type NiceScale,
  niceScale,
  type NiceScaleBounds,
  placeLabels,
  symlog,
  symlogInverse,
  thinLabels,
  tickFormatter,
} from "./scale.ts";

/** Deterministic pseudo-random numbers in [0, 1): a fixed linear congruential sequence. */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function throwsCode(fn: () => unknown, code: string): ViewComponentError {
  const error = assertThrows(fn, ViewComponentError);
  assertEquals(error.code, code);
  return error;
}

/** Read a label back to a number: grouping commas, U+2212 minus and SI suffix removed. */
function readLabel(label: string, prefixFactor = 1): number {
  const number = label.replace(/ .*$/, "").replace(/[a-zA-Zµ]+$/, "");
  return Number(number.replaceAll(",", "").replace("−", "-")) * prefixFactor;
}

function decimals(label: string): number {
  const number = label.replace(/ .*$/, "").replace(/[a-zA-Zµ]+$/, "");
  return number.split(".")[1]?.length ?? 0;
}

Deno.test("niceScale matches the mock-up oracle", () => {
  for (const item of oracle.niceScale) {
    const scale = niceScale(item.domain as [number, number], {
      maxTicks: item.maxTicks,
      bounds: item.bounds as NiceScaleBounds,
    });
    assertEquals(
      { min: scale.min, max: scale.max, step: scale.step, ticks: [...scale.ticks] },
      { min: item.min, max: item.max, step: item.step, ticks: item.ticks },
      item.python,
    );
  }
});

Deno.test("the steps named by the specification", () => {
  const step = (min: number, max: number) => niceScale([min, max], { maxTicks: 6, bounds: "data" });
  assertEquals(step(34.2, 147.1).step, 25);
  assertEquals(step(15, 120).step, 20);
  assertEquals(step(59.4, 279.9).step, 50);
  assertEquals(step(0, 13871).step, 2500);
});

Deno.test("a step that would give more than maxTicks ticks moves to the next allowed step", () => {
  // The mock-up gives 7 ticks here (step 20 and 2 500); maxTicks 6 moves to 25 and 5 000.
  assertEquals(niceScale([15, 120], { maxTicks: 6, bounds: "nice" }), {
    min: 0,
    max: 125,
    step: 25,
    ticks: [0, 25, 50, 75, 100, 125],
  });
  assertEquals(niceScale([0, 13871], { maxTicks: 6, bounds: "nice" }), {
    min: 0,
    max: 15000,
    step: 5000,
    ticks: [0, 5000, 10000, 15000],
  });
  assertEquals(niceScale([-32.77, 3.87], { maxTicks: 6, bounds: "data" }).ticks, [
    -30,
    -20,
    -10,
    0,
  ]);
});

Deno.test("niceScale invariants over generated domains", () => {
  const random = sequence(7);
  const spans = [1e-3, 0.05, 0.9, 7, 130, 4e4];
  let checked = 0;
  for (let index = 0; index < 400; index++) {
    const min = random() * 100 - 50;
    const max = min + spans[Math.floor(random() * spans.length)] * (0.3 + random() * 2.7);
    for (let maxTicks = 3; maxTicks <= 10; maxTicks++) {
      for (const bounds of ["data", "nice"] as const) {
        const scale = niceScale([min, max], { maxTicks, bounds });
        const exponent = Math.floor(Math.log10(scale.step) + 1e-12);
        const mantissa = Number((scale.step / 10 ** exponent).toFixed(6));
        assert([1, 2, 2.5, 5].includes(mantissa), `step ${scale.step}`);
        assert(
          mantissa !== 2.5 || Number.isInteger(scale.step),
          `sub-integer 2.5 step ${scale.step}`,
        );
        assert(scale.ticks.length <= maxTicks, `${scale.ticks.length} ticks > ${maxTicks}`);
        for (let k = 1; k < scale.ticks.length; k++) {
          const gap = scale.ticks[k] - scale.ticks[k - 1];
          assert(gap > 0, "ticks ascend");
          assertAlmostEquals(gap, scale.step, scale.step * 1e-9);
        }
        for (const tick of scale.ticks) {
          // No floating noise: the tick prints in at most 15 significant digits.
          assertEquals(Number(tick.toPrecision(15)), tick, `noisy tick ${tick}`);
        }
        if (bounds === "data") {
          assertEquals([scale.min, scale.max], [min, max]);
          for (const tick of scale.ticks) assert(tick >= min && tick <= max, `${tick} outside`);
        } else {
          assertEquals(scale.min, scale.ticks[0]);
          assertEquals(scale.max, scale.ticks[scale.ticks.length - 1]);
          assert(scale.min <= min && scale.max >= max, "nice bounds cover the domain");
        }
        const format = tickFormatter(scale);
        const labels = scale.ticks.map(format);
        assertEquals(new Set(labels.map(decimals)).size <= 1, true, labels.join(" "));
        for (const [k, label] of labels.entries()) {
          assertAlmostEquals(readLabel(label), scale.ticks[k], 1e-9 * Math.max(1, scale.ticks[k]));
        }
        checked++;
      }
    }
  }
  assertEquals(checked, 6400);
});

Deno.test("min === max widens the domain by one unit of its leading digit (pinned)", () => {
  const scale = (value: number) => niceScale([value, value], { maxTicks: 6, bounds: "data" });
  assertEquals(scale(42), { min: 32, max: 52, step: 5, ticks: [35, 40, 45, 50] });
  assertEquals(scale(0), { min: -1, max: 1, step: 0.5, ticks: [-1, -0.5, 0, 0.5, 1] });
  assertEquals(scale(0.3), {
    min: 0.2,
    max: 0.4,
    step: 0.05,
    ticks: [0.2, 0.25, 0.3, 0.35, 0.4],
  });
  assertEquals(scale(1), { min: 0, max: 2, step: 0.5, ticks: [0, 0.5, 1, 1.5, 2] });
  assertEquals(scale(-4.2), { min: -5.2, max: -3.2, step: 0.5, ticks: [-5, -4.5, -4, -3.5] });
  assertEquals(niceScale([5, 5], { maxTicks: 6, bounds: "nice" }).ticks, [4, 4.5, 5, 5.5, 6]);
  // The widened bounds are exact decimals, with no float noise.
  assertEquals(scale(1.1e5).min, 1e4);
  assertEquals(scale(1.1e5).max, 2.1e5);
  assertEquals(scale(0.07).min, 0.06);
  // A positive value never widens below zero.
  for (const value of [1, 1.5, 9.99, 1e-12, 7e20]) assert(scale(value).min >= 0);
});

Deno.test("1e15 and 1e-12 scales keep exact ticks", () => {
  assertEquals(niceScale([0, 1e15], { maxTicks: 6, bounds: "data" }).ticks, [
    0,
    2e14,
    4e14,
    6e14,
    8e14,
    1e15,
  ]);
  assertEquals(niceScale([0, 1e-12], { maxTicks: 6, bounds: "data" }).ticks, [
    0,
    2e-13,
    4e-13,
    6e-13,
    8e-13,
    1e-12,
  ]);
  assertEquals(niceScale([1e15, 1e15 + 1000], { maxTicks: 6, bounds: "data" }).ticks, [
    1e15,
    1e15 + 200,
    1e15 + 400,
    1e15 + 600,
    1e15 + 800,
    1e15 + 1000,
  ]);
  assertEquals(niceScale([1e-12, 3e-12], { maxTicks: 5, bounds: "nice" }), {
    min: 1e-12,
    max: 3e-12,
    step: 5e-13,
    ticks: [1e-12, 1.5e-12, 2e-12, 2.5e-12, 3e-12],
  });
});

Deno.test("niceScale refuses an inverted, non-finite or malformed domain", () => {
  const options = { maxTicks: 6, bounds: "data" } as const;
  let error = throwsCode(() => niceScale([5, 1], options), "SCALE_INVALID_DOMAIN");
  assertEquals(error.context, { field: "/domain", reason: "inverted", min: 5, max: 1 });
  error = throwsCode(() => niceScale([0, Number.NaN], options), "SCALE_INVALID_DOMAIN");
  assertEquals(error.context, { field: "/domain/1", reason: "non_finite", observed: "NaN" });
  error = throwsCode(() => niceScale([-Infinity, 0], options), "SCALE_INVALID_DOMAIN");
  assertEquals(error.context.reason, "non_finite");
  error = throwsCode(
    () => niceScale([1, 2, 3] as unknown as [number, number], options),
    "SCALE_INVALID_DOMAIN",
  );
  assertEquals(error.context, { field: "/domain", reason: "shape", observed: 3 });
  error = throwsCode(
    () => niceScale(["0", 1] as unknown as [number, number], options),
    "SCALE_INVALID_DOMAIN",
  );
  assertEquals(error.context, { field: "/domain/0", reason: "shape", observed: "0" });
});

Deno.test("niceScale refuses a span negligible next to its magnitude with its own code", () => {
  const options = { maxTicks: 6, bounds: "data" } as const;
  let error = throwsCode(() => niceScale([-1.7e308, 1.7e308], options), "SCALE_DOMAIN_PRECISION");
  assertEquals(error.context, { field: "/domain", min: -1.7e308, max: 1.7e308 });
  // A valid domain (two finite numbers, min <= max): the recovery asks for an offset instead.
  error = throwsCode(() => niceScale([1e17, 1e17 + 16], options), "SCALE_DOMAIN_PRECISION");
  assertEquals(error.context, { field: "/domain", min: 1e17, max: 1e17 + 16 });
  assertEquals(
    error.recovery,
    "Subtract a common offset from the values, or widen the domain, so that its span is not negligible next to its magnitude.",
  );
});

Deno.test("niceScale requires maxTicks and bounds, with no default", () => {
  for (const maxTicks of [2, 101, 4.5, Number.NaN]) {
    const error = throwsCode(
      () => niceScale([0, 1], { maxTicks, bounds: "data" }),
      "SCALE_INVALID_ARGUMENT",
    );
    assertEquals(error.context.field, "/options/maxTicks");
    assertEquals(error.recovery, "Pass /options/maxTicks as an integer from 3 to 100.");
  }
  const error = throwsCode(
    () => niceScale([0, 1], { maxTicks: 5 } as unknown as { maxTicks: 5; bounds: "data" }),
    "SCALE_INVALID_ARGUMENT",
  );
  assertEquals(error.context, {
    field: "/options/bounds",
    expected: "one of: data, nice",
    observedType: "undefined",
    allowed: ["data", "nice"],
  });
  throwsCode(
    () => niceScale([0, 1], undefined as unknown as { maxTicks: 5; bounds: "data" }),
    "SCALE_INVALID_ARGUMENT",
  );
});

Deno.test("the returned scale and its ticks are frozen", () => {
  const scale = niceScale([0, 1], { maxTicks: 6, bounds: "data" });
  assert(Object.isFrozen(scale));
  assert(Object.isFrozen(scale.ticks));
});

Deno.test("tickFormatter writes every tick with the decimals of the step", () => {
  const fraction = niceScale([0, 0.9], { maxTicks: 5, bounds: "data" });
  assertEquals(fraction.ticks.map(tickFormatter(fraction)), ["0.0", "0.2", "0.4", "0.6", "0.8"]);
  const counts = niceScale([0, 13871], { maxTicks: 6, bounds: "data" });
  assertEquals(counts.ticks.map(tickFormatter(counts)), [
    "0",
    "2,500",
    "5,000",
    "7,500",
    "10,000",
    "12,500",
  ]);
  const signed = niceScale([-32.77, 3.87], { maxTicks: 7, bounds: "data" });
  assertEquals(signed.ticks.map(tickFormatter(signed)), [
    "−30",
    "−25",
    "−20",
    "−15",
    "−10",
    "−5",
    "0",
  ]);
  // A value that rounds to zero carries no sign.
  assertEquals(tickFormatter(fraction)(-0.01), "0.0");
});

Deno.test("tickFormatter adds a unit and an SI prefix chosen once for the axis", () => {
  const counts = niceScale([0, 13871], { maxTicks: 6, bounds: "data" });
  assertEquals(counts.ticks.map(tickFormatter(counts, { si: true })), [
    "0.0k",
    "2.5k",
    "5.0k",
    "7.5k",
    "10.0k",
    "12.5k",
  ]);
  assertEquals(tickFormatter(counts, { si: true, unit: "N" })(2500), "2.5 kN");
  assertEquals(tickFormatter(counts, { unit: "N" })(2500), "2,500 N");
  const tiny = niceScale([0, 1e-12], { maxTicks: 6, bounds: "data" });
  assertEquals(tickFormatter(tiny, { si: true, unit: "F" })(4e-13), "0.4 pF");
  const micro = niceScale([0, 4e-5], { maxTicks: 5, bounds: "data" });
  assertEquals(tickFormatter(micro, { si: true, unit: "m" })(1e-5), "10 µm");
  const big = niceScale([0, 2e21], { maxTicks: 5, bounds: "data" });
  assertEquals(tickFormatter(big)(2e21), "2,000,000,000,000,000,000,000");
  // Above 1e21 the digits come from the shortest decimal form, not the binary value.
  const huge = niceScale([0, 1.234e25], { maxTicks: 6, bounds: "data" });
  assertEquals(tickFormatter(huge)(1.234e25), "12,340,000,000,000,000,000,000,000");
});

Deno.test("tickFormatter refuses a step that needs more than 100 decimals", () => {
  const scale = niceScale([0, 1e-102], { maxTicks: 6, bounds: "data" });
  const error = throwsCode(() => tickFormatter(scale), "SCALE_INVALID_ARGUMENT");
  assertEquals(error.context.field, "/scale/step");
  assertEquals(error.context.observed, scale.step);
});

Deno.test("tickFormatter validates its options and each value", () => {
  const scale = niceScale([0, 1], { maxTicks: 6, bounds: "data" });
  let error = throwsCode(() => tickFormatter(scale, { unit: "" }), "SCALE_INVALID_ARGUMENT");
  assertEquals(error.context.field, "/options/unit");
  error = throwsCode(
    () => tickFormatter(scale, { si: "yes" as unknown as boolean }),
    "SCALE_INVALID_ARGUMENT",
  );
  assertEquals(error.context.field, "/options/si");
  error = throwsCode(() => tickFormatter(scale)(Number.NaN), "SCALE_INVALID_ARGUMENT");
  assertEquals(error.context, { field: "/value", expected: "a finite number", observed: "NaN" });
  error = throwsCode(
    () => tickFormatter({ min: 0, max: 1, step: 0, ticks: [] }),
    "SCALE_INVALID_ARGUMENT",
  );
  assertEquals(error.context.field, "/scale/step");
});

Deno.test("thinLabels matches the mock-up oracle", () => {
  for (const item of oracle.thinLabels) {
    const scale = niceScale(item.domain as [number, number], {
      maxTicks: item.maxTicks,
      bounds: item.bounds as NiceScaleBounds,
    });
    assertEquals([...scale.ticks], item.ticks, item.python);
    assertEquals([...thinLabels(scale, item.pixelLength, item.minGapPx)], item.labels, item.python);
  }
});

Deno.test("thinLabels keeps labels on round values and falls back to the first tick", () => {
  const scale = niceScale([0.11, 0.89], { maxTicks: 5, bounds: "data" });
  assertEquals(scale.ticks, [0.2, 0.4, 0.6, 0.8]);
  // 25.6 px per step: a 60 px gap keeps one label in 3, on multiples of 0.6.
  assertEquals(thinLabels(scale, 100, 60), [0.6]);
  // One in 5: no tick is a multiple of 1.0, so the first tick keeps its label.
  assertEquals(thinLabels(scale, 100, 110), [0.2]);
  assertEquals(thinLabels(scale, 100, 0), [0.2, 0.4, 0.6, 0.8]);
  const signed = niceScale([-1, 1], { maxTicks: 9, bounds: "data" });
  assertEquals(thinLabels(signed, 200, 40), [-1, -0.5, 0, 0.5, 1]);
  assert(Object.isFrozen(thinLabels(signed, 200, 40)));
  throwsCode(() => thinLabels(signed, 0, 10), "SCALE_INVALID_ARGUMENT");
  throwsCode(() => thinLabels(signed, 100, -1), "SCALE_INVALID_ARGUMENT");
  throwsCode(() => thinLabels({} as NiceScale, 100, 10), "SCALE_INVALID_ARGUMENT");
});

Deno.test("placeLabels matches the mock-up oracle", () => {
  for (const item of oracle.placeLabels) {
    assertEquals([...placeLabels(item.labels, item.bounds)], item.placed, item.python);
  }
});

Deno.test("placeLabels never overlaps and stays inside the band", () => {
  const random = sequence(11);
  for (let index = 0; index < 300; index++) {
    const top = Math.round(random() * 40);
    const bottom = top + 60 + Math.round(random() * 300);
    const labels = Array.from({ length: 1 + Math.floor(random() * 8) }, () => ({
      y: top - 20 + random() * (bottom - top + 40),
      height: 8 + Math.round(random() * 12),
    }));
    const total = labels.reduce((sum, label) => sum + label.height, 0);
    if (total > bottom - top) continue;
    const placed = placeLabels(labels, { top, bottom });
    assertEquals(placed.length, labels.length);
    const boxes = labels.map((label, k) => ({
      start: placed[k] - label.height / 2,
      end: placed[k] + label.height / 2,
    })).sort((a, b) => a.start - b.start);
    for (const [k, box] of boxes.entries()) {
      assert(box.start >= top - 1e-9 && box.end <= bottom + 1e-9, "inside the band");
      if (k > 0) assert(box.start >= boxes[k - 1].end - 1e-9, "no overlap");
    }
  }
});

Deno.test("placeLabels refuses labels taller than the band and malformed input", () => {
  const error = throwsCode(
    () => placeLabels([{ y: 10, height: 30 }, { y: 20, height: 30 }], { top: 0, bottom: 50 }),
    "SCALE_LABELS_OVERFLOW",
  );
  assertEquals(error.context, { observed: 60, limit: 50, unit: "px" });
  assertEquals(
    error.recovery,
    "Drop labels or reduce their heights until their total height is at most 50 px.",
  );
  assertEquals(placeLabels([], { top: 0, bottom: 0 }), []);
  let invalid = throwsCode(
    () => placeLabels([{ y: 1, height: 0 }], { top: 0, bottom: 10 }),
    "SCALE_INVALID_ARGUMENT",
  );
  assertEquals(invalid.context.field, "/labels/0/height");
  invalid = throwsCode(
    () => placeLabels([{ y: 1, height: 2 }], { top: 10, bottom: 0 }),
    "SCALE_INVALID_ARGUMENT",
  );
  assertEquals(invalid.context.field, "/bounds/bottom");
});

Deno.test("logTicks matches the mock-up oracle and refuses a domain at or below 0", () => {
  for (const item of oracle.logTicks) {
    assertEquals([...logTicks(item.domain as [number, number])], item.ticks, item.python);
  }
  assertEquals(logTicks([1e-300, 1e-298]), [1e-300, 1e-299, 1e-298]);
  for (const min of [0, -1]) {
    const error = throwsCode(() => logTicks([min, 10]), "SCALE_LOG_NON_POSITIVE");
    assertEquals(error.context, {
      field: "/domain/0",
      observed: min,
      expected: "a number greater than 0",
    });
  }
  throwsCode(() => logTicks([10, 1]), "SCALE_INVALID_DOMAIN");
});

Deno.test("symlog matches the mock-up oracle", () => {
  for (const item of oracle.symlog) {
    assertAlmostEquals(
      symlog(item.value, item.constant),
      item.result,
      1e-12 * Math.max(1, Math.abs(item.result)),
    );
  }
});

Deno.test("symlog is odd, continuous at 0 and inverted by symlogInverse", () => {
  for (const constant of [0.5, 1, 10]) {
    assertEquals(symlog(0, constant), 0);
    assertEquals(Object.is(symlog(-0, constant), 0), true);
    const slope = 1 / (constant * Math.LN10);
    for (const small of [1e-12, 1e-9, 1e-6]) {
      assertAlmostEquals(symlog(small, constant), small * slope, small * slope * 1e-5);
      assertEquals(symlog(-small, constant), -symlog(small, constant));
    }
    for (const value of [-1e6, -123.4, -1, -1e-3, 1e-3, 0.5, 2, 99, 4.2e7]) {
      assertAlmostEquals(
        symlogInverse(symlog(value, constant), constant),
        value,
        Math.abs(value) * 1e-12,
      );
      assertAlmostEquals(
        symlog(symlogInverse(value / 1e6, constant), constant),
        value / 1e6,
        1e-12 * Math.max(1, Math.abs(value / 1e6)),
      );
    }
  }
  throwsCode(() => symlog(1, 0), "SCALE_INVALID_ARGUMENT");
  throwsCode(() => symlogInverse(Number.NaN, 1), "SCALE_INVALID_ARGUMENT");
});
