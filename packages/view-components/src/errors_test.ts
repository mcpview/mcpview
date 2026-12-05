import { assert, assertEquals, assertFalse, assertThrows } from "@std/assert";
import {
  isViewComponentError,
  VIEW_COMPONENT_ERROR_CODES,
  VIEW_COMPONENT_ERROR_RECOVERY,
  ViewComponentError,
  type ViewComponentErrorContextValue,
} from "./errors.ts";

/** One context per code, with every key its recovery template interpolates. */
const SAMPLE_CONTEXTS: Record<
  typeof VIEW_COMPONENT_ERROR_CODES[number],
  Record<string, ViewComponentErrorContextValue>
> = {
  SCALE_INVALID_DOMAIN: { field: "/domain", reason: "inverted", min: 5, max: 1 },
  SCALE_DOMAIN_PRECISION: { field: "/domain", min: 1e17, max: 1e17 + 16 },
  SCALE_LOG_NON_POSITIVE: { field: "/domain/0", observed: 0, expected: "a number greater than 0" },
  SCALE_INVALID_ARGUMENT: {
    field: "/options/maxTicks",
    expected: "an integer from 3 to 100",
    observed: 1,
  },
  SCALE_LABELS_OVERFLOW: { observed: 52, limit: 40, unit: "px" },
  WIDGET_SIZE_UNSUPPORTED: { kind: "chart", observed: "large", allowed: ["small", "medium"] },
  WIDGET_KIND_MISMATCH: { observed: "table", expected: "chart" },
  WIDGET_SIZE_INVALID_ARGUMENT: {
    field: "/fill",
    expected: "one of: elastic, intrinsic",
    observed: "auto",
    allowed: ["elastic", "intrinsic"],
  },
  SURFACE_CHROME_INVALID: {
    field: "/options/chrome",
    observed: "frameless",
    allowed: ["frame", "none"],
  },
};

Deno.test("every code has exactly one non-empty recovery template", () => {
  assertEquals(
    Object.keys(VIEW_COMPONENT_ERROR_RECOVERY).toSorted(),
    [...VIEW_COMPONENT_ERROR_CODES].toSorted(),
  );
  assertEquals(new Set(VIEW_COMPONENT_ERROR_CODES).size, VIEW_COMPONENT_ERROR_CODES.length);
  for (const code of VIEW_COMPONENT_ERROR_CODES) {
    assert(/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(code), `${code} is not UPPER_SNAKE`);
    assert(VIEW_COMPONENT_ERROR_RECOVERY[code].trim().length > 0, `${code} has no recovery`);
  }
  assert(Object.isFrozen(VIEW_COMPONENT_ERROR_CODES));
  assert(Object.isFrozen(VIEW_COMPONENT_ERROR_RECOVERY));
});

Deno.test("every recovery template is filled from its documented context keys", () => {
  for (const code of VIEW_COMPONENT_ERROR_CODES) {
    const error = new ViewComponentError(code, "Detail.", SAMPLE_CONTEXTS[code]);
    assertFalse(/\{[A-Za-z]+\}/.test(error.recovery), `${code}: ${error.recovery}`);
    assertEquals(error.message, `${code}: Detail. Recovery: ${error.recovery}`);
  }
  const error = new ViewComponentError(
    "WIDGET_SIZE_UNSUPPORTED",
    "Detail.",
    SAMPLE_CONTEXTS.WIDGET_SIZE_UNSUPPORTED,
  );
  assertEquals(error.recovery, "Ask the host to place the chart widget at one of: small, medium.");
});

Deno.test("a ViewComponentError is a TypeError with code, context and recovery", () => {
  const error = new ViewComponentError(
    "SCALE_INVALID_ARGUMENT",
    "The argument /options/maxTicks is not an integer from 3 to 100.",
    SAMPLE_CONTEXTS.SCALE_INVALID_ARGUMENT,
  );
  assert(error instanceof TypeError);
  assert(error instanceof ViewComponentError);
  assertEquals(error.name, "ViewComponentError");
  assertEquals(error.code, "SCALE_INVALID_ARGUMENT");
  assertEquals(error.recovery, "Pass /options/maxTicks as an integer from 3 to 100.");
  assertEquals(JSON.parse(JSON.stringify(error)), {
    name: "ViewComponentError",
    code: "SCALE_INVALID_ARGUMENT",
    message: error.message,
    context: { field: "/options/maxTicks", expected: "an integer from 3 to 100", observed: 1 },
    recovery: "Pass /options/maxTicks as an integer from 3 to 100.",
  });
});

Deno.test("the context is a frozen copy, arrays included", () => {
  const allowed = ["small", "medium"];
  const context = { kind: "chart", observed: "large", allowed };
  const error = new ViewComponentError("WIDGET_SIZE_UNSUPPORTED", "Detail.", context);
  context.kind = "table";
  allowed.push("large");
  assertEquals(error.context.kind, "chart");
  assertEquals(error.context.allowed, ["small", "medium"]);
  assert(Object.isFrozen(error.context));
  assert(Object.isFrozen(error.context.allowed));
  assertThrows(() => {
    (error.context as Record<string, unknown>).kind = "stat";
  }, TypeError);
});

Deno.test("isViewComponentError accepts coded errors only", () => {
  assert(isViewComponentError(new ViewComponentError("SCALE_INVALID_DOMAIN", "D.", {})));
  assertFalse(isViewComponentError(new TypeError("plain")));
  assertFalse(isViewComponentError(new RangeError("plain")));
  assertFalse(isViewComponentError({ name: "ViewComponentError", code: "SCALE_INVALID_DOMAIN" }));
  assertFalse(isViewComponentError(null));
  assertFalse(isViewComponentError("SCALE_INVALID_DOMAIN"));

  // An error from another copy of the module (two installed versions) is still recognized...
  const foreign = Object.assign(new TypeError("SCALE_INVALID_DOMAIN: D."), {
    code: "SCALE_INVALID_DOMAIN",
    context: Object.freeze({}),
    recovery: "Pass the domain as [min, max].",
  });
  Object.defineProperty(foreign, "name", { value: "ViewComponentError" });
  assert(isViewComponentError(foreign));
  // ...but not one with an unknown code.
  const unknown = Object.assign(new TypeError("X"), {
    code: "SOMETHING_ELSE",
    context: {},
    recovery: "R.",
  });
  Object.defineProperty(unknown, "name", { value: "ViewComponentError" });
  assertFalse(isViewComponentError(unknown));
});
