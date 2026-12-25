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
          const [ userId, startStr, endStr ] = params;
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
      assert(!captured[0].sql.includes("DATE_FORMAT(date, '%Y-%m') = ?"));
      assert.deepStrictEqual(captured[0].params, [ 1, '2026-12-01 00:00:00', '2027-01-01 00:00:00' ]);
      assert.deepStrictEqual(captured[1].params, [ 1, '2026-12-01 00:00:00', '2027-01-01 00:00:00' ]);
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
});
