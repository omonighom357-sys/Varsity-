import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getEntitlementSnapshot,
  type EntitlementSnapshot,
} from '../src/lib/entitlements.ts';
import type {
  SubscriptionPlan,
  SubscriptionRecord,
  UserProfile,
} from '../src/types.ts';
import {
  getFirebaseAdminDiagnostics,
  TokenRevokedError,
  verifyIdTokenViaAdminSdk,
} from './firebaseAdmin.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const BOOTSTRAP_ADMIN_EMAIL = 'oghenejivwereomonigho@gmail.com';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  try {
    const raw = fs.readFileSync(
      path.resolve(__dirname, '..', 'firebase-applet-config.json'),
      'utf8',
    );
    const parsed = JSON.parse(raw) as Partial<FirebaseAppletConfig>;
    return {
      projectId: process.env.FIREBASE_PROJECT_ID?.trim() || parsed.projectId || '',
      firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID?.trim() || parsed.firestoreDatabaseId || '(default)',
    };
  } catch {
    return {
      projectId: process.env.FIREBASE_PROJECT_ID?.trim() || '',
      firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID?.trim() || '(default)',
    };
  }
}

export const FIREBASE_CONFIG = loadFirebaseConfig();

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  authTime?: number;
  revocationChecked?: boolean;
}

