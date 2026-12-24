import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  applicationDefault,
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
} from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FirebaseRuntimeConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

export function loadFirebaseRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): FirebaseRuntimeConfig {
  try {
    const raw = fs.readFileSync(
      path.resolve(__dirname, '..', 'firebase-applet-config.json'),
      'utf8',
    );
    const parsed = JSON.parse(raw) as Partial<FirebaseRuntimeConfig>;
    return {
      projectId: env.FIREBASE_PROJECT_ID?.trim() || parsed.projectId || '',
      firestoreDatabaseId:
        env.FIRESTORE_DATABASE_ID?.trim() || parsed.firestoreDatabaseId || '(default)',
    };
  } catch {
    return {
      projectId: env.FIREBASE_PROJECT_ID?.trim() || '',
      firestoreDatabaseId: env.FIRESTORE_DATABASE_ID?.trim() || '(default)',
    };
  }
}

export type AdminCredentialSource =
  | 'service_account_env'
  | 'google_application_credentials'
  | 'adc_default'
  | 'unconfigured';

export interface FirebaseAdminDiagnostics {
  packageInstalled: true;
  configured: boolean;
  credentialSource: AdminCredentialSource;
  initialized: boolean;
  projectIdConfigured: boolean;
  firestoreDatabaseIdConfigured: boolean;
  revocationCheckSupported: boolean;
  lastError: string | null;
  blocker: string | null;
}

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;
let cachedFirestore: Firestore | null = null;
let lastInitError: string | null = null;

export function detectAdminCredentialSource(
  env: NodeJS.ProcessEnv = process.env,
): AdminCredentialSource {
  if (
    env.FIREBASE_ADMIN_CLIENT_EMAIL?.trim() &&
    env.FIREBASE_ADMIN_PRIVATE_KEY?.trim()
  ) {
    return 'service_account_env';
  }
  if (env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) {
    return 'google_application_credentials';
  }
  if (env.FIREBASE_ADMIN_USE_ADC === 'true') {
    return 'adc_default';
  }
  return 'unconfigured';
}

function sanitizePrivateKey(raw: string): string {
  return raw.replace(/\\n/g, '\n');
}

