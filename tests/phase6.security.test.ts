import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  extractBearerToken,
  verifyFirebaseIdTokenWithCerts,
} from '../server/auth.ts';
import {
  canAccessAiTutor,
  canAccessCourse,
  canAccessExam,
  canAccessLesson,
  canAccessLiveSession,
  computeExpiryMs,
  getEntitlementSnapshot,
} from '../src/lib/entitlements.ts';
import type { SubscriptionPlan, SubscriptionRecord, UserProfile } from '../src/types.ts';

const TEST_PROJECT = 'varsity-edge-test-project';
const TEST_KID = 'test-key-1';
const NOW_SEC = 1_800_000_000;
const NOW_MS = NOW_SEC * 1000;

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function signJwt(
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
  signingKey = privateKey,
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: TEST_KID, ...headerOverrides };
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), signingKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: TEST_PROJECT,
    iss: `https://securetoken.google.com/${TEST_PROJECT}`,
    sub: 'student-uid-123',
    email: 'scholar@example.com',
    email_verified: true,
    name: 'Test Scholar',
    iat: NOW_SEC - 60,
    exp: NOW_SEC + 3600,
    ...overrides,
  };
}

const TEST_PLANS: SubscriptionPlan[] = [
  {
    id: 'plan-starter',
    name: 'UTME Starter',
    audience: 'UTME candidates',
    description: 'Starter plan',
    priceNgn: 5000,
    durationDays: 30,
    cbtAccess: true,
    mockAccess: false,
    liveClassAccess: false,
    materialAccess: true,
    aiTutorAccess: false,
    isActive: true,
    isPopular: false,
    orderIndex: 1,
  },
  {
    id: 'plan-standard',
    name: 'Complete UTME',
    audience: 'UTME candidates',
    description: 'Complete plan',
    priceNgn: 15000,
    durationDays: 90,
    cbtAccess: true,
    mockAccess: true,
    liveClassAccess: true,
    materialAccess: true,
    aiTutorAccess: true,
    isActive: true,
    isPopular: true,
    orderIndex: 2,
  },
  {
    id: 'plan-pro',
    name: 'Distinction Annual',
    audience: 'All-access scholars',
    description: 'Annual pro plan',
    priceNgn: 25000,
    durationDays: 365,
    cbtAccess: true,
    mockAccess: true,
    liveClassAccess: true,
    materialAccess: true,
    aiTutorAccess: true,
    isActive: true,
    isPopular: false,
    orderIndex: 3,
  },
];

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'student-1',
    displayName: 'Ada Obi',
    email: 'ada@example.com',
    role: 'student',
    subscriptionPlan: 'Free Tier',
    subscriptionStatus: 'free',
    ...overrides,
  };
}

/* ============================================================
   1. RS256 FIREBASE ID TOKEN VERIFICATION
   ============================================================ */
test('RS256 token verification accepts valid signed token', () => {
  const token = signJwt(validPayload());
  const verified = verifyFirebaseIdTokenWithCerts(token, { [TEST_KID]: PUBLIC_PEM }, TEST_PROJECT, NOW_SEC);
  assert.equal(verified.uid, 'student-uid-123');
  assert.equal(verified.email, 'scholar@example.com');
  assert.equal(verified.emailVerified, true);
});

test('RS256 token verification rejects malformed, expired, wrong audience/issuer, unknown kid, and tampered tokens', () => {
  const certs = { [TEST_KID]: PUBLIC_PEM };

  assert.throws(() => verifyFirebaseIdTokenWithCerts('not-a-jwt', certs, TEST_PROJECT, NOW_SEC));

  const expired = signJwt(validPayload({ exp: NOW_SEC - 10 }));
  assert.throws(() => verifyFirebaseIdTokenWithCerts(expired, certs, TEST_PROJECT, NOW_SEC), /expired/i);

  const futureIat = signJwt(validPayload({ iat: NOW_SEC + 999 }));
  assert.throws(() => verifyFirebaseIdTokenWithCerts(futureIat, certs, TEST_PROJECT, NOW_SEC), /future/i);

  const wrongAud = signJwt(validPayload({ aud: 'attacker-project' }));
  assert.throws(() => verifyFirebaseIdTokenWithCerts(wrongAud, certs, TEST_PROJECT, NOW_SEC), /audience/i);

  const wrongIss = signJwt(validPayload({ iss: 'https://evil.example.com/project' }));
  assert.throws(() => verifyFirebaseIdTokenWithCerts(wrongIss, certs, TEST_PROJECT, NOW_SEC), /issuer/i);

  const badAlg = signJwt(validPayload(), { alg: 'HS256' });
  assert.throws(() => verifyFirebaseIdTokenWithCerts(badAlg, certs, TEST_PROJECT, NOW_SEC), /algorithm/i);

  const unknownKid = signJwt(validPayload(), { kid: 'unknown-kid' });
  assert.throws(() => verifyFirebaseIdTokenWithCerts(unknownKid, certs, TEST_PROJECT, NOW_SEC), /unknown/i);

  // Tamper payload after signing
  const valid = signJwt(validPayload());
  const [h, , s] = valid.split('.');
  const forgedPayload = Buffer.from(JSON.stringify(validPayload({ sub: 'admin-uid' }))).toString('base64url');
  assert.throws(
    () => verifyFirebaseIdTokenWithCerts(`${h}.${forgedPayload}.${s}`, certs, TEST_PROJECT, NOW_SEC),
    /signature/i,
  );
});

