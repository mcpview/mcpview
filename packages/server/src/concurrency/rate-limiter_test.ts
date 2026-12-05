/**
 * Unit tests for RateLimiter
 *
 * Tests the sliding window rate limiter for per-client request throttling.
 */

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  isToolError,
  readToolError,
  RESERVED_TOOL_ERRORS,
  toolErrorPayload,
  toolErrorResult,
} from "@mcpview/contracts";
import { rateLimitedError, RateLimiter } from "./rate-limiter.ts";

/**
 * A limiter where another client takes every slot the moment it opens, so a
 * waiting caller never gets one. It drives the wait timeout without a fake
 * clock.
 */
class ContendedRateLimiter extends RateLimiter {
  override checkLimit(key: string): boolean {
    super.checkLimit(key);
    return super.checkLimit(key);
  }
}

Deno.test("RateLimiter - checkLimit returns true when under limit", () => {
  const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 });

  const result = limiter.checkLimit("client-1");

  assertEquals(result, true);
  assertEquals(limiter.getCurrentCount("client-1"), 1);
});

Deno.test("RateLimiter - checkLimit returns false when limit reached", () => {
  const limiter = new RateLimiter({ maxRequests: 3, windowMs: 1000 });

  // Consume all slots
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);

  // Should now be rate limited
  assertEquals(limiter.checkLimit("client-1"), false);
  assertEquals(limiter.getCurrentCount("client-1"), 3);
});

Deno.test("RateLimiter - resets after window expires", async () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 50 });

  // Exhaust the limit
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), false);

  // Wait for window to expire
  await new Promise((resolve) => setTimeout(resolve, 60));

  // Should be allowed again
  assertEquals(limiter.checkLimit("client-1"), true);
});

Deno.test("RateLimiter - different keys have independent limits", () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 });

  // Exhaust limit for client-1
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), false);

  // client-2 should still be allowed
  assertEquals(limiter.checkLimit("client-2"), true);
  assertEquals(limiter.checkLimit("client-2"), true);
  assertEquals(limiter.checkLimit("client-2"), false);
});

Deno.test("RateLimiter - getCurrentCount returns valid request count", () => {
  const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 });

  assertEquals(limiter.getCurrentCount("client-1"), 0);

  limiter.checkLimit("client-1");
  assertEquals(limiter.getCurrentCount("client-1"), 1);

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  assertEquals(limiter.getCurrentCount("client-1"), 3);
});

Deno.test("RateLimiter - getRemainingRequests returns correct value", () => {
  const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 });

  assertEquals(limiter.getRemainingRequests("client-1"), 5);

  limiter.checkLimit("client-1");
  assertEquals(limiter.getRemainingRequests("client-1"), 4);

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  assertEquals(limiter.getRemainingRequests("client-1"), 2);

  // Exhaust remaining
  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  assertEquals(limiter.getRemainingRequests("client-1"), 0);

  // Should not go negative
  limiter.checkLimit("client-1"); // This is rejected
  assertEquals(limiter.getRemainingRequests("client-1"), 0);
});

Deno.test("RateLimiter - getTimeUntilSlot returns 0 when slot available", () => {
  const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 });

  assertEquals(limiter.getTimeUntilSlot("client-1"), 0);

  limiter.checkLimit("client-1");
  assertEquals(limiter.getTimeUntilSlot("client-1"), 0);
});

Deno.test("RateLimiter - getTimeUntilSlot returns positive when at limit", () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 });

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");

  const timeUntilSlot = limiter.getTimeUntilSlot("client-1");

  // Should be positive and less than window
  assert(timeUntilSlot > 0);
  assert(timeUntilSlot <= 1000);
});

Deno.test("RateLimiter - clear removes history for specific key", () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 });

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  limiter.checkLimit("client-2");

  assertEquals(limiter.getCurrentCount("client-1"), 2);
  assertEquals(limiter.getCurrentCount("client-2"), 1);

  limiter.clear("client-1");

  assertEquals(limiter.getCurrentCount("client-1"), 0);
  assertEquals(limiter.getCurrentCount("client-2"), 1);
});

Deno.test("RateLimiter - clearAll removes all history", () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 });

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  limiter.checkLimit("client-2");
  limiter.checkLimit("client-3");

  limiter.clearAll();

  assertEquals(limiter.getCurrentCount("client-1"), 0);
  assertEquals(limiter.getCurrentCount("client-2"), 0);
  assertEquals(limiter.getCurrentCount("client-3"), 0);
});

Deno.test("RateLimiter - getMetrics returns correct counts", () => {
  const limiter = new RateLimiter({ maxRequests: 10, windowMs: 1000 });

  let metrics = limiter.getMetrics();
  assertEquals(metrics.keys, 0);
  assertEquals(metrics.totalRequests, 0);

  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");
  limiter.checkLimit("client-2");

  metrics = limiter.getMetrics();
  assertEquals(metrics.keys, 2);
  assertEquals(metrics.totalRequests, 3);
});

