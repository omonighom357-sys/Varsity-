import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLiveSessionRecord,
  deleteClassroomMessage,
  deleteLiveSessionRecord,
  getAuthorizedPlaybackInfo,
  getAuthorizedRecording,
  getInternalLiveSession,
  getSessionAttendanceReport,
  listLiveMessagesForCaller,
  listLiveSessions,
  mintStreamToken,
  moderateClassroomMessage,
  postClassroomMessage,
  recordAttendanceHeartbeat,
  recordAttendanceJoin,
  recordAttendanceLeave,
  resetLiveClassroomStoreForTests,
  toggleQuestionUpvote,
  transitionSessionStatus,
  updateLiveSessionRecord,
  validateSafeBroadcastUrl,
  verifyStreamToken,
} from '../server/liveClassroom.ts';
import { getEntitlementSnapshot } from '../src/lib/entitlements.ts';
import { INITIAL_PLANS } from '../src/lib/catalog.ts';
import type { UserProfile } from '../src/types.ts';

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: overrides.uid || 'student-1',
    email: overrides.email || 'student@example.com',
    displayName: overrides.displayName || 'Adaeze Okafor',
    role: overrides.role || 'student',
    subscriptionPlan: overrides.subscriptionPlan || 'Free Tier',
    subscriptionStatus: overrides.subscriptionStatus || 'free',
  };
}

test('Phase 5: URL validator allows HTTPS broadcast URLs and blocks dangerous or private URLs', () => {
  assert.equal(validateSafeBroadcastUrl('https://customer-demo.cloudflarestream.com/abc/manifest/video.m3u8').ok, true);
  assert.equal(validateSafeBroadcastUrl('').ok, true);

  assert.equal(validateSafeBroadcastUrl('javascript:alert(1)').ok, false);
  assert.equal(validateSafeBroadcastUrl('data:text/html,<script>alert(1)</script>').ok, false);
  assert.equal(validateSafeBroadcastUrl('http://127.0.0.1:8080/stream.m3u8').ok, false);
  assert.equal(validateSafeBroadcastUrl('http://localhost/internal').ok, false);
  assert.equal(validateSafeBroadcastUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateSafeBroadcastUrl('http://192.168.1.10/cam').ok, false);
  assert.equal(validateSafeBroadcastUrl('https://user:pass@example.com/stream').ok, false);
});

