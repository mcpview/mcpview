/**
 * Rate Limiter
 *
 * Sliding window rate limiter for per-client request throttling.
 * Prevents server overload by limiting requests per time window.
 *
 * @module lib/server/rate-limiter
 */

import {
  defineToolErrorCatalog,
  RESERVED_TOOL_ERRORS,
  type ToolError,
} from "@mcpview/contracts";

/** The reserved code this module emits, with the reserved spec itself. */
const RATE_LIMIT_ERRORS = defineToolErrorCatalog({
  RATE_LIMITED: RESERVED_TOOL_ERRORS.RATE_LIMITED,
});

/**
 * Closed list of `RATE_LIMITED` reasons:
 * - `limit_exceeded`: the call was refused at once (`onLimitExceeded: "reject"`);
 * - `wait_timeout`: no slot opened within the wait of {@linkcode RateLimiter.waitForSlot}.
 */
export type RateLimitedReason = "limit_exceeded" | "wait_timeout";

/** Facts of one refused call. The limiter key is not one of them. */
export interface RateLimitedFacts {
  /** Why the call was refused. */
  readonly reason: RateLimitedReason;
  /** Milliseconds until the next slot opens, from `getTimeUntilSlot`. */
  readonly retryAfterMs: number;
  /** Requests allowed per window. Becomes `context.limit`. */
  readonly maxRequests: number;
  /** Window length in milliseconds, also the wait of `waitForSlot`. Used in the message only. */
  readonly windowMs: number;
}

/**
 * `RATE_LIMITED` for a refused call. The context is
 * `{ reason, retryAfterMs, limit: maxRequests, unit: "requests" }`. Recovery,
 * `retryable: true` and `effects: "none"` come from the reserved spec.
 *
 * The limiter key (a client identifier) never enters the error. `retryAfterMs`
 * is at least 1: the call was refused, so the next slot was not open when the
 * limiter checked, and a clock tick between that check and the read of the
 * remaining time can give 0. A non-finite `retryAfterMs` (a limiter with
 * `maxRequests: 0`) throws a `TypeError` from the `ToolError` constructor.
 */
export function rateLimitedError(
  facts: RateLimitedFacts,
): ToolError<"RATE_LIMITED"> {
  const { reason, maxRequests, windowMs } = facts;
  const noun = maxRequests === 1 ? "request" : "requests";
  const rate = `${maxRequests} ${noun} per ${windowMs} ms`;
  const message = reason === "limit_exceeded"
    ? `The rate limit of ${rate} is exceeded.`
    : `No free slot opened within ${windowMs} ms under the rate limit of ${rate}.`;
  return RATE_LIMIT_ERRORS.create("RATE_LIMITED", message, {
    reason,
    retryAfterMs: Math.max(1, facts.retryAfterMs),
    limit: maxRequests,
    unit: "requests",
  });
}

/**
 * Sliding window rate limiter
 *
 * Features:
 * - Per-key rate limiting (client ID, IP, etc.)
 * - Sliding window for smooth rate enforcement
 * - Automatic cleanup of old timestamps
 * - Backoff waiting when limit exceeded
 *
 * @example
 * ```typescript
 * const limiter = new RateLimiter({ maxRequests: 100, windowMs: 60000 });
 *
 * if (await limiter.checkLimit("client-123")) {
 *   // Execute request
 * } else {
 *   // Rate limited
 * }
 * ```
 */
export class RateLimiter {
  private requestCounts = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private operationsSinceLastPurge = 0;
  private static readonly PURGE_EVERY_N_OPS = 1000;

  constructor(options: { maxRequests: number; windowMs: number }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
  }

