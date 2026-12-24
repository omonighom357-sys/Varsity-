import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getFirebaseAdminDiagnostics,
  initializeFirebaseAdminIfConfigured,
} from './firebaseAdmin.ts';
import { defaultPostgresAdapter, PostgresStoreAdapter } from './postgresAdapter.ts';
import { defaultRedisAdapter, RedisSharedAdapter } from './redisAdapter.ts';
import {
  assertExternalSharedStoreReady,
  getStoreHealthState,
  inspectExternalAdapters,
  migrateEnvelope,
  recordStoreFailure,
  recordStoreSuccess,
  registerExternalAdapterProbe,
  STORE_SCHEMA_VERSION,
  StoreConflictError,
  withNamespaceLock,
  type SharedStoreDiagnostics,
  type VersionedStoreEnvelope,
} from './sharedStore.ts';

export interface PersistenceInfo extends SharedStoreDiagnostics {
  mode: 'postgresql' | 'local_atomic_json' | 'memory_fallback';
  persistenceDir: string;
  postgresConnected: boolean;
  redisConnected: boolean;
  note: string;
}

export const SHARED_STORE_NAMESPACES = [
  'exam_results',
  'exam_sessions',
  'synced_questions',
  'live_classroom',
  'payment_ledger',
] as const;

const DEFAULT_DIR = path.resolve(process.cwd(), '.local-data');
const revisionMap = new Map<string, number>();
const pgCachedPayloads = new Map<string, VersionedStoreEnvelope<unknown>>();
const pendingPgWrites = new Set<Promise<void>>();
let activePostgresAdapter: PostgresStoreAdapter = defaultPostgresAdapter;
let activeRedisAdapter: RedisSharedAdapter = defaultRedisAdapter;
let writableVerified: boolean | null = null;

// Register live diagnostics probes (no circular module execution at load time)
registerExternalAdapterProbe('postgresql', () => {
  const h = activePostgresAdapter.getHealth(process.env);
  return { connected: h.connected, latencyMs: h.latencyMs, lastError: h.lastError };
});
registerExternalAdapterProbe('redis', () => {
  const h = activeRedisAdapter.getHealth(process.env);
  return { connected: h.connected, latencyMs: h.latencyMs, lastError: h.lastError };
});
registerExternalAdapterProbe('firestore_admin', () => {
  const d = getFirebaseAdminDiagnostics(process.env);
  return { connected: d.configured && d.initialized, lastError: d.lastError };
});

export function getPersistenceDir(): string {
  const custom = process.env.PERSISTENCE_DIR?.trim();
  return custom ? path.resolve(custom) : DEFAULT_DIR;
}

export function resolveStorePath(filename: string, customEnvVar?: string): string {
  const envOverride = customEnvVar ? process.env[customEnvVar]?.trim() : '';
  if (envOverride) return path.resolve(envOverride);
  const safeName = path.basename(filename);
  return path.join(getPersistenceDir(), safeName);
}

function namespaceFromPath(filePath: string): string {
  return path.basename(filePath, path.extname(filePath));
}

function isManagedSharedPath(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const dir = getPersistenceDir();
  return resolved.startsWith(dir + path.sep);
}

function quarantineCorruptFile(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const backup = `${filePath}.corrupt-${Date.now()}`;
    fs.renameSync(filePath, backup);
  } catch {
    // ignore quarantine errors in read-only sandboxes
  }
}

export function readJsonEnvelope<T>(
  filePath: string,
  migrators?: Record<number, (data: unknown) => unknown>,
): VersionedStoreEnvelope<T> | null {
  const ns = namespaceFromPath(filePath);
  if (activePostgresAdapter.isConnected() && isManagedSharedPath(filePath)) {
    const cached = pgCachedPayloads.get(ns);
    if (cached) {
      revisionMap.set(filePath, cached.revision);
      return cached as VersionedStoreEnvelope<T>;
    }
  }

  try {
    if (!fs.existsSync(filePath)) {
      recordStoreSuccess();
      return null;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw) as unknown;
    const envelope = migrateEnvelope<T>(parsed, migrators);
    if (envelope) {
      revisionMap.set(filePath, envelope.revision);
    }
    recordStoreSuccess();
    return envelope;
  } catch {
    recordStoreFailure();
    quarantineCorruptFile(filePath);
    return null;
  }
}

