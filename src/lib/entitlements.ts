import type {
  Course,
  Examination,
  Lesson,
  LiveSession,
  PlanTier,
  SubscriptionPlan,
  SubscriptionRecord,
  UserProfile,
} from '../types';

export const PLAN_TIER_RANK: Record<PlanTier, number> = {
  free: 0,
  starter: 1,
  standard: 2,
  pro: 3,
};

export interface EntitlementSnapshot {
  tier: PlanTier;
  isAdmin: boolean;
  isExpired: boolean;
  activePlanName: string;
  activePlanId: string | null;
  expiresAtMs: number | null;
  cbtAccess: boolean;
  mockAccess: boolean;
  liveClassAccess: boolean;
  materialAccess: boolean;
  aiTutorAccess: boolean;
}

export function toMillis(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === 'object' && value !== null) {
    if ('toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
      const ms = (value as { toMillis: () => number }).toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if ('toDate' in value && typeof (value as { toDate?: unknown }).toDate === 'function') {
      const d = (value as { toDate: () => Date }).toDate();
      return Number.isNaN(d.getTime()) ? null : d.getTime();
    }
    if ('seconds' in value && typeof (value as { seconds?: unknown }).seconds === 'number') {
      return (value as { seconds: number }).seconds * 1000;
    }
  }
  return null;
}

export function computeExpiryMs(startsAtMs: number, durationDays: number): number {
  const safeDays = Math.max(1, Math.min(1825, Math.round(durationDays || 30)));
  return startsAtMs + safeDays * 86_400_000;
}

export function inferPlanTierFromPlan(plan: Pick<SubscriptionPlan, 'id' | 'name' | 'priceNgn'> | null | undefined, fallbackName?: string): PlanTier {
  const idLower = (plan?.id || '').toLowerCase();
  const label = `${plan?.name || ''} ${fallbackName || ''}`.trim().toLowerCase();

  if (idLower.includes('pro') || /distinction|annual|\bpro\b/.test(label)) return 'pro';
  if (idLower.includes('standard') || /complete|standard/.test(label)) return 'standard';
  if (idLower.includes('starter') || /starter|basic/.test(label)) return 'starter';

  if (plan && typeof plan.priceNgn === 'number') {
    if (plan.priceNgn >= 20000) return 'pro';
    if (plan.priceNgn >= 10000) return 'standard';
    if (plan.priceNgn > 0) return 'starter';
  }
  return 'free';
}

