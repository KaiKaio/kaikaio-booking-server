import { app, mock, assert } from 'egg-mock/bootstrap';
import { BACKUP_FORMAT, BACKUP_VERSION } from '../../../src/service/backup';
import { MAX_IMPORT_ROWS } from '../../../src/utils/billTransfer';

describe('test/app/controller/backup.test.ts', () => {
  describe('BackupController', () => {
    const createToken = (userid = 1) => {
      return app.jwt.sign({ userid }, app.config.jwt.secret, { expiresIn: '1h' });
    };

    const makeBackup = (data: any = {}) => ({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: '2026-12-26 12:00:00',
      data: {
        books: [],
        types: [],
        bills: [],
        budgets: [],
        budget_monthly: [],
        config_sync: [],
        ...data,
      },
    });

    describe('export()', () => {
      it('should return 401 without token', async () => {
        const res = await app.httpRequest().get('/api/backup/export');
        assert.strictEqual(res.status, 401);
      });

      it('should export backup payload', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM books')) return [{ id: 1, name: '旅行' }];
            if (sql.includes('FROM type WHERE')) return [{ id: 2, name: '餐饮', type: 1, icon: 'food' }];
            if (sql.includes('FROM bill b')) {
              return [{
                book_id: 1,
                pay_type: 1,
                amount: 100,
                date: '2026-03-18 12:00:00',
                type_id: 2,
                type_name: '餐饮',
                remark: '午餐',
              }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/backup/export')
          .set('Authorization', token);

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.format, BACKUP_FORMAT);
        assert.strictEqual(res.body.data.version, BACKUP_VERSION);
        assert.strictEqual(res.body.data.data.books.length, 1);
        assert.strictEqual(res.body.data.data.bills[0].book_name, '旅行');
      });

      it('should return 500 when export service fails', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db down');
          },
        });
        const res = await app.httpRequest()
          .get('/api/backup/export')
          .set('Authorization', token);
        assert.strictEqual(res.body.code, 500);
      });
    });

    describe('restore()', () => {
      const makeTx = (overrides: any = {}) => {
        const tx = {
          query: async (sql: string) => {
            if (sql.includes('FROM books WHERE')) return [];
            if (sql.includes('FROM type WHERE')) return [];
            if (sql.includes('FROM bill') && sql.includes('deleted_at IS NULL AND date BETWEEN')) return [];
            if (sql.includes('SELECT client_local_id FROM bill')) return [];
            if (sql.includes('FROM budget WHERE')) return [];
            if (sql.includes('FROM budget_monthly')) return [];
            if (sql.includes('FROM config_sync')) return [];
            return [];
          },
          insert: async (_table: string, rows: any[]) => ({ affectedRows: rows.length }),
          commit: async () => {},
          rollback: async () => {},
          ...overrides,
        };
        return tx;
      };

      it('should return 401 without token', async () => {
        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .send(makeBackup());
        assert.strictEqual(res.status, 401);
      });

      it('should return 400 for invalid backup format', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .send({ foo: 'bar' });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '备份文件格式错误');

        const wrongVersion = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .send({ ...makeBackup(), version: 99 });
        assert.strictEqual(wrongVersion.body.code, 400);
      });

      it('should return 400 for unsupported strategy', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .query({ strategy: 'replace' })
          .send(makeBackup());
        assert.strictEqual(res.body.code, 400);
        assert(res.body.msg.includes('不支持的恢复策略'));
      });

      it('should return 400 when bill count exceeds limit', async () => {
        const token = createToken(1);
        const bills = Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => ({
          date: '2026-03-18',
          amount: 1,
          pay_type: 1,
          type_name: '餐饮',
        }));
        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .send(makeBackup({ bills }));
        assert.strictEqual(res.body.code, 400);
        assert(res.body.msg.includes('超过上限'));
      });

      it('should restore backup successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          beginTransaction: async () => makeTx(),
        });

        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .send(makeBackup({
            bills: [{
              book_name: null,
              date: '2026-03-18 12:00:00',
              amount: 100,
              pay_type: 1,
              type_name: '餐饮',
              remark: '午餐',
            }],
          }));

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.msg, '恢复成功');
        assert.deepStrictEqual(res.body.data.bills, { total: 1, restored: 1, updated: 0, skipped: 0, invalid: 0 });
      });

      it('should return 500 when restore transaction fails', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          beginTransaction: async () => {
            throw new Error('db down');
          },
        });
        const res = await app.httpRequest()
          .post('/api/backup/restore')
          .set('Authorization', token)
          .send(makeBackup());
        assert.strictEqual(res.body.code, 500);
      });
    });
  });
});
