/**
 * Rate limiting middleware.
 *
 * Extracted from McpApp's inline rate limit logic.
 *
 * @module lib/server/middleware/rate-limit
 */

import {
  rateLimitedError,
  type RateLimiter,
} from "../concurrency/rate-limiter.ts";
import type { RateLimitOptions } from "../types.ts";
import type { Middleware } from "./types.ts";

/**
 * Create a rate limiting middleware.
 *
 * Behavior depends on `options.onLimitExceeded`:
 * - `'reject'`: throws `RATE_LIMITED` (`reason: "limit_exceeded"`) at once
 *   when the limit is exceeded, with `retryAfterMs`, `limit` (=
 *   `options.maxRequests`) and `unit: "requests"`;
 * - `'wait'` (default): waits with backoff until a slot is available, and
 *   throws `RATE_LIMITED` (`reason: "wait_timeout"`) when none opens within
 *   `windowMs`.
 *
 * The limiter key returned by `options.keyExtractor` (or `"default"`) is never
 * part of the error.
 *
 * @param limiter - RateLimiter instance
 * @param options - Rate limit configuration
 */
export function createRateLimitMiddleware(
  limiter: RateLimiter,
  options: RateLimitOptions,
): Middleware {
  return async (ctx, next) => {
    const key =
      options.keyExtractor?.({ toolName: ctx.toolName, args: ctx.args }) ??
        "default";

    if (options.onLimitExceeded === "reject") {
      if (!limiter.checkLimit(key)) {
        throw rateLimitedError({
          reason: "limit_exceeded",
          retryAfterMs: limiter.getTimeUntilSlot(key),
          maxRequests: options.maxRequests,
          windowMs: options.windowMs,
        });
      }
    } else {
      await limiter.waitForSlot(key);
    }

    return next();
  };
}
