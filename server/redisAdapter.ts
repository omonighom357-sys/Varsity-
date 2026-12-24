import crypto from 'crypto';
import { Redis } from 'ioredis';

export interface RedisHealth {
  configured: boolean;
  driverInstalled: true;
  connected: boolean;
  latencyMs: number | null;
  lastError: string | null;
  blocker: string | null;
}

export interface RedisRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryMs = window
  if oldest[2] then
    retryMs = math.max(1000, (tonumber(oldest[2]) + window) - now)
  end
  return {0, 0, retryMs}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, math.max(0, limit - count - 1), window}
`;

export interface MinimalRedisClient {
  status?: string;
  ping(): Promise<string>;
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
  publish?(channel: string, message: string): Promise<number>;
  psubscribe?(pattern: string): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  zadd?(key: string, score: number | string, member: string): Promise<number | string>;
  zrem?(key: string, member: string): Promise<number>;
  zremrangebyscore?(key: string, min: number | string, max: number | string): Promise<number>;
  zcard?(key: string): Promise<number>;
  expire?(key: string, seconds: number): Promise<number>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

const LIVE_CHANNEL_PREFIX = 've:live:events:';

export class RedisSharedAdapter {
  private client: MinimalRedisClient | null = null;
  private subscriber: MinimalRedisClient | null = null;
  private connected = false;
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;
  private readonly injectedClient?: MinimalRedisClient;

  constructor(customClient?: MinimalRedisClient) {
    this.injectedClient = customClient;
  }

  isConnected(): boolean {
    return this.connected && Boolean(this.client);
  }

  getClient(): MinimalRedisClient | null {
    return this.connected ? this.client : null;
  }

  getHealth(env: NodeJS.ProcessEnv = process.env): RedisHealth {
    const redisUrl = env.REDIS_URL?.trim() || '';
    const configured = /^rediss?:\/\//i.test(redisUrl) || Boolean(this.injectedClient);
    return {
      configured,
      driverInstalled: true,
      connected: this.isConnected(),
      latencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      blocker: !configured
        ? 'REDIS_URL is not configured.'
        : !this.isConnected()
          ? this.lastError || 'Redis connection has not been established.'
          : null,
    };
  }

  async connect(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
    const redisUrl = env.REDIS_URL?.trim() || '';
    if (!this.injectedClient && !/^rediss?:\/\//i.test(redisUrl)) {
      this.connected = false;
      this.lastError = 'REDIS_URL is not configured or does not use redis:// / rediss://.';
      return false;
    }

    try {
      if (!this.client) {
        if (this.injectedClient) {
          this.client = this.injectedClient;
        } else {
          const instance = new Redis(redisUrl, {
            lazyConnect: true,
            maxRetriesPerRequest: 2,
            connectTimeout: 5_000,
            enableReadyCheck: true,
          });
          instance.on('error', (err: Error) => {
            this.lastError = err.message;
            this.connected = false;
          });
          await instance.connect();
          this.client = instance as unknown as MinimalRedisClient;
        }
      }

      const start = Date.now();
      const pong = await this.client.ping();
      if (pong !== 'PONG') {
        throw new Error(`Unexpected Redis PING response: ${pong}`);
      }
      this.lastLatencyMs = Date.now() - start;
      this.connected = true;
      this.lastError = null;
      return true;
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : 'Redis connection failed.';
      return false;
    }
  }

  async checkSlidingWindowRateLimit(
    key: string,
    windowMs: number,
    maxRequests: number,
    nowMs = Date.now(),
  ): Promise<RedisRateLimitResult> {
    if (!this.client || !this.connected) {
      throw new Error('Redis client is not connected.');
    }
    const member = `${nowMs}:${crypto.randomBytes(4).toString('hex')}`;
    const raw = (await this.client.eval(
      SLIDING_WINDOW_LUA,
      1,
      `ve:rl:${key}`,
      nowMs,
      windowMs,
      maxRequests,
      member,
    )) as [number, number, number];

    return {
      allowed: Number(raw[0]) === 1,
      remaining: Math.max(0, Number(raw[1]) || 0),
      retryAfterMs: Math.max(1000, Number(raw[2]) || windowMs),
    };
  }

  async recordLiveViewerHeartbeat(
    sessionId: string,
    userId: string,
    nowMs = Date.now(),
    activeWindowMs = 90_000,
  ): Promise<number | null> {
    if (!this.client || !this.connected || !this.client.zadd || !this.client.zremrangebyscore || !this.client.zcard) {
      return null;
    }
    const key = `ve:live:viewers:${sessionId}`;
    await this.client.zadd(key, nowMs, userId);
    await this.client.zremrangebyscore(key, '-inf', nowMs - activeWindowMs);
    if (this.client.expire) {
      await this.client.expire(key, Math.ceil(activeWindowMs / 1000) * 4);
    }
    return this.client.zcard(key);
  }

  async removeLiveViewer(sessionId: string, userId: string): Promise<void> {
    if (!this.client || !this.connected || !this.client.zrem) return;
    await this.client.zrem(`ve:live:viewers:${sessionId}`, userId).catch(() => {});
  }

  async countActiveViewers(sessionId: string, nowMs = Date.now(), activeWindowMs = 90_000): Promise<number | null> {
    if (!this.client || !this.connected || !this.client.zremrangebyscore || !this.client.zcard) {
      return null;
    }
    const key = `ve:live:viewers:${sessionId}`;
    await this.client.zremrangebyscore(key, '-inf', nowMs - activeWindowMs);
    return this.client.zcard(key);
  }

  async publishLiveEvent(sessionId: string, event: string, data: unknown): Promise<boolean> {
    if (!this.client || !this.connected || !this.client.publish) return false;
    try {
      await this.client.publish(
        `${LIVE_CHANNEL_PREFIX}${sessionId}`,
        JSON.stringify({ sessionId, event, data }),
      );
      return true;
    } catch {
      return false;
    }
  }

  async subscribeToLiveEvents(
    onEvent: (sessionId: string, event: string, data: unknown) => void,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<boolean> {
    const redisUrl = env.REDIS_URL?.trim() || '';
    if (!/^rediss?:\/\//i.test(redisUrl) || !this.connected) return false;
    if (this.subscriber) return true;

    try {
      const sub = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: null,
        connectTimeout: 5_000,
      });
      await sub.connect();
      sub.on('pmessage', (_pattern: string, channel: string, rawMsg: string) => {
        if (!channel.startsWith(LIVE_CHANNEL_PREFIX)) return;
        try {
          const parsed = JSON.parse(rawMsg) as { sessionId: string; event: string; data: unknown };
          if (parsed?.sessionId && parsed?.event) {
            onEvent(parsed.sessionId, parsed.event, parsed.data);
          }
        } catch {
          // ignore malformed pubsub frame
        }
      });
      await sub.psubscribe(`${LIVE_CHANNEL_PREFIX}*`);
      this.subscriber = sub as unknown as MinimalRedisClient;
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.subscriber?.quit) await this.subscriber.quit().catch(() => {});
    if (this.client?.quit) await this.client.quit().catch(() => {});
    this.subscriber = null;
    this.client = null;
    this.connected = false;
  }
}

export const defaultRedisAdapter = new RedisSharedAdapter();
