import crypto from 'crypto';
import { readJsonStore, removeJsonStore, resolveStorePath, writeJsonStoreAtomic } from './durableStore.ts';
import {
  syncPaymentOutcomeToFirestoreAdmin,
  type FirestoreSyncOutcome,
} from './firebaseAdmin.ts';

export type PaymentLedgerStatus =
  | 'initialized'
  | 'pending'
  | 'verified'
  | 'recovered'
  | 'failed'
  | 'abandoned'
  | 'amount_mismatch'
  | 'currency_mismatch';

export interface PaymentLedgerEntry {
  reference: string;
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  expectedAmountNgn: number;
  expectedCurrency: string;
  durationDays: number;
  status: PaymentLedgerStatus;
  paidAmountNgn?: number;
  paidCurrency?: string;
  channel?: string;
  paidAt?: string | null;
  webhookEventIds: string[];
  recoveredFrom?: PaymentLedgerStatus;
  firestoreSubscriptionSynced?: boolean;
  firestoreSyncError?: string;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
}

const DEFAULT_PATH = resolveStorePath('payment_ledger.json', 'PAYMENT_LEDGER_STORE_PATH');
let storePath = DEFAULT_PATH;
let loaded = false;
const ledger = new Map<string, PaymentLedgerEntry>();

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  const rows = readJsonStore<PaymentLedgerEntry[]>(storePath);
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && typeof row.reference === 'string') {
        ledger.set(row.reference, {
          ...row,
          expectedCurrency: (row.expectedCurrency || 'NGN').toUpperCase(),
        });
      }
    }
  }
}

function flush(): void {
  writeJsonStoreAtomic(storePath, Array.from(ledger.values()));
}

function isFinalizedVerified(status: PaymentLedgerStatus): boolean {
  return status === 'verified' || status === 'recovered';
}

export function recordPaymentInitialized(params: {
  reference: string;
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  expectedAmountNgn: number;
  expectedCurrency?: string;
  durationDays: number;
}): PaymentLedgerEntry {
  ensureLoaded();
  const now = new Date().toISOString();
  const entry: PaymentLedgerEntry = {
    reference: params.reference,
    userId: params.userId,
    userEmail: params.userEmail.toLowerCase(),
    planId: params.planId,
    planName: params.planName,
    expectedAmountNgn: params.expectedAmountNgn,
    expectedCurrency: (params.expectedCurrency || 'NGN').toUpperCase(),
    durationDays: params.durationDays,
    status: 'initialized',
    webhookEventIds: [],
    firestoreSubscriptionSynced: false,
    createdAt: now,
    updatedAt: now,
  };
  ledger.set(entry.reference, entry);
  flush();
  return entry;
}

export function getPaymentLedgerEntry(reference: string): PaymentLedgerEntry | null {
  ensureLoaded();
  return ledger.get(reference) ?? null;
}

export function markPaymentFirestoreSyncResult(
  reference: string,
  synced: boolean,
  error?: string,
): void {
  ensureLoaded();
  const entry = ledger.get(reference);
  if (!entry) return;
  entry.firestoreSubscriptionSynced = synced;
  entry.firestoreSyncError = synced ? undefined : error;
  entry.updatedAt = new Date().toISOString();
  flush();
}

export function verifyPaymentSignatureRaw(
  rawBody: Buffer | string,
  signature: unknown,
  secretKey: string,
): boolean {
  if (!secretKey || typeof signature !== 'string' || !signature.trim()) return false;
  const hash = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
  if (signature.length !== hash.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signature, 'utf8'), Buffer.from(hash, 'utf8'));
}

