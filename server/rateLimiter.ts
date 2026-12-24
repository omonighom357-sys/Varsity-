import type express from 'express';
import { getActiveRedisAdapter } from './durableStore.ts';
import type { RedisSharedAdapter } from './redisAdapter.ts';

interface Bucket {
  timestamps: number[];
}

export interface RateLimitRule {
  name: string;
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
  redisAdapter?: RedisSharedAdapter;
  failClosedWithoutRedis?: boolean;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;
let lastPruneMs = 0;

function pruneExpired(nowMs: number, maxWindowMs: number): void {
  if (nowMs - lastPruneMs < 30_000 && buckets.size < MAX_BUCKETS) return;
  lastPruneMs = nowMs;
  for (const [key, bucket] of buckets.entries()) {
    const kept = bucket.timestamps.filter((t) => nowMs - t < maxWindowMs);
    if (kept.length === 0) {
      buckets.delete(key);
    } else {
      bucket.timestamps = kept;
    }
  }
  if (buckets.size > MAX_BUCKETS) {
    const oldest = Array.from(buckets.keys()).slice(0, buckets.size - MAX_BUCKETS);
    for (const k of oldest) buckets.delete(k);
  }
}

export function resolveClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.socket?.remoteAddress || req.ip || 'unknown').slice(0, 64);
}

/**
 * Distributed-ready sliding-window rate limiter.
 * Uses Redis atomic sorted-set Lua script across instances whenever Redis is connected,
 * falling back to single-instance memory buckets only when Redis is unconfigured (unless failClosedWithoutRedis is true).
 */
export function createRateLimiter(rule: RateLimitRule): express.RequestHandler {
  return async (req, res, next) => {
    const nowMs = Date.now();
    const ip = resolveClientIp(req);
    const key = `${rule.keyPrefix || rule.name}:${ip}`;
    const resetSec = Math.ceil((nowMs + rule.windowMs) / 1000);
    const redis = rule.redisAdapter ?? getActiveRedisAdapter();

    if (redis.isConnected()) {
      try {
        const result = await redis.checkSlidingWindowRateLimit(
          key,
          rule.windowMs,
          rule.maxRequests,
          nowMs,
        );
        res.setHeader('X-RateLimit-Limit', String(rule.maxRequests));
        res.setHeader('X-RateLimit-Remaining', String(result.remaining));
        res.setHeader('X-RateLimit-Reset', String(resetSec));
        res.setHeader('X-RateLimit-Store', 'redis');

        if (!result.allowed) {
          const retryAfterSec = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
          res.setHeader('Retry-After', String(retryAfterSec));
          return res.status(429).json({
            error: 'Too many requests. Please wait a moment and try again.',
            retryAfterSeconds: retryAfterSec,
          });
        }
        return next();
      } catch {
        if (rule.failClosedWithoutRedis) {
          return res.status(503).json({
            error: 'Rate-limiting backend unavailable. Please try again shortly.',
          });
        }
      }
    } else if (rule.failClosedWithoutRedis) {
      return res.status(503).json({
        error: 'Distributed rate-limiting store (Redis) is required and unavailable.',
      });
    }

    // Single-instance sliding-window fallback
    pruneExpired(nowMs, Math.max(rule.windowMs, 60_000));
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      buckets.set(key, bucket);
    }

    const windowStart = nowMs - rule.windowMs;
    bucket.timestamps = bucket.timestamps.filter((t) => t > windowStart);

    const remaining = Math.max(0, rule.maxRequests - bucket.timestamps.length - 1);
    res.setHeader('X-RateLimit-Limit', String(rule.maxRequests));
    res.setHeader(
      'X-RateLimit-Remaining',
      String(bucket.timestamps.length >= rule.maxRequests ? 0 : remaining),
    );
    res.setHeader('X-RateLimit-Reset', String(resetSec));
    res.setHeader('X-RateLimit-Store', 'memory');

    if (bucket.timestamps.length >= rule.maxRequests) {
      const oldestInWindow = bucket.timestamps[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + rule.windowMs - nowMs) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSeconds: retryAfterSec,
      });
    }

    bucket.timestamps.push(nowMs);
    return next();
  };
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
  lastPruneMs = 0;
}
