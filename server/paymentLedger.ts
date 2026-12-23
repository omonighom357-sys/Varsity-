import crypto from 'crypto';
import { readJsonStore, removeJsonStore, resolveStorePath, writeJsonStoreAtomic } from './durableStore.ts';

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
      return { ok: false, httpStatus: 403, error: 'This payment reference does not belong to your account.' };
    }
    if (isFinalizedVerified(entry.status)) {
      // Idempotent duplicate verification: never double-activate
      return { ok: true, alreadyProcessed: true, verified: true, entry, status: entry.status };
    }
  } else if (!params.isAdmin && custEmail && custEmail !== params.callerEmail.toLowerCase()) {
    return { ok: false, httpStatus: 403, error: 'This payment reference does not belong to your account.' };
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
    return { ok: true, alreadyProcessed: false, verified: false, entry: entry ?? null, status: 'pending' };
  }

  if (normalizedStatus !== 'success') {
    const nextStatus: PaymentLedgerStatus = normalizedStatus === 'abandoned' ? 'abandoned' : 'failed';
    if (entry) {
      entry.status = nextStatus;
      entry.updatedAt = now;
      flush();
    }
    return { ok: true, alreadyProcessed: false, verified: false, entry: entry ?? null, status: nextStatus };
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
    return { ok: true, alreadyProcessed: false, verified: true, entry, status: entry.status };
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
