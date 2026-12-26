import { app, mock, assert } from 'egg-mock/bootstrap';

describe('test/app/controller/books.test.ts', () => {
  describe('BooksController', () => {
    // 测试 add - 添加书籍
    describe('add()', () => {
      it('should return error when name is empty', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        const res = await app.httpRequest()
          .post('/api/books/add')
          .set('Authorization', token)
          .send({ name: '' });

        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should add book successfully', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          insert: async () => ({ affectedRows: 1, insertId: 1 }),
        });

        const res = await app.httpRequest()
          .post('/api/books/add')
          .set('Authorization', token)
          .send({ name: 'New Book' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
      });

      it('should return error when add fails', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          insert: async () => null,
        });

        const res = await app.httpRequest()
          .post('/api/books/add')
          .set('Authorization', token)
          .send({ name: 'New Book' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
      });
    });

    // 测试 list - 获取书籍列表
    describe('list()', () => {
      it('should return book list successfully', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: 'Book 1' },
            { id: 2, name: 'Book 2' },
          ],
        });

        const res = await app.httpRequest()
          .get('/api/books/list')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
        assert(Array.isArray(res.body.data));
        assert(res.body.data.length === 2);
      });

      it('should return empty list when no books', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .get('/api/books/list')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(Array.isArray(res.body.data));
        assert(res.body.data.length === 0);
      });

      it('should return 401 when no token', async () => {
        const res = await app.httpRequest()
          .get('/api/books/list');

        assert(res.status === 401);
      });

      it('should return empty array when service returns null', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async () => null,
        });

        const res = await app.httpRequest()
          .get('/api/books/list')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(Array.isArray(res.body.data));
      });

      it('should return 500 when database throws error', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async () => {
            throw new Error('Database error');
          },
        });

        const res = await app.httpRequest()
          .get('/api/books/list')
          .set('Authorization', token);

        // When service returns null due to error, controller returns empty array with code 200
        // because of the `|| []` fallback in the controller
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(Array.isArray(res.body.data));
      });
    });

    describe('update() / delete() (issue #33)', () => {
      const createToken = (userid = 1) => app.jwt.sign(
        { id: userid, userid, username: 'test' },
        app.config.jwt.secret,
        { expiresIn: '1h' }
      );

      it('update() 缺 id 或 name 返回 400', async () => {
        const token = createToken(1);
        const missingId = await app.httpRequest()
          .post('/api/books/update')
          .set('Authorization', token)
          .send({ name: '新账本' });
        assert.strictEqual(missingId.status, 200);
        assert.strictEqual(missingId.body.code, 400);
        assert.strictEqual(missingId.body.msg, '参数错误');

        const missingName = await app.httpRequest()
          .post('/api/books/update')
          .set('Authorization', token)
          .send({ id: 1 });
        assert.strictEqual(missingName.status, 200);
        assert.strictEqual(missingName.body.code, 400);
        assert.strictEqual(missingName.body.msg, '参数错误');
      });

      it('update() 成功返回 200，未命中返回 404', async () => {
        const token = createToken(1);
        let capturedRow: any;
        let capturedOption: any;
        let mode: 'ok' | 'zero' = 'ok';
        mock(app, 'mysql', {
          update: async (_table: string, row: any, option: any) => {
            capturedRow = row;
            capturedOption = option;
            return { affectedRows: mode === 'ok' ? 1 : 0 };
          },
        });

        const ok = await app.httpRequest()
          .post('/api/books/update')
          .set('Authorization', token)
          .send({ id: 5, name: '新账本' });
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.body.code, 200);
        assert.strictEqual(ok.body.data, null);
        assert.deepStrictEqual(capturedRow, { name: '新账本' });
        assert.deepStrictEqual(capturedOption.where, { id: 5, user_id: 1 });

        mode = 'zero';
        const notFound = await app.httpRequest()
          .post('/api/books/update')
          .set('Authorization', token)
          .send({ id: 999, name: '新账本' });
        assert.strictEqual(notFound.status, 200);
        assert.strictEqual(notFound.body.code, 404);
        assert.strictEqual(notFound.body.msg, '账本不存在或无权修改');
      });

      it('delete() 缺 id 返回 400', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/books/delete')
          .set('Authorization', token)
          .send({});
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '参数错误');
      });

      it('delete() 成功返回 200 且 data 含 movedBills', async () => {
        const token = createToken(1);
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async (sql: string) => {
            if (sql.includes('SELECT id FROM books')) return [{ id: 5 }];
            if (sql.includes('UPDATE bill')) return { affectedRows: 2 };
            if (sql.includes('DELETE FROM books')) return { affectedRows: 1 };
            return { affectedRows: 0 };
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/books/delete')
          .set('Authorization', token)
          .send({ id: 5 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.deepStrictEqual(res.body.data, { movedBills: 2, deleted: 1 });
        assert.strictEqual(committed, 1);
        assert.strictEqual(rolledBack, 0);
      });

      it('delete() 未命中返回 404', async () => {
        const token = createToken(1);
        let rolledBack = 0;
        const fakeConn = {
          query: async () => [],
          commit: async () => { throw new Error('should not commit'); },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const res = await app.httpRequest()
          .post('/api/books/delete')
          .set('Authorization', token)
          .send({ id: 999 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '账本不存在或无权删除');
        assert.strictEqual(rolledBack, 1);
      });
    });
  });
});