Deno.test("RateLimiter - waitForSlot waits until slot available", async () => {
  const limiter = new RateLimiter({ maxRequests: 1, windowMs: 50 });

  // Consume the only slot
  limiter.checkLimit("client-1");

  const startTime = Date.now();

  // This should wait until the window expires
  await limiter.waitForSlot("client-1");

  const elapsed = Date.now() - startTime;

  // Should have waited at least some time for backoff
  assert(elapsed >= 50, `Expected elapsed >= 50ms, got ${elapsed}ms`);
});

Deno.test("RateLimiter - waitForSlot returns immediately when slot available", async () => {
  const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 });

  const startTime = Date.now();

  await limiter.waitForSlot("client-1");

  const elapsed = Date.now() - startTime;

  // Should return almost immediately (less than 50ms)
  assert(elapsed < 50, `Expected elapsed < 50ms, got ${elapsed}ms`);
});

Deno.test("RateLimiter - sliding window cleans old timestamps", async () => {
  const limiter = new RateLimiter({ maxRequests: 3, windowMs: 50 });

  // Make initial requests
  limiter.checkLimit("client-1");
  limiter.checkLimit("client-1");

  // Wait for them to expire
  await new Promise((resolve) => setTimeout(resolve, 60));

  // Make new requests - old ones should be cleaned
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), true);
  assertEquals(limiter.checkLimit("client-1"), false);

  // Count should be 3 (only the new requests within window)
  assertEquals(limiter.getCurrentCount("client-1"), 3);
});

// ==============================================
// RATE_LIMITED (contract mcpview.tool-error/1)
// ==============================================

const SENTINEL_KEY = "SENTINEL-client-7f3a@10.0.0.9";

Deno.test("RateLimiter - waitForSlot throws RATE_LIMITED wait_timeout when no slot opens", async () => {
  const limiter = new ContendedRateLimiter({ maxRequests: 1, windowMs: 50 });

  const error = await assertRejects(() => limiter.waitForSlot(SENTINEL_KEY));
  assert(isToolError(error), `expected a ToolError, got ${String(error)}`);
  assertEquals(error.code, "RATE_LIMITED");
  assertEquals(
    error.message,
    "No free slot opened within 50 ms under the rate limit of 1 request per 50 ms.",
  );
  const { retryAfterMs, ...facts } = error.context;
  assertEquals(facts, { reason: "wait_timeout", limit: 1, unit: "requests" });
  // retryAfterMs depends on the clock: bound it, do not compare it.
  assert(
    typeof retryAfterMs === "number" && retryAfterMs > 0 && retryAfterMs <= 50,
    `retryAfterMs out of (0, 50]: ${retryAfterMs}`,
  );
  assertEquals(error.recovery, "Call again after retryAfterMs milliseconds.");
  assertEquals(
    error.recovery,
    RESERVED_TOOL_ERRORS.RATE_LIMITED.recovery(error.context),
  );
  assertEquals(error.retryable, true);
  assertEquals(error.effects, "none");
});

Deno.test("RateLimiter - the wait_timeout error never contains the limiter key", async () => {
  const limiter = new ContendedRateLimiter({ maxRequests: 1, windowMs: 50 });

  const error = await assertRejects(() => limiter.waitForSlot(SENTINEL_KEY));
  assert(isToolError(error));
  const surfaces = [
    error.message,
    error.recovery,
    String(error),
    JSON.stringify(error),
    JSON.stringify(toolErrorResult("tool", error)),
  ];
  for (const surface of surfaces) {
    assertEquals(surface.includes("SENTINEL"), false, surface);
    assertEquals(surface.includes("10.0.0.9"), false, surface);
  }
  assertEquals(
    readToolError(toolErrorResult("tool", error))?.code,
    "RATE_LIMITED",
  );
});

Deno.test("rateLimitedError - limit_exceeded states the configured limit", () => {
  const error = rateLimitedError({
    reason: "limit_exceeded",
    retryAfterMs: 400,
    maxRequests: 5,
    windowMs: 1000,
  });

  assertEquals(error.code, "RATE_LIMITED");
  assertEquals(
    error.message,
    "The rate limit of 5 requests per 1000 ms is exceeded.",
  );
  assertEquals(error.context, {
    reason: "limit_exceeded",
    retryAfterMs: 400,
    limit: 5,
    unit: "requests",
  });
  assertEquals(toolErrorPayload("tool", error).recovery, error.recovery);
});

Deno.test("rateLimitedError - retryAfterMs is at least 1 ms", () => {
  // The call was refused, so the next slot was not open when the limiter
  // checked. A clock tick between the check and the read of the remaining
  // time can give 0; the error still asks for a wait.
  const error = rateLimitedError({
    reason: "limit_exceeded",
    retryAfterMs: 0,
    maxRequests: 1,
    windowMs: 1000,
  });
  assertEquals(error.context.retryAfterMs, 1);
});

Deno.test("rateLimitedError - a non-finite retryAfterMs is a defect", () => {
  // maxRequests 0 makes getTimeUntilSlot return Infinity: no slot ever opens.
  assertThrows(
    () =>
      rateLimitedError({
        reason: "limit_exceeded",
        retryAfterMs: Number.POSITIVE_INFINITY,
        maxRequests: 0,
        windowMs: 1000,
      }),
    TypeError,
  );
});
