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
        [ 1, 0, '2026-08-01 00:00:00', '2026-09-01 00:00:00' ], // issue #33 新增 book_id 参数
        [ 1, 0, '2026-08-01 00:00:00', '2026-09-01 00:00:00' ], // issue #33 新增 book_id 参数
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

  describe('monthly budget endpoints', () => {
    const createToken = (userid = 1) => {
      return app.jwt.sign({ userid }, app.config.jwt.secret, { expiresIn: '1h' });
    };

    describe('GET /api/budget/monthly', () => {
      it('should return 400 when timezone is missing', async () => {
        const token = createToken(1);
        let queryCount = 0;
        mock(app, 'mysql', {
          query: async () => {
            queryCount++;
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/budget/monthly')
          .set('Authorization', token)
          .query({ month: '2026-08' });

        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(queryCount, 0);
      });

      it('should return monthly snapshot config with source', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM budget_monthly')) {
              return [{ id: 1, month: '2026-08', scope: 'total', category_id: 0, amount: '800.00', carried_in: '50.00', updated_at: 1 }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/budget/monthly')
          .set('Authorization', token)
          .query({ month: '2026-08', timezone: 'UTC' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.source, 'snapshot');
        assert.strictEqual(res.body.data.totalBudget.amount, 800);
        assert.strictEqual(res.body.data.totalBudget.carriedIn, 50);
      });
    });

    describe('POST /api/budget/monthly/save', () => {
      it('should return 400 when amount is not positive', async () => {
        const token = createToken(1);
        let queryCount = 0;
        mock(app, 'mysql', {
          query: async () => {
            queryCount++;
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/budget/monthly/save')
          .set('Authorization', token)
          .send({ month: '2026-08', scope: 'total', amount: 0 });

        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '预算金额不合法');
        assert.strictEqual(queryCount, 0);
      });

      it('should return 400 when category scope is missing categoryId', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => [],
        });

        const res = await app.httpRequest()
          .post('/api/budget/monthly/save')
          .set('Authorization', token)
          .send({ month: '2026-08', scope: 'category', amount: 100 });

        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '请选择分类');
      });

      it('should save monthly total budget snapshot', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('INSERT INTO budget_monthly')) return { affectedRows: 1 };
            if (sql.includes('FROM budget_monthly')) {
              return [{ id: 1, month: '2026-08', scope: 'total', category_id: 0, amount: '500.00', carried_in: '0.00', updated_at: 123 }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/budget/monthly/save')
          .set('Authorization', token)
          .send({ month: '2026-08', scope: 'total', amount: 500 });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.month, '2026-08');
        assert.strictEqual(res.body.data.scope, 'total');
        assert.strictEqual(res.body.data.amount, 500);
        assert.strictEqual(res.body.data.carriedIn, 0);
      });
    });

    describe('POST /api/budget/monthly/delete', () => {
      it('should delete monthly budget snapshot idempotently', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => ({ affectedRows: 0 }),
        });

        const res = await app.httpRequest()
          .post('/api/budget/monthly/delete')
          .set('Authorization', token)
          .send({ month: '2026-08', scope: 'total' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data, null);
      });
    });

    describe('GET /api/budget/monthly/progress', () => {
      it('should return progress including carriedIn', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM budget_monthly')) {
              return [{ id: 1, month: '2026-08', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '200.00', updated_at: 1 }];
            }
            if (sql.includes('SUM(amount)')) {
              if (sql.includes('GROUP BY type_id')) return [];
              return [{ total: 400 }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/budget/monthly/progress')
          .set('Authorization', token)
          .query({ month: '2026-08', timezone: 'UTC' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.month, '2026-08');
        assert.strictEqual(res.body.data.source, 'snapshot');
        assert.strictEqual(res.body.data.totalBudget.carriedIn, 200);
        assert.strictEqual(res.body.data.totalBudget.available, 800);
        assert.strictEqual(res.body.data.totalBudget.ratio, 0.4);
      });
    });

    describe('GET /api/budget/history', () => {
      it('should return 500 when startMonth is after endMonth', async () => {
        const token = createToken(1);
        let queryCount = 0;
        mock(app, 'mysql', {
          query: async () => {
            queryCount++;
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/budget/history')
          .set('Authorization', token)
          .query({ startMonth: '2026-09', endMonth: '2026-08', timezone: 'UTC' });

        assert.strictEqual(res.body.code, 500);
        assert.strictEqual(queryCount, 0);
      });

      it('should return history months', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DATE_FORMAT')) {
              return [{ month: '2026-08', total: '300.00' }];
            }
            if (sql.includes('FROM budget_monthly')) {
              return [{ month: '2026-08', scope: 'total', category_id: 0, amount: '1000.00', carried_in: '0.00', updated_at: 1 }];
            }
            if (sql.includes('FROM budget b')) {
              return [{ id: 1, scope: 'total', category_id: 0, amount: '500.00', updated_at: 1 }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/budget/history')
          .set('Authorization', token)
          .query({ startMonth: '2026-08', endMonth: '2026-08', timezone: 'UTC' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.months.length, 1);
        assert.strictEqual(res.body.data.months[0].month, '2026-08');
        assert.strictEqual(res.body.data.months[0].source, 'snapshot');
        assert.strictEqual(res.body.data.months[0].budgetAmount, 1000);
        assert.strictEqual(res.body.data.months[0].expense, 300);
        assert.strictEqual(res.body.data.months[0].available, 700);
        assert.strictEqual(res.body.data.months[0].achievementRatio, 0.3);
      });
    });
  });

  describe('issue #33 多账本 book_id', () => {
    const createToken = (userid = 1) => {
      return app.jwt.sign({ userid }, app.config.jwt.secret, { expiresIn: '1h' });
    };

    it('list 透传 book_id query', async () => {
      const token = createToken(1);
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          return [];
        },
      });

      const res = await app.httpRequest()
        .get('/api/budget/list')
        .set('Authorization', token)
        .query({ book_id: 5 });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 200);
      // issue #33: jwtErr 的 user_session 撤销查询会先被 mock 捕获，按 SQL 特征定位预算查询
      const q = captured.find(item => item.sql.includes('FROM budget b'));
      assert(q);
      assert(q.sql.includes('b.book_id = ?'));
      assert.deepStrictEqual(q.params, [ 1, 5 ]);
    });

    it('progress 透传 book_id query', async () => {
      const token = createToken(1);
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('FROM budget b')) return [];
          if (sql.includes('SUM(amount)')) {
            if (sql.includes('GROUP BY type_id')) return [];
            return [{ total: 10 }];
          }
          return [];
        },
      });

      const res = await app.httpRequest()
        .get('/api/budget/progress')
        .set('Authorization', token)
        .query({ month: '2026-08', timezone: 'UTC', book_id: 5 });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 200);
      assert(captured.some(q => q.sql.includes('FROM budget b') && q.params.includes(5)));
      assert(captured.filter(q => q.sql.includes('SUM(amount)')).every(q => q.params.includes(5)));
    });

    it('monthly 透传 book_id query', async () => {
      const token = createToken(1);
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          return [];
        },
      });

      const res = await app.httpRequest()
        .get('/api/budget/monthly')
        .set('Authorization', token)
        .query({ month: '2026-08', timezone: 'UTC', book_id: 5 });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 200);
      // issue #33: 同上，按 SQL 特征定位月度快照查询（跳过 jwtErr 撤销查询）
      const q = captured.find(item => item.sql.includes('FROM budget_monthly m'));
      assert(q);
      assert(q.sql.includes('m.book_id = ?'));
      assert.deepStrictEqual(q.params, [ 1, 5, '2026-08' ]);
    });

    it('save body book_id 非 0 且 assertOwned 失败返回 400', async () => {
      const token = createToken(1);
      let insertCalled = 0;
      mock(app, 'mysql', {
        query: async (sql: string) => {
          if (sql.includes('FROM books')) return [];
          return [];
        },
        insert: async () => {
          insertCalled++;
          return { affectedRows: 1 };
        },
      });

      const res = await app.httpRequest()
        .post('/api/budget/save')
        .set('Authorization', token)
        .send({ scope: 'total', amount: 100, book_id: 9 });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 400);
      assert.strictEqual(res.body.msg, '账本不存在');
      assert.strictEqual(insertCalled, 0);
    });

    it('monthlySave body book_id 非 0 且 assertOwned 失败返回 400', async () => {
      const token = createToken(1);
      const captured: any[] = [];
      mock(app, 'mysql', {
        query: async (sql: string, params: any[]) => {
          captured.push({ sql, params });
          if (sql.includes('FROM books')) return [];
          return [];
        },
      });

      const res = await app.httpRequest()
        .post('/api/budget/monthly/save')
        .set('Authorization', token)
        .send({ month: '2026-08', scope: 'total', amount: 100, book_id: 9 });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 400);
      assert.strictEqual(res.body.msg, '账本不存在');
      assert(captured.some(q => q.sql.includes('FROM books') && q.params[0] === 9));
      assert(!captured.some(q => q.sql.includes('INSERT INTO budget_monthly')));
    });
  });
});