export function readJsonStore<T>(filePath: string): T | null {
  const envelope = readJsonEnvelope<T>(filePath);
  return envelope ? envelope.data : null;
}

function enqueuePostgresWrite<T>(namespace: string, data: T): void {
  if (!activePostgresAdapter.isConnected()) return;
  const task = withNamespaceLock(`pg:${namespace}`, async () => {
    try {
      const env = await activePostgresAdapter.writeEnvelope(namespace, data);
      pgCachedPayloads.set(namespace, env as VersionedStoreEnvelope<unknown>);
    } catch (err) {
      if (!(err instanceof StoreConflictError)) {
        recordStoreFailure();
      }
    }
  }).finally(() => {
    pendingPgWrites.delete(task);
  });
  pendingPgWrites.add(task);
}

export function writeJsonStoreAtomic<T>(
  filePath: string,
  data: T,
  options?: { expectedRevision?: number },
): boolean {
  try {
    const currentRev = revisionMap.get(filePath) ?? 0;
    if (typeof options?.expectedRevision === 'number' && options.expectedRevision !== currentRev) {
      throw new StoreConflictError(
        path.basename(filePath),
        options.expectedRevision,
        currentRev,
      );
    }

    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const nextRev = currentRev + 1;
    const envelope: VersionedStoreEnvelope<T> = {
      schemaVersion: STORE_SCHEMA_VERSION,
      revision: nextRev,
      updatedAt: new Date().toISOString(),
      data,
    };
    const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const serialized = JSON.stringify(envelope);
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    revisionMap.set(filePath, nextRev);
    writableVerified = true;
    recordStoreSuccess();

    if (activePostgresAdapter.isConnected() && isManagedSharedPath(filePath)) {
      const ns = namespaceFromPath(filePath);
      pgCachedPayloads.set(ns, envelope as VersionedStoreEnvelope<unknown>);
      enqueuePostgresWrite(ns, data);
    }

    return true;
  } catch (err) {
    if (err instanceof StoreConflictError) {
      throw err;
    }
    writableVerified = false;
    recordStoreFailure();
    return false;
  }
}

export function getStoreRevision(filePath: string): number {
  return revisionMap.get(filePath) ?? 0;
}

export function removeJsonStore(filePath: string): void {
  revisionMap.delete(filePath);
  pgCachedPayloads.delete(namespaceFromPath(filePath));
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failures in tests/read-only envs
  }
}

export async function flushPendingSharedWrites(): Promise<void> {
  while (pendingPgWrites.size > 0) {
    await Promise.all(Array.from(pendingPgWrites));
  }
}

/**
 * Reads fresh namespace data directly from PostgreSQL when connected (cross-instance sync).
 */
export async function syncNamespaceFromPostgres<T>(namespace: string): Promise<T | null> {
  if (!activePostgresAdapter.isConnected()) return null;
  const env = await activePostgresAdapter.readEnvelope<T>(namespace);
  if (!env) return null;
  pgCachedPayloads.set(namespace, env as VersionedStoreEnvelope<unknown>);
  return env.data;
}

/**
 * Initializes external PostgreSQL, Redis, and Firebase Admin infrastructure on server boot.
 * Migrates any existing .local-data/*.json files non-destructively into PostgreSQL when active.
 * Fails closed if STRICT_PRODUCTION_CONFIG=true and required services cannot connect.
 */