export function getFirebaseAdminConfigStatus(env: NodeJS.ProcessEnv = process.env): {
  configured: boolean;
  revocationCheckSupported: boolean;
  blocker: string | null;
} {
  const diag = getFirebaseAdminDiagnostics(env);
  return {
    configured: diag.configured,
    revocationCheckSupported: diag.revocationCheckSupported,
    blocker: diag.blocker,
  };
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let certCache: CertCache | null = null;

async function fetchGoogleCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAtMs > now) {
    return certCache.certs;
  }
  let res: Response;
  try {
    res = await fetch(GOOGLE_CERTS_URL, {
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw new Error(
      `Unable to contact Firebase signing certificate service: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public signing certificates (HTTP ${res.status}).`);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Firebase signing certificate endpoint returned HTML instead of JSON.');
  }
  let certs: Record<string, string>;
  try {
    certs = (await res.json()) as Record<string, string>;
  } catch {
    throw new Error('Firebase signing certificate endpoint returned invalid JSON.');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSeconds = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
  certCache = { certs, expiresAtMs: now + ttlSeconds * 1000 };
  return certs;
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

export function verifyFirebaseIdTokenWithCerts(
  token: string,
  certs: Record<string, string>,
  projectId: string,
  nowSec = Math.floor(Date.now() / 1000),
  options?: { revokedBeforeSec?: number },
): VerifiedFirebaseToken {
  if (!projectId) {
    throw new Error('Firebase project ID is not configured on the server.');
  }
  if (!token || token.length > 8192) {
    throw new Error('Malformed authentication token.');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed authentication token.');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string; typ?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as typeof header;
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('Invalid token encoding.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported token signing algorithm or missing key ID.');
  }

  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Unknown token signing key.');
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = base64UrlDecode(signatureB64);
  const verified = crypto.verify('RSA-SHA256', signingInput, certPem, signature);
  if (!verified) {
    throw new Error('Invalid token signature.');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  const iat = typeof payload.iat === 'number' ? payload.iat : 0;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : undefined;

  if (aud !== projectId) throw new Error('Token audience mismatch.');
  if (iss !== expectedIssuer) throw new Error('Token issuer mismatch.');
  if (!sub || sub.length > 128) throw new Error('Token missing valid subject.');
  if (!Number.isFinite(exp) || exp <= nowSec) throw new Error('Authentication token has expired.');
  if (!Number.isFinite(iat) || iat > nowSec + 300) throw new Error('Authentication token issued in the future.');
  if (
    typeof options?.revokedBeforeSec === 'number' &&
    typeof authTime === 'number' &&
    authTime < options.revokedBeforeSec
  ) {
    throw new Error('Authentication token has been revoked. Please sign in again.');
  }

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    aud,
    iss,
    exp,
    iat,
    authTime,
    revocationChecked: typeof options?.revokedBeforeSec === 'number',
  };
}

export async function verifyFirebaseIdToken(
  token: string,
  options?: {
    projectId?: string;
    certProvider?: () => Promise<Record<string, string>>;
    nowSec?: number;
    revokedBeforeSec?: number;
  },
): Promise<VerifiedFirebaseToken> {
  // When Admin SDK is configured and no custom certProvider override is passed, enforce checkRevoked
  if (!options?.certProvider && !options?.projectId) {
    const adminResult = await verifyIdTokenViaAdminSdk(token, {
      checkRevoked: process.env.FIREBASE_CHECK_REVOKED !== 'false',
    });
    if (adminResult) {
      const d = adminResult.decoded;
      if (
        typeof options?.revokedBeforeSec === 'number' &&
        typeof d.auth_time === 'number' &&
        d.auth_time < options.revokedBeforeSec
      ) {
        throw new TokenRevokedError();
      }
      return {
        uid: d.uid,
        email: typeof d.email === 'string' ? d.email : '',
        emailVerified: d.email_verified === true,
        name: typeof d.name === 'string' ? d.name : undefined,
        aud: typeof d.aud === 'string' ? d.aud : FIREBASE_CONFIG.projectId,
        iss: typeof d.iss === 'string' ? d.iss : '',
        exp: typeof d.exp === 'number' ? d.exp : 0,
        iat: typeof d.iat === 'number' ? d.iat : 0,
        authTime: typeof d.auth_time === 'number' ? d.auth_time : undefined,
        revocationChecked: adminResult.revocationChecked,
      };
    }
    if (process.env.REQUIRE_AUTH_REVOCATION_CHECK === 'true') {
      throw new Error(
        'Server token revocation checking is required (REQUIRE_AUTH_REVOCATION_CHECK=true), but Firebase Admin credentials are not configured.',
      );
    }
  }

  const certs = options?.certProvider ? await options.certProvider() : await fetchGoogleCerts();
  return verifyFirebaseIdTokenWithCerts(
    token,
    certs,
    options?.projectId ?? FIREBASE_CONFIG.projectId,
    options?.nowSec,
    { revokedBeforeSec: options?.revokedBeforeSec },
  );
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

// Firestore REST value decoder (strictly read-only using the caller's own verified ID token)
function decodeFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> })?.values || [];
    return arr.map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreDoc<T>(doc: { fields?: Record<string, Record<string, unknown>> } | null): T | null {
  if (!doc?.fields) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out as T;
}

function firestoreBaseUrl(): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_CONFIG.projectId)}/databases/${encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId)}/documents`;
}

export async function fetchFirestoreDocAsUser<T>(
  collectionName: string,
  docId: string,
  idToken: string | null,
): Promise<T | null> {
  if (
    !FIREBASE_CONFIG.projectId ||
    !/^[a-zA-Z0-9_\-]+$/.test(collectionName) ||
    !/^[a-zA-Z0-9_\-]+$/.test(docId)
  ) {
    return null;
  }
  const url = `${firestoreBaseUrl()}/${collectionName}/${encodeURIComponent(docId)}`;
  const headers: Record<string, string> = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 403 || !res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) return null;
    const body = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
    return decodeFirestoreDoc<T>(body);
  } catch {
    return null;
  }
}

export async function runFirestoreQueryAsUser<T>(
  structuredQuery: Record<string, unknown>,
  idToken: string | null,
): Promise<T[]> {
  if (!FIREBASE_CONFIG.projectId) {
    return [];
  }
  const url = `${firestoreBaseUrl()}:runQuery`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ structuredQuery }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) return [];
    const rows = (await res.json()) as Array<{ document?: { fields?: Record<string, Record<string, unknown>> } }>;
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => decodeFirestoreDoc<T>(r.document ?? null))
      .filter((item): item is T => item !== null);
  } catch {
    return [];
  }
}

export interface CallerEntitlementContext {
  token: VerifiedFirebaseToken;
  idToken: string;
  profile: UserProfile | null;
  isAdmin: boolean;
  subscriptions: SubscriptionRecord[];
  plans: SubscriptionPlan[];
  entitlements: EntitlementSnapshot;
}

export async function loadCallerEntitlementContext(
  idToken: string,
  token: VerifiedFirebaseToken,
): Promise<CallerEntitlementContext> {
  const [profile, adminDoc, subscriptions, plans] = await Promise.all([
    fetchFirestoreDocAsUser<UserProfile>('users', token.uid, idToken),
    fetchFirestoreDocAsUser<{ role?: string }>('admins', token.uid, idToken),
    runFirestoreQueryAsUser<SubscriptionRecord>(
      {
        from: [{ collectionId: 'subscriptions' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'userId' },
            op: 'EQUAL',
            value: { stringValue: token.uid },
          },
        },
        limit: 20,
      },
      idToken,
    ),
    runFirestoreQueryAsUser<SubscriptionPlan>(
      {
        from: [{ collectionId: 'subscription_plans' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'isActive' },
            op: 'EQUAL',
            value: { booleanValue: true },
          },
        },
        limit: 20,
      },
      idToken,
    ),
  ]);

  const isBootstrapAdmin =
    token.emailVerified &&
    token.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  const isAdmin =
    isBootstrapAdmin ||
    adminDoc?.role === 'super_admin' ||
    adminDoc?.role === 'admin';

  const entitlements = getEntitlementSnapshot({
    profile,
    isAdmin,
    subscriptions,
    plans,
  });

  return {
    token,
    idToken,
    profile,
    isAdmin,
    subscriptions,
    plans,
    entitlements,
  };
}