test('Phase 5: session lifecycle, private URL stripping, and safe playback config', () => {
  resetLiveClassroomStoreForTests();

  const created = createLiveSessionRecord(
    {
      title: 'JAMB Physics Waves Clinic',
      subject: 'Physics',
      examBoard: 'JAMB',
      courseId: 'course-jamb-physics',
      description: 'Refraction and standing waves clinic.',
      scheduledStart: '2026-12-30T15:00:00.000Z',
      durationMinutes: 90,
      requiredPlan: 'standard',
      broadcastProvider: 'hls',
      playbackUrl: 'https://cdn.example.com/live/waves.m3u8',
      recordingUrl: 'https://cdn.example.com/vod/waves-replay.m3u8',
      recordingAvailable: true,
    },
    { uid: 'inst-1', displayName: 'Dr. Bello' },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const sid = created.session.id;
  // Public listing MUST NOT leak private playback or recording URLs
  const listed = listLiveSessions().find((s) => s.id === sid) as unknown as Record<string, unknown>;
  assert.ok(listed);
  assert.equal('privatePlaybackUrl' in listed, false);
  assert.equal('privateRecordingUrl' in listed, false);

  // Scheduled -> Live -> Ended lifecycle
  const started = transitionSessionStatus(sid, 'live');
  assert.equal(started.ok, true);
  assert.equal(started.ok && started.session.status, 'live');
  assert.ok(started.ok && started.session.actualStartedAt);

  const edited = updateLiveSessionRecord(sid, { title: 'JAMB Physics Waves Mastery' });
  assert.equal(edited.ok, true);
  assert.equal(edited.ok && edited.session.title, 'JAMB Physics Waves Mastery');

  const internal = getInternalLiveSession(sid);
  assert.ok(internal);
  const pb = getAuthorizedPlaybackInfo(internal!);
  assert.equal(pb.configured, true);
  assert.equal(pb.playbackUrl, 'https://cdn.example.com/live/waves.m3u8');

  const ended = transitionSessionStatus(sid, 'ended');
  assert.equal(ended.ok, true);
  assert.equal(ended.ok && ended.session.status, 'ended');

  // Cannot restart an ended session
  const restart = transitionSessionStatus(sid, 'live');
  assert.equal(restart.ok, false);
  if (!restart.ok) assert.equal(restart.status, 409);

  assert.equal(deleteLiveSessionRecord(sid), true);
  assert.equal(getInternalLiveSession(sid), null);
});

test('Phase 5: server-authoritative attendance deduplicates joins, calculates duration, and closes on end', () => {
  resetLiveClassroomStoreForTests();
  const created = createLiveSessionRecord(
    {
      title: 'WAEC Biology Genetics Review',
      subject: 'Biology',
      examBoard: 'WAEC',
      scheduledStart: '2026-12-29T10:00:00.000Z',
      durationMinutes: 60,
    },
    { uid: 'inst-1', displayName: 'Prof. Nwachukwu' },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const sid = created.session.id;
  transitionSessionStatus(sid, 'live');

  const t0 = 1_700_000_000_000;
  const firstJoin = recordAttendanceJoin(sid, 'stu-1', 'Tunde', t0);
  assert.equal(firstJoin.isNewJoin, true);
  assert.equal(firstJoin.attendance.joinCount, 1);

  // Duplicate join 10s later does NOT create a second record or bump joinCount
  const dupJoin = recordAttendanceJoin(sid, 'stu-1', 'Tunde', t0 + 10_000);
  assert.equal(dupJoin.isNewJoin, false);
  assert.equal(dupJoin.attendance.joinCount, 1);

  // Heartbeat 30s later accrues 40s total (server timestamp delta only)
  const hb = recordAttendanceHeartbeat(sid, 'stu-1', t0 + 40_000);
  assert.ok(hb);
  assert.equal(hb!.totalDurationSeconds, 40);

  // Leave 20s later -> 60s total
  const left = recordAttendanceLeave(sid, 'stu-1', t0 + 60_000);
  assert.ok(left);
  assert.equal(left!.active, false);
  assert.equal(left!.totalDurationSeconds, 60);

  // Re-entry increments joinCount and resumes tracking
  const rejoin = recordAttendanceJoin(sid, 'stu-1', 'Tunde', t0 + 120_000);
  assert.equal(rejoin.isNewJoin, true);
  assert.equal(rejoin.attendance.joinCount, 2);

  // Ending session closes active attendance records
  transitionSessionStatus(sid, 'ended');
  const report = getSessionAttendanceReport(sid);
  assert.equal(report.summary.totalUniqueAttendees, 1);
  assert.equal(report.summary.currentlyActive, 0);
  assert.equal(report.records[0].active, false);
});

test('Phase 5: moderated Q&A, announcements role gate, spam cooldown, duplicate suppression, and upvotes', () => {
  resetLiveClassroomStoreForTests();
  const created = createLiveSessionRecord(
    {
      title: 'NECO Chemistry Stoichiometry',
      subject: 'Chemistry',
      examBoard: 'NECO',
      scheduledStart: '2026-12-29T14:00:00.000Z',
      durationMinutes: 60,
      participation: {
        chatEnabled: true,
        qaEnabled: true,
        moderationRequired: true,
        slowModeSeconds: 5,
      },
    },
    { uid: 'inst-1', displayName: 'Mrs. Ogun' },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const sid = created.session.id;

  // Students cannot post announcements
  const illegalAnn = postClassroomMessage({
    sessionId: sid,
    userId: 'stu-1',
    userName: 'Tunde',
    role: 'student',
    text: 'Fake announcement',
    kind: 'announcement',
  });
  assert.equal(illegalAnn.ok, false);
  if (!illegalAnn.ok) assert.equal(illegalAnn.status, 403);

  // Instructor announcement is immediately visible and pinned
  const ann = postClassroomMessage({
    sessionId: sid,
    userId: 'inst-1',
    userName: 'Mrs. Ogun',
    role: 'instructor',
    text: 'Welcome scholars. Keep questions focused on mole ratios.',
    kind: 'announcement',
  });
  assert.equal(ann.ok, true);
  if (ann.ok) assert.equal(ann.message.isPinned, true);

  // Student question enters pending moderation queue
  const baseMs = 1_700_000_000_000;
  const q1 = postClassroomMessage({
    sessionId: sid,
    userId: 'stu-1',
    userName: 'Tunde',
    role: 'student',
    text: 'How do we find the limiting reagent?',
    kind: 'question',
    nowMs: baseMs,
  });
  assert.equal(q1.ok, true);
  if (!q1.ok) return;
  assert.equal(q1.message.moderationStatus, 'pending');

  // Another student does NOT see pending question yet; author & staff DO
  assert.equal(
    listLiveMessagesForCaller(sid, { userId: 'stu-2', isStaff: false }).some((m) => m.id === q1.message.id),
    false,
  );
  assert.equal(
    listLiveMessagesForCaller(sid, { userId: 'stu-1', isStaff: false }).some((m) => m.id === q1.message.id),
    true,
  );
  assert.equal(
    listLiveMessagesForCaller(sid, { userId: 'inst-1', isStaff: true }).some((m) => m.id === q1.message.id),
    true,
  );

  // Slow mode rejects rapid follow-up
  const rapid = postClassroomMessage({
    sessionId: sid,
    userId: 'stu-1',
    userName: 'Tunde',
    role: 'student',
    text: 'Second quick message',
    kind: 'chat',
    nowMs: baseMs + 2000,
  });
  assert.equal(rapid.ok, false);
  if (!rapid.ok) assert.equal(rapid.status, 429);

  // Duplicate suppression within 30s even after cooldown expires
  const dup = postClassroomMessage({
    sessionId: sid,
    userId: 'stu-1',
    userName: 'Tunde',
    role: 'student',
    text: 'How do we find the limiting reagent?',
    kind: 'question',
    nowMs: baseMs + 10_000,
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.status, 429);

  // Approve question -> visible to stu-2 and upvoteable idempotently
  const mod = moderateClassroomMessage(sid, q1.message.id, { moderationStatus: 'visible', isAnswered: true });
  assert.equal(mod.ok, true);
  assert.equal(
    listLiveMessagesForCaller(sid, { userId: 'stu-2', isStaff: false }).some((m) => m.id === q1.message.id),
    true,
  );

  const up1 = toggleQuestionUpvote(sid, q1.message.id, 'stu-2');
  assert.equal(up1.ok && up1.message.upvotes, 1);
  const up2 = toggleQuestionUpvote(sid, q1.message.id, 'stu-2');
  assert.equal(up2.ok && up2.message.upvotes, 0);

  // Student cannot delete another student's message
  const badDel = deleteClassroomMessage(sid, q1.message.id, { userId: 'stu-2', isStaff: false });
  assert.equal(badDel.ok, false);
  if (!badDel.ok) assert.equal(badDel.status, 403);
});

test('Phase 5: recording access strictly enforces completion state and subscription entitlement', () => {
  resetLiveClassroomStoreForTests();
  const created = createLiveSessionRecord(
    {
      title: 'Paid Distinction UTME Marathon',
      subject: 'Use of English',
      examBoard: 'JAMB',
      scheduledStart: '2026-12-28T16:00:00.000Z',
      durationMinutes: 120,
      requiredPlan: 'standard',
      broadcastProvider: 'hls',
      recordingUrl: 'https://cdn.example.com/private/marathon.m3u8',
      recordingAvailable: true,
    },
    { uid: 'inst-1', displayName: 'Dr. Adeyemi' },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const sid = created.session.id;

  const freeEnt = getEntitlementSnapshot({ profile: makeProfile(), isAdmin: false, subscriptions: [], plans: INITIAL_PLANS });
  const proEnt = getEntitlementSnapshot({
    profile: makeProfile({
      subscriptionPlan: 'Distinction Annual',
      subscriptionStatus: 'active',
    }),
    isAdmin: false,
    subscriptions: [
      {
        id: 'sub-pro-1',
        userId: 'student-1',
        planId: 'plan-pro',
        planName: 'Distinction Annual',
        amountNgn: 45000,
        status: 'active',
        paymentRef: 'ref-test-pro-1',
        provider: 'paystack',
        startsAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ],
    plans: INITIAL_PLANS,
  });

  // Free user denied with 403
  const denied = getAuthorizedRecording(sid, freeEnt);
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.status, 403);

  // Entitled user still gets 404 before session ends
  const notEnded = getAuthorizedRecording(sid, proEnt);
  assert.equal(notEnded.ok, false);
  if (!notEnded.ok) assert.equal(notEnded.status, 404);

  // After ending, entitled user gets authorized playback URL
  transitionSessionStatus(sid, 'ended');
  const allowed = getAuthorizedRecording(sid, proEnt);
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.equal(allowed.recording.playbackUrl, 'https://cdn.example.com/private/marathon.m3u8');
});

test('Phase 5: short-lived HMAC stream tokens prevent cross-room reuse and tampering', () => {
  const token = mintStreamToken('live-room-1', 'stu-9', false);
  const valid = verifyStreamToken(token, 'live-room-1');
  assert.ok(valid);
  assert.equal(valid!.uid, 'stu-9');
  assert.equal(valid!.staff, false);
  assert.equal(verifyStreamToken(token, 'live-room-2'), null);
  assert.equal(verifyStreamToken(`${token}x`, 'live-room-1'), null);
});

test('Phase 5: live HTTP endpoints enforce auth, staff roles, stream tokens, and zero URL leakage', async () => {
  const listRes = await fetch('http://127.0.0.1:3000/api/live/sessions');
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { sessions: Array<Record<string, unknown>>; providerStatus: { anyProviderConfigured: boolean } };
  assert.ok(Array.isArray(listJson.sessions));
  for (const s of listJson.sessions) {
    assert.equal('privatePlaybackUrl' in s, false);
    assert.equal('privateRecordingUrl' in s, false);
  }

  // Unauthenticated mutations/joins/attendance/recordings must all return 401
  const createUnauth = await fetch('http://127.0.0.1:3000/api/live/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Unauthorized Session' }),
  });
  assert.equal(createUnauth.status, 401);

  const firstId = String(listJson.sessions[0]?.id || 'live-math-clinic');
  const joinUnauth = await fetch(`http://127.0.0.1:3000/api/live/sessions/${firstId}/join`, { method: 'POST' });
  assert.equal(joinUnauth.status, 401);

  const attUnauth = await fetch(`http://127.0.0.1:3000/api/live/sessions/${firstId}/attendance`);
  assert.equal(attUnauth.status, 401);

  const recUnauth = await fetch(`http://127.0.0.1:3000/api/live/sessions/${firstId}/recording`);
  assert.equal(recUnauth.status, 401);

  // Forged stream token rejected on SSE endpoint
  const sseBad = await fetch(`http://127.0.0.1:3000/api/live/sessions/${firstId}/events?streamToken=forged.token`);
  assert.equal(sseBad.status, 401);
});
