import { app, mock, assert } from 'egg-mock/bootstrap';

interface FixtureBill {
  user_id: number;
  type_id: number;
  pay_type: number;
  amount: number;
  date: string;
}

describe('test/app/service/budget.test.ts', () => {
  let ctx: any;

  beforeEach(() => {
    ctx = app.mockContext();
  });

  function mockExpenseDb(bills: FixtureBill[], budgetRows: any[] = [], capturedQueries: any[] = []) {
    mock(app, 'mysql', {
      query: async (sql: string, params: any[]) => {
        capturedQueries.push({ sql, params });
        if (sql.includes('FROM budget b')) {
          return budgetRows;
        }
        if (sql.includes('SUM(amount)')) {
          const [ userId, , startStr, endStr ] = params; // issue #33 新增 book_id 参数
          const matched = bills.filter(row =>
            Number(row.user_id) === Number(userId)
            && Number(row.pay_type) === 1
            && row.date >= startStr
            && row.date < endStr
          );
          if (sql.includes('GROUP BY type_id')) {
            const grouped = new Map<number, number>();
            matched.forEach(row => {
              grouped.set(Number(row.type_id), (grouped.get(Number(row.type_id)) || 0) + Number(row.amount));
            });
            return Array.from(grouped.entries()).map(([ type_id, total ]) => ({ type_id, total }));
          }
          return [{ total: matched.reduce((sum, row) => sum + Number(row.amount), 0) }];
        }
        return [];
      },
    });
  }

  describe('getMonthExpense()', () => {
    it('should query month range bounds instead of DATE_FORMAT and respect timezone argument', async () => {
      const captured: any[] = [];
      mockExpenseDb([], [], captured);

      const result = await ctx.service.budget.getMonthExpense(1, '2026-12', 'America/New_York');
      assert(result);
      assert.strictEqual(captured.length, 2);
      assert(captured[0].sql.includes('date >= ? AND date < ?'));
      assert(captured.every(c => c.sql.includes('deleted_at IS NULL')));
      assert(!captured[0].sql.includes("DATE_FORMAT(date, '%Y-%m') = ?"));
      assert.deepStrictEqual(captured[0].params, [ 1, 0, '2026-12-01 00:00:00', '2027-01-01 00:00:00' ]); // issue #33 新增 book_id 参数
      assert.deepStrictEqual(captured[1].params, [ 1, 0, '2026-12-01 00:00:00', '2027-01-01 00:00:00' ]); // issue #33 新增 book_id 参数
    });
  });

  describe('progress()', () => {
    const budgetRows = [
      { id: 1, scope: 'total', category_id: 0, amount: '1000.00', updated_at: 1 },
      { id: 2, scope: 'category', category_id: 3, amount: '200.00', updated_at: 1, category_name: '餐饮' },
    ];

    it('should include month-boundary days for UTC-5 users without leaking adjacent months', async () => {
      mockExpenseDb([
        { user_id: 1, type_id: 3, pay_type: 1, amount: 10, date: '2026-07-31 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 20, date: '2026-08-01 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 30, date: '2026-08-31 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 40, date: '2026-09-01 12:00:00' },
        { user_id: 2, type_id: 3, pay_type: 1, amount: 999, date: '2026-08-15 12:00:00' },
      ], budgetRows);

      const aug = await ctx.service.budget.progress(1, '2026-08', 'America/New_York');
      assert(aug);
      assert.strictEqual(aug.totalBudget.used, 50);
      assert.strictEqual(aug.totalBudget.ratio, 0.05);
      assert.strictEqual(aug.categoryBudgets[0].used, 50);

      const jul = await ctx.service.budget.progress(1, '2026-07', 'America/New_York');
      assert.strictEqual(jul.totalBudget.used, 10);

      const sep = await ctx.service.budget.progress(1, '2026-09', 'America/New_York');
      assert.strictEqual(sep.totalBudget.used, 40);
    });

    it('should include month-boundary days for UTC+10 users without leaking adjacent months', async () => {
      mockExpenseDb([
        { user_id: 1, type_id: 3, pay_type: 1, amount: 11, date: '2026-06-30 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 22, date: '2026-07-01 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 33, date: '2026-07-31 12:00:00' },
        { user_id: 1, type_id: 3, pay_type: 1, amount: 44, date: '2026-08-01 12:00:00' },
      ], budgetRows);

      const jul = await ctx.service.budget.progress(1, '2026-07', 'Australia/Sydney');
      assert.strictEqual(jul.totalBudget.used, 55);
      assert.strictEqual(jul.categoryBudgets[0].used, 55);

      const jun = await ctx.service.budget.progress(1, '2026-06', 'Australia/Sydney');
      assert.strictEqual(jun.totalBudget.used, 11);
    });
  });

  describe('monthly budget snapshots', () => {
    interface MonthlyFixture {
      monthlyRows?: any[];
      budgetRows?: any[];
      bills?: FixtureBill[];
      historyExpense?: Array<{ month: string; total: number | string }>;
      captured?: any[];
      failBudgetList?: boolean;
    }

    function mockMonthlyDb(fixture: MonthlyFixture) {
      const {
        monthlyRows = [],
        budgetRows = [],
        bills = [],
        historyExpense = [],
        captured = [],
        failBudgetList = false,
      } = fixture;
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('INSERT INTO budget_monthly')) {
            return { affectedRows: 1 };
          }
          if (sql.includes('DELETE FROM budget_monthly')) {
            return { affectedRows: 0 };
          }
          if (sql.includes('FROM budget_monthly')) {
            if (sql.includes('BETWEEN')) {
              const [ , , startMonth, endMonth ] = params; // issue #33 新增 book_id 参数
              return monthlyRows.filter(row => row.month >= startMonth && row.month <= endMonth);
            }
            if (sql.includes('AND m.scope = ?')) {
              const [ , , month, scope, categoryId ] = params; // issue #33 新增 book_id 参数
              return monthlyRows.filter(row =>
                row.month === month
                && row.scope === scope
                && Number(row.category_id) === Number(categoryId)
              );
            }
            if (sql.includes('AND m.month = ?')) {
              const [ , , month ] = params; // issue #33 新增 book_id 参数
              return monthlyRows.filter(row => row.month === month);
            }
            return monthlyRows;
          }
          if (sql.includes('FROM budget b')) {
            if (failBudgetList) throw new Error('mock budget list failure');
            return budgetRows;
          }
          if (sql.includes('DATE_FORMAT')) {
            return historyExpense;
          }
          if (sql.includes('SUM(amount)')) {
            const [ userId, , startStr, endStr ] = params; // issue #33 新增 book_id 参数
            const matched = bills.filter(row =>
              Number(row.user_id) === Number(userId)
              && Number(row.pay_type) === 1
              && row.date >= startStr
              && row.date < endStr
            );
            if (sql.includes('GROUP BY type_id')) {
              const grouped = new Map<number, number>();
              matched.forEach(row => {
                grouped.set(Number(row.type_id), (grouped.get(Number(row.type_id)) || 0) + Number(row.amount));
              });
              return Array.from(grouped.entries()).map(([ type_id, total ]) => ({ type_id, total }));
            }
            return [{ total: matched.reduce((sum, row) => sum + Number(row.amount), 0) }];
          }
          return [];
        },
      });
    }

    describe('getMonthlyConfig()', () => {
      const budgetRows = [
        { id: 1, scope: 'total', category_id: 0, amount: '500.00', updated_at: 11 },
        { id: 2, scope: 'category', category_id: 3, amount: '120.00', updated_at: 12, category_name: '餐饮' },
      ];

      it('should fall back to default config when month has no snapshot rows', async () => {
        mockMonthlyDb({ monthlyRows: [], budgetRows });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08');
        assert(result);
        assert.strictEqual(result.source, 'config');
        assert.strictEqual(result.totalBudget.amount, 500);
        assert.strictEqual(result.categoryBudgets[0].categoryName, '餐饮');
      });

      it('should assemble snapshot config with carriedIn and category name', async () => {
        mockMonthlyDb({
          monthlyRows: [
            { id: 10, month: '2026-08', scope: 'total', category_id: 0, amount: '900.00', carried_in: '150.50', updated_at: 21 },
            { id: 11, month: '2026-08', scope: 'category', category_id: 3, amount: '300.00', carried_in: '0.00', updated_at: 22, category_name: '餐饮' },
          ],
        });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08');
        assert(result);
        assert.strictEqual(result.source, 'snapshot');
        assert.strictEqual(result.totalBudget.amount, 900);
        assert.strictEqual(result.totalBudget.carriedIn, 150.5);
        assert.strictEqual(result.categoryBudgets[0].amount, 300);
        assert.strictEqual(result.categoryBudgets[0].carriedIn, 0);
        assert.strictEqual(result.categoryBudgets[0].categoryName, '餐饮');
      });

      it('should keep the default total and other categories when adding a monthly category', async () => {
        const captured: any[] = [];
        mockMonthlyDb({
          budgetRows,
          monthlyRows: [
            { id: 10, month: '2026-08', scope: 'category', category_id: 2, amount: '80.00', carried_in: 0, updated_at: 21, category_name: '交通' },
          ],
          captured,
        });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08', 5);
        assert.strictEqual(result.source, 'snapshot');
        assert.deepStrictEqual(result.totalBudget, { amount: 500, updatedAt: 11 });
        assert.deepStrictEqual(result.categoryBudgets, [
          { id: 10, categoryId: 2, categoryName: '交通', amount: 80, carriedIn: 0, updatedAt: 21 },
          { id: 2, categoryId: 3, categoryName: '餐饮', amount: 120, updatedAt: 12 },
        ]);
        assert.deepStrictEqual(captured.map(q => q.params), [[ 1, 5, '2026-08' ], [ 1, 5 ]]);
      });

      it('should replace only the matching category without duplicating it', async () => {
        mockMonthlyDb({
          budgetRows: [ ...budgetRows, { id: 3, scope: 'category', category_id: 5, amount: '60.00', updated_at: 13, category_name: '交通' } ],
          monthlyRows: [
            { id: 11, month: '2026-08', scope: 'category', category_id: 3, amount: '200.00', carried_in: 0, updated_at: 22, category_name: '餐饮' },
          ],
        });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08');
        assert.deepStrictEqual(result.categoryBudgets.map((item: any) => [ item.categoryId, item.id, item.amount ]), [
          [ 3, 11, 200 ], [ 5, 3, 60 ],
        ]);
      });

      it('should not return a partial snapshot when reading defaults fails', async () => {
        mockMonthlyDb({
          monthlyRows: [ { id: 10, month: '2026-08', scope: 'total', category_id: 0, amount: '900.00', carried_in: 0, updated_at: 21 } ],
          failBudgetList: true,
        });
        assert.strictEqual(await ctx.service.budget.getMonthlyConfig(1, '2026-08'), null);
      });

      it('should filter deleted category snapshots in SQL while keeping total row', async () => {
        const captured: any[] = [];
        const totalRow = { id: 10, month: '2026-08', scope: 'total', category_id: 0, amount: '900.00', carried_in: '50.00', updated_at: 21 };
        const activeRow = { id: 11, month: '2026-08', scope: 'category', category_id: 3, amount: '300.00', carried_in: '0.00', updated_at: 22, category_name: '餐饮' };
        const deletedRow = { id: 12, month: '2026-08', scope: 'category', category_id: 4, amount: '200.00', carried_in: '0.00', updated_at: 23, category_name: null };
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            if (sql.includes('FROM budget_monthly') && sql.includes('AND m.month = ?')) {
              // 模拟 SQL 过滤生效后的返回：只保留 total 行与未删除分类行
              if (sql.includes("(m.scope = 'total' OR t.name IS NOT NULL)")) {
                return [ totalRow, activeRow ];
              }
              return [ totalRow, activeRow, deletedRow ];
            }
            return [];
          },
        });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08');
        assert(result);
        assert(captured[0].sql.includes("(m.scope = 'total' OR t.name IS NOT NULL)"));
        assert.strictEqual(result.source, 'snapshot');
        assert(result.totalBudget);
        assert.strictEqual(result.totalBudget.amount, 900);
        assert.strictEqual(result.categoryBudgets.length, 1);
        assert.strictEqual(result.categoryBudgets[0].categoryId, 3);
        assert(result.categoryBudgets.every((item: any) => item.categoryName !== ''));
      });

      it('should fall back to default config when month snapshot only has deleted category rows', async () => {
        const captured: any[] = [];
        mockMonthlyDb({ monthlyRows: [], budgetRows, captured });
        const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08');
        assert(result);
        assert.strictEqual(result.source, 'config');
        assert(result.totalBudget);
        assert.strictEqual(result.totalBudget.amount, 500);
        assert.strictEqual(result.categoryBudgets.length, 1);
        assert.strictEqual(result.categoryBudgets[0].categoryName, '餐饮');
        assert(captured[0].sql.includes("(m.scope = 'total' OR t.name IS NOT NULL)"));
      });
    });

    describe('saveMonthly()', () => {
      it('should reject invalid month without querying database', async () => {
        const captured: any[] = [];
        mockMonthlyDb({ captured });
        const result = await ctx.service.budget.saveMonthly({
          user_id: 1,
          month: '2026-8',
          scope: 'total',
          category_id: 0,
          amount: 100,
        });
        assert.strictEqual(result, null);
        assert.strictEqual(captured.length, 0);
      });

      it('should upsert with amount toFixed(2) and return saved snapshot row', async () => {
        const captured: any[] = [];
        mockMonthlyDb({
          captured,
          monthlyRows: [
            { id: 5, month: '2026-08', scope: 'category', category_id: 3, amount: '88.50', carried_in: '0.00', updated_at: 777, category_name: '餐饮' },
          ],
        });
        const result = await ctx.service.budget.saveMonthly({
          user_id: 1,
          month: '2026-08',
          scope: 'category',
          category_id: 3,
          amount: 88.5,
        });
        assert(result);
        const insert = captured[0];
        assert(insert.sql.includes('INSERT INTO budget_monthly'));
        assert(insert.sql.includes('ON DUPLICATE KEY UPDATE'));
        assert.deepStrictEqual(insert.params.slice(0, 6), [ 1, 0, '2026-08', 'category', 3, '88.50' ]); // issue #33 新增 book_id 参数
        assert.strictEqual(typeof insert.params[6], 'number');
        assert.strictEqual(result.scope, 'category');
        assert.strictEqual(result.month, '2026-08');
        assert.strictEqual(result.categoryId, 3);
        assert.strictEqual(result.categoryName, '餐饮');
        assert.strictEqual(result.amount, 88.5);
        assert.strictEqual(result.carriedIn, 0);
        assert.strictEqual(result.updatedAt, 777);
      });
    });

    describe('getCarryForward()', () => {
      it('should roll previous month budget plus carriedIn minus expense', async () => {
        const captured: any[] = [];
        mockMonthlyDb({
          captured,
          monthlyRows: [
            { id: 1, month: '2026-02', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '50.00', updated_at: 1 },
          ],
          bills: [
            { user_id: 1, type_id: 3, pay_type: 1, amount: 200, date: '2026-02-10 12:00:00' },
            { user_id: 1, type_id: 3, pay_type: 2, amount: 999, date: '2026-02-10 12:00:00' },
          ],
        });
        const result = await ctx.service.budget.getCarryForward(1, '2026-03', 'UTC');
        assert.strictEqual(result, 850);
        assert(captured.some(q => q.sql.includes('FROM budget_monthly') && q.params[2] === '2026-02')); // issue #33 新增 book_id 参数
      });

      it('should clamp negative carry forward to 0 when overspent', async () => {
        mockMonthlyDb({
          monthlyRows: [
            { id: 1, month: '2026-02', scope: 'total', category_id: 0, amount: '100.00', carried_in: '0.00', updated_at: 1 },
          ],
          bills: [
            { user_id: 1, type_id: 3, pay_type: 1, amount: 500, date: '2026-02-10 12:00:00' },
          ],
        });
        const result = await ctx.service.budget.getCarryForward(1, '2026-03', 'UTC');
        assert.strictEqual(result, 0);
      });

      it('should return null when previous month config cannot be resolved', async () => {
        mockMonthlyDb({ failBudgetList: true });
        const result = await ctx.service.budget.getCarryForward(1, '2026-03', 'UTC');
        assert.strictEqual(result, null);
      });
    });

    describe('monthlyProgress()', () => {
      it('should keep both default category budgets when only the monthly total changes', async () => {
        mockMonthlyDb({
          budgetRows: [
            { id: 1, scope: 'total', category_id: 0, amount: '500.00', updated_at: 11 },
            { id: 2, scope: 'category', category_id: 3, amount: '120.00', updated_at: 12, category_name: '餐饮' },
            { id: 3, scope: 'category', category_id: 5, amount: '60.00', updated_at: 13, category_name: '交通' },
          ],
          monthlyRows: [
            { id: 10, month: '2026-08', scope: 'total', category_id: 0, amount: '900.00', carried_in: '50.00', updated_at: 21 },
          ],
          bills: [ { user_id: 1, type_id: 3, pay_type: 1, amount: 30, date: '2026-08-05 12:00:00' } ],
        });
        const result = await ctx.service.budget.monthlyProgress(1, '2026-08');
        assert.strictEqual(result.source, 'snapshot');
        assert.strictEqual(result.totalBudget.amount, 900);
        assert.strictEqual(result.totalBudget.available, 920);
        assert.deepStrictEqual(result.categoryBudgets, [
          { categoryId: 3, categoryName: '餐饮', amount: 120, used: 30, ratio: 0.25 },
          { categoryId: 5, categoryName: '交通', amount: 60, used: 0, ratio: 0 },
        ]);
      });

      it('should compute available with carriedIn while ratio excludes carriedIn', async () => {
        mockMonthlyDb({
          monthlyRows: [
            { id: 1, month: '2026-08', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '200.00', updated_at: 1 },
            { id: 2, month: '2026-08', scope: 'category', category_id: 3, amount: '300.00', carried_in: '0.00', updated_at: 2, category_name: '餐饮' },
          ],
          bills: [
            { user_id: 1, type_id: 3, pay_type: 1, amount: 400, date: '2026-08-05 12:00:00' },
          ],
        });
        const result = await ctx.service.budget.monthlyProgress(1, '2026-08', 'UTC');
        assert(result);
        assert.strictEqual(result.month, '2026-08');
        assert.strictEqual(result.source, 'snapshot');
        assert.strictEqual(result.totalBudget.amount, 1000);
        assert.strictEqual(result.totalBudget.carriedIn, 200);
        assert.strictEqual(result.totalBudget.used, 400);
        assert.strictEqual(result.totalBudget.available, 800);
        assert.strictEqual(result.totalBudget.ratio, 0.4);
        assert.strictEqual(result.categoryBudgets[0].used, 400);
        assert.strictEqual(result.categoryBudgets[0].ratio, 1.3333);
      });
    });

    describe('history()', () => {
      it('should return null when range spans more than 12 months', async () => {
        const captured: any[] = [];
        mockMonthlyDb({ captured });
        const result = await ctx.service.budget.history(1, '2025-01', '2026-02', 'UTC');
        assert.strictEqual(result, null);
        assert.strictEqual(captured.length, 0);
      });

      it('should use the default total in history for months with only category snapshots', async () => {
        const captured: any[] = [];
        mockMonthlyDb({
          captured,
          budgetRows: [ { id: 1, scope: 'total', category_id: 0, amount: '500.00', updated_at: 11 } ],
          monthlyRows: [
            { month: '2026-08', scope: 'category', category_id: 3, amount: '120.00', carried_in: 0 },
            { month: '2026-09', scope: 'total', category_id: 0, amount: '700.00', carried_in: '50.00' },
            { month: '2026-09', scope: 'category', category_id: 3, amount: '200.00', carried_in: 0 },
          ],
          historyExpense: [ { month: '2026-08', total: '100.00' } ],
        });
        const result = await ctx.service.budget.history(1, '2026-08', '2026-09', 'UTC', 5);
        assert.deepStrictEqual(result.months[0], {
          month: '2026-08', source: 'config', budgetAmount: 500, carriedIn: 0, expense: 100, available: 400, achievementRatio: 0.2,
        });
        assert.strictEqual(result.months[1].source, 'snapshot');
        assert.strictEqual(result.months[1].available, 750);
        const defaults = captured.filter(q => q.sql.includes('FROM budget b'));
        assert.strictEqual(defaults.length, 1);
        assert.deepStrictEqual(defaults[0].params, [ 1, 5 ]);
      });

      it('should aggregate monthly expenses once and fall back to default config for months without snapshot', async () => {
        const captured: any[] = [];
        mockMonthlyDb({
          captured,
          budgetRows: [
            { id: 1, scope: 'total', category_id: 0, amount: '1000.00', updated_at: 1 },
          ],
          monthlyRows: [
            { id: 5, month: '2026-02', scope: 'total', category_id: 0, amount: '2000.00', carried_in: '100.00', updated_at: 2 },
          ],
          historyExpense: [
            { month: '2026-01', total: '299.999' },
            { month: '2026-02', total: '500.00' },
          ],
        });
        const result = await ctx.service.budget.history(1, '2026-01', '2026-03', 'UTC');
        assert(result);
        assert.strictEqual(result.months.length, 3);
        assert.deepStrictEqual(result.months[0], {
          month: '2026-01',
          source: 'config',
          budgetAmount: 1000,
          carriedIn: 0,
          expense: 300,
          available: 700,
          achievementRatio: 0.3,
        });
        assert.deepStrictEqual(result.months[1], {
          month: '2026-02',
          source: 'snapshot',
          budgetAmount: 2000,
          carriedIn: 100,
          expense: 500,
          available: 1600,
          achievementRatio: 0.25,
        });
        assert.deepStrictEqual(result.months[2], {
          month: '2026-03',
          source: 'config',
          budgetAmount: 1000,
          carriedIn: 0,
          expense: 0,
          available: 1000,
          achievementRatio: 0,
        });

        const billQueries = captured.filter(q => q.sql.includes('FROM bill'));
        assert.strictEqual(billQueries.length, 1);
        assert(billQueries[0].sql.includes('deleted_at IS NULL'));
        assert.deepStrictEqual(billQueries[0].params, [ 1, 0, '2026-01-01 00:00:00', '2026-04-01 00:00:00' ]); // issue #33 新增 book_id 参数
        const snapshotQueries = captured.filter(q => q.sql.includes('BETWEEN'));
        assert.strictEqual(snapshotQueries.length, 1);
        const budgetListQueries = captured.filter(q => q.sql.includes('FROM budget b'));
        assert.strictEqual(budgetListQueries.length, 1);
      });
    });
  });

  describe('issue #33 多账本 book_id', () => {
    it('list() 缺省 book_id=0 且 SQL 含 b.book_id 条件与字段', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          return [];
        },
      });

      const result = await ctx.service.budget.list(1);
      assert(result);
      assert(captured[0].sql.includes('b.book_id = ?'));
      assert(captured[0].sql.includes('b.book_id'));
      assert.deepStrictEqual(captured[0].params, [ 1, 0 ]);

      const explicit = await ctx.service.budget.list(1, 5);
      assert(explicit);
      assert.deepStrictEqual(captured[1].params, [ 1, 5 ]);
    });

    it('save() INSERT 列含 book_id 且回查带 book_id（缺省 0 / 显式 5）', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('INSERT INTO budget')) return { affectedRows: 1 };
          return [{ id: 1, scope: 'total', category_id: 0, amount: '100.00', updated_at: 1 }];
        },
      });

      const result = await ctx.service.budget.save({
        user_id: 1,
        scope: 'total',
        category_id: 0,
        amount: 100,
      });
      assert(result);
      assert(captured[0].sql.includes('INSERT INTO budget (user_id, book_id,'));
      assert.strictEqual(captured[0].params[1], 0);
      assert(captured[1].sql.includes('b.book_id = ?'));
      assert(captured[1].params.includes(0));

      captured.length = 0;
      await ctx.service.budget.save({
        user_id: 1,
        book_id: 5,
        scope: 'category',
        category_id: 3,
        amount: 50,
      });
      assert.strictEqual(captured[0].params[1], 5);
      assert(captured[1].params.includes(5));
    });

    it('delete() WHERE 含 book_id（缺省 0 / 显式 5）', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          return { affectedRows: 1 };
        },
      });

      await ctx.service.budget.delete({ user_id: 1, scope: 'total', category_id: 0 });
      assert(captured[0].sql.includes('DELETE FROM budget'));
      assert(captured[0].sql.includes('book_id = ?'));
      assert.deepStrictEqual(captured[0].params, [ 1, 0, 'total', 0 ]);

      await ctx.service.budget.delete({ user_id: 1, book_id: 5, scope: 'total', category_id: 0 });
      assert.deepStrictEqual(captured[1].params, [ 1, 5, 'total', 0 ]);
    });

    it('getMonthlyConfig() 快照查询与回退 list 均带 book_id', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          return [];
        },
      });

      const result = await ctx.service.budget.getMonthlyConfig(1, '2026-08', 5);
      assert(result);
      assert.strictEqual(result.source, 'config');
      assert(captured[0].sql.includes('m.book_id = ?'));
      assert.deepStrictEqual(captured[0].params, [ 1, 5, '2026-08' ]);
      assert(captured[1].sql.includes('b.book_id = ?'));
      assert.deepStrictEqual(captured[1].params, [ 1, 5 ]);
    });

    it('saveMonthly() / deleteMonthly() SQL 含 book_id（缺省 0 / 显式 5）', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('INSERT INTO budget_monthly')) return { affectedRows: 1 };
          if (sql.includes('FROM budget_monthly')) {
            return [{ id: 1, month: '2026-08', scope: 'total', category_id: 0, amount: '100.00', carried_in: '0.00', updated_at: 1 }];
          }
          return { affectedRows: 1 };
        },
      });

      await ctx.service.budget.saveMonthly({
        user_id: 1,
        month: '2026-08',
        scope: 'total',
        category_id: 0,
        amount: 100,
      });
      assert(captured[0].sql.includes('INSERT INTO budget_monthly (user_id, book_id,'));
      assert.strictEqual(captured[0].params[1], 0);
      assert(captured[1].sql.includes('m.book_id = ?'));
      assert(captured[1].params.includes(0));

      captured.length = 0;
      await ctx.service.budget.saveMonthly({
        user_id: 1,
        book_id: 5,
        month: '2026-08',
        scope: 'total',
        category_id: 0,
        amount: 100,
      });
      assert.strictEqual(captured[0].params[1], 5);
      assert(captured[1].params.includes(5));

      captured.length = 0;
      await ctx.service.budget.deleteMonthly({
        user_id: 1,
        month: '2026-08',
        scope: 'total',
        category_id: 0,
      });
      assert(captured[0].sql.includes('DELETE FROM budget_monthly'));
      assert(captured[0].sql.includes('book_id = ?'));
      assert.deepStrictEqual(captured[0].params, [ 1, 0, '2026-08', 'total', 0 ]);

      await ctx.service.budget.deleteMonthly({
        user_id: 1,
        book_id: 5,
        month: '2026-08',
        scope: 'total',
        category_id: 0,
      });
      assert.deepStrictEqual(captured[1].params, [ 1, 5, '2026-08', 'total', 0 ]);
    });

    it('history() 支出与快照查询均带 book_id，回退 list 透传', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('DATE_FORMAT')) return [{ month: '2026-08', total: '100.00' }];
          return [];
        },
      });

      const result = await ctx.service.budget.history(1, '2026-08', '2026-08', 'UTC', 5);
      assert(result);
      const expense = captured.find(q => q.sql.includes('FROM bill'));
      assert(expense);
      assert(expense.sql.includes('book_id = ?'));
      assert.deepStrictEqual(expense.params, [ 1, 5, '2026-08-01 00:00:00', '2026-09-01 00:00:00' ]);
      const snapshot = captured.find(q => q.sql.includes('FROM budget_monthly'));
      assert(snapshot);
      assert(snapshot.sql.includes('book_id = ?'));
      assert.deepStrictEqual(snapshot.params, [ 1, 5, '2026-08', '2026-08' ]);
      const fallback = captured.find(q => q.sql.includes('FROM budget b'));
      assert(fallback);
      assert.deepStrictEqual(fallback.params, [ 1, 5 ]);
    });

    it('getMonthExpense() / progress() / monthlyProgress() / getCarryForward() 透传 book_id', async () => {
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('FROM budget b')) return [];
          if (sql.includes('FROM budget_monthly')) {
            return [
              { id: 1, month: '2026-07', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '0.00', updated_at: 1 },
              { id: 2, month: '2026-08', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '0.00', updated_at: 1 },
            ];
          }
          if (sql.includes('SUM(amount)')) {
            if (sql.includes('GROUP BY type_id')) return [];
            return [{ total: 100 }];
          }
          return [];
        },
      });

      await ctx.service.budget.getMonthExpense(1, '2026-08', 'UTC', 5);
      assert(captured.some(q => q.sql.includes('FROM bill') && q.params.includes(5)));

      captured.length = 0;
      await ctx.service.budget.progress(1, '2026-08', 'UTC', 5);
      assert(captured.some(q => q.sql.includes('FROM budget b') && q.params.includes(5)));
      assert(captured.filter(q => q.sql.includes('FROM bill')).every(q => q.params.includes(5)));

      captured.length = 0;
      await ctx.service.budget.monthlyProgress(1, '2026-08', 'UTC', 5);
      assert(captured.some(q => q.sql.includes('FROM budget_monthly') && q.params.includes(5)));
      assert(captured.filter(q => q.sql.includes('FROM bill')).every(q => q.params.includes(5)));

      captured.length = 0;
      await ctx.service.budget.getCarryForward(1, '2026-08', 'UTC', 5);
      assert(captured.some(q => q.sql.includes('FROM budget_monthly') && q.params.includes(5)));
      assert(captured.filter(q => q.sql.includes('FROM bill')).every(q => q.params.includes(5)));
    });
  });
});
