import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getStoreHealthState,
  inspectExternalAdapters,
  migrateEnvelope,
  recordStoreFailure,
  recordStoreSuccess,
  STORE_SCHEMA_VERSION,
  StoreConflictError,
  type SharedStoreDiagnostics,
  type VersionedStoreEnvelope,
} from './sharedStore.ts';

export interface PersistenceInfo extends SharedStoreDiagnostics {
  mode: 'local_atomic_json' | 'memory_fallback';
  persistenceDir: string;
  note: string;
}

const DEFAULT_DIR = path.resolve(process.cwd(), '.local-data');
const revisionMap = new Map<string, number>();
let writableVerified: boolean | null = null;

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

export function writeJsonStoreAtomic<T>(
  filePath: string,
  data: T,
  options?: { expectedRevision?: number },
): boolean {
  try {
    const currentRev = revisionMap.get(filePath) ?? 0;
    if (typeof options?.expectedRevision === 'number' && options.expectedRevision !== currentRev) {
      throw new StoreConflictError(path.basename(filePath), options.expectedRevision, currentRev);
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
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failures in tests/read-only envs
  }
}

export function getPersistenceStatus(): PersistenceInfo {
  const health = getStoreHealthState();
  const mode = writableVerified === false ? 'memory_fallback' : 'local_atomic_json';
  const externalAdapters = inspectExternalAdapters();
  return {
    mode,
    adapter: mode,
    schemaVersion: STORE_SCHEMA_VERSION,
    persistenceDir: path.basename(getPersistenceDir()),
    multiInstanceReady: false,
    outageActive: health.outageActive,
    lastErrorAt: health.lastErrorAt,
    lastRecoveredAt: health.lastRecoveredAt,
    consecutiveFailures: health.consecutiveFailures,
    externalAdapters,
    blocker:
      'Shared multi-instance storage (PostgreSQL/Redis/Firestore Admin SDK) is not configured or connected in this environment. Atomic versioned JSON files provide single-instance restart recovery only.',
    note:
      'Versioned envelope (v2) with non-destructive v1 migration, optimistic revision checking, corrupt-file quarantine, and outage recovery circuit-breaker active on single-instance storage.',
  };
}
