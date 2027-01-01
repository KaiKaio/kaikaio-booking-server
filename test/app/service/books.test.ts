import { app, mock, assert } from 'egg-mock/bootstrap';

describe('test/app/service/books.test.ts', () => {
  describe('BooksService', () => {
    let ctx: any;

    before(() => {
      ctx = app.mockContext();
    });

    /**
     * 测试 list 方法：获取书籍列表
     */
    describe('list()', () => {
      it('should return books list', async () => {
        const mockResult = [
          { id: 1, name: 'Book 1' },
          { id: 2, name: 'Book 2' },
        ];

        mock(app, 'mysql', {
          query: async () => mockResult,
        });

        const result = await ctx.service.books.list({ userId: 1 });

        assert(result);
        assert(Array.isArray(result));
        assert(result.length === 2);
        assert(result[0].id === 1);
        assert(result[0].name === 'Book 1');
      });

      it('should return empty array when no books', async () => {
        const mockResult: any[] = [];

        mock(app, 'mysql', {
          query: async () => mockResult,
        });

        const result = await ctx.service.books.list({ userId: 1 });

        assert(result);
        assert(Array.isArray(result));
        assert(result.length === 0);
      });

      it('should handle errors and return null', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('Database error');
          },
        });

        const result = await ctx.service.books.list({ userId: 1 });

        assert(result === null);
      });
    });

    /**
     * 测试 add 方法：添加书籍
     */
    describe('add()', () => {
      it('should add a book successfully', async () => {
        const bookParams = {
          user_id: 1,
          name: 'New Book',
        };

        mock(app, 'mysql', {
          insert: async () => ({
            affectedRows: 1,
            insertId: 10,
          }),
        });

        const result = await ctx.service.books.add(bookParams);

        assert(result);
        assert(result.affectedRows === 1);
        assert(result.insertId === 10);
      });

      it('should handle errors and return null', async () => {
        mock(app, 'mysql', {
          insert: async () => {
            throw new Error('Database error');
          },
        });

        const result = await ctx.service.books.add({ user_id: 1, name: 'Test' });

        assert(result === null);
      });
    });

    describe('assertOwned() (issue #33)', () => {
      it('book_id 为 0 时直接返回 true 且不查库', async () => {
        let queryCount = 0;
        mock(app, 'mysql', {
          query: async () => {
            queryCount++;
            return [];
          },
        });

        const result = await ctx.service.books.assertOwned(1, 0);

        assert.strictEqual(result, true);
        assert.strictEqual(queryCount, 0);
      });

      it('命中返回 true，未命中返回 false，异常返回 false', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        let mode: 'hit' | 'miss' | 'error' = 'hit';
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            if (mode === 'error') throw new Error('Database error');
            return mode === 'miss' ? [] : [{ id: 5 }];
          },
        });

        const hit = await ctx.service.books.assertOwned(1, 5);
        assert.strictEqual(hit, true);
        assert(capturedSql.includes('SELECT id FROM books'));
        assert(capturedSql.includes('WHERE id = ? AND user_id = ?'));
        assert.deepStrictEqual(capturedParams, [ 5, 1 ]);

        mode = 'miss';
        assert.strictEqual(await ctx.service.books.assertOwned(1, 5), false);

        mode = 'error';
        assert.strictEqual(await ctx.service.books.assertOwned(1, 5), false);
      });
    });

    describe('update() (issue #33)', () => {
      it('update 捕获 where', async () => {
        let capturedTable: any;
        let capturedRow: any;
        let capturedOption: any;
        mock(app, 'mysql', {
          update: async (table: string, row: any, option: any) => {
            capturedTable = table;
            capturedRow = row;
            capturedOption = option;
            return { affectedRows: 1 };
          },
        });

        const result = await ctx.service.books.update({ id: 5, user_id: 1, name: '新账本' });

        assert(result);
        assert.strictEqual(capturedTable, 'books');
        assert.deepStrictEqual(capturedRow, { name: '新账本' });
        assert.deepStrictEqual(capturedOption.where, { id: 5, user_id: 1 });
      });

      it('affectedRows 为 0 与异常均返回 null', async () => {
        let mode: 'ok' | 'zero' | 'error' = 'zero';
        mock(app, 'mysql', {
          update: async () => {
            if (mode === 'error') throw new Error('Database error');
            return { affectedRows: mode === 'ok' ? 1 : 0 };
          },
        });

        assert.strictEqual(await ctx.service.books.update({ id: 5, user_id: 1, name: 'x' }), null);

        mode = 'error';
        assert.strictEqual(await ctx.service.books.update({ id: 5, user_id: 1, name: 'x' }), null);
      });
    });

    describe('delete() (issue #33)', () => {
      it('事务内按 SELECT FOR UPDATE -> UPDATE bill -> 预算迁移 -> DELETE books 顺序执行并 commit', async () => {
        // 撞键去重（保留默认账本已有行）由 DELETE ... JOIN 的 SQL 本身保证，mock 仅校验语句与顺序
        const calls: { sql: string; params?: any[] }[] = [];
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async (sql: string, params?: any[]) => {
            calls.push({ sql, params });
            if (sql.includes('SELECT id FROM books')) return [{ id: 5 }];
            if (sql.includes('UPDATE bill')) return { affectedRows: 3 };
            if (sql.includes('DELETE b FROM budget')) return { affectedRows: 2 };
            if (sql.includes('UPDATE budget_monthly')) return { affectedRows: 3 };
            if (sql.includes('UPDATE budget')) return { affectedRows: 3 };
            if (sql.includes('DELETE bm FROM budget_monthly')) return { affectedRows: 2 };
            if (sql.includes('DELETE FROM books')) return { affectedRows: 1 };
            return { affectedRows: 0 };
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const result = await ctx.service.books.delete(5, 1);

        assert.deepStrictEqual(result, { movedBills: 3, deleted: 1 });
        assert.strictEqual(calls.length, 8);
        assert(calls[0].sql.includes('SELECT id FROM books'));
        assert(calls[0].sql.includes('FOR UPDATE'));
        assert.deepStrictEqual(calls[0].params, [ 5, 1 ]);
        assert(calls[1].sql.includes('UPDATE bill SET book_id = 0'));
        assert(calls[1].sql.includes('version = version + 1'));
        assert(!calls[1].sql.includes('deleted_at'));
        assert.deepStrictEqual(calls[1].params, [ 1, 5 ]);
        assert(calls[2].sql.includes('DELETE b FROM budget'));
        assert.deepStrictEqual(calls[2].params, [ 1, 5 ]);
        assert(calls[3].sql.includes('UPDATE budget'));
        assert(!calls[3].sql.includes('budget_monthly'));
        assert.deepStrictEqual(calls[3].params, [ 1, 5 ]);
        assert(calls[4].sql.includes('DELETE bm FROM budget_monthly'));
        assert.deepStrictEqual(calls[4].params, [ 1, 5 ]);
        assert(calls[5].sql.includes('UPDATE budget_monthly'));
        assert.deepStrictEqual(calls[5].params, [ 1, 5 ]);
        assert(calls[6].sql.includes('FROM config_sync'));
        assert(calls[6].sql.includes("type = 'recurring_bill'"));
        assert(calls[6].sql.includes('FOR UPDATE'));
        assert.deepStrictEqual(calls[6].params, [ 1 ]);
        assert(calls[7].sql.includes('DELETE FROM books'));
        assert.deepStrictEqual(calls[7].params, [ 5, 1 ]);
        assert.strictEqual(committed, 1);
        assert.strictEqual(rolledBack, 0);
      });

      it('SELECT FOR UPDATE 0 行时 rollback 并返回 null', async () => {
        const calls: string[] = [];
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async (sql: string) => {
            calls.push(sql);
            return [];
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const result = await ctx.service.books.delete(999, 1);

        assert.strictEqual(result, null);
        assert.strictEqual(calls.length, 1);
        assert(calls[0].includes('SELECT id FROM books'));
        assert(calls[0].includes('FOR UPDATE'));
        assert.strictEqual(committed, 0);
        assert.strictEqual(rolledBack, 1);
      });

      it('事务异常时 rollback 并返回 null', async () => {
        let committed = 0;
        let rolledBack = 0;
        const fakeConn = {
          query: async (sql: string) => {
            if (sql.includes('SELECT id FROM books')) return [{ id: 5 }];
            throw new Error('update failed');
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const result = await ctx.service.books.delete(5, 1);

        assert.strictEqual(result, null);
        assert.strictEqual(committed, 0);
        assert.strictEqual(rolledBack, 1);
      });

      it('删除账本时迁回匹配的 recurring_bill 配置并分配新 rev 与递增 updated_at (issue #58)', async () => {
        const calls: { sql: string; params?: any[] }[] = [];
        let seq = 200;
        let committed = 0;
        let rolledBack = 0;
        const futureUpdatedAt = Date.now() + 60000;
        const fakeConn = {
          query: async (sql: string, params?: any[]) => {
            calls.push({ sql, params });
            if (sql.includes('SELECT id FROM books')) return [{ id: 5 }];
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('FROM config_sync')) {
              return [
                {
                  config_id: 'rec-camel',
                  payload: JSON.stringify({ id: 'rec-camel', bookId: 5, amount: 100 }),
                  updated_at: 1000,
                },
                {
                  config_id: 'rec-snake',
                  payload: JSON.stringify({ id: 'rec-snake', book_id: '5', amount: 200 }),
                  updated_at: futureUpdatedAt,
                },
                {
                  config_id: 'rec-other-book',
                  payload: JSON.stringify({ id: 'rec-other-book', bookId: 9, amount: 300 }),
                  updated_at: 1000,
                },
                {
                  config_id: 'rec-bad-json',
                  payload: '{invalid-json',
                  updated_at: 1000,
                },
              ];
            }
            if (sql.includes('sync_rev_seq')) {
              if (sql.trim().startsWith('UPDATE')) {
                seq++;
                return { affectedRows: 1 };
              }
              return [{ seq }];
            }
            if (sql.includes('UPDATE config_sync')) return { affectedRows: 1 };
            if (sql.includes('DELETE FROM books')) return { affectedRows: 1 };
            return { affectedRows: 0 };
          },
          commit: async () => { committed++; },
          rollback: async () => { rolledBack++; },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => fakeConn,
        });

        const result = await ctx.service.books.delete(5, 1);

        assert.deepStrictEqual(result, { movedBills: 1, deleted: 1 });
        assert.strictEqual(committed, 1);
        assert.strictEqual(rolledBack, 0);

        const syncUpdates = calls.filter(c => c.sql.includes('UPDATE config_sync'));
        assert.strictEqual(syncUpdates.length, 2);

        const firstParams = syncUpdates[0].params!;
        assert.deepStrictEqual(JSON.parse(firstParams[0]), { id: 'rec-camel', bookId: 0, amount: 100 });
        assert(firstParams[1] > 1000);
        assert.strictEqual(firstParams[2], 201);
        assert.strictEqual(firstParams[3], 1);
        assert.strictEqual(firstParams[4], 'rec-camel');

        const secondParams = syncUpdates[1].params!;
        assert.deepStrictEqual(JSON.parse(secondParams[0]), { id: 'rec-snake', book_id: 0, amount: 200 });
        assert.strictEqual(secondParams[1], futureUpdatedAt + 1);
        assert.strictEqual(secondParams[2], 202);
        assert.strictEqual(secondParams[3], 1);
        assert.strictEqual(secondParams[4], 'rec-snake');
      });
    });
  });
});
