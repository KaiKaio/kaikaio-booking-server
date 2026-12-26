import { app, mock, assert } from 'egg-mock/bootstrap';
import { BACKUP_FORMAT, BACKUP_VERSION } from '../../../src/service/backup';

describe('test/app/service/backup.test.ts', () => {
  describe('BackupService', () => {
    let ctx: any;

    beforeEach(() => {
      ctx = app.mockContext();
    });

    describe('exportData()', () => {
      it('should export books/types/bills/budgets/monthly/config with mapped names', async () => {
        const sqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            sqls.push(sql);
            if (sql.includes('FROM books')) return [{ id: 5, name: '旅行' }];
            if (sql.includes('FROM type WHERE')) return [{ id: 2, name: '餐饮', type: '1', icon: 'food' }];
            if (sql.includes('FROM bill b')) {
              return [{
                book_id: 5,
                pay_type: '1',
                amount: '100.50',
                date: '2026-03-18 12:00:00',
                type_id: 2,
                type_name: '餐饮',
                remark: '午餐',
                client_local_id: 'loc-1',
                recurring_cfg_id: null,
                recurring_due_date: null,
              }];
            }
            if (sql.includes('FROM budget WHERE')) {
              return [{ book_id: 0, scope: 'category', category_id: 2, amount: '2000.00', updated_at: '1750000000000' }];
            }
            if (sql.includes('FROM budget_monthly')) {
              return [{ book_id: 5, month: '2026-03', scope: 'total', category_id: 0, amount: '5000.00', carried_in: '100.00', updated_at: 1750000000000 }];
            }
            if (sql.includes('FROM config_sync')) {
              return [{ type: 'recurring_bill', config_id: 'cfg-1', payload: '{"name":"房租"}', deleted: 0, updated_at: 1750000000001 }];
            }
            return [];
          },
        });

        const backup = await ctx.service.backup.exportData(1);

        assert(backup);
        assert.strictEqual(backup.format, BACKUP_FORMAT);
        assert.strictEqual(backup.version, BACKUP_VERSION);
        assert.deepStrictEqual(backup.data.books, [{ name: '旅行' }]);
        assert.deepStrictEqual(backup.data.types, [{ name: '餐饮', type: 1, icon: 'food' }]);
        assert.strictEqual(backup.data.bills.length, 1);
        assert.strictEqual(backup.data.bills[0].book_name, '旅行');
        assert.strictEqual(backup.data.bills[0].amount, 100.5);
        assert.strictEqual(backup.data.bills[0].pay_type, 1);
        assert.strictEqual(backup.data.bills[0].type_name, '餐饮');
        assert.strictEqual(backup.data.bills[0].client_local_id, 'loc-1');
        assert.strictEqual(backup.data.budgets[0].book_name, null);
        assert.strictEqual(backup.data.budgets[0].category_name, '餐饮');
        assert.strictEqual(backup.data.budgets[0].amount, 2000);
        assert.strictEqual(backup.data.budgets[0].updated_at, 1750000000000);
        assert.strictEqual(backup.data.budget_monthly[0].book_name, '旅行');
        assert.strictEqual(backup.data.budget_monthly[0].carried_in, 100);
        assert.deepStrictEqual(backup.data.config_sync[0], {
          type: 'recurring_bill',
          config_id: 'cfg-1',
          payload: { name: '房租' },
          deleted: false,
          updated_at: 1750000000001,
        });
        // 只导出活跃账单，不含回收站墓碑
        assert(sqls.some(sql => sql.includes('b.deleted_at IS NULL')));
      });

      it('should return null when database query fails', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db down');
          },
        });
        const backup = await ctx.service.backup.exportData(1);
        assert.strictEqual(backup, null);
      });
    });

    describe('restoreData()', () => {
      const makeBackup = (bills: any[], extra: any = {}) => ({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        data: {
          books: [{ name: '新账本' }],
          types: [{ name: '交通', type: 1, icon: 'bus' }],
          bills,
          budgets: [
            { book_name: null, scope: 'total', category_name: null, amount: 5000, updated_at: 1750000000100 },
            { book_name: '新账本', scope: 'category', category_name: '餐饮', amount: 1000, updated_at: 1750000000200 },
          ],
          budget_monthly: [
            { book_name: null, month: '2026-03', scope: 'total', category_name: null, amount: 6000, carried_in: 200, updated_at: 1750000000300 },
          ],
          config_sync: [
            { type: 'bill_template', config_id: 'tpl-1', payload: { name: '早餐' }, deleted: false, updated_at: 1750000000400 },
          ],
          ...extra,
        },
      });

      it('should restore in transaction with skip strategy and return summary', async () => {
        let committed = false;
        let rolledBack = false;
        const queries: Array<{ sql: string; params: any[] }> = [];
        const insertedBills: any[] = [];
        const tx = {
          query: async (sql: string, params: any[] = []) => {
            queries.push({ sql, params });
            if (sql.includes('FROM books WHERE')) return [{ id: 1, name: '旅行' }];
            if (sql.includes('FROM type WHERE')) return [{ id: 2, name: '餐饮', type: 1 }];
            if (sql.includes('FROM bill') && sql.includes('deleted_at IS NULL AND date BETWEEN')) {
              return [{
                id: 10,
                book_id: 0,
                pay_type: '1',
                amount: '100.00',
                date: '2026-03-18 12:00:00',
                type_name: '餐饮',
                remark: '旧备注',
                client_local_id: 'loc-used',
                recurring_cfg_id: null,
                recurring_due_date: null,
              }];
            }
            if (sql.includes('SELECT client_local_id FROM bill')) return [{ client_local_id: 'loc-used' }];
            if (sql.includes('FROM budget WHERE')) return [];
            if (sql.includes('FROM budget_monthly')) return [];
            if (sql.includes('FROM config_sync')) return [];
            if (sql.startsWith('INSERT INTO books')) return { insertId: 20, affectedRows: 1 };
            if (sql.startsWith('INSERT INTO type')) return { insertId: 30, affectedRows: 1 };
            if (sql.startsWith('INSERT INTO budget')) return { affectedRows: 1 };
            if (sql.startsWith('INSERT INTO budget_monthly')) return { affectedRows: 1 };
            if (sql.startsWith('INSERT INTO config_sync')) return { affectedRows: 1 };
            if (sql.startsWith('UPDATE')) return { affectedRows: 1 };
            return [];
          },
          insert: async (_table: string, rows: any[]) => {
            insertedBills.push(...rows);
            return { affectedRows: rows.length };
          },
          commit: async () => {
            committed = true;
          },
          rollback: async () => {
            rolledBack = true;
          },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => tx,
        });

        const backup = makeBackup([
          { book_name: null, date: '2026-03-18 12:00:00', amount: 100, pay_type: 1, type_name: '餐饮', remark: '重复行', client_local_id: 'loc-used' },
          { book_name: '新账本', date: '2026-03-19 12:00:00', amount: 50, pay_type: 1, type_name: '交通', remark: '打车', client_local_id: 'loc-new' },
          { book_name: null, date: '2026-03-20', amount: -1, pay_type: 1, type_name: '餐饮', remark: '坏行' },
        ]);

        const summary = await ctx.service.backup.restoreData(1, backup, 'skip');

        assert(summary);
        assert.strictEqual(summary.books.created, 1);
        assert.strictEqual(summary.types.created, 1);
        assert.deepStrictEqual(summary.bills, { total: 3, restored: 1, updated: 0, skipped: 1, invalid: 1 });
        assert.strictEqual(summary.budgets.restored, 2);
        assert.strictEqual(summary.budget_monthly.restored, 1);
        assert.strictEqual(summary.config_sync.restored, 1);
        assert.strictEqual(summary.errorCount, 1);
        assert.strictEqual(summary.errors[0].section, 'bills');
        assert.strictEqual(summary.errors[0].index, 2);
        assert.strictEqual(committed, true);
        assert.strictEqual(rolledBack, false);

        assert.strictEqual(insertedBills.length, 1);
        assert.strictEqual(insertedBills[0].book_id, 20);
        assert.strictEqual(insertedBills[0].type_id, 30);
        assert.strictEqual(insertedBills[0].client_local_id, 'loc-new');
        assert.strictEqual(insertedBills[0].date, '2026-03-19 12:00:00');
        assert.strictEqual(insertedBills[0].amount, 50);
        // 已存在的 book/type 不重复创建，预算分类映射到已有 type id=2
        const budgetInsert = queries.find(q => q.sql.startsWith('INSERT INTO budget (user_id, book_id, scope, category_id'));
        assert(budgetInsert);
        assert.deepStrictEqual(budgetInsert!.params.slice(0, 4), [ 1, 0, 'total', 0 ]);
        assert(queries.some(q => q.sql.startsWith('INSERT INTO budget (user_id, book_id, scope, category_id') && q.params[1] === 20 && q.params[3] === 2));
        assert(queries.some(q => q.sql.startsWith('INSERT INTO budget_monthly') && q.params[6] === 200));
        assert(queries.some(q => q.sql.startsWith('INSERT INTO config_sync') && q.params[3] === '{"name":"早餐"}'));
      });

      it('should overwrite existing rows when strategy=overwrite', async () => {
        const queries: Array<{ sql: string; params: any[] }> = [];
        const tx = {
          query: async (sql: string, params: any[] = []) => {
            queries.push({ sql, params });
            if (sql.includes('FROM books WHERE')) return [];
            if (sql.includes('FROM type WHERE')) return [{ id: 2, name: '餐饮', type: 1 }];
            if (sql.includes('FROM bill') && sql.includes('deleted_at IS NULL AND date BETWEEN')) {
              return [{
                id: 10,
                book_id: 0,
                pay_type: 1,
                amount: 100,
                date: '2026-03-18 12:00:00',
                type_name: '餐饮',
                remark: '旧备注',
                client_local_id: null,
                recurring_cfg_id: null,
                recurring_due_date: null,
              }];
            }
            if (sql.includes('SELECT client_local_id FROM bill')) return [];
            if (sql.includes('FROM budget WHERE')) return [{ book_id: 0, scope: 'total', category_id: 0 }];
            if (sql.includes('FROM budget_monthly')) return [{ book_id: 0, month: '2026-03', scope: 'total', category_id: 0 }];
            if (sql.includes('FROM config_sync')) return [{ type: 'bill_template', config_id: 'tpl-1' }];
            if (sql.startsWith('INSERT INTO books')) return { insertId: 20, affectedRows: 1 };
            if (sql.startsWith('INSERT INTO type')) return { insertId: 30, affectedRows: 1 };
            if (sql.startsWith('UPDATE') || sql.startsWith('INSERT')) return { affectedRows: 1 };
            return [];
          },
          insert: async (_table: string, rows: any[]) => ({ affectedRows: rows.length }),
          commit: async () => {},
          rollback: async () => {},
        };
        mock(app, 'mysql', {
          beginTransaction: async () => tx,
        });

        const backup = makeBackup([
          { book_name: null, date: '2026-03-18 12:00:00', amount: 100, pay_type: 1, type_name: '餐饮', remark: '新备注' },
        ]);

        const summary = await ctx.service.backup.restoreData(1, backup, 'overwrite');

        assert(summary);
        assert.strictEqual(summary.bills.updated, 1);
        assert.strictEqual(summary.bills.restored, 0);
        assert.strictEqual(summary.bills.skipped, 0);
        assert.strictEqual(summary.budgets.updated, 1);
        assert.strictEqual(summary.budgets.restored, 1);
        assert.strictEqual(summary.budget_monthly.updated, 1);
        assert.strictEqual(summary.config_sync.updated, 1);

        const billUpdate = queries.find(q => q.sql.includes('UPDATE bill SET type_id'));
        assert(billUpdate);
        assert(billUpdate!.sql.includes('version = version + 1'));
        assert.strictEqual(billUpdate!.params[5], '新备注');
        assert.strictEqual(billUpdate!.params[6], 10);
        assert.strictEqual(billUpdate!.params[7], 1);
        assert(queries.some(q => q.sql.startsWith('UPDATE budget SET amount')));
        assert(queries.some(q => q.sql.startsWith('UPDATE budget_monthly SET amount')));
        assert(queries.some(q => q.sql.startsWith('UPDATE config_sync SET payload')));
      });

      it('should rollback and return null when a write fails', async () => {
        let rolledBack = false;
        const tx = {
          query: async (sql: string) => {
            if (sql.includes('FROM books WHERE')) return [];
            if (sql.includes('FROM type WHERE')) return [];
            if (sql.includes('FROM bill') && sql.includes('deleted_at IS NULL AND date BETWEEN')) return [];
            if (sql.includes('SELECT client_local_id FROM bill')) return [];
            if (sql.startsWith('INSERT INTO books')) {
              throw new Error('write failed');
            }
            return [];
          },
          insert: async () => ({ affectedRows: 0 }),
          commit: async () => {},
          rollback: async () => {
            rolledBack = true;
          },
        };
        mock(app, 'mysql', {
          beginTransaction: async () => tx,
        });

        const backup = makeBackup([]);
        const summary = await ctx.service.backup.restoreData(1, backup, 'skip');
        assert.strictEqual(summary, null);
        assert.strictEqual(rolledBack, true);
      });
    });
  });
});
