/**
 * Shared durable infrastructure boundary for VARSITY EDGE.
 *
 * Defines the versioned envelope, migration pipeline, optimistic concurrency
 * contract, and outage circuit-breaker shared by all server stores.
 *
 * External PostgreSQL/Redis adapters fail closed until real credentials AND
 * runtime drivers are provisioned. They NEVER simulate a connected database.
 */

export const STORE_SCHEMA_VERSION = 2;

export interface VersionedStoreEnvelope<T> {
  schemaVersion: number;
  revision: number;
  updatedAt: string;
  data: T;
}

export interface ExternalAdapterStatus {
  name: 'postgresql' | 'redis' | 'firestore_admin';
  configured: boolean;
  connected: boolean;
  driverInstalled: boolean;
  blocker: string | null;
}

export interface SharedStoreDiagnostics {
  schemaVersion: number;
  adapter: 'local_atomic_json' | 'memory_fallback';
  multiInstanceReady: false;
  outageActive: boolean;
  lastErrorAt: string | null;
  lastRecoveredAt: string | null;
  consecutiveFailures: number;
  externalAdapters: ExternalAdapterStatus[];
  blocker: string;
}

export class StoreConflictError extends Error {
  readonly expectedRevision: number;
  readonly actualRevision: number;
  constructor(namespace: string, expectedRevision: number, actualRevision: number) {
    super(`Concurrent write conflict in store "${namespace}" (expected rev ${expectedRevision}, found ${actualRevision}).`);
    this.name = 'StoreConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class ExternalStoreUnavailableError extends Error {
  readonly adapter: string;
  constructor(adapter: string, reason: string) {
    super(`Shared ${adapter} storage unavailable: ${reason}`);
    this.name = 'ExternalStoreUnavailableError';
    this.adapter = adapter;
  }
}

export interface SharedStateAdapter {
  readonly name: string;
  readonly multiInstanceReady: boolean;
  read<T>(namespace: string): VersionedStoreEnvelope<T> | null;
  write<T>(
    namespace: string,
    data: T,
    options?: { expectedRevision?: number },
  ): VersionedStoreEnvelope<T>;
  remove(namespace: string): void;
}

/**
 * Safely wraps legacy raw JSON payloads (v1) or existing versioned envelopes (v2+)
 * without destructive migration or data loss.
 */
export function migrateEnvelope<T>(
  raw: unknown,
  migrators?: Record<number, (data: unknown) => unknown>,
): VersionedStoreEnvelope<T> | null {
  if (raw === null || raw === undefined) return null;

  let envelope: VersionedStoreEnvelope<unknown>;
  if (
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    'schemaVersion' in raw &&
    'revision' in raw &&
    'data' in raw &&
    typeof (raw as VersionedStoreEnvelope<unknown>).schemaVersion === 'number'
  ) {
    const existing = raw as VersionedStoreEnvelope<unknown>;
    envelope = {
      schemaVersion: existing.schemaVersion,
      revision: Number.isFinite(existing.revision) && existing.revision >= 0 ? existing.revision : 1,
      updatedAt: typeof existing.updatedAt === 'string' ? existing.updatedAt : new Date().toISOString(),
      data: existing.data,
    };
  } else {
    // Non-destructive upgrade from legacy unversioned JSON (v1)
    envelope = {
      schemaVersion: 1,
      revision: 1,
      updatedAt: new Date().toISOString(),
      data: raw,
    };
  }

  while (envelope.schemaVersion < STORE_SCHEMA_VERSION) {
    const nextVersion = envelope.schemaVersion + 1;
    const migrateFn = migrators?.[nextVersion];
    envelope = {
      schemaVersion: nextVersion,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      data: migrateFn ? migrateFn(envelope.data) : envelope.data,
    };
  }

  return envelope as VersionedStoreEnvelope<T>;
}

// Per-namespace promise mutex to prevent interleaved async mutations within a process
const namespaceLocks = new Map<string, Promise<unknown>>();
export async function withNamespaceLock<T>(namespace: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = namespaceLocks.get(namespace) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  namespaceLocks.set(namespace, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (namespaceLocks.get(namespace) === next) {
      namespaceLocks.delete(namespace);
    }
  }
}

// Outage & recovery circuit-breaker telemetry (zero secrets/paths exposed)
let consecutiveFailures = 0;
let outageActive = false;
let lastErrorAt: string | null = null;
let lastRecoveredAt: string | null = null;

export function recordStoreSuccess(): void {
  if (outageActive || consecutiveFailures > 0) {
    lastRecoveredAt = new Date().toISOString();
  }
  consecutiveFailures = 0;
  outageActive = false;
}

export function recordStoreFailure(): void {
  consecutiveFailures += 1;
  outageActive = true;
  lastErrorAt = new Date().toISOString();
}

export function getStoreHealthState() {
  return {
    outageActive,
    consecutiveFailures,
    lastErrorAt,
    lastRecoveredAt,
  };
}

export function resetStoreHealthForTests(): void {
  consecutiveFailures = 0;
  outageActive = false;
  lastErrorAt = null;
  lastRecoveredAt = null;
}

function isModuleResolvable(pkgName: string): boolean {
  try {
    // Use dynamic check via import.meta.resolve when available in Node 22+
    return typeof import.meta.resolve === 'function' && Boolean(import.meta.resolve(pkgName));
  } catch {
    return false;
  }
}

export function inspectExternalAdapters(env: NodeJS.ProcessEnv = process.env): ExternalAdapterStatus[] {
  const pgUrl = env.DATABASE_URL?.trim() || '';
  const pgConfigured = /^postgres(ql)?:\/\//i.test(pgUrl);
  const pgDriver = isModuleResolvable('pg');

  const redisUrl = env.REDIS_URL?.trim() || '';
  const redisConfigured = /^rediss?:\/\//i.test(redisUrl);
  const redisDriver = isModuleResolvable('ioredis') || isModuleResolvable('redis');

  const hasAdminFile = Boolean(env.GOOGLE_APPLICATION_CREDENTIALS?.trim());
  const hasAdminEnv = Boolean(
    env.FIREBASE_ADMIN_CLIENT_EMAIL?.trim() && env.FIREBASE_ADMIN_PRIVATE_KEY?.trim(),
  );
  const adminConfigured = hasAdminFile || hasAdminEnv;
  const adminDriver = isModuleResolvable('firebase-admin');

  return [
    {
      name: 'postgresql',
      configured: pgConfigured,
      connected: false,
      driverInstalled: pgDriver,
      blocker: !pgConfigured
        ? 'DATABASE_URL is not configured.'
        : !pgDriver
          ? 'PostgreSQL driver package (pg) is not installed.'
          : 'PostgreSQL connection pool adapter not activated until database credentials are verified.',
    },
    {
      name: 'redis',
      configured: redisConfigured,
      connected: false,
      driverInstalled: redisDriver,
      blocker: !redisConfigured
        ? 'REDIS_URL is not configured.'
        : !redisDriver
          ? 'Redis client package (ioredis or redis) is not installed.'
          : 'Redis connection adapter not activated until Redis endpoint is verified.',
    },
    {
      name: 'firestore_admin',
      configured: adminConfigured,
      connected: false,
      driverInstalled: adminDriver,
      blocker: !adminConfigured
        ? 'GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_ADMIN_CLIENT_EMAIL/PRIVATE_KEY not configured.'
        : !adminDriver
          ? 'firebase-admin package is not installed.'
          : 'Admin SDK initialization deferred until service-account credentials are verified.',
    },
  ];
}

/**
 * Fail-closed integration boundary for PostgreSQL shared storage.
 * Throws explicitly instead of simulating a live multi-instance database.
 */
export function assertExternalSharedStoreReady(
  adapter: 'postgresql' | 'redis' | 'firestore_admin',
  env: NodeJS.ProcessEnv = process.env,
): void {
  const status = inspectExternalAdapters(env).find((a) => a.name === adapter);
  if (!status || !status.configured || !status.driverInstalled || !status.connected) {
    throw new ExternalStoreUnavailableError(
      adapter,
      status?.blocker || 'External service not configured or verified.',
    );
  }
}
