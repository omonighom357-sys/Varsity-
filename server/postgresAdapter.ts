import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import {
  migrateEnvelope,
  recordStoreFailure,
  recordStoreSuccess,
  STORE_SCHEMA_VERSION,
  StoreConflictError,
  type VersionedStoreEnvelope,
} from './sharedStore.ts';

export interface PostgresQueryExecutor {
  query<R = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface PostgresHealth {
  configured: boolean;
  driverInstalled: true;
  connected: boolean;
  latencyMs: number | null;
  lastError: string | null;
  blocker: string | null;
}

const VALID_NAMESPACE_RE = /^[a-zA-Z0-9_\-]{1,80}$/;

function assertValidNamespace(namespace: string): void {
  if (!VALID_NAMESPACE_RE.test(namespace)) {
    throw new Error(`Invalid shared store namespace "${namespace}".`);
  }
}

export class PostgresStoreAdapter {
  private pool: Pool | null = null;
  private connected = false;
  private schemaReady = false;
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;
  private readonly injectedPool?: Pool | { connect(): Promise<PoolClient & PostgresQueryExecutor>; query: PostgresQueryExecutor['query']; end(): Promise<void> };

  constructor(customPool?: Pool | { connect(): Promise<PoolClient & PostgresQueryExecutor>; query: PostgresQueryExecutor['query']; end(): Promise<void> }) {
    this.injectedPool = customPool;
  }

  isConnected(): boolean {
    return this.connected && this.schemaReady && Boolean(this.pool);
  }

  getHealth(env: NodeJS.ProcessEnv = process.env): PostgresHealth {
    const pgUrl = env.DATABASE_URL?.trim() || '';
    const configured = /^postgres(ql)?:\/\//i.test(pgUrl) || Boolean(this.injectedPool);
    return {
      configured,
      driverInstalled: true,
      connected: this.isConnected(),
      latencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      blocker: !configured
        ? 'DATABASE_URL is not configured.'
        : !this.isConnected()
          ? this.lastError || 'PostgreSQL connection has not been established.'
          : null,
    };
  }

  async connectAndInitialize(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
    const pgUrl = env.DATABASE_URL?.trim() || '';
    if (!this.injectedPool && !/^postgres(ql)?:\/\//i.test(pgUrl)) {
      this.connected = false;
      this.schemaReady = false;
      this.lastError = 'DATABASE_URL is not configured or does not use postgres:// / postgresql://.';
      return false;
    }

    try {
      if (!this.pool) {
        this.pool = this.injectedPool
          ? (this.injectedPool as unknown as Pool)
          : new Pool({
              connectionString: pgUrl,
              max: 10,
              idleTimeoutMillis: 30_000,
              connectionTimeoutMillis: 5_000,
              ssl:
                env.DATABASE_SSL === 'true'
                  ? { rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' }
                  : undefined,
            });
      }

      const start = Date.now();
      await this.pool.query('SELECT 1');
      this.lastLatencyMs = Date.now() - start;

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS ve_shared_stores (
          namespace TEXT PRIMARY KEY,
          schema_version INTEGER NOT NULL,
          revision BIGINT NOT NULL,
          data JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      this.connected = true;
      this.schemaReady = true;
      this.lastError = null;
      recordStoreSuccess();
      return true;
    } catch (err) {
      this.connected = false;
      this.schemaReady = false;
      this.lastError = err instanceof Error ? err.message : 'PostgreSQL connection error.';
      recordStoreFailure();
      return false;
    }
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number | null; error?: string }> {
    if (!this.pool) {
      return { ok: false, latencyMs: null, error: 'PostgreSQL pool is not initialized.' };
    }
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      this.lastLatencyMs = Date.now() - start;
      this.connected = true;
      this.lastError = null;
      return { ok: true, latencyMs: this.lastLatencyMs };
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : 'PostgreSQL ping failed.';
      recordStoreFailure();
      return { ok: false, latencyMs: null, error: this.lastError };
    }
  }

  async readEnvelope<T>(
    namespace: string,
    migrators?: Record<number, (data: unknown) => unknown>,
  ): Promise<VersionedStoreEnvelope<T> | null> {
    assertValidNamespace(namespace);
    if (!this.pool) throw new Error('PostgreSQL adapter is not initialized.');

    const res = await this.pool.query<{
      schema_version: number;
      revision: string | number;
      data: unknown;
      updated_at: Date | string;
    }>(
      'SELECT schema_version, revision, data, updated_at FROM ve_shared_stores WHERE namespace = $1',
      [namespace],
    );
    if (res.rows.length === 0) {
      recordStoreSuccess();
      return null;
    }
    const row = res.rows[0];
    const updatedAt =
      row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at);
    const envelope = migrateEnvelope<T>(
      {
        schemaVersion: Number(row.schema_version) || 1,
        revision: Number(row.revision) || 1,
        updatedAt,
        data: row.data,
      },
      migrators,
    );
    recordStoreSuccess();
    return envelope;
  }

