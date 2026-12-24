/**
 * Production environment and secret configuration validator.
 *
 * Never exposes secret values in logs, return payloads, or error messages.
 * Reports ONLY boolean flags, key names, mode identifiers, and remediation notes.
 */

import { inspectExternalAdapters, type ExternalAdapterStatus } from './sharedStore.ts';

export type PaymentProviderMode = 'unconfigured' | 'sandbox' | 'live' | 'invalid';

export interface ProductionConfigReport {
  nodeEnv: string;
  isProduction: boolean;
  strictMode: boolean;
  sessionSecretValid: boolean;
  paystackMode: PaymentProviderMode;
  paystackCurrency: string;
  firebaseProjectConfigured: boolean;
  firebaseAdminConfigured: boolean;
  allowedOriginsCount: number;
  streamingProviders: {
    cloudflareStream: boolean;
    mux: boolean;
    livekit: boolean;
    anyConfigured: boolean;
  };
  externalAdapters: ExternalAdapterStatus[];
  cbtRequireSessionToken: boolean;
  missingRequired: string[];
  warnings: string[];
  readyForMultiInstanceProduction: boolean;
}

function isNonEmpty(val: string | undefined): boolean {
  return Boolean(val && val.trim().length > 0);
}

export function classifyPaystackMode(secretKey: string | undefined): PaymentProviderMode {
  const trimmed = secretKey?.trim() || '';
  if (!trimmed) return 'unconfigured';
  if (trimmed.startsWith('sk_test_') && trimmed.length >= 16) return 'sandbox';
  if (trimmed.startsWith('sk_live_') && trimmed.length >= 16) return 'live';
  return 'invalid';
}

export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\/[a-zA-Z0-9.\-:]+$/.test(o));
}

