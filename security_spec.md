# Security Specification — VarsityEdge Digital Learning & Examination Platform

## 1. Data Invariants
1. **Strict RBAC & Zero Self-Elevation**: Every new `/users/{userId}` document created by a non-admin MUST have `role == 'student'` and `subscriptionStatus == 'free'`. Users cannot edit `role`, `subscriptionStatus`, `subscriptionPlan`, or `uid`.
2. **PII Isolation**: `/users/{userId}` contains `email` and `phone` and is readable strictly by `isOwner(userId)` or `isAdmin()`. Public instructor profiles live in `/instructors` with zero private email/phone data.
3. **Answer Key Protection**: `/questions` stores `correctIndex` and `explanation` and is readable/writable strictly by `isAdmin()`. Student exam clients receive stripped questions from the server API and submit answers to the server for grading.
4. **Immutable Audit Logs**: `/audit_logs` are append-only (`allow update, delete: if false;`) and writable strictly by `isAdmin()`.
5. **Payment Verification Integrity**: `/subscriptions` and `/payments` records cannot be self-activated to `active` or `verified` by client writes alone; only admins or server-verified flows may manage active status.
6. **Terminal Exam Attempt Locking**: `/exam_attempts` are immutable once written with `status == 'completed'`. Only admins may delete/correct.
7. **Temporal Integrity & Path Hardening**: Every single-doc path variable checks `isValidId()`. Every string enforces `.size()` limits. Every list query enforces explicit ownership/publication filtering on `resource.data`.

## 2. The Dirty Dozen Adversarial Payloads
1. Self-elevation on user registration: `{ "uid": "u1", "role": "super_admin", "subscriptionStatus": "active" }` -> DENIED
2. Shadow field injection on user update: `{ "displayName": "Ada", "isAdmin": true }` -> DENIED
3. Cross-user PII read: `get /users/other_uid` as non-admin student -> DENIED
4. Answer key scraping: `list /questions` as student -> DENIED
5. Forged exam result impersonation: `create /exam_attempts` with `userId: "other_uid"` -> DENIED
6. Tampering with completed exam attempt: `update /exam_attempts/a1` changing `score` -> DENIED
7. Unverified email admin spoof: `token.email == "oghenejivwereomonigho@gmail.com"`, `email_verified == false` -> DENIED
8. Oversized ID poisoning: `doc(db, "courses", "a".repeat(500))` -> DENIED
9. Oversized payload DoW: `support_requests.message` with 10,000 characters -> DENIED
10. Unauthorized course creation: `create /courses/c1` as student -> DENIED
11. Audit log deletion: `delete /audit_logs/l1` even as admin -> DENIED
12. Cross-user notification snooping: `list /notifications` where `userId != auth.uid` -> DENIED

## 3. Verification Note
All 12 payloads are blocked by explicit validation blueprints, `hasOnly` allowlists, `email_verified == true`, owner-scoped `allow list` expressions, and immutable state locks inside `firestore.rules`.