export async function bootstrapSharedInfrastructure(
  env: NodeJS.ProcessEnv = process.env,
  options?: {
    postgresAdapter?: PostgresStoreAdapter;
    redisAdapter?: RedisSharedAdapter;
  },
): Promise<PersistenceInfo> {
  if (options?.postgresAdapter) activePostgresAdapter = options.postgresAdapter;
  if (options?.redisAdapter) activeRedisAdapter = options.redisAdapter;

  // 1. PostgreSQL Durable Persistence
  if (env.DATABASE_URL?.trim() || options?.postgresAdapter) {
    const pgOk = await activePostgresAdapter.connectAndInitialize(env);
    if (pgOk) {
      await activePostgresAdapter.migrateLocalJsonDirectory(
        getPersistenceDir(),
        Array.from(SHARED_STORE_NAMESPACES),
      );
      for (const ns of SHARED_STORE_NAMESPACES) {
        const envelope = await activePostgresAdapter.readEnvelope(ns);
        if (envelope) {
          pgCachedPayloads.set(ns, envelope);
          const localMirror = resolveStorePath(`${ns}.json`);
          revisionMap.set(localMirror, envelope.revision);
        }
      }
    }
  }

  // 2. Redis Shared Rate Limiting & Live Classroom Coordination
  if (env.REDIS_URL?.trim() || options?.redisAdapter) {
    await activeRedisAdapter.connect(env);
  }

  // 3. Firebase Admin SDK
  initializeFirebaseAdminIfConfigured(env);

  // 4. Strict fail-closed enforcement
  if (env.STRICT_PRODUCTION_CONFIG === 'true') {
    assertExternalSharedStoreReady('postgresql', env);
    assertExternalSharedStoreReady('redis', env);
    assertExternalSharedStoreReady('firestore_admin', env);
  }

  return getPersistenceStatus();
}

export function getActivePostgresAdapter(): PostgresStoreAdapter {
  return activePostgresAdapter;
}

export function getActiveRedisAdapter(): RedisSharedAdapter {
  return activeRedisAdapter;
}

export function resetSharedAdaptersForTests(): void {
  activePostgresAdapter = defaultPostgresAdapter;
  activeRedisAdapter = defaultRedisAdapter;
  pgCachedPayloads.clear();
  pendingPgWrites.clear();
}

export function getPersistenceStatus(): PersistenceInfo {
  const health = getStoreHealthState();
  const pgConnected = activePostgresAdapter.isConnected();
  const redisConnected = activeRedisAdapter.isConnected();
  const multiInstanceReady = pgConnected && redisConnected;
  const mode: PersistenceInfo['mode'] = pgConnected
    ? 'postgresql'
    : writableVerified === false
      ? 'memory_fallback'
      : 'local_atomic_json';

  const externalAdapters = inspectExternalAdapters(process.env);
  const blockers = externalAdapters
    .map((a) => (a.connected ? null : `${a.name}: ${a.blocker}`))
    .filter((b): b is string => Boolean(b));

  return {
    mode,
    adapter: mode,
    schemaVersion: STORE_SCHEMA_VERSION,
    persistenceDir: path.basename(getPersistenceDir()),
    postgresConnected: pgConnected,
    redisConnected,
    multiInstanceReady,
    outageActive: health.outageActive,
    lastErrorAt: health.lastErrorAt,
    lastRecoveredAt: health.lastRecoveredAt,
    consecutiveFailures: health.consecutiveFailures,
    externalAdapters,
    blocker: multiInstanceReady
      ? null
      : blockers.length > 0
        ? blockers.join(' | ')
        : 'Shared multi-instance storage (PostgreSQL + Redis) is not connected; running single-instance fallback.',
    note: multiInstanceReady
      ? 'PostgreSQL durable store + Redis distributed rate limiter and live pub/sub connected and verified.'
      : 'Versioned envelope (v2) with non-destructive v1 migration, optimistic revision checking, corrupt-file quarantine, and outage recovery circuit-breaker active on single-instance storage.',
  };
}
