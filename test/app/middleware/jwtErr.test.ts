import { app, assert } from 'egg-mock/bootstrap';
import { createHmac } from 'node:crypto';
import jwtErr from '../../../src/middleware/jwtErr';

const base64url = (value: string) => Buffer.from(value).toString('base64url');

const signHs256Token = (payload: object, secret: string) => {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 }));
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
};

describe('test/app/middleware/jwtErr.test.ts', () => {
  describe('jwtErr Middleware', () => {
    let ctx: any;
    let nextCalled: boolean;

    const createToken = (payload: object = { userid: 1 }) => app.jwt.sign(
      payload,
      app.config.jwt.secret,
      { expiresIn: '1h' }
    );

    beforeEach(() => {
      ctx = app.mockContext();
      nextCalled = false;
    });

    it('should call next() when token is valid', async () => {
      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {
        authorization: createToken(),
      };

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, next);

      assert(nextCalled === true);
      assert(ctx.status !== 401);
    });

    it('should return 401 when token is invalid/expired', async () => {
      const expired = app.jwt.sign(
        { userid: 1 },
        app.config.jwt.secret,
        { expiresIn: -10 }
      );

      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {
        authorization: expired,
      };

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, next);

      assert(nextCalled === false);
      assert(ctx.status === 401);
      assert(ctx.body.code === 401);
      assert(ctx.body.msg === '登录已过期，请重新登录');
    });

    it('should return 401 when token uses HS256 algorithm', async () => {
      const forged = signHs256Token({ userid: 1 }, app.config.jwt.secret);

      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {
        authorization: forged,
      };

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, next);

      assert(nextCalled === false);
      assert(ctx.status === 401);
      assert(ctx.body.code === 401);
    });

    it('should return 401 when issuer/audience do not match', async () => {
      const token = createToken();
      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {
        authorization: token,
      };

      const handler = jwtErr({
        secret: app.config.jwt.secret,
        issuer: 'expected-issuer',
        audience: 'expected-audience',
      });
      await handler(ctx, next);

      assert(nextCalled === false);
      assert(ctx.status === 401);
      assert(ctx.body.code === 401);
    });

    it('should return 401 when token is null string', async () => {
      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {
        authorization: 'null',
      };

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, next);

      assert(nextCalled === false);
      assert(ctx.status === 401);
      assert(ctx.body.code === 401);
    });

    it('should clean multipart temp files when rejecting unauthenticated requests', async () => {
      let cleaned = false;
      ctx.request.header = {};
      ctx.request.files = [{ filepath: '/tmp/unauth-upload' }];
      ctx.cleanupRequestFiles = async () => {
        cleaned = true;
      };

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, async () => {
        nextCalled = true;
      });

      assert(cleaned === true);
      assert(nextCalled === false);
      assert(ctx.status === 401);
    });

    it('should return 401 when no token provided', async () => {
      const next = async () => {
        nextCalled = true;
      };

      ctx.request.header = {};

      const handler = jwtErr({ secret: app.config.jwt.secret });
      await handler(ctx, next);

      assert(nextCalled === false);
      assert(ctx.status === 401);
      assert(ctx.body.code === 401);
    });
  });
});