export function getEntitlementSnapshot(params: {
  profile: Pick<UserProfile, 'role' | 'subscriptionPlan' | 'subscriptionStatus'> | null | undefined;
  isAdmin?: boolean;
  subscriptions?: SubscriptionRecord[];
  plans?: SubscriptionPlan[];
  nowMs?: number;
}): EntitlementSnapshot {
  const nowMs = params.nowMs ?? Date.now();
  const isAdmin = Boolean(
    params.isAdmin ||
      params.profile?.role === 'super_admin' ||
      params.profile?.role === 'admin',
  );

  if (isAdmin) {
    return {
      tier: 'pro',
      isAdmin: true,
      isExpired: false,
      activePlanName: params.profile?.subscriptionPlan || 'Administrator Access',
      activePlanId: 'admin',
      expiresAtMs: null,
      cbtAccess: true,
      mockAccess: true,
      liveClassAccess: true,
      materialAccess: true,
      aiTutorAccess: true,
    };
  }

  const profile = params.profile;
  if (!profile) {
    return {
      tier: 'free',
      isAdmin: false,
      isExpired: false,
      activePlanName: 'Free Tier',
      activePlanId: null,
      expiresAtMs: null,
      cbtAccess: true,
      mockAccess: false,
      liveClassAccess: false,
      materialAccess: false,
      aiTutorAccess: false,
    };
  }

  const plans = params.plans ?? [];
  const subs = (params.subscriptions ?? []).filter((s) => s.status === 'active' || s.status === 'expired');

  // Inspect active subscription records for real expiry enforcement
  const activeSubs = subs.filter((s) => s.status === 'active');
  let validActiveSub: SubscriptionRecord | null = null;
  let expiresAtMs: number | null = null;
  let hasOnlyExpiredSubs = false;

  if (activeSubs.length > 0) {
    const stillValid = activeSubs
      .map((sub) => ({ sub, exp: toMillis(sub.expiresAt) }))
      .filter(({ exp }) => exp === null || exp > nowMs)
      .sort((a, b) => (b.exp ?? Number.MAX_SAFE_INTEGER) - (a.exp ?? Number.MAX_SAFE_INTEGER));

    if (stillValid.length > 0) {
      validActiveSub = stillValid[0].sub;
      expiresAtMs = stillValid[0].exp;
    } else {
      hasOnlyExpiredSubs = true;
      expiresAtMs = activeSubs
        .map((sub) => toMillis(sub.expiresAt))
        .filter((v): v is number => v !== null)
        .sort((a, b) => b - a)[0] ?? null;
    }
  }

  if (profile.subscriptionStatus === 'expired' || hasOnlyExpiredSubs) {
    return {
      tier: 'free',
      isAdmin: false,
      isExpired: true,
      activePlanName: profile.subscriptionPlan || 'Free Tier',
      activePlanId: null,
      expiresAtMs,
      cbtAccess: true,
      mockAccess: false,
      liveClassAccess: false,
      materialAccess: false,
      aiTutorAccess: false,
    };
  }

  if (profile.subscriptionStatus !== 'active') {
    return {
      tier: 'free',
      isAdmin: false,
      isExpired: false,
      activePlanName: profile.subscriptionPlan || 'Free Tier',
      activePlanId: null,
      expiresAtMs: null,
      cbtAccess: true,
      mockAccess: false,
      liveClassAccess: false,
      materialAccess: false,
      aiTutorAccess: false,
    };
  }

  // Match plan by subscription record planId first, then profile plan name
  const lookupName = (validActiveSub?.planName || profile.subscriptionPlan || '').trim().toLowerCase();
  const matchedPlan =
    (validActiveSub?.planId ? plans.find((p) => p.id === validActiveSub?.planId) : undefined) ||
    (lookupName ? plans.find((p) => p.name.trim().toLowerCase() === lookupName) : undefined) ||
    null;

  const tier = inferPlanTierFromPlan(matchedPlan, validActiveSub?.planName || profile.subscriptionPlan);

  if (matchedPlan) {
    // Explicit boolean entitlements take priority; aiTutorAccess defaults to tier >= standard only if omitted on older Firestore docs
    const resolvedAiTutor =
      typeof matchedPlan.aiTutorAccess === 'boolean'
        ? matchedPlan.aiTutorAccess
        : PLAN_TIER_RANK[tier] >= PLAN_TIER_RANK.standard;

    return {
      tier,
      isAdmin: false,
      isExpired: false,
      activePlanName: matchedPlan.name,
      activePlanId: matchedPlan.id,
      expiresAtMs,
      cbtAccess: matchedPlan.cbtAccess !== false,
      mockAccess: Boolean(matchedPlan.mockAccess),
      liveClassAccess: Boolean(matchedPlan.liveClassAccess),
      materialAccess: Boolean(matchedPlan.materialAccess),
      aiTutorAccess: resolvedAiTutor,
    };
  }

  // Fallback derived from resolved tier rank when plan catalog isn't matched
  return {
    tier,
    isAdmin: false,
    isExpired: false,
    activePlanName: validActiveSub?.planName || profile.subscriptionPlan || 'Active Plan',
    activePlanId: validActiveSub?.planId || null,
    expiresAtMs,
    cbtAccess: true,
    mockAccess: PLAN_TIER_RANK[tier] >= PLAN_TIER_RANK.standard,
    liveClassAccess: PLAN_TIER_RANK[tier] >= PLAN_TIER_RANK.standard,
    materialAccess: PLAN_TIER_RANK[tier] >= PLAN_TIER_RANK.starter,
    aiTutorAccess: PLAN_TIER_RANK[tier] >= PLAN_TIER_RANK.standard,
  };
}

export function meetsTier(actual: PlanTier, required?: PlanTier): boolean {
  const req = required ?? 'free';
  return PLAN_TIER_RANK[actual] >= PLAN_TIER_RANK[req];
}

export function canAccessCourse(
  course: Pick<Course, 'requiredPlan' | 'isPublished'>,
  snapshot: EntitlementSnapshot,
): boolean {
  if (snapshot.isAdmin) return true;
  if (!course.isPublished) return false;
  return meetsTier(snapshot.tier, course.requiredPlan);
}

export function canAccessLesson(
  lesson: Pick<Lesson, 'isFreePreview' | 'isPublished'>,
  course: Pick<Course, 'requiredPlan' | 'isPublished'>,
  snapshot: EntitlementSnapshot,
): boolean {
  if (snapshot.isAdmin) return true;
  if (!lesson.isPublished || !course.isPublished) return false;
  if (lesson.isFreePreview) return true;
  return meetsTier(snapshot.tier, course.requiredPlan);
}

export function canAccessExam(
  exam: Pick<Examination, 'examType' | 'requiredPlan' | 'isPublished'>,
  snapshot: EntitlementSnapshot,
): boolean {
  if (snapshot.isAdmin) return true;
  if (!exam.isPublished) return false;
  const required = exam.requiredPlan ?? 'free';
  if (required === 'free') return true;
  if (!meetsTier(snapshot.tier, required)) return false;
  if (exam.examType === 'mock' && !snapshot.mockAccess) return false;
  if (exam.examType === 'practice' && !snapshot.cbtAccess) return false;
  return true;
}

export function canAccessLiveSession(
  session: Pick<LiveSession, 'requiredPlan' | 'status'>,
  snapshot: EntitlementSnapshot,
): boolean {
  if (snapshot.isAdmin) return true;
  const required = session.requiredPlan ?? 'free';
  if (required === 'free') return true;
  return meetsTier(snapshot.tier, required) && snapshot.liveClassAccess;
}

export function canAccessAiTutor(snapshot: EntitlementSnapshot): boolean {
  return snapshot.isAdmin || snapshot.aiTutorAccess;
}

export function formatRequiredPlanLabel(plan?: PlanTier): string {
  switch (plan) {
    case 'starter':
      return 'UTME Starter';
    case 'standard':
      return 'Complete UTME';
    case 'pro':
      return 'Distinction Annual';
    default:
      return 'Free Tier';
  }
}
