import { app, mock, assert } from 'egg-mock/bootstrap';
import rateLimit, { resetRateLimitState } from '../../../src/middleware/rateLimit';

describe('test/app/middleware/rateLimit.test.ts', () => {
  let originalRateLimit: any;

  beforeEach(() => {
    originalRateLimit = (app.config as any).rateLimit;
    resetRateLimitState();
  });

  afterEach(() => {
    (app.config as any).rateLimit = originalRateLimit;
    resetRateLimitState();
  });

  function makeCtx(ip: string, body: any = {}) {
    const ctx: any = app.mockContext();
    Object.defineProperty(ctx, 'ip', { value: ip, configurable: true });
    ctx.request.body = body;
    ctx.request.method = 'POST';
    return ctx;
  }

  it('limits by IP within window and returns 429 with Retry-After', async () => {
    (app.config as any).rateLimit = {
      enable: true,
      unitIp: { windowMs: 60000, max: 2 },
    };
    const handler = rateLimit({ profile: 'unitIp', keyBy: 'ip' });
    let nextCount = 0;
    const next = async () => { nextCount++; };

    await handler(makeCtx('10.0.0.1'), next);
    await handler(makeCtx('10.0.0.1'), next);
    const otherIpCtx = makeCtx('10.0.0.2');
    await handler(otherIpCtx, next);
    const blockedCtx = makeCtx('10.0.0.1');
    await handler(blockedCtx, next);

    assert.strictEqual(nextCount, 3);
    assert.strictEqual(blockedCtx.status, 429);
    assert.strictEqual(blockedCtx.body.code, 429);
    assert.ok(Number(blockedCtx.response.get('Retry-After')) >= 1);
    assert.strictEqual(blockedCtx.response.get('X-RateLimit-Remaining'), '0');
  });

  it('isolates buckets by IP and account when keyBy is ipAndAccount', async () => {
    (app.config as any).rateLimit = { enable: true };
    const handler = rateLimit({ profile: 'unitAccount', windowMs: 60000, max: 1, keyBy: 'ipAndAccount' });
    let nextCount = 0;
    const next = async () => { nextCount++; };

    await handler(makeCtx('10.1.0.1', { username: 'Alice' }), next);
    await handler(makeCtx('10.1.0.1', { username: 'Bob' }), next);
    const blocked = makeCtx('10.1.0.1', { username: 'alice' });
    await handler(blocked, next);

    assert.strictEqual(nextCount, 2);
    assert.strictEqual(blocked.status, 429);
  });

  it('locks account with exponential backoff after consecutive login failures', async () => {
    (app.config as any).rateLimit = {
      enable: true,
      unitBackoff: { windowMs: 60000, max: 100, maxFailures: 2, backoffBaseMs: 60000, backoffMaxMs: 120000 },
    };
    const handler = rateLimit({ profile: 'unitBackoff', keyBy: 'ipAndAccount' });
    let nextCount = 0;
    const failNext = (target: any) => async () => {
      nextCount++;
      target.status = 200;
      target.body = { code: 401, msg: '密码错误' };
    };

    const firstFail = makeCtx('10.2.0.1', { username: 'victim' });
    await handler(firstFail, failNext(firstFail));
    const secondFail = makeCtx('10.2.0.1', { username: 'victim' });
    await handler(secondFail, failNext(secondFail));

    const lockedCtx = makeCtx('10.2.0.1', { username: 'victim' });
    await handler(lockedCtx, async () => { nextCount++; });

    assert.strictEqual(nextCount, 2);
    assert.strictEqual(lockedCtx.status, 429);
    assert.strictEqual(lockedCtx.body.msg, '登录失败次数过多，请稍后再试');
    assert.ok(Number(lockedCtx.response.get('Retry-After')) >= 1);
  });

  it('resets failure count on successful login and ignores upstream unavailability', async () => {
    (app.config as any).rateLimit = {
      enable: true,
      unitReset: { windowMs: 60000, max: 100, maxFailures: 2, backoffBaseMs: 60000 },
    };
    const handler = rateLimit({ profile: 'unitReset', keyBy: 'ipAndAccount' });
    let nextCount = 0;

    const run = async (body: any, status = 200) => {
      const ctx = makeCtx('10.3.0.1', { username: 'alice' });
      await handler(ctx, async () => {
        nextCount++;
        ctx.status = status;
        ctx.body = body;
      });
      return ctx;
    };

    await run({ code: 401 });
    await run({ code: 200, accessToken: 'token' });
    await run({ code: 401 });
    await run({ code: 502, msg: '无法连接到远程用户服务' }, 502);
    await run({ code: 502, msg: '无法连接到远程用户服务' }, 502);
    const stillAllowed = await run({ code: 200, accessToken: 'token' });

    assert.strictEqual(nextCount, 6);
    assert.strictEqual(stillAllowed.status, 200);
  });

  it('passes through when rate limit is disabled', async () => {
    (app.config as any).rateLimit = { enable: false };
    const handler = rateLimit({ profile: 'disabledProfile', windowMs: 60000, max: 1 });
    let nextCount = 0;
    const next = async () => { nextCount++; };

    await handler(makeCtx('10.4.0.1'), next);
    await handler(makeCtx('10.4.0.1'), next);

    assert.strictEqual(nextCount, 2);
  });

  it('applies route-level limits to public_key, refresh and punch endpoints', async () => {
    (app.config as any).rateLimit = {
      enable: true,
      publicAuth: { windowMs: 60000, max: 1 },
      refresh: { windowMs: 60000, max: 1 },
      punch: { windowMs: 60000, max: 1 },
      login: { windowMs: 60000, max: 1 },
      loginIp: { windowMs: 60000, max: 10 },
      register: { windowMs: 60000, max: 1 },
      punchControl: { windowMs: 60000, max: 1 },
    };
    mock(app, 'curl', async () => ({ status: 200, data: { accessToken: 'new-token' } }));

    const keyFirst = await app.httpRequest().get('/api/user/public_key');
    const keySecond = await app.httpRequest().get('/api/user/public_key');
    assert.strictEqual(keyFirst.status, 200);
    assert.strictEqual(keySecond.status, 429);

    const refreshFirst = await app.httpRequest().post('/api/user/refresh').send({ refreshToken: 'r1' });
    const refreshSecond = await app.httpRequest().post('/api/user/refresh').send({ refreshToken: 'r1' });
    assert.strictEqual(refreshFirst.status, 200);
    assert.strictEqual(refreshSecond.status, 429);

    const nodesFirst = await app.httpRequest().get('/api/nodes');
    const nodesSecond = await app.httpRequest().get('/api/nodes');
    assert.strictEqual(nodesFirst.status, 200);
    assert.strictEqual(nodesSecond.status, 429);
  });
});