test('extractBearerToken parses valid Authorization header safely', () => {
  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer token-123'), 'token-123');
  assert.equal(extractBearerToken('Basic abc'), null);
  assert.equal(extractBearerToken(''), null);
  assert.equal(extractBearerToken(undefined), null);
});

/* ============================================================
   2. ENTITLEMENT & SUBSCRIPTION EXPIRY MATRIX
   ============================================================ */
test('Entitlement matrix enforces free, starter, standard, pro, expired, and admin access', () => {
  const freeEnt = getEntitlementSnapshot({ profile: makeProfile(), plans: TEST_PLANS, nowMs: NOW_MS });
  assert.equal(freeEnt.tier, 'free');
  assert.equal(canAccessCourse({ requiredPlan: 'free', isPublished: true }, freeEnt), true);
  assert.equal(canAccessCourse({ requiredPlan: 'starter', isPublished: true }, freeEnt), false);
  assert.equal(canAccessLesson({ isFreePreview: true, isPublished: true }, { requiredPlan: 'pro', isPublished: true }, freeEnt), true);
  assert.equal(canAccessLesson({ isFreePreview: false, isPublished: true }, { requiredPlan: 'standard', isPublished: true }, freeEnt), false);
  assert.equal(canAccessExam({ examType: 'mock', requiredPlan: 'free', isPublished: true }, freeEnt), true);
  assert.equal(canAccessExam({ examType: 'mock', requiredPlan: 'standard', isPublished: true }, freeEnt), false);
  assert.equal(canAccessLiveSession({ requiredPlan: 'standard', status: 'live' }, freeEnt), false);
  assert.equal(canAccessAiTutor(freeEnt), false);

  const starterEnt = getEntitlementSnapshot({
    profile: makeProfile({ subscriptionPlan: 'UTME Starter', subscriptionStatus: 'active' }),
    plans: TEST_PLANS,
    nowMs: NOW_MS,
  });
  assert.equal(starterEnt.tier, 'starter');
  assert.equal(canAccessCourse({ requiredPlan: 'starter', isPublished: true }, starterEnt), true);
  assert.equal(canAccessCourse({ requiredPlan: 'standard', isPublished: true }, starterEnt), false);
  assert.equal(canAccessExam({ examType: 'practice', requiredPlan: 'starter', isPublished: true }, starterEnt), true);
  assert.equal(canAccessExam({ examType: 'mock', requiredPlan: 'starter', isPublished: true }, starterEnt), false);
  assert.equal(canAccessAiTutor(starterEnt), false);

  const activeFutureSub: SubscriptionRecord = {
    id: 'sub-1',
    userId: 'student-1',
    planId: 'plan-standard',
    planName: 'Complete UTME',
    amountNgn: 15000,
    status: 'active',
    paymentRef: 'VE-1',
    provider: 'paystack',
    expiresAt: new Date(computeExpiryMs(NOW_MS, 30)).toISOString(),
  };
  const stdEnt = getEntitlementSnapshot({
    profile: makeProfile({ subscriptionPlan: 'Complete UTME', subscriptionStatus: 'active' }),
    subscriptions: [activeFutureSub],
    plans: TEST_PLANS,
    nowMs: NOW_MS,
  });
  assert.equal(stdEnt.tier, 'standard');
  assert.equal(stdEnt.isExpired, false);
  assert.equal(canAccessCourse({ requiredPlan: 'standard', isPublished: true }, stdEnt), true);
  assert.equal(canAccessCourse({ requiredPlan: 'pro', isPublished: true }, stdEnt), false);
  assert.equal(canAccessLiveSession({ requiredPlan: 'standard', status: 'live' }, stdEnt), true);
  assert.equal(canAccessAiTutor(stdEnt), true);

  // Critical expiry safeguard: even if profile.subscriptionStatus is still 'active', a past expiresAt revokes paid access
  const expiredSub: SubscriptionRecord = {
    ...activeFutureSub,
    id: 'sub-expired',
    expiresAt: new Date(NOW_MS - 60_000).toISOString(),
  };
  const expiredEnt = getEntitlementSnapshot({
    profile: makeProfile({ subscriptionPlan: 'Complete UTME', subscriptionStatus: 'active' }),
    subscriptions: [expiredSub],
    plans: TEST_PLANS,
    nowMs: NOW_MS,
  });
  assert.equal(expiredEnt.isExpired, true);
  assert.equal(expiredEnt.tier, 'free');
  assert.equal(canAccessAiTutor(expiredEnt), false);
  assert.equal(canAccessLiveSession({ requiredPlan: 'standard', status: 'live' }, expiredEnt), false);
  assert.equal(canAccessExam({ examType: 'mock', requiredPlan: 'standard', isPublished: true }, expiredEnt), false);

  // Unpublished courses/exams remain hidden from students, accessible to admins
  const adminEnt = getEntitlementSnapshot({
    profile: makeProfile({ role: 'admin' }),
    isAdmin: true,
    plans: TEST_PLANS,
    nowMs: NOW_MS,
  });
  assert.equal(canAccessCourse({ requiredPlan: 'pro', isPublished: false }, stdEnt), false);
  assert.equal(canAccessCourse({ requiredPlan: 'pro', isPublished: false }, adminEnt), true);
  assert.equal(canAccessExam({ examType: 'mock', requiredPlan: 'pro', isPublished: false }, adminEnt), true);
  assert.equal(canAccessAiTutor(adminEnt), true);
});

