import { app, mock, assert } from 'egg-mock/bootstrap';
import PunchService from '../../../src/service/punch';

describe('test/app/controller/punch.test.ts', () => {
  describe('PunchController', () => {
    const TOKEN = 'test-punch-token-for-unittest';
    let originalPunchConfig: any;

    beforeEach(() => {
      originalPunchConfig = JSON.stringify(app.config.punch);
      (app.config as any).punch = { token: TOKEN, allowLoopback: false };
    });

    afterEach(() => {
      (app.config as any).punch = JSON.parse(originalPunchConfig);
      (app as any).punchTask = null;
    });

    describe('guard', () => {
      it('should return 401 when allowLoopback is false and no token', async () => {
        const res = await app.httpRequest().get('/api/nodes');
        assert(res.status === 401);
        assert(res.body.code === 401);
      });

      it('should return 401 when token header is wrong', async () => {
        const res = await app.httpRequest()
          .get('/api/nodes')
          .set('x-punch-token', 'wrong-token');
        assert(res.status === 401);
        assert(res.body.code === 401);
      });

      it('should return 200 when token header is correct', async () => {
        const res = await app.httpRequest()
          .get('/api/nodes')
          .set('x-punch-token', TOKEN);
        assert(res.status === 200);
        assert(Array.isArray(res.body));
      });

      it('should allow loopback when allowLoopback is true', async () => {
        (app.config as any).punch = { token: TOKEN, allowLoopback: true };
        const res = await app.httpRequest().get('/api/nodes');
        assert(res.status === 200);
        assert(Array.isArray(res.body));
      });
    });

    describe('start 参数边界', () => {
      beforeEach(() => {
        // 同时 mock 源码与运行时编译产物原型，避免真实探测（mm 要求替换函数同为 async）
        const noop = async () => {};
        const runtimeProto = (app as any).serviceClasses.punch.prototype;
        if (runtimeProto !== PunchService.prototype) {
          mock(runtimeProto, 'runLoop', noop);
        }
        mock(PunchService.prototype, 'runLoop', noop);
      });

      async function startByToken(body: any) {
        return app.httpRequest()
          .post('/api/punch/start')
          .set('x-punch-token', TOKEN)
          .send(body);
      }

      it('should reject invalid retryInterval', async () => {
        for (const retryInterval of [ 0, 99999, -1, 'fast' ]) {
          const res = await startByToken({ nodeId: 'MacBookPro', retryInterval });
          assert(res.status === 200);
          assert(res.body.success === false);
          assert(String(res.body.msg).includes('retryInterval'));
        }
      });

      it('should reject invalid timeout', async () => {
        for (const timeout of [ 0, 99999 ]) {
          const res = await startByToken({ nodeId: 'MacBookPro', timeout });
          assert(res.status === 200);
          assert(res.body.success === false);
          assert(String(res.body.msg).includes('timeout'));
        }
      });

      it('should start, reject duplicate start and stop', async () => {
        const res = await startByToken({ nodeId: 'MacBookPro', retryInterval: 1000, timeout: 60 });
        assert(res.status === 200);
        assert(res.body.success === true);
        const task = (app as any).punchTask;
        assert(task !== null);
        assert(task.running === true);
        assert(task.name === 'MacBookPro');
        assert(typeof task.taskId === 'number');

        const res2 = await startByToken({ nodeId: 'MacBookPro', retryInterval: 1000, timeout: 60 });
        assert(res2.body.success === false);
        assert(res2.body.msg === '已有任务运行中');

        const stopRes = await app.httpRequest()
          .post('/api/punch/stop')
          .set('x-punch-token', TOKEN);
        assert(stopRes.status === 200);
        assert((app as any).punchTask === null);
      });

      it('should reject unknown node', async () => {
        const res = await startByToken({ nodeId: 'not-exist' });
        assert(res.status === 200);
        assert(res.body.success === false);
        assert(String(res.body.msg).includes('设备不存在'));
      });
    });

    describe('getStatus', () => {
      it('should not expose ip', () => {
        (app as any).punchTask = {
          running: true,
          nodeId: 'MacBookPro',
          ip: '10.242.46.156',
          name: 'MacBookPro',
          probe: { type: 'tcp', port: 22 },
          tryCount: 3,
          taskId: 1,
        };
        const status = app.mockContext().service.punch.getStatus();
        assert(status === 'Punching MacBookPro [TCP:22] (Try #3)');
        assert(!status.includes('10.242'));
      });
    });

    describe('wsTicket', () => {
      it('should issue 32-hex ticket with valid token', async () => {
        const res = await app.httpRequest()
          .get('/api/punch/ws-ticket')
          .set('x-punch-token', TOKEN);
        assert(res.status === 200);
        assert(/^[0-9a-f]{32}$/.test(res.body.data.ticket));
      });

      it('should return 401 without token', async () => {
        const res = await app.httpRequest().get('/api/punch/ws-ticket');
        assert(res.status === 401);
      });
    });
  });
});