  /**
   * Check if request is allowed for the given key
   *
   * @param key - Identifier (client ID, IP, etc.)
   * @returns true if allowed, false if rate limited
   */
  checkLimit(key: string): boolean {
    const now = Date.now();
    const requests = this.requestCounts.get(key) || [];

    // Remove old requests outside the sliding window
    const validRequests = requests.filter((time) => now - time < this.windowMs);

    if (validRequests.length === 0) {
      // No active requests for this key — remove from map to prevent unbounded growth
      this.requestCounts.delete(key);
    }

    if (validRequests.length >= this.maxRequests) {
      // Update with cleaned list
      this.requestCounts.set(key, validRequests);
      return false;
    }

    // Add current request timestamp
    validRequests.push(now);
    this.requestCounts.set(key, validRequests);

    // Periodic full purge to catch keys that haven't been checked recently
    this.operationsSinceLastPurge++;
    if (this.operationsSinceLastPurge >= RateLimiter.PURGE_EVERY_N_OPS) {
      this.purgeExpiredKeys();
    }

    return true;
  }

  /**
   * Remove all keys with no active requests in the current window.
   * Called automatically every PURGE_EVERY_N_OPS operations.
   */
  purgeExpiredKeys(): number {
    const now = Date.now();
    let purged = 0;
    for (const [key, requests] of this.requestCounts) {
      const active = requests.filter((time) => now - time < this.windowMs);
      if (active.length === 0) {
        this.requestCounts.delete(key);
        purged++;
      } else {
        this.requestCounts.set(key, active);
      }
    }
    this.operationsSinceLastPurge = 0;
    return purged;
  }

  /**
   * Wait until request slot is available (with exponential backoff)
   *
   * @param key - Identifier (client ID, IP, etc.)
   * @throws {ToolError} `RATE_LIMITED` (`reason: "wait_timeout"`) when no slot
   *   opened within `windowMs`. The error does not contain `key`.
   */
  async waitForSlot(key: string): Promise<void> {
    let retries = 0;
    const baseDelay = 100;
    const maxWaitMs = this.windowMs;
    const startTime = Date.now();

    while (!this.checkLimit(key)) {
      if (Date.now() - startTime >= maxWaitMs) {
        throw rateLimitedError({
          reason: "wait_timeout",
          retryAfterMs: this.getTimeUntilSlot(key),
          maxRequests: this.maxRequests,
          windowMs: this.windowMs,
        });
      }
      // Exponential backoff: 100ms, 200ms, 400ms, 800ms, cap at 1000ms
      const delay = Math.min(baseDelay * Math.pow(2, retries), 1000);
      await new Promise((resolve) => setTimeout(resolve, delay));
      retries++;
    }
  }

  /**
   * Get current request count for a key
   */
  getCurrentCount(key: string): number {
    const now = Date.now();
    const requests = this.requestCounts.get(key) || [];
    return requests.filter((time) => now - time < this.windowMs).length;
  }

  /**
   * Get remaining requests for a key
   */
  getRemainingRequests(key: string): number {
    return Math.max(0, this.maxRequests - this.getCurrentCount(key));
  }

  /**
   * Get time until next slot is available (in ms)
   * Returns 0 if a slot is available now
   */
  getTimeUntilSlot(key: string): number {
    const now = Date.now();
    const requests = this.requestCounts.get(key) || [];
    const validRequests = requests.filter((time) => now - time < this.windowMs);

    if (validRequests.length < this.maxRequests) {
      return 0;
    }

    // Find oldest request in window - when it expires, a slot opens
    const oldest = Math.min(...validRequests);
    return Math.max(0, oldest + this.windowMs - now);
  }

  /**
   * Clear rate limit history for a key
   */
  clear(key: string): void {
    this.requestCounts.delete(key);
  }

  /**
   * Clear all rate limit history
   */
  clearAll(): void {
    this.requestCounts.clear();
  }

  /**
   * Get metrics for monitoring
   */
  getMetrics(): { keys: number; totalRequests: number } {
    let totalRequests = 0;
    const now = Date.now();

    for (const requests of this.requestCounts.values()) {
      totalRequests += requests.filter((time) =>
        now - time < this.windowMs
      ).length;
    }

    return {
      keys: this.requestCounts.size,
      totalRequests,
    };
  }
}
