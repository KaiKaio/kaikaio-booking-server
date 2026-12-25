import { app, mock, assert } from 'egg-mock/bootstrap';

describe('test/app/controller/budget.test.ts', () => {
  describe('GET /api/budget/progress', () => {
    const createToken = (userid = 1) => {
      return app.jwt.sign({ userid }, app.config.jwt.secret, { expiresIn: '1h' });
    };

    it('should pass timezone to expense range queries and return progress', async () => {
      const token = createToken(1);
      const capturedParams: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          if (sql.includes('FROM budget b')) {
            return [{ id: 1, scope: 'total', category_id: 0, amount: '100.00', updated_at: 1 }];
          }
          if (sql.includes('SUM(amount)')) {
            capturedParams.push(params);
            if (sql.includes('GROUP BY type_id')) return [];
            return [{ total: 30 }];
          }
          return [];
        },
      });

      const res = await app.httpRequest()
        .get('/api/budget/progress')
        .set('Authorization', token)
        .query({ month: '2026-08', timezone: 'America/New_York' });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 200);
      assert.strictEqual(res.body.data.month, '2026-08');
      assert.strictEqual(res.body.data.totalBudget.used, 30);
      assert.deepStrictEqual(capturedParams, [
        [ 1, '2026-08-01 00:00:00', '2026-09-01 00:00:00' ],
        [ 1, '2026-08-01 00:00:00', '2026-09-01 00:00:00' ],
      ]);
    });

    it('should return 400 for missing or invalid IANA timezone', async () => {
      const token = createToken(1);
      let queryCount = 0;
      mock(app, 'mysql', {
        query: async () => {
          queryCount++;
          return [];
        },
      });

      for (const timezone of [ '', 'Invalid/Zone' ]) {
        const res = await app.httpRequest()
          .get('/api/budget/progress')
          .set('Authorization', token)
          .query({ month: '2026-08', timezone });
        assert.strictEqual(res.body.code, 400);
      }

      assert.strictEqual(queryCount, 0);
    });
  });
});
