import { app, assert } from 'egg-mock/bootstrap';
import uploadRateLimit from '../../../src/middleware/uploadRateLimit';

describe('test/app/middleware/uploadRateLimit.test.ts', () => {
  let originalUpload: any;

  beforeEach(() => {
    originalUpload = (app.config as any).upload;
  });

  afterEach(() => {
    (app.config as any).upload = originalUpload;
  });

  it('limits by user id and cleans temp files on 429', async () => {
    (app.config as any).upload = { ...originalUpload, rateLimitMax: 1, rateLimitWindowMs: 60000 };
    const userId = `unit-rate-${Date.now()}`;
    const handler = uploadRateLimit();
    let nextCount = 0;
    let cleaned = false;

    const makeCtx = () => {
      const ctx: any = app.mockContext();
      ctx.state.user = { userid: userId };
      ctx.request.files = [{ filepath: '/tmp/rate-limited-upload' }];
      ctx.cleanupRequestFiles = async () => {
        cleaned = true;
      };
      return ctx;
    };

    await handler(makeCtx(), async () => { nextCount++; });
    const blockedCtx = makeCtx();
    await handler(blockedCtx, async () => { nextCount++; });

    assert.strictEqual(nextCount, 1);
    assert.strictEqual(cleaned, true);
    assert.strictEqual(blockedCtx.status, 429);
    assert.strictEqual(blockedCtx.body.code, 429);
  });

  it('rejects missing user identity with 401', async () => {
    const handler = uploadRateLimit();
    const ctx: any = app.mockContext();
    ctx.state.user = {};
    let called = false;

    await handler(ctx, async () => { called = true; });

    assert.strictEqual(called, false);
    assert.strictEqual(ctx.status, 401);
  });
});
