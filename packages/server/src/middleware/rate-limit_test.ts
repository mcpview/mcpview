// deno-lint-ignore-file require-await
/**
 * Unit tests for the rate limiting middleware.
 *
 * A refused call throws RATE_LIMITED (contract mcpview.tool-error/1). The
 * limiter key, often a client identifier, never enters the error.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  isToolError,
  RESERVED_TOOL_ERRORS,
  toolErrorResult,
} from "@mcpview/contracts";
import { RateLimiter } from "../concurrency/rate-limiter.ts";
import { createRateLimitMiddleware } from "./rate-limit.ts";
import type { MiddlewareContext } from "./types.ts";

const SENTINEL_KEY = "SENTINEL-client-7f3a@10.0.0.9";

/** Another client takes every slot the moment it opens. */
class ContendedRateLimiter extends RateLimiter {
  override checkLimit(key: string): boolean {
    super.checkLimit(key);
    return super.checkLimit(key);
  }
}

function context(): MiddlewareContext {
  return { toolName: "render_still", args: { width: 10 } };
}

function assertKeyAbsent(error: unknown): void {
  assert(isToolError(error));
  const surfaces = [
    error.message,
    error.recovery,
    String(error),
    JSON.stringify(error),
    JSON.stringify(toolErrorResult("render_still", error)),
  ];
  for (const surface of surfaces) {
    assertEquals(surface.includes("SENTINEL"), false, surface);
    assertEquals(surface.includes("10.0.0.9"), false, surface);
  }
}

Deno.test("rate limit middleware - reject mode throws RATE_LIMITED limit_exceeded", async () => {
  const options = {
    maxRequests: 1,
    windowMs: 1000,
    onLimitExceeded: "reject" as const,
    keyExtractor: () => SENTINEL_KEY,
  };
  const middleware = createRateLimitMiddleware(
    new RateLimiter(options),
    options,
  );
  let calls = 0;
  const next = async () => {
    calls++;
    return "ok";
  };

  assertEquals(await middleware(context(), next), "ok");
  const error = await assertRejects(() => middleware(context(), next));

  assert(isToolError(error), `expected a ToolError, got ${String(error)}`);
  assertEquals(calls, 1);
  assertEquals(error.code, "RATE_LIMITED");
  assertEquals(
    error.message,
    "The rate limit of 1 request per 1000 ms is exceeded.",
  );
  const { retryAfterMs, ...facts } = error.context;
  assertEquals(facts, { reason: "limit_exceeded", limit: 1, unit: "requests" });
  assert(
    typeof retryAfterMs === "number" && retryAfterMs > 0 &&
      retryAfterMs <= 1000,
    `retryAfterMs out of (0, 1000]: ${retryAfterMs}`,
  );
  assertEquals(
    error.recovery,
    RESERVED_TOOL_ERRORS.RATE_LIMITED.recovery(error.context),
  );
  assertEquals(error.retryable, true);
  assertEquals(error.effects, "none");
  assertKeyAbsent(error);
});

Deno.test("rate limit middleware - wait mode throws RATE_LIMITED wait_timeout", async () => {
  const options = {
    maxRequests: 1,
    windowMs: 50,
    onLimitExceeded: "wait" as const,
    keyExtractor: () => SENTINEL_KEY,
  };
  const middleware = createRateLimitMiddleware(
    new ContendedRateLimiter(options),
    options,
  );
  let calls = 0;

  const error = await assertRejects(() =>
    middleware(context(), async () => {
      calls++;
      return "ok";
    })
  );

  assert(isToolError(error), `expected a ToolError, got ${String(error)}`);
  assertEquals(calls, 0);
  assertEquals(error.code, "RATE_LIMITED");
  const { retryAfterMs, ...facts } = error.context;
  assertEquals(facts, { reason: "wait_timeout", limit: 1, unit: "requests" });
  assert(
    typeof retryAfterMs === "number" && retryAfterMs > 0 && retryAfterMs <= 50,
    `retryAfterMs out of (0, 50]: ${retryAfterMs}`,
  );
  assertKeyAbsent(error);
});

Deno.test("rate limit middleware - the default key stays out of the error too", async () => {
  const options = {
    maxRequests: 1,
    windowMs: 1000,
    onLimitExceeded: "reject" as const,
  };
  const middleware = createRateLimitMiddleware(
    new RateLimiter(options),
    options,
  );

  await middleware(context(), async () => "ok");
  const error = await assertRejects(() =>
    middleware(context(), async () => "ok")
  );
  assert(isToolError(error));
  assertEquals(
    JSON.stringify(toolErrorResult("render_still", error)).includes("default"),
    false,
  );
});
