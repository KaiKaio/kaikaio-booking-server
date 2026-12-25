import { app, mock, assert } from 'egg-mock/bootstrap';

describe('test/app/controller/type.test.ts', () => {
  describe('TypeController', () => {
    // 测试 list - 获取类型列表
    describe('list()', () => {
      it('should return type list successfully', async () => {
        // Create a mock token
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        // Mock type.list to return data
        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: '餐饮', type: 1, user_id: 1 },
            { id: 2, name: '交通', type: 1, user_id: 1 },
            { id: 3, name: '工资', type: 2, user_id: 1 },
          ],
        });

        const res = await app.httpRequest()
          .get('/api/type/list')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
        assert(Array.isArray(res.body.data.list));
        assert(res.body.data.list.length === 3);
      });

      it('should return empty list when no types', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .get('/api/type/list')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(Array.isArray(res.body.data.list));
        assert(res.body.data.list.length === 0);
      });

      it('should return 401 when no token', async () => {
        const res = await app.httpRequest()
          .get('/api/type/list');

        // JWT middleware should return 401
        assert(res.status === 401);
      });
    });

    const createToken = () => app.jwt.sign(
      { id: 1, userid: 1, username: 'test' },
      app.config.jwt.secret,
      { expiresIn: '1h' }
    );

    describe('detail()', () => {
      it('should return 400 when id is missing', async () => {
        const res = await app.httpRequest()
          .get('/api/type/detail')
          .set('Authorization', createToken());

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '类型ID不能为空');
      });

      it('should return 404 when type does not exist', async () => {
        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .get('/api/type/detail')
          .set('Authorization', createToken())
          .query({ id: 999 });

        assert(res.status === 404);
        assert(res.body.code === 404);
        assert(res.body.msg === '类型不存在');
      });
    });

    describe('add()', () => {
      it('should add type successfully', async () => {
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => ({ insertId: 10, affectedRows: 1 }),
        });

        const res = await app.httpRequest()
          .post('/api/type/add')
          .set('Authorization', createToken())
          .send({ name: '餐饮', type: 1, icon: 'food' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.id === 10);
      });

      it('should return 400 when name or type is missing', async () => {
        const res = await app.httpRequest()
          .post('/api/type/add')
          .set('Authorization', createToken())
          .send({ name: '餐饮' });

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '类型名称和类型不能为空');
      });

      it('should return 500 when service throws', async () => {
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => {
            throw new Error('db error');
          },
        });

        const res = await app.httpRequest()
          .post('/api/type/add')
          .set('Authorization', createToken())
          .send({ name: '餐饮', type: 1, icon: 'food' });

        assert(res.status === 500);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
      });
    });

    describe('update()', () => {
      it('should update type successfully', async () => {
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async (sql: string) => {
            if (sql.includes('UPDATE type')) return { affectedRows: 1 };
            return { affectedRows: 2 };
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          query: async () => [{ id: 1, name: '餐饮', type: 1, user_id: 1 }],
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/type/update')
          .set('Authorization', createToken())
          .send({ id: 1, name: '新餐饮', type: 1, icon: 'food' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(committed, 1);
        assert.strictEqual(rolledBack, 0);
      });

      it('should return 400 when id is missing', async () => {
        const res = await app.httpRequest()
          .post('/api/type/update')
          .set('Authorization', createToken())
          .send({ name: '餐饮', type: 1 });

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数不完整');
      });

      it('should return 404 when type does not exist', async () => {
        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .post('/api/type/update')
          .set('Authorization', createToken())
          .send({ id: 999, name: '餐饮', type: 1 });

        assert(res.status === 404);
        assert(res.body.code === 404);
        assert(res.body.msg === '类型不存在');
      });

      it('should return 500 when service throws', async () => {
        let rolledBack = 0;
        const fakeConn = {
          query: async () => {
            throw new Error('db error');
          },
          commit: async () => undefined,
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          query: async () => [{ id: 1, name: '餐饮', type: 1, user_id: 1 }],
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/type/update')
          .set('Authorization', createToken())
          .send({ id: 1, name: '新餐饮', type: 1, icon: 'food' });

        assert(res.status === 500);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
        assert.strictEqual(rolledBack, 1);
      });
    });

    describe('delete()', () => {
      it('should delete type successfully', async () => {
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async () => ({ affectedRows: 1 }),
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          query: async () => [{ id: 1, name: '餐饮', type: 1, user_id: 1 }],
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/type/delete')
          .set('Authorization', createToken())
          .send({ id: 1 });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(committed, 1);
        assert.strictEqual(rolledBack, 0);
      });

      it('should return 400 when id is missing', async () => {
        const res = await app.httpRequest()
          .post('/api/type/delete')
          .set('Authorization', createToken())
          .send({});

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '类型ID不能为空');
      });

      it('should return 404 when type does not exist', async () => {
        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .post('/api/type/delete')
          .set('Authorization', createToken())
          .send({ id: 999 });

        assert(res.status === 404);
        assert(res.body.code === 404);
        assert(res.body.msg === '类型不存在');
      });

      it('should return 500 when service throws', async () => {
        let rolledBack = 0;
        const fakeConn = {
          query: async () => {
            throw new Error('db error');
          },
          commit: async () => undefined,
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          query: async () => [{ id: 1, name: '餐饮', type: 1, user_id: 1 }],
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/type/delete')
          .set('Authorization', createToken())
          .send({ id: 1 });

        assert(res.status === 500);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
        assert.strictEqual(rolledBack, 1);
      });
    });
  });
});
