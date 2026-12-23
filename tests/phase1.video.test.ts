import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeSafeUrl } from '../src/lib/db.ts';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('sanitizeSafeUrl accepts safe HTTP/HTTPS/relative paths and blocks dangerous schemes', () => {
  assert.equal(sanitizeSafeUrl('https://cdn.example.com/lesson.mp4'), 'https://cdn.example.com/lesson.mp4');
  assert.equal(sanitizeSafeUrl('http://localhost:3000/sample.mp4'), 'http://localhost:3000/sample.mp4');
  assert.equal(sanitizeSafeUrl('/media/lecture-1.mp4'), '/media/lecture-1.mp4');
  assert.equal(sanitizeSafeUrl('#formula-sheet', true), '#formula-sheet');
  assert.equal(sanitizeSafeUrl('#formula-sheet', false), '');
  assert.equal(sanitizeSafeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeSafeUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeSafeUrl('//evil.example.com/x.mp4'), '');
  assert.equal(sanitizeSafeUrl(''), '');
});

test('Server enforces lesson access control for free previews vs restricted lessons', async () => {
  // Free preview on free course
  const freeRes = await fetch(`${BASE_URL}/api/lessons/lesson-math-1/access`);
  assert.equal(freeRes.status, 200);
  const freeBody = (await freeRes.json()) as {
    authorized: boolean;
    isFreePreview: boolean;
    learningObjectives: string[];
  };
  assert.equal(freeBody.authorized, true);
  assert.equal(freeBody.isFreePreview, true);
  assert.ok(freeBody.learningObjectives.length > 0);

  // Free preview on paid (starter) course must remain accessible without exposing paid lessons
  const previewRes = await fetch(`${BASE_URL}/api/lessons/lesson-phy-1/access`);
  assert.equal(previewRes.status, 200);
  const previewBody = (await previewRes.json()) as { authorized: boolean; isFreePreview: boolean };
  assert.equal(previewBody.authorized, true);
  assert.equal(previewBody.isFreePreview, true);

  // Restricted lesson on starter course must reject unauthenticated access and strip media fields
  const lockedRes = await fetch(`${BASE_URL}/api/lessons/lesson-phy-2/access`);
  assert.equal(lockedRes.status, 401);
  const lockedBody = (await lockedRes.json()) as Record<string, unknown>;
  assert.equal(lockedBody.authorized, false);
  assert.equal('videoUrl' in lockedBody, false, 'restricted response must not leak videoUrl');
  assert.equal('resourceUrl' in lockedBody, false, 'restricted response must not leak resourceUrl');

  // Invalid Bearer token must be rejected with 401
  const badAuthRes = await fetch(`${BASE_URL}/api/lessons/lesson-phy-2/access`, {
    headers: { Authorization: 'Bearer not.a.real.token' },
  });
  assert.equal(badAuthRes.status, 401);

  // Unknown lesson returns 404
  const missingRes = await fetch(`${BASE_URL}/api/lessons/does-not-exist/access`);
  assert.equal(missingRes.status, 404);
});

test('Sanitized course lesson index marks restricted lessons locked and strips protected URLs', async () => {
  const res = await fetch(`${BASE_URL}/api/courses/course-jamb-physics/lessons`);
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    courseId: string;
    lessons: Array<{
      id: string;
      isFreePreview: boolean;
      locked: boolean;
      videoUrl: string;
      resourceUrl: string;
      learningObjectives: string[];
    }>;
  };
  assert.equal(data.courseId, 'course-jamb-physics');
  assert.ok(data.lessons.length >= 3);

  const preview = data.lessons.find((l) => l.id === 'lesson-phy-1');
  const paid = data.lessons.find((l) => l.id === 'lesson-phy-2');
  assert.ok(preview && paid);
  assert.equal(preview.locked, false);
  assert.ok(preview.learningObjectives.length > 0);
  assert.equal(paid.locked, true);
  assert.equal(paid.videoUrl, '');
  assert.equal(paid.resourceUrl, '');
  assert.equal(paid.learningObjectives.length, 0);
});
