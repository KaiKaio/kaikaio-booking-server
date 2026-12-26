import { app, mock, assert } from 'egg-mock/bootstrap';
import dayjs from 'dayjs';

describe('test/app/service/habit.test.ts', () => {
  let ctx: any;

  beforeEach(() => {
    ctx = app.mockContext();
  });

  describe('getRecordDays()', () => {
    it('should scan date range and return ascending YYYY-MM-DD array', async () => {
      const captured: { sql: string; params: any[] }[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('GROUP BY DATE(date)')) {
            return [
              { day: '2026-03-01 08:30:00' },
              { day: '2026-03-03 21:00:00' },
              { day: '2026-03-10 00:00:00' },
            ];
          }
          if (sql.includes('MIN(date)')) {
            return [{ min_date: '2026-03-01 08:30:00' }];
          }
          return [];
        },
      });

      const result = await ctx.service.habit.getRecordDays(1);

      assert.deepStrictEqual(result, [ '2026-03-01', '2026-03-03', '2026-03-10' ]);
      assert.strictEqual(captured.length, 2);
      assert(captured[0].sql.includes('MIN(date)'));
      assert(captured[0].sql.includes('deleted_at IS NULL'));
      assert.deepStrictEqual(captured[0].params, [ 1 ]);
      assert(captured[1].sql.includes('date >= ? AND date < ?'));
      assert(captured[1].sql.includes('deleted_at IS NULL'));
      assert(!captured[1].sql.includes('DATE(date) AS day'));
      assert.strictEqual(captured[1].params[0], 1);
      assert.strictEqual(captured[1].params[1], '2026-03-01 00:00:00');
      assert.strictEqual(captured[1].params[2], dayjs().add(1, 'day').format('YYYY-MM-DD 00:00:00'));
    });

    it('should return empty array when user has no bills', async () => {
      let rangeQueried = false;
      mock(app, 'mysql', {
        query: async (sql: string) => {
          if (sql.includes('GROUP BY DATE(date)')) {
            rangeQueried = true;
            return [];
          }
          return [{ min_date: null }];
        },
      });

      const result = await ctx.service.habit.getRecordDays(1);

      assert.deepStrictEqual(result, []);
      assert.strictEqual(rangeQueried, false);
    });

    it('should return null on query error', async () => {
      mock(app, 'mysql', {
        query: async () => {
          throw new Error('Database error');
        },
      });

      const result = await ctx.service.habit.getRecordDays(1);

      assert(result === null);
    });
  });

  describe('computeStreak()', () => {
    const fmt = (offsetDays: number) => dayjs().add(offsetDays, 'day').format('YYYY-MM-DD');

    it('should allow one-day grace gap in current and longest streak', () => {
      const recordDays = [ fmt(-3), fmt(-2), fmt(0) ].sort();
      // 非法时区走服务器本地时间兜底，保证与 dayjs() 生成的日期同一基准
      const streak = ctx.service.habit.computeStreak(recordDays, 'Invalid/Zone');
      assert.strictEqual(streak.currentStreak, 3);
      assert.strictEqual(streak.longestStreak, 3);
      assert.strictEqual(streak.totalDays, 3);
      assert.strictEqual(streak.checkedToday, true);
    });

    it('should break streak when gap exceeds two days', () => {
      const recordDays = [ fmt(-10), fmt(-9), fmt(-6), fmt(-5), fmt(-4) ].sort();
      const streak = ctx.service.habit.computeStreak(recordDays, 'Invalid/Zone');
      assert.strictEqual(streak.currentStreak, 0);
      assert.strictEqual(streak.longestStreak, 3);
      assert.strictEqual(streak.totalDays, 5);
      assert.strictEqual(streak.checkedToday, false);
    });
  });
});