export function settleVerifiedPayment(params: {
  reference: string;
  callerUserId: string;
  callerEmail: string;
  isAdmin: boolean;
  providerStatus: string;
  paidAmountNgn: number;
  paidCurrency?: string;
  channel?: string;
  paidAt?: string | null;
  customerEmail?: string;
}):
  | {
      ok: true;
      alreadyProcessed: boolean;
      verified: boolean;
      entry: PaymentLedgerEntry | null;
      status: PaymentLedgerStatus;
    }
  | { ok: false; httpStatus: number; error: string } {
  ensureLoaded();
  const entry = ledger.get(params.reference);
  const custEmail = (params.customerEmail || '').toLowerCase();

  if (entry) {
    if (!params.isAdmin && entry.userId !== params.callerUserId) {
      return {
        ok: false,
        httpStatus: 403,
        error: 'This payment reference does not belong to your account.',
      };
    }
    if (isFinalizedVerified(entry.status)) {
      return { ok: true, alreadyProcessed: true, verified: true, entry, status: entry.status };
    }
  } else if (!params.isAdmin && custEmail && custEmail !== params.callerEmail.toLowerCase()) {
    return {
      ok: false,
      httpStatus: 403,
      error: 'This payment reference does not belong to your account.',
    };
  }

  const now = new Date().toISOString();
  const normalizedStatus = (params.providerStatus || '').toLowerCase();
  const paidCurrency = (params.paidCurrency || entry?.expectedCurrency || 'NGN').toUpperCase();

  if (normalizedStatus === 'pending' || normalizedStatus === 'ongoing' || normalizedStatus === 'processing') {
    if (entry) {
      entry.status = 'pending';
      entry.updatedAt = now;
      flush();
    }
    return {
      ok: true,
      alreadyProcessed: false,
      verified: false,
      entry: entry ?? null,
      status: 'pending',
    };
  }

  if (normalizedStatus !== 'success') {
    const nextStatus: PaymentLedgerStatus = normalizedStatus === 'abandoned' ? 'abandoned' : 'failed';
    if (entry) {
      entry.status = nextStatus;
      entry.updatedAt = now;
      flush();
    }
    return {
      ok: true,
      alreadyProcessed: false,
      verified: false,
      entry: entry ?? null,
      status: nextStatus,
    };
  }

  // Server-side currency integrity check
  if (entry && paidCurrency !== entry.expectedCurrency) {
    entry.status = 'currency_mismatch';
    entry.paidCurrency = paidCurrency;
    entry.paidAmountNgn = params.paidAmountNgn;
    entry.updatedAt = now;
    flush();
    return {
      ok: false,
      httpStatus: 400,
      error: `Payment currency mismatch: received ${paidCurrency}, expected ${entry.expectedCurrency}.`,
    };
  }

  // Server-side amount integrity check (when initialized record exists)
  if (entry && params.paidAmountNgn + 0.001 < entry.expectedAmountNgn) {
    entry.status = 'amount_mismatch';
    entry.paidAmountNgn = params.paidAmountNgn;
    entry.paidCurrency = paidCurrency;
    entry.updatedAt = now;
    flush();
    return {
      ok: false,
      httpStatus: 400,
      error: `Payment amount mismatch: received ${paidCurrency} ${params.paidAmountNgn}, expected ${entry.expectedCurrency} ${entry.expectedAmountNgn}.`,
    };
  }

  if (entry) {
    const wasRecoverable =
      entry.status === 'pending' || entry.status === 'failed' || entry.status === 'abandoned';
    if (wasRecoverable) {
      entry.recoveredFrom = entry.status;
    }
    entry.status = wasRecoverable ? 'recovered' : 'verified';
    entry.paidAmountNgn = params.paidAmountNgn;
    entry.paidCurrency = paidCurrency;
    entry.channel = params.channel || 'card';
    entry.paidAt = params.paidAt || now;
    entry.verifiedAt = now;
    entry.updatedAt = now;
    flush();
    return {
      ok: true,
      alreadyProcessed: false,
      verified: true,
      entry,
      status: entry.status,
    };
  }

  return { ok: true, alreadyProcessed: false, verified: true, entry: null, status: 'verified' };
}

export function recordWebhookEvent(params: {
  reference: string;
  event: string;
  eventKey: string;
  providerStatus: string;
  paidAmountNgn?: number;
  paidCurrency?: string;
  channel?: string;
}): { duplicate: boolean; status: PaymentLedgerStatus | 'untracked' } {
  ensureLoaded();
  const entry = ledger.get(params.reference);
  if (!entry) return { duplicate: false, status: 'untracked' };
  if (entry.webhookEventIds.includes(params.eventKey)) {
    return { duplicate: true, status: entry.status };
  }

  entry.webhookEventIds.push(params.eventKey);
  const now = new Date().toISOString();
  entry.updatedAt = now;

  const paidCurrency = (params.paidCurrency || entry.expectedCurrency || 'NGN').toUpperCase();

  if (params.event === 'charge.success' && params.providerStatus === 'success') {
    const amount = Number(params.paidAmountNgn) || 0;
    if (paidCurrency !== entry.expectedCurrency) {
      entry.status = 'currency_mismatch';
      entry.paidCurrency = paidCurrency;
      entry.paidAmountNgn = amount;
    } else if (amount + 0.001 < entry.expectedAmountNgn) {
      entry.status = 'amount_mismatch';
      entry.paidAmountNgn = amount;
      entry.paidCurrency = paidCurrency;
    } else if (!isFinalizedVerified(entry.status)) {
      const wasRecoverable =
        entry.status === 'pending' || entry.status === 'failed' || entry.status === 'abandoned';
      if (wasRecoverable) entry.recoveredFrom = entry.status;
      entry.status = wasRecoverable ? 'recovered' : 'verified';
      entry.paidAmountNgn = amount;
      entry.paidCurrency = paidCurrency;
      entry.channel = params.channel || entry.channel;
      entry.verifiedAt = now;
    }
  } else if (params.event === 'charge.failed' && !isFinalizedVerified(entry.status)) {
    entry.status = 'failed';
  } else if (params.event === 'charge.pending' && !isFinalizedVerified(entry.status)) {
    entry.status = 'pending';
  }

  flush();
  return { duplicate: false, status: entry.status };
}

