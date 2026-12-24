import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import {
  apiErrorMiddleware,
  apiNotFoundMiddleware,
  asyncHandler,
} from '../server/apiMiddleware.ts';
import {
  ApiHttpError,
  ApiResponseParseError,
  parseApiJsonResponse,
} from '../src/lib/apiClient.ts';
import { mapFirebaseAuthError } from '../src/lib/googleAuthStrategy.ts';

describe('Issue 2 Repair — Safe API JSON Parsing & HTML Fallback Detection', () => {
  it('rejects 200 OK <!doctype html> SPA fallback cleanly without leaking raw JSON SyntaxError', async () => {
    const htmlRes = new Response('<!doctype html><html><body>SPA Shell</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });

    await assert.rejects(
      () => parseApiJsonResponse(htmlRes, '/api/exams/exam-jamb-math-mock/paper'),
      (err: unknown) => {
        assert.ok(err instanceof ApiResponseParseError);
        assert.equal(err.isHtmlFallback, true);
        assert.equal(err.status, 200);
        assert.match(err.message, /HTML page instead of JSON/i);
        assert.equal(err.message.includes('Unexpected token'), false);
        return true;
      },
    );
  });

  it('detects <!doctype html> even if content-type is missing or mislabeled application/json', async () => {
    const mislabeledRes = new Response('  <!DOCTYPE html><html></html>', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

    await assert.rejects(
      () => parseApiJsonResponse(mislabeledRes, '/api/exams/submit'),
      (err: unknown) => {
        assert.ok(err instanceof ApiResponseParseError);
        assert.equal(err.isHtmlFallback, true);
        return true;
      },
    );
  });

  it('preserves structured ApiHttpError status & code for 401/403 entitlement failures', async () => {
    const forbiddenRes = new Response(
      JSON.stringify({
        error: 'Your subscription has expired. Renew your plan to unlock this examination.',
        code: 'SUBSCRIPTION_EXPIRED',
      }),
      {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      },
    );

    await assert.rejects(
      () => parseApiJsonResponse(forbiddenRes, '/api/exams/paid-exam/start'),
      (err: unknown) => {
        assert.ok(err instanceof ApiHttpError);
        assert.equal(err.status, 403);
        assert.equal(err.code, 'SUBSCRIPTION_EXPIRED');
        assert.match(err.message, /subscription has expired/i);
        return true;
      },
    );
  });

  it('parses valid exam JSON payloads cleanly', async () => {
    const okRes = new Response(
      JSON.stringify({ examId: 'exam-jamb-math-mock', questions: [{ id: 'q1' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const data = await parseApiJsonResponse<{ examId: string; questions: Array<{ id: string }> }>(
      okRes,
      '/api/exams/exam-jamb-math-mock/paper',
    );
    assert.equal(data.examId, 'exam-jamb-math-mock');
    assert.equal(data.questions.length, 1);
  });
});

describe('Issue 2 Repair — Express /api/* JSON Barriers Before SPA Fallback', () => {
  it('returns structured JSON 404 for unknown /api/* routes, JSON 500 for async rejections, JSON 400 for bad JSON, while still serving SPA HTML on page routes', async () => {
    const app = express();
    app.use(express.json({ limit: '1mb' }));

    app.get(
      '/api/exams/ok',
      asyncHandler(async (_req, res) => {
        res.json({ ok: true });
      }),
    );

    app.get(
      '/api/exams/boom',
      asyncHandler(async () => {
        throw new Error('Simulated async failure with /secret/path');
      }),
    );

    app.use('/api', apiNotFoundMiddleware);
    app.use('/api', apiErrorMiddleware);

    // Downstream SPA catch-all mimicking vite.middlewares / express static dist/index.html
    app.get('*', (_req, res) => {
      res.type('text/html').send('<!doctype html><html><body>SPA</body></html>');
    });

    const server = await new Promise<import('http').Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // 1. Valid JSON API route
      const okRes = await fetch(`${base}/api/exams/ok`);
      assert.equal(okRes.status, 200);
      assert.match(okRes.headers.get('content-type') || '', /application\/json/i);
      assert.deepEqual(await okRes.json(), { ok: true });

      // 2. Unmatched /api/* route MUST return 404 JSON, never HTML <!doctype html>
      const notFoundRes = await fetch(`${base}/api/exams/does-not-exist`);
      assert.equal(notFoundRes.status, 404);
      assert.match(notFoundRes.headers.get('content-type') || '', /application\/json/i);
      const nfBody = (await notFoundRes.json()) as { error: string; code: string };
      assert.equal(nfBody.code, 'API_ROUTE_NOT_FOUND');

      // 3. Unhandled async rejection MUST return 500 JSON without leaking internal details or falling through to HTML
      const boomRes = await fetch(`${base}/api/exams/boom`);
      assert.equal(boomRes.status, 500);
      assert.match(boomRes.headers.get('content-type') || '', /application\/json/i);
      const boomBody = (await boomRes.json()) as { error: string; code: string };
      assert.equal(boomBody.code, 'INTERNAL_SERVER_ERROR');
      assert.equal(boomBody.error.includes('/secret/path'), false);

      // 4. Malformed JSON payload MUST return 400 JSON
      const badJsonRes = await fetch(`${base}/api/exams/ok`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"broken":',
      });
      assert.equal(badJsonRes.status, 400);
      assert.match(badJsonRes.headers.get('content-type') || '', /application\/json/i);
      const badBody = (await badJsonRes.json()) as { code: string };
      assert.equal(badBody.code, 'INVALID_JSON_BODY');

      // 5. Normal page navigation still hits SPA HTML fallback
      const pageRes = await fetch(`${base}/portal/performance`);
      assert.equal(pageRes.status, 200);
      assert.match(pageRes.headers.get('content-type') || '', /text\/html/i);
      const pageText = await pageRes.text();
      assert.match(pageText, /^<!doctype html>/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Issue 1 & Integration Wiring Guardrails', () => {
  it('includes failing web hostname on auth/unauthorized-domain while keeping developer diagnostics accurate', () => {
    const mapped = mapFirebaseAuthError(
      { code: 'auth/unauthorized-domain' },
      {
        method: 'popup',
        isIframe: true,
        hostname: 'ais-pre-vquazrqopwdqido5nvtqac-468284129161.europe-west3.run.app',
      },
    );
    assert.equal(mapped.code, 'auth/unauthorized-domain');
    assert.equal(mapped.canRetry, false);
    assert.match(
      mapped.userMessage || '',
      /ais-pre-vquazrqopwdqido5nvtqac-468284129161\.europe-west3\.run\.app/,
    );
    assert.match(mapped.developerDiagnostic || '', /Authorized domains/i);
  });

  it('verifies server.ts installs /api JSON barrier before SPA fallback and CBTEngine/ExamHistoryView use parseApiJsonResponse', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const barrierIdx = serverSrc.indexOf("app.use('/api', apiNotFoundMiddleware)");
    const viteIdx = serverSrc.indexOf('app.use(vite.middlewares)');
    const staticIdx = serverSrc.indexOf('app.use(express.static(distDir))');
    assert.ok(barrierIdx > 0, 'Missing apiNotFoundMiddleware mount');
    assert.ok(barrierIdx < viteIdx && barrierIdx < staticIdx, '/api barrier must precede HTML fallbacks');

    const cbtSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CBTEngine.tsx'), 'utf8');
    assert.match(cbtSrc, /parseApiJsonResponse/);
    assert.equal(/\bres\.json\s*\(/.test(cbtSrc), false);

    const histSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ExamHistoryView.tsx'), 'utf8');
    assert.match(histSrc, /parseApiJsonResponse/);
    assert.equal(/\bres\.json\s*\(/.test(histSrc), false);
  });
});
