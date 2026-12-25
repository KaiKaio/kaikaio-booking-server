import { app, mock, assert } from 'egg-mock/bootstrap';

describe('test/app/service/sync.test.ts', () => {
  describe('SyncService', () => {
    let ctx: any;

    beforeEach(() => {
      ctx = app.mockContext();
    });

    describe('pull()', () => {
      it('should return full items since 0 with cursor as max rev', async () => {
        let capturedSql = '';
        const rows = [
          {
            rev: 5,
            type: 'recurring_bill',
            config_id: 'cfg-1',
            payload: '{"amount":100}',
            deleted: 0,
            updated_at: 1700000000000,
          },
          {
            rev: 9,
            type: 'bill_template',
            config_id: 'cfg-2',
            payload: null,
            deleted: 1,
            updated_at: 1700000001000,
          },
        ];

        mock(app, 'mysql', {
          query: async (sql: string) => {
            capturedSql = sql;
            return rows;
          },
        });

        const result = await ctx.service.sync.pull(1, [], 0);

        assert(result);
        assert(capturedSql.includes('rev > ?'));
        assert(capturedSql.includes('ORDER BY rev ASC'));
        assert(result.cursor === 9);
        assert(typeof result.serverTime === 'number');
        assert(result.items.length === 2);
        assert(result.items[0].rev === 5);
        assert(result.items[1].rev === 9);
        assert(result.items[1].id === 'cfg-2');
        assert(result.items[1].deleted === true);
      });

      it('should return incremental items with since as rev cursor', async () => {
        const rows = [
          {
            rev: 9,
            type: 'recurring_bill',
            config_id: 'cfg-2',
            payload: '{"amount":200}',
            deleted: 0,
            updated_at: 1700000002000,
          },
        ];

        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            assert(sql.includes('rev > ?'));
            assert(params[0] === 1);
            assert(params[1] === 5);
            return rows;
          },
        });

        const result = await ctx.service.sync.pull(1, [], 5);

        assert(result);
        assert(result.cursor === 9);
        assert(result.items.length === 1);
        assert(result.items[0].rev === 9);
      });

      it('should return cursor as since when no rows', async () => {
        mock(app, 'mysql', {
          query: async () => [],
        });

        const result = await ctx.service.sync.pull(1, [], 7);

        assert(result);
        assert(result.cursor === 7);
        assert(result.items.length === 0);
        assert(typeof result.serverTime === 'number');
      });
    });

    describe('push()', () => {
      it('should accept new item and return rev and cursor', async () => {
        const inserted: any[] = [];

        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*)')) return [];
            if (sql.includes('SELECT payload')) return [];
            if (sql.includes('SELECT rev')) return [{ rev: 3 }];
            return [];
          },
          insert: async (table: string, row: any) => {
            inserted.push({ table, row });
            return { affectedRows: 1, insertId: 1 };
          },
        });

        const result = await ctx.service.sync.push(1, [{
          type: 'recurring_bill',
          id: 'cfg-1',
          payload: { amount: 100 },
          deleted: false,
          updated_at: 1000,
        }]);

        assert(result);
        assert(inserted.length === 1);
        assert(inserted[0].table === 'config_sync');
        assert(result.results[0].accepted === true);
        assert(result.results[0].rev === 3);
        assert(result.cursor === 3);
        assert(typeof result.serverTime === 'number');
      });

      it('should reject older item by LWW and return existing rev', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*)')) return [];
            if (sql.includes('SELECT payload')) {
              return [{ payload: null, deleted: 0, updated_at: 2000, rev: 7 }];
            }
            return [];
          },
          insert: async () => {
            throw new Error('should not insert rejected item');
          },
        });

        const result = await ctx.service.sync.push(1, [{
          type: 'recurring_bill',
          id: 'cfg-1',
          payload: { amount: 100 },
          deleted: false,
          updated_at: 1000,
        }]);

        assert(result);
        assert(result.results[0].accepted === false);
        assert(result.results[0].rev === 7);
        assert(result.cursor === 7);
      });

      it('should reject new item when type limit reached', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*)')) return [{ type: 'recurring_bill', cnt: 50 }];
            if (sql.includes('SELECT payload')) return [];
            return [];
          },
          insert: async () => {
            throw new Error('should not insert over-limit item');
          },
        });

        const result = await ctx.service.sync.push(1, [{
          type: 'recurring_bill',
          id: 'cfg-new',
          payload: { amount: 100 },
          deleted: false,
          updated_at: 1000,
        }]);

        assert(result);
        assert(result.results[0].accepted === false);
        assert(result.results[0].rev === 0);
        assert(result.cursor === 0);
      });

      it('should accept updated item and return its rev', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*)')) return [];
            if (sql.includes('SELECT payload')) {
              return [{ payload: '{}', deleted: 0, updated_at: 1000, rev: 4 }];
            }
            if (sql.includes('UPDATE config_sync')) return { affectedRows: 1 };
            if (sql.includes('SELECT rev')) return [{ rev: 4 }];
            return [];
          },
        });

        const result = await ctx.service.sync.push(1, [{
          type: 'recurring_bill',
          id: 'cfg-1',
          payload: { amount: 200 },
          deleted: false,
          updated_at: 1500,
        }]);

        assert(result);
        assert(result.results[0].accepted === true);
        assert(result.results[0].rev === 4);
        assert(result.cursor === 4);
      });
    });
  });
});