/* ============================================================
   3. LIVE EXPRESS SERVER SECURITY & ROUTE TESTS
   ============================================================ */
const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Live HTTP security checks reject unauthenticated/invalid requests and strip CBT answers', async () => {
  const health = await fetch(`${BASE_URL}/api/health`);
  assert.equal(health.status, 200);

  // Protected endpoints must reject missing Bearer tokens
  const entNoAuth = await fetch(`${BASE_URL}/api/entitlements`);
  assert.equal(entNoAuth.status, 401);

  const entBadAuth = await fetch(`${BASE_URL}/api/entitlements`, {
    headers: { Authorization: 'Bearer invalid.token.here' },
  });
  assert.equal(entBadAuth.status, 401);

  const aiNoAuth = await fetch(`${BASE_URL}/api/ai-tutor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject: 'Mathematics', messages: [{ role: 'user', text: 'Hi' }] }),
  });
  assert.equal(aiNoAuth.status, 401);

  const liveNoAuth = await fetch(`${BASE_URL}/api/live/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'live-1', roomName: 'room-1' }),
  });
  assert.equal(liveNoAuth.status, 401);

  const payInitNoAuth = await fetch(`${BASE_URL}/api/payments/initialize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ planId: 'plan-standard', amountNgn: 1 }),
  });
  assert.equal(payInitNoAuth.status, 401);

  const payVerifyNoAuth = await fetch(`${BASE_URL}/api/payments/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference: 'VE-TEST-1' }),
  });
  assert.equal(payVerifyNoAuth.status, 401);

  // Webhook must reject invalid signature (401) or fail closed if PAYSTACK_SECRET_KEY is not configured (503)
  const webhookBadSig = await fetch(`${BASE_URL}/api/payments/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-paystack-signature': 'deadbeef',
    },
    body: JSON.stringify({ event: 'charge.success', data: { reference: 'VE-FAKE' } }),
  });
  assert.ok(
    webhookBadSig.status === 401 || webhookBadSig.status === 503,
    `Expected 401 or 503 from webhook, received ${webhookBadSig.status}`,
  );

  // Free CBT paper must remain accessible and strictly omit correctIndex & explanation
  const paperRes = await fetch(`${BASE_URL}/api/exams/exam-jamb-math-mock/paper`);
  assert.equal(paperRes.status, 200);
  const paper = (await paperRes.json()) as {
    questions: Array<Record<string, unknown>>;
  };
  assert.ok(paper.questions.length > 0);
  for (const q of paper.questions) {
    assert.equal('correctIndex' in q, false, 'correctIndex must never be exposed in CBT paper response');
    assert.equal('explanation' in q, false, 'explanation must never be exposed in CBT paper response');
  }
});