  async writeEnvelope<T>(
    namespace: string,
    data: T,
    options?: { expectedRevision?: number },
  ): Promise<VersionedStoreEnvelope<T>> {
    assertValidNamespace(namespace);
    if (!this.pool) throw new Error('PostgreSQL adapter is not initialized.');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const nowIso = new Date().toISOString();
      const serializedData = JSON.stringify(data);

      let nextRev: number;
      if (typeof options?.expectedRevision === 'number') {
        if (options.expectedRevision === 0) {
          const ins = await client.query<{ revision: string | number }>(
            `INSERT INTO ve_shared_stores (namespace, schema_version, revision, data, updated_at)
             VALUES ($1, $2, 1, $3::jsonb, NOW())
             ON CONFLICT (namespace) DO NOTHING
             RETURNING revision`,
            [namespace, STORE_SCHEMA_VERSION, serializedData],
          );
          if (ins.rows.length === 0) {
            const cur = await client.query<{ revision: string | number }>(
              'SELECT revision FROM ve_shared_stores WHERE namespace = $1',
              [namespace],
            );
            throw new StoreConflictError(
              namespace,
              0,
              Number(cur.rows[0]?.revision ?? 1),
            );
          }
          nextRev = Number(ins.rows[0].revision);
        } else {
          const upd = await client.query<{ revision: string | number }>(
            `UPDATE ve_shared_stores
             SET schema_version = $2, revision = revision + 1, data = $3::jsonb, updated_at = NOW()
             WHERE namespace = $1 AND revision = $4
             RETURNING revision`,
            [namespace, STORE_SCHEMA_VERSION, serializedData, options.expectedRevision],
          );
          if (upd.rows.length === 0) {
            const cur = await client.query<{ revision: string | number }>(
              'SELECT revision FROM ve_shared_stores WHERE namespace = $1',
              [namespace],
            );
            throw new StoreConflictError(
              namespace,
              options.expectedRevision,
              Number(cur.rows[0]?.revision ?? 0),
            );
          }
          nextRev = Number(upd.rows[0].revision);
        }
      } else {
        const up = await client.query<{ revision: string | number }>(
          `INSERT INTO ve_shared_stores (namespace, schema_version, revision, data, updated_at)
           VALUES ($1, $2, 1, $3::jsonb, NOW())
           ON CONFLICT (namespace) DO UPDATE
           SET schema_version = EXCLUDED.schema_version,
               revision = ve_shared_stores.revision + 1,
               data = EXCLUDED.data,
               updated_at = NOW()
           RETURNING revision`,
          [namespace, STORE_SCHEMA_VERSION, serializedData],
        );
        nextRev = Number(up.rows[0].revision);
      }

      await client.query('COMMIT');
      recordStoreSuccess();
      return {
        schemaVersion: STORE_SCHEMA_VERSION,
        revision: nextRev,
        updatedAt: nowIso,
        data,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (!(err instanceof StoreConflictError)) {
        this.lastError = err instanceof Error ? err.message : 'PostgreSQL write error.';
        recordStoreFailure();
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Executes a concurrency-safe row-locked SELECT FOR UPDATE transaction on a namespace.
   */
  async mutateTransaction<T>(
    namespace: string,
    mutator: (current: T | null) => Promise<T> | T,
  ): Promise<VersionedStoreEnvelope<T>> {
    assertValidNamespace(namespace);
    if (!this.pool) throw new Error('PostgreSQL adapter is not initialized.');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{
        schema_version: number;
        revision: string | number;
        data: unknown;
      }>(
        'SELECT schema_version, revision, data FROM ve_shared_stores WHERE namespace = $1 FOR UPDATE',
        [namespace],
      );

      let currentData: T | null = null;
      if (existing.rows.length > 0) {
        const migrated = migrateEnvelope<T>({
          schemaVersion: Number(existing.rows[0].schema_version) || 1,
          revision: Number(existing.rows[0].revision) || 1,
          updatedAt: new Date().toISOString(),
          data: existing.rows[0].data,
        });
        currentData = migrated ? migrated.data : null;
      }

      const nextData = await mutator(currentData);
      const serialized = JSON.stringify(nextData);
      const up = await client.query<{ revision: string | number }>(
        `INSERT INTO ve_shared_stores (namespace, schema_version, revision, data, updated_at)
         VALUES ($1, $2, 1, $3::jsonb, NOW())
         ON CONFLICT (namespace) DO UPDATE
         SET schema_version = EXCLUDED.schema_version,
             revision = ve_shared_stores.revision + 1,
             data = EXCLUDED.data,
             updated_at = NOW()
         RETURNING revision`,
        [namespace, STORE_SCHEMA_VERSION, serialized],
      );
      await client.query('COMMIT');
      recordStoreSuccess();
      return {
        schemaVersion: STORE_SCHEMA_VERSION,
        revision: Number(up.rows[0].revision),
        updatedAt: new Date().toISOString(),
        data: nextData,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      this.lastError = err instanceof Error ? err.message : 'PostgreSQL transaction failed.';
      recordStoreFailure();
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Non-destructive migration of existing .local-data/*.json files into PostgreSQL.
   * Uses ON CONFLICT DO NOTHING so existing PostgreSQL rows are never overwritten.
   */
  async migrateLocalJsonDirectory(
    dirPath: string,
    namespaces: string[],
  ): Promise<{ migrated: string[]; skipped: string[] }> {
    if (!this.pool) throw new Error('PostgreSQL adapter is not initialized.');
    const migrated: string[] = [];
    const skipped: string[] = [];

    for (const ns of namespaces) {
      assertValidNamespace(ns);
      const filePath = path.join(dirPath, `${ns}.json`);
      if (!fs.existsSync(filePath)) {
        skipped.push(ns);
        continue;
      }
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        if (!raw.trim()) {
          skipped.push(ns);
          continue;
        }
        const parsed = JSON.parse(raw) as unknown;
        const envelope = migrateEnvelope<unknown>(parsed);
        if (!envelope) {
          skipped.push(ns);
          continue;
        }
        const res = await this.pool.query(
          `INSERT INTO ve_shared_stores (namespace, schema_version, revision, data, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
           ON CONFLICT (namespace) DO NOTHING`,
          [
            ns,
            envelope.schemaVersion,
            envelope.revision,
            JSON.stringify(envelope.data),
            envelope.updatedAt,
          ],
        );
        if ((res.rowCount ?? 0) > 0) migrated.push(ns);
        else skipped.push(ns);
      } catch {
        skipped.push(ns);
      }
    }

    return { migrated, skipped };
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => {});
      this.pool = null;
    }
    this.connected = false;
    this.schemaReady = false;
  }
}

export const defaultPostgresAdapter = new PostgresStoreAdapter();
