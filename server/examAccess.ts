import { canAccessExam, getEntitlementSnapshot, type EntitlementSnapshot } from '../src/lib/entitlements.ts';
import type { DynamicExamConfig } from './examBank.ts';

export type ExamAccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      status: 401 | 403 | 404;
      code: 'NOT_FOUND' | 'AUTH_REQUIRED' | 'SUBSCRIPTION_EXPIRED' | 'ENTITLEMENT_REQUIRED';
      error: string;
      requiredPlan?: string;
    };

/**
 * Single authoritative server-side exam access check used across /start, /paper, and /submit.
 */
export function evaluateExamAccess(
  config: DynamicExamConfig | null,
  caller: { isAuthenticated: boolean; entitlements?: EntitlementSnapshot } | null,
  action: 'open' | 'begin' | 'submit' = 'open',
): ExamAccessDecision {
  if (!config) {
    return {
      allowed: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Examination not found.',
    };
  }

  const entitlements = caller?.entitlements ?? getEntitlementSnapshot({ profile: null });
  if (config.isPublished === false && !entitlements.isAdmin) {
    return {
      allowed: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'This examination is not currently published.',
    };
  }

  const requiredPlan = config.requiredPlan ?? 'free';
  if (requiredPlan !== 'free') {
    if (!caller?.isAuthenticated) {
      return {
        allowed: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        error: `Please sign in with an active subscription to ${action} this examination.`,
      };
    }
    const allowed = canAccessExam(
      {
        requiredPlan,
        examType: config.examType === 'practice' ? 'practice' : 'mock',
        isPublished: config.isPublished !== false,
      },
      entitlements,
    );
    if (!allowed) {
      return {
        allowed: false,
        status: 403,
        code: entitlements.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
        error: entitlements.isExpired
          ? `Your subscription has expired. Renew your ${requiredPlan} plan to ${action} this examination.`
          : `This examination requires an active ${requiredPlan} subscription plan.`,
        requiredPlan,
      };
    }
  }

  return { allowed: true };
}