export function validateProductionConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProductionConfigReport {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const strictMode = env.STRICT_PRODUCTION_CONFIG === 'true';

  const sessionSecret = env.EXAM_SESSION_SECRET?.trim() || '';
  const sessionSecretValid = sessionSecret.length >= 32;

  const paystackMode = classifyPaystackMode(env.PAYSTACK_SECRET_KEY);
  const paystackCurrency = (env.PAYSTACK_CURRENCY?.trim() || 'NGN').toUpperCase();

  const firebaseProjectConfigured = isNonEmpty(env.FIREBASE_PROJECT_ID);
  const hasAdminFile = isNonEmpty(env.GOOGLE_APPLICATION_CREDENTIALS);
  const hasAdminEnv =
    isNonEmpty(env.FIREBASE_ADMIN_CLIENT_EMAIL) && isNonEmpty(env.FIREBASE_ADMIN_PRIVATE_KEY);
  const hasAdminAdc = env.FIREBASE_ADMIN_USE_ADC === 'true';
  const firebaseAdminConfigured = hasAdminFile || hasAdminEnv || hasAdminAdc;

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const cloudflareStream =
    isNonEmpty(env.CLOUDFLARE_STREAM_ACCOUNT_ID) && isNonEmpty(env.CLOUDFLARE_STREAM_API_TOKEN);
  const mux = isNonEmpty(env.MUX_TOKEN_ID) && isNonEmpty(env.MUX_TOKEN_SECRET);
  const livekit =
    isNonEmpty(env.LIVEKIT_URL) &&
    isNonEmpty(env.LIVEKIT_API_KEY) &&
    isNonEmpty(env.LIVEKIT_API_SECRET);
  const anyStreaming = cloudflareStream || mux || livekit;

  const externalAdapters = inspectExternalAdapters(env);
  const pgReady = externalAdapters.some(
    (a) => a.name === 'postgresql' && a.configured && a.driverInstalled && (env !== process.env || a.connected),
  );
  const redisReady = externalAdapters.some(
    (a) => a.name === 'redis' && a.configured && a.driverInstalled && (env !== process.env || a.connected),
  );

  const missingRequired: string[] = [];
  const warnings: string[] = [];

  if (isProduction && !sessionSecretValid) {
    missingRequired.push('EXAM_SESSION_SECRET (must be at least 32 characters in production)');
  } else if (!sessionSecretValid) {
    warnings.push('EXAM_SESSION_SECRET is unset or shorter than 32 chars (ephemeral dev fallback active).');
  }

  if (paystackMode === 'invalid') {
    missingRequired.push('PAYSTACK_SECRET_KEY (must begin with sk_test_ or sk_live_)');
  } else if (paystackMode === 'unconfigured') {
    warnings.push('PAYSTACK_SECRET_KEY is not configured; payments fail closed and cannot verify transactions.');
  }

  if (!/^[A-Z]{3}$/.test(paystackCurrency)) {
    missingRequired.push('PAYSTACK_CURRENCY (must be a 3-letter ISO currency code such as NGN)');
  }

  if (isProduction && !pgReady) {
    warnings.push('DATABASE_URL (PostgreSQL) is not active; server uses single-instance atomic JSON persistence.');
  }
  if (isProduction && !redisReady) {
    warnings.push('REDIS_URL is not active; rate limiting and SSE fan-out are single-instance only.');
  }
  if (isProduction && !firebaseAdminConfigured) {
    warnings.push('Firebase Admin credentials are not configured; privileged Firestore Admin writes and token revocation checks cannot run.');
  }
  if (!anyStreaming) {
    warnings.push('No external live broadcast provider (Cloudflare Stream, Mux, or LiveKit) is configured.');
  }
  if (isProduction && allowedOrigins.length === 0) {
    warnings.push('ALLOWED_ORIGINS is empty; CORS will accept same-origin requests only.');
  }

  const cbtRequireSessionToken =
    env.REQUIRE_CBT_SESSION_TOKEN === 'true'
      ? true
      : env.REQUIRE_CBT_SESSION_TOKEN === 'false'
        ? false
        : isProduction;

  const readyForMultiInstanceProduction =
    sessionSecretValid &&
    paystackMode !== 'invalid' &&
    paystackMode !== 'unconfigured' &&
    firebaseAdminConfigured &&
    pgReady &&
    redisReady;

  return {
    nodeEnv,
    isProduction,
    strictMode,
    sessionSecretValid,
    paystackMode,
    paystackCurrency,
    firebaseProjectConfigured,
    firebaseAdminConfigured,
    allowedOriginsCount: allowedOrigins.length,
    streamingProviders: {
      cloudflareStream,
      mux,
      livekit,
      anyConfigured: anyStreaming,
    },
    externalAdapters,
    cbtRequireSessionToken,
    missingRequired,
    warnings,
    readyForMultiInstanceProduction,
  };
}

/**
 * Throws safely during production boot when required configuration is missing or invalid.
 * Never includes secret values in the thrown error message.
 */
export function assertProductionConfigOrThrow(
  env: NodeJS.ProcessEnv = process.env,
): ProductionConfigReport {
  const report = validateProductionConfig(env);
  if (report.missingRequired.length > 0) {
    throw new Error(
      `Invalid production configuration: ${report.missingRequired.join('; ')}.`,
    );
  }
  if (report.strictMode && !report.readyForMultiInstanceProduction) {
    const blockers: string[] = [];
    if (!report.sessionSecretValid) blockers.push('EXAM_SESSION_SECRET');
    if (report.paystackMode === 'unconfigured' || report.paystackMode === 'invalid') {
      blockers.push('PAYSTACK_SECRET_KEY');
    }
    if (!report.firebaseAdminConfigured) blockers.push('FIREBASE_ADMIN credentials');
    for (const adapter of report.externalAdapters) {
      if (!adapter.configured || !adapter.driverInstalled) {
        blockers.push(`${adapter.name} (${adapter.blocker || 'unconfigured'})`);
      }
    }
    throw new Error(
      `STRICT_PRODUCTION_CONFIG failed. Missing required production infrastructure: ${blockers.join('; ')}.`,
    );
  }
  return report;
}