export interface PaystackApiTransactionData {
  status: string;
  amountKobo: number;
  currency: string;
  channel?: string;
  paidAt?: string | null;
  customerEmail?: string;
  metadata?: Record<string, unknown>;
}

export type PaystackVerifyFetcher = (
  reference: string,
  secretKey: string,
) => Promise<{ ok: boolean; data?: PaystackApiTransactionData; error?: string }>;

export async function fetchPaystackTransactionVerification(
  reference: string,
  secretKey: string,
): Promise<{ ok: boolean; data?: PaystackApiTransactionData; error?: string }> {
  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${secretKey}` } },
  );
  const body = (await response.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: {
      status?: string;
      amount?: number;
      currency?: string;
      channel?: string;
      paid_at?: string;
      customer?: { email?: string };
      metadata?: Record<string, unknown>;
    };
  };
  if (!response.ok || body.status !== true || !body.data) {
    return {
      ok: false,
      error: body.message || `Paystack verification failed (HTTP ${response.status}).`,
    };
  }
  return {
    ok: true,
    data: {
      status: String(body.data.status || 'failed').toLowerCase(),
      amountKobo: Number(body.data.amount || 0),
      currency: typeof body.data.currency === 'string' ? body.data.currency.toUpperCase() : 'NGN',
      channel: body.data.channel || 'card',
      paidAt: body.data.paid_at || null,
      customerEmail: body.data.customer?.email,
      metadata: body.data.metadata,
    },
  };
}

export type PaymentVerificationLifecycleOutcome =
  | {
      ok: true;
      verified: boolean;
      alreadyProcessed: boolean;
      status: PaymentLedgerStatus;
      amountNgn: number;
      currency: string;
      channel: string;
      paidAt: string | null;
      subscriptionActivated: boolean;
      firestoreSynced: boolean;
      firestoreSyncError?: string;
      planId?: string;
      planName?: string;
    }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      verified: false;
    };

/**
 * Full authoritative payment verification and subscription activation workflow.
 * Both `/api/payments/verify` AND Paystack webhook `charge.success` route through here so
 * a webhook claim NEVER activates a subscription without independent server-side Paystack
 * API verification, ownership verification, amount/currency matching, and atomic Firestore sync.
 */
export async function verifyAndActivatePaymentLifecycle(params: {
  reference: string;
  secretKey: string;
  defaultCurrency: string;
  callerUserId: string;
  callerEmail: string;
  isAdmin: boolean;
  webhookEventKey?: string;
  fetchTransaction?: PaystackVerifyFetcher;
  syncFirestore?: (entry: PaymentLedgerEntry, outcome: 'verified' | 'failed') => Promise<FirestoreSyncOutcome>;
}): Promise<PaymentVerificationLifecycleOutcome> {
  ensureLoaded();
  const existing = ledger.get(params.reference);

  if (existing && params.webhookEventKey && existing.webhookEventIds.includes(params.webhookEventKey)) {
    return {
      ok: true,
      verified: isFinalizedVerified(existing.status),
      alreadyProcessed: true,
      status: existing.status,
      amountNgn: existing.paidAmountNgn ?? existing.expectedAmountNgn,
      currency: existing.paidCurrency ?? existing.expectedCurrency,
      channel: existing.channel || 'card',
      paidAt: existing.paidAt ?? null,
      subscriptionActivated: Boolean(existing.firestoreSubscriptionSynced),
      firestoreSynced: Boolean(existing.firestoreSubscriptionSynced),
      firestoreSyncError: existing.firestoreSyncError,
      planId: existing.planId,
      planName: existing.planName,
    };
  }

  // Ownership check before querying external API when entry exists
  if (existing && !params.isAdmin && existing.userId !== params.callerUserId) {
    return {
      ok: false,
      httpStatus: 403,
      error: 'This payment reference does not belong to your account.',
      verified: false,
    };
  }

  const fetcher = params.fetchTransaction ?? fetchPaystackTransactionVerification;
  let apiResult: { ok: boolean; data?: PaystackApiTransactionData; error?: string };
  try {
    apiResult = await fetcher(params.reference, params.secretKey);
  } catch {
    return {
      ok: false,
      httpStatus: 502,
      error: 'Unable to contact Paystack verification API.',
      verified: false,
    };
  }

  const paidAmountNgn = apiResult.data?.amountKobo ? apiResult.data.amountKobo / 100 : 0;
  const paidCurrency = apiResult.data?.currency || params.defaultCurrency;
  const providerStatus = apiResult.ok && apiResult.data ? apiResult.data.status : 'failed';

  const settled = settleVerifiedPayment({
    reference: params.reference,
    callerUserId: params.callerUserId,
    callerEmail: params.callerEmail,
    isAdmin: params.isAdmin,
    providerStatus,
    paidAmountNgn,
    paidCurrency,
    channel: apiResult.data?.channel || 'card',
    paidAt: apiResult.data?.paidAt || null,
    customerEmail: apiResult.data?.customerEmail,
  });

  if (existing && params.webhookEventKey && !existing.webhookEventIds.includes(params.webhookEventKey)) {
    existing.webhookEventIds.push(params.webhookEventKey);
    flush();
  }

  if (!settled.ok) {
    return {
      ok: false,
      httpStatus: settled.httpStatus,
      error: settled.error,
      verified: false,
    };
  }

  const entry = settled.entry;
  const syncFn =
    params.syncFirestore ??
    ((target: PaymentLedgerEntry, outcome: 'verified' | 'failed') =>
      syncPaymentOutcomeToFirestoreAdmin({
        reference: target.reference,
        userId: target.userId,
        userEmail: target.userEmail,
        planId: target.planId,
        planName: target.planName,
        amountNgn: target.expectedAmountNgn,
        currency: target.expectedCurrency,
        durationDays: target.durationDays,
        outcome,
      }));

  // Sync failed status on payment record without activating any subscription
  if (!settled.verified) {
    if (entry && (settled.status === 'failed' || settled.status === 'abandoned')) {
      await syncFn(entry, 'failed').catch(() => {});
    }
    return {
      ok: true,
      verified: false,
      alreadyProcessed: settled.alreadyProcessed,
      status: settled.status,
      amountNgn: paidAmountNgn,
      currency: paidCurrency,
      channel: apiResult.data?.channel || 'card',
      paidAt: apiResult.data?.paidAt || null,
      subscriptionActivated: false,
      firestoreSynced: false,
      planId: entry?.planId,
      planName: entry?.planName,
    };
  }

  // Verified transaction: atomically activate Firestore subscription once
  if (!entry) {
    return {
      ok: true,
      verified: true,
      alreadyProcessed: settled.alreadyProcessed,
      status: settled.status,
      amountNgn: paidAmountNgn,
      currency: paidCurrency,
      channel: apiResult.data?.channel || 'card',
      paidAt: apiResult.data?.paidAt || null,
      subscriptionActivated: false,
      firestoreSynced: false,
      firestoreSyncError: 'No initialized payment ledger record found to bind subscription plan.',
    };
  }

  if (entry.firestoreSubscriptionSynced) {
    return {
      ok: true,
      verified: true,
      alreadyProcessed: true,
      status: settled.status,
      amountNgn: entry.paidAmountNgn ?? paidAmountNgn,
      currency: entry.paidCurrency ?? paidCurrency,
      channel: entry.channel || 'card',
      paidAt: entry.paidAt ?? null,
      subscriptionActivated: true,
      firestoreSynced: true,
      planId: entry.planId,
      planName: entry.planName,
    };
  }

  const syncOutcome = await syncFn(entry, 'verified');
  markPaymentFirestoreSyncResult(entry.reference, syncOutcome.synced, syncOutcome.error);

  return {
    ok: true,
    verified: true,
    alreadyProcessed: settled.alreadyProcessed,
    status: settled.status,
    amountNgn: entry.paidAmountNgn ?? paidAmountNgn,
    currency: entry.paidCurrency ?? paidCurrency,
    channel: entry.channel || 'card',
    paidAt: entry.paidAt ?? null,
    subscriptionActivated: syncOutcome.synced,
    firestoreSynced: syncOutcome.synced,
    ...(syncOutcome.synced ? {} : { firestoreSyncError: syncOutcome.error }),
    planId: entry.planId,
    planName: entry.planName,
  };
}

export function configurePaymentLedgerForTests(customPath: string): void {
  storePath = customPath;
  ledger.clear();
  loaded = false;
}

export function reloadPaymentLedgerForTests(): void {
  ledger.clear();
  loaded = false;
}

export function resetPaymentLedgerForTests(): void {
  ledger.clear();
  loaded = true;
  removeJsonStore(storePath);
}
