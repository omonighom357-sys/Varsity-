import type express from 'express';

interface Bucket {
  timestamps: number[];
}

export interface RateLimitRule {
  name: string;
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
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
 * Single-instance sliding-window rate limiter.
 * Sets standard X-RateLimit-* and Retry-After headers.
 * Multi-instance production deployments must swap this backing store for Redis.
 */
export function createRateLimiter(rule: RateLimitRule): express.RequestHandler {
  return (req, res, next) => {
    const nowMs = Date.now();
    pruneExpired(nowMs, Math.max(rule.windowMs, 60_000));

    const ip = resolveClientIp(req);
    const key = `${rule.keyPrefix || rule.name}:${ip}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      buckets.set(key, bucket);
    }

    const windowStart = nowMs - rule.windowMs;
    bucket.timestamps = bucket.timestamps.filter((t) => t > windowStart);

    const remaining = Math.max(0, rule.maxRequests - bucket.timestamps.length - 1);
    const resetSec = Math.ceil((nowMs + rule.windowMs) / 1000);
    res.setHeader('X-RateLimit-Limit', String(rule.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(bucket.timestamps.length >= rule.maxRequests ? 0 : remaining));
    res.setHeader('X-RateLimit-Reset', String(resetSec));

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