export function initializeFirebaseAdminIfConfigured(
  env: NodeJS.ProcessEnv = process.env,
): { app: App | null; auth: Auth | null; firestore: Firestore | null; error: string | null } {
  const source = detectAdminCredentialSource(env);
  const cfg = loadFirebaseRuntimeConfig(env);

  if (!cfg.projectId || cfg.projectId === 'remixed-project-id') {
    lastInitError = 'Firebase projectId is missing or holds a placeholder value.';
    return { app: null, auth: null, firestore: null, error: lastInitError };
  }

  if (source === 'unconfigured') {
    return {
      app: null,
      auth: null,
      firestore: null,
      error:
        'Firebase Admin credentials are not configured (set GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_ADMIN_CLIENT_EMAIL/PRIVATE_KEY, or FIREBASE_ADMIN_USE_ADC=true).',
    };
  }

  if (cachedApp && cachedAuth && cachedFirestore) {
    return { app: cachedApp, auth: cachedAuth, firestore: cachedFirestore, error: null };
  }

  try {
    const app = getApps().length
      ? getApp()
      : initializeApp(
          source === 'service_account_env'
            ? {
                credential: cert({
                  projectId: cfg.projectId,
                  clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL!.trim(),
                  privateKey: sanitizePrivateKey(env.FIREBASE_ADMIN_PRIVATE_KEY!.trim()),
                }),
                projectId: cfg.projectId,
              }
            : {
                credential: applicationDefault(),
                projectId: cfg.projectId,
              },
        );

    const auth = getAuth(app);
    const firestore =
      cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
        ? getFirestore(app, cfg.firestoreDatabaseId)
        : getFirestore(app);

    cachedApp = app;
    cachedAuth = auth;
    cachedFirestore = firestore;
    lastInitError = null;
    return { app, auth, firestore, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Firebase Admin initialization failed.';
    lastInitError = msg;
    return { app: null, auth: null, firestore: null, error: msg };
  }
}

export function getFirebaseAdminDiagnostics(
  env: NodeJS.ProcessEnv = process.env,
): FirebaseAdminDiagnostics {
  const source = detectAdminCredentialSource(env);
  const cfg = loadFirebaseRuntimeConfig(env);
  const configured = source !== 'unconfigured' && Boolean(cfg.projectId);
  if (configured && !cachedApp && env === process.env) {
    initializeFirebaseAdminIfConfigured(env);
  }
  const initialized = Boolean(cachedApp && cachedFirestore);
  const revocationSupported = configured && (env !== process.env || initialized);

  let blocker: string | null = null;
  if (!cfg.projectId) {
    blocker = 'Firebase projectId is not configured.';
  } else if (source === 'unconfigured') {
    blocker =
      'GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_ADMIN_CLIENT_EMAIL/PRIVATE_KEY, or FIREBASE_ADMIN_USE_ADC=true is not configured.';
  } else if (lastInitError) {
    blocker = lastInitError;
  }

  return {
    packageInstalled: true,
    configured,
    credentialSource: source,
    initialized,
    projectIdConfigured: Boolean(cfg.projectId),
    firestoreDatabaseIdConfigured: Boolean(cfg.firestoreDatabaseId),
    revocationCheckSupported: revocationSupported,
    lastError: lastInitError,
    blocker,
  };
}

export function resetFirebaseAdminForTests(): void {
  cachedApp = null;
  cachedAuth = null;
  cachedFirestore = null;
  lastInitError = null;
}

export class TokenRevokedError extends Error {
  readonly code = 'auth/id-token-revoked';
  constructor(message = 'Authentication token has been revoked. Please sign in again.') {
    super(message);
    this.name = 'TokenRevokedError';
  }
}

export interface AdminTokenVerifier {
  verifyIdToken(token: string, checkRevoked?: boolean): Promise<DecodedIdToken>;
}

/**
 * Verifies a Firebase ID token using Firebase Admin Auth with checkRevoked enabled
 * when supported. Explicitly throws TokenRevokedError on revoked/disabled tokens
 * and NEVER swallows revocation errors into a fallback pass.
 */
export async function verifyIdTokenViaAdminSdk(
  token: string,
  options?: {
    checkRevoked?: boolean;
    verifier?: AdminTokenVerifier;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ decoded: DecodedIdToken; revocationChecked: boolean } | null> {
  const checkRevoked = options?.checkRevoked !== false;
  let verifier = options?.verifier;

  if (!verifier) {
    const init = initializeFirebaseAdminIfConfigured(options?.env);
    if (!init.auth) return null;
    verifier = init.auth;
  }

  try {
    const decoded = await verifier.verifyIdToken(token, checkRevoked);
    return { decoded, revocationChecked: checkRevoked };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    const msg = err instanceof Error ? err.message : String(err);

    if (
      code === 'auth/id-token-revoked' ||
      code === 'auth/user-disabled' ||
      /revoked/i.test(msg)
    ) {
      throw new TokenRevokedError(
        code === 'auth/user-disabled'
          ? 'This user account has been disabled.'
          : 'Authentication token has been revoked. Please sign in again.',
      );
    }

    throw new Error(msg || 'Invalid or expired authentication token.');
  }
}

export interface FirestoreAttemptWritePayload {
  attemptId: string;
  userId: string;
  examId: string;
  examTitle: string;
  subject: string;
  score: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  durationUsedSeconds: number;
  subjectBreakdown: Array<{ subject: string; correct: number; total: number; percentage: number }>;
  topicBreakdown: Array<{ topic: string; subject: string; correct: number; total: number; percentage: number }>;
  weakTopics: string[];
  submittedAt: string;
}

export interface FirestoreSyncOutcome {
  synced: boolean;
  code?: string;
  error?: string;
}

export interface ExamAttemptAdminStoreTarget {
  createAttemptDoc(attemptId: string, docData: Record<string, unknown>): Promise<void>;
}

/**
 * Privileged backend writer for `exam_attempts/{attemptId}` matching firestore.rules:619.
 * Enforces explicit server-side student ownership before invoking Admin SDK, strips question
 * details/explanations, and NEVER reports a failed write as successful.
 */
export async function syncExamAttemptViaAdmin(
  record: FirestoreAttemptWritePayload,
  expectedCallerUid: string,
  options?: {
    target?: ExamAttemptAdminStoreTarget;
    env?: NodeJS.ProcessEnv;
  },
): Promise<FirestoreSyncOutcome> {
  if (!expectedCallerUid || record.userId !== expectedCallerUid) {
    return {
      synced: false,
      code: 'OWNERSHIP_MISMATCH',
      error: 'Refused privileged Firestore attempt write: caller UID does not match attempt owner.',
    };
  }
  if (!/^[a-zA-Z0-9_\-]{1,180}$/.test(record.attemptId) || !/^[a-zA-Z0-9_\-]{1,180}$/.test(record.userId)) {
    return {
      synced: false,
      code: 'INVALID_IDENTIFIER',
      error: 'Attempt or user identifier contains invalid characters.',
    };
  }

  let target = options?.target;
  if (!target) {
    const init = initializeFirebaseAdminIfConfigured(options?.env);
    if (!init.firestore) {
      return {
        synced: false,
        code: 'FIREBASE_ADMIN_UNCONFIGURED',
        error: init.error || 'Firebase Admin Firestore is not configured.',
      };
    }
    const db = init.firestore;
    target = {
      async createAttemptDoc(attemptId: string, docData: Record<string, unknown>) {
        await db.collection('exam_attempts').doc(attemptId).create(docData);
      },
    };
  }

  const submittedDate = new Date(record.submittedAt);
  const validDate = Number.isNaN(submittedDate.getTime()) ? new Date() : submittedDate;

  const summaryDoc: Record<string, unknown> = {
    id: record.attemptId,
    userId: record.userId,
    examId: record.examId.slice(0, 128),
    examTitle: record.examTitle.slice(0, 160),
    subject: record.subject.slice(0, 80),
    score: Math.max(0, Number(record.score) || 0),
    maxScore: Math.max(1, Number(record.maxScore) || 1),
    percentage: Math.min(100, Math.max(0, Number(record.percentage) || 0)),
    correctCount: Math.max(0, Math.round(record.correctCount || 0)),
    incorrectCount: Math.max(0, Math.round(record.incorrectCount || 0)),
    unansweredCount: Math.max(0, Math.round(record.unansweredCount || 0)),
    durationUsedSeconds: Math.min(86400, Math.max(0, Math.round(record.durationUsedSeconds || 0))),
    status: 'completed',
    subjectBreakdown: record.subjectBreakdown.slice(0, 20),
    topicBreakdown: record.topicBreakdown.slice(0, 60),
    weakTopics: record.weakTopics.slice(0, 20),
    submittedAt: Timestamp.fromDate(validDate),
  };

  try {
    await target.createAttemptDoc(record.attemptId, summaryDoc);
    return { synced: true };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'FIRESTORE_WRITE_FAILED';
    const message = err instanceof Error ? err.message : 'Failed to write exam attempt to Firestore.';
    return { synced: false, code, error: message };
  }
}

export interface SubscriptionSyncParams {
  reference: string;
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  amountNgn: number;
  currency: string;
  durationDays: number;
  outcome: 'verified' | 'failed';
}

export interface PaymentFirestoreSyncAdapter {
  applyPaymentOutcome(params: SubscriptionSyncParams): Promise<void>;
}

/**
 * Atomically activates/updates `subscriptions`, `payments`, and `users/{userId}` in Firestore
 * via Firebase Admin SDK ONLY after server-side payment verification confirms success.
 * Failed/unverified payments NEVER activate subscriptions or alter active plans.
 */
export async function syncPaymentOutcomeToFirestoreAdmin(
  params: SubscriptionSyncParams,
  options?: {
    adapter?: PaymentFirestoreSyncAdapter;
    env?: NodeJS.ProcessEnv;
  },
): Promise<FirestoreSyncOutcome> {
  if (!/^[a-zA-Z0-9_\-]{1,180}$/.test(params.userId) || !/^[a-zA-Z0-9_\-]{1,160}$/.test(params.reference)) {
    return {
      synced: false,
      code: 'INVALID_IDENTIFIER',
      error: 'Invalid userId or payment reference for Firestore synchronization.',
    };
  }

  let adapter = options?.adapter;
  if (!adapter) {
    const init = initializeFirebaseAdminIfConfigured(options?.env);
    if (!init.firestore) {
      return {
        synced: false,
        code: 'FIREBASE_ADMIN_UNCONFIGURED',
        error: init.error || 'Firebase Admin Firestore is not configured.',
      };
    }
    const db = init.firestore;
    adapter = {
      async applyPaymentOutcome(p: SubscriptionSyncParams) {
        const now = Timestamp.now();
        await db.runTransaction(async (tx) => {
          const [subSnap, paySnap, userSnap] = await Promise.all([
            tx.get(db.collection('subscriptions').where('paymentRef', '==', p.reference).limit(5)),
            tx.get(db.collection('payments').where('reference', '==', p.reference).limit(5)),
            tx.get(db.collection('users').doc(p.userId)),
          ]);

          if (p.outcome === 'failed') {
            for (const docSnap of paySnap.docs) {
              if (docSnap.data()?.userId === p.userId && docSnap.data()?.status !== 'verified') {
                tx.update(docSnap.ref, { status: 'failed' });
              }
            }
            return;
          }

          // p.outcome === 'verified': activate subscription & user profile atomically
          const expiresAtDate = new Date(Date.now() + Math.max(1, p.durationDays) * 86_400_000);
          const expiresAt = Timestamp.fromDate(expiresAtDate);

          if (!subSnap.empty) {
            for (const docSnap of subSnap.docs) {
              const data = docSnap.data();
              if (data?.userId && data.userId !== p.userId) {
                throw new Error('Subscription ownership mismatch during payment activation.');
              }
              if (data?.status === 'active') continue;
              tx.update(docSnap.ref, {
                status: 'active',
                startsAt: now,
                expiresAt,
                paymentRef: p.reference,
                updatedAt: now,
              });
            }
          } else {
            const subId = `sub_${p.reference}`.slice(0, 180);
            tx.set(db.collection('subscriptions').doc(subId), {
              id: subId,
              userId: p.userId,
              planId: p.planId.slice(0, 128),
              planName: p.planName.slice(0, 100),
              amountNgn: p.amountNgn,
              status: 'active',
              paymentRef: p.reference.slice(0, 160),
              provider: 'paystack',
              startsAt: now,
              expiresAt,
              createdAt: now,
              updatedAt: now,
            });
          }

          if (!paySnap.empty) {
            for (const docSnap of paySnap.docs) {
              const data = docSnap.data();
              if (data?.userId && data.userId !== p.userId) {
                throw new Error('Payment record ownership mismatch during verification.');
              }
              tx.update(docSnap.ref, { status: 'verified' });
            }
          } else {
            const payId = `pay_${p.reference}`.slice(0, 180);
            tx.set(db.collection('payments').doc(payId), {
              id: payId,
              userId: p.userId,
              userEmail: p.userEmail.slice(0, 200),
              planId: p.planId.slice(0, 128),
              planName: p.planName.slice(0, 100),
              amountNgn: p.amountNgn,
              currency: p.currency.slice(0, 3),
              reference: p.reference.slice(0, 160),
              provider: 'paystack',
              status: 'verified',
              createdAt: now,
            });
          }

          if (userSnap.exists) {
            tx.update(userSnap.ref, {
              subscriptionPlan: p.planName.slice(0, 80),
              subscriptionStatus: 'active',
              updatedAt: now,
            });
          }
        });
      },
    };
  }

  try {
    await adapter.applyPaymentOutcome(params);
    return { synced: true };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'FIRESTORE_SYNC_FAILED';
    const message = err instanceof Error ? err.message : 'Failed to synchronize subscription state to Firestore.';
    return { synced: false, code, error: message };
  }
}
