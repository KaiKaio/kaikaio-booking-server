import { app, mock, assert } from 'egg-mock/bootstrap';
import * as path from 'node:path';
import * as fs from 'node:fs';

describe('test/app/controller/bill.test.ts', () => {
  describe('BillController', () => {
    const createToken = (userid = 1) => {
      return app.jwt.sign(
        { userid },
        app.config.jwt.secret,
        { expiresIn: '1h' }
      );
    };

    describe('list()', () => {
      it('should return bill list successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT COUNT(*)')) return [{ 'COUNT(*)': 2 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) return [{ 'SUM(amount)': 100 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) return [{ 'SUM(amount)': 50 }];
            return [
              { id: 1, pay_type: '1', amount: 50, date: '2026-03-01', type_id: '1', type_name: '餐饮', remark: '午餐' },
              { id: 2, pay_type: '2', amount: 50, date: '2026-03-01', type_id: '2', type_name: '工资', remark: '月薪' },
            ];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-12-31', page: 1, page_size: 10 });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(res.body.data.totalPage, 1);
        assert.strictEqual(res.body.data.totalExpense, 100);
        assert.strictEqual(res.body.data.totalIncome, 50);
      });

      it('should return 401 when token is invalid', async () => {
        const res = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', 'invalid-token')
          .query({ start: '2026-01-01', end: '2026-12-31', page: 1 });
        assert(res.status === 401);
      });

      it('should return joined current type_name for bill list', async () => {
        const token = createToken(1);
        let mainSql = '';
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT COUNT(*)')) return [{ 'COUNT(*)': 1 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) return [{ 'SUM(amount)': 50 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) return [{ 'SUM(amount)': 0 }];
            if (sql.includes('LEFT JOIN type')) {
              mainSql = sql;
              return [
                { id: 1, pay_type: '1', amount: 50, date: '2026-03-01', type_id: '1', type_name: '餐饮新名', remark: '午餐' },
              ];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-12-31', page: 1, page_size: 10 });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(mainSql.includes('LEFT JOIN type'));
        assert.strictEqual(res.body.data.list[0].bills[0].type_name, '餐饮新名');
      });
    });

    describe('getEarliestItemDate()', () => {
      it('should return earliest date successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', { query: async () => [{ EarliestDate: '2026-01-01' }] });
        const res = await app.httpRequest()
          .get('/api/bill/getEarliestItemDate')
          .set('Authorization', token);
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data === '2026-01-01');
      });

      it('should return 401 when token is invalid', async () => {
        const res = await app.httpRequest()
          .get('/api/bill/getEarliestItemDate')
          .set('Authorization', 'invalid-token');
        assert(res.status === 401);
      });
    });

    describe('add()', () => {
      it('should return error when params are missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({ amount: 100 });
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should add bill successfully', async () => {
        const token = createToken(1);
        let insertedRow: any;
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async (_table: string, row: any) => {
            insertedRow = row;
            return { affectedRows: 1, insertId: 1 };
          },
          get: async () => ({
            id: 1,
            user_id: 1,
            amount: 100,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: insertedRow.date,
            remark: '午餐',
          }),
        });
        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 100,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
            remark: '午餐',
          });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
        assert.strictEqual(insertedRow.date, '2026-03-18 12:00:00');
        assert.strictEqual(res.body.data.date, '2026-03-18 12:00:00');
      });

      it('should return existing bill on duplicate client_local_id submission', async () => {
        const token = createToken(1);
        const existing = {
          id: 5,
          user_id: 1,
          amount: 100,
          type_id: '1',
          type_name: '餐饮',
          pay_type: '1',
          date: '2026-03-18 00:00:00',
          remark: '午餐',
          client_local_id: 'local-dup',
        };
        let insertCalled = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('client_local_id = ?')) return [ existing ];
            return undefined;
          },
          insert: async () => {
            insertCalled++;
            return { affectedRows: 1, insertId: 99 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 100,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
            remark: '午餐',
            client_local_id: 'local-dup',
          });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.id === 5);
        assert(res.body.data.client_local_id === 'local-dup');
        assert.strictEqual(insertCalled, 0);
      });
    });

    describe('date & timezone consistency (issue #20)', () => {
      const setupAddMock = (inserted: any[]) => {
        mock(app, 'mysql', {
          query: async () => [],
          insert: async (_table: string, row: any) => {
            inserted.push(row);
            return { affectedRows: 1, insertId: inserted.length };
          },
          get: async (_table: string, where: any) => ({
            ...inserted[Number(where.id) - 1],
            id: Number(where.id),
          }),
        });
      };

      it('should keep calendar day for UTC-5 and UTC+10 legacy and local-noon timestamps', async () => {
        const token = createToken(1);
        const inserted: any[] = [];
        setupAddMock(inserted);

        const cases = [
          { date: new Date('2026-09-01').getTime(), timezone: 'America/New_York', expected: '2026-09-01' },
          { date: new Date('2026-09-01').getTime(), timezone: 'Australia/Sydney', expected: '2026-09-01' },
          // 纽约 09-01 正午在 UTC 是 09-01 16:00、上海已是 09-02 00:00，旧逻辑会错记到 09-02
          { date: new Date('2026-09-01T16:00:00.000Z').getTime(), timezone: 'America/New_York', expected: '2026-09-01' },
          // 悉尼 09-01 正午在 UTC 是 09-01 02:00（纽约仍是 08-31 晚）
          { date: new Date('2026-09-01T02:00:00.000Z').getTime(), timezone: 'Australia/Sydney', expected: '2026-09-01' },
          { date: new Date('2026-09-01T02:00:00.000Z').getTime(), timezone: 'America/New_York', expected: '2026-08-31' },
        ];

        for (const item of cases) {
          const res = await app.httpRequest()
            .post('/api/bill/add')
            .set('Authorization', token)
            .send({
              amount: 88,
              type_id: 1,
              type_name: '餐饮',
              pay_type: 1,
              date: item.date,
              timezone: item.timezone,
              remark: '跨时区测试',
            });
          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.date, `${item.expected} 12:00:00`);
        }

        assert.deepStrictEqual(inserted.map(row => row.date), cases.map(item => `${item.expected} 12:00:00`));
      });

      it('should align recurring bill date with dueDate for UTC-5 user', async () => {
        const token = createToken(1);
        const inserted: any[] = [];
        setupAddMock(inserted);

        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 2000,
            type_id: 1,
            type_name: '房租',
            pay_type: 1,
            date: new Date('2026-09-01').getTime(),
            timezone: 'America/New_York',
            remark: '[周期]房租|cfg:cfg-rent|due:2026-09-01',
          });

        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(inserted[0].recurring_due_date, '2026-09-01');
        assert.strictEqual(inserted[0].date, '2026-09-01 12:00:00');
        assert.strictEqual(res.body.data.date, '2026-09-01 12:00:00');
      });

      it('should normalize batchAdd dates with body timezone for UTC-5 and UTC+10', async () => {
        const token = createToken(1);
        let insertedRows: any[] = [];
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async (_table: string, rows: any[]) => {
            insertedRows = rows;
            return { affectedRows: rows.length };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send({
            timezone: 'America/New_York',
            list: [
              { amount: 10, type_id: 1, type_name: '餐饮', pay_type: 1, date: '2026-09-01' },
              { amount: 20, type_id: 2, type_name: '交通', pay_type: 1, date: new Date('2026-09-01').getTime() },
            ],
          });

        assert.strictEqual(res.body.code, 200);
        assert.deepStrictEqual(insertedRows.map(row => row.date), [ '2026-09-01 12:00:00', '2026-09-01 12:00:00' ]);
      });

      it('should reject invalid date or timezone without writing database', async () => {
        const token = createToken(1);
        let insertCount = 0;
        let updateCount = 0;
        mock(app, 'mysql', {
          insert: async () => {
            insertCount++;
            return { affectedRows: 1, insertId: 1 };
          },
          update: async () => {
            updateCount++;
            return { affectedRows: 1 };
          },
        });

        const invalidDateRes = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({ amount: 10, type_id: 1, type_name: '餐饮', pay_type: 1, date: '2026-02-30' });
        assert.strictEqual(invalidDateRes.body.code, 400);

        const invalidTzRes = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({ amount: 10, type_id: 1, type_name: '餐饮', pay_type: 1, date: '2026-09-01', timezone: 'Bad/Zone' });
        assert.strictEqual(invalidTzRes.body.code, 400);

        const invalidUpdateRes = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({ id: 1, amount: 10, type_id: 1, type_name: '餐饮', pay_type: 1, date: 'invalid-date' });
        assert.strictEqual(invalidUpdateRes.body.code, 400);

        assert.strictEqual(insertCount, 0);
        assert.strictEqual(updateCount, 0);
      });

      it('should return non-UTC wall-clock date strings in list and update responses', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('SELECT COUNT(*)')) return [{ 'COUNT(*)': 1 }];
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) {
              return [{ 'SUM(amount)': 0 }];
            }
            return [{ id: 1, pay_type: '1', amount: 50, date: new Date(2026, 7, 1, 12, 0, 0), type_id: '1', type_name: '餐饮' }];
          },
          update: async () => ({ affectedRows: 1 }),
          get: async () => ({ id: 1, date: new Date(2026, 7, 1, 12, 0, 0) }),
        });

        const listRes = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ start: '2026-08-01', end: '2026-08-31', page: 1, page_size: 10 });
        assert.strictEqual(listRes.body.code, 200);
        assert.strictEqual(listRes.body.data.list[0].date, '2026-08-01');
        assert.strictEqual(listRes.body.data.list[0].bills[0].date, '2026-08-01 12:00:00');

        const updateRes = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({
            id: 1,
            amount: 50,
            type_id: 1,
            type_name: '餐饮',
            pay_type: 1,
            date: new Date('2026-08-01').getTime(),
            timezone: 'America/New_York',
          });
        assert.strictEqual(updateRes.body.code, 200);
        assert.strictEqual(updateRes.body.data.date, '2026-08-01 12:00:00');
      });
    });

    describe('detail()', () => {
      it('should return error when id is missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .get('/api/bill/detail')
          .set('Authorization', token);
        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '订单id不能为空');
      });

      it('should return bill detail successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', { get: async () => ({ id: 1, amount: 100, type_id: '1' }) });
        const res = await app.httpRequest()
          .get('/api/bill/detail')
          .set('Authorization', token)
          .query({ id: 1 });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.id === 1);
      });
    });

    describe('update()', () => {
      it('should return error when params are missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({ amount: 100 });
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should update bill successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          update: async () => ({ affectedRows: 1 }),
          get: async () => ({
            id: 1,
            user_id: 1,
            amount: 200,
            type_id: '1',
            type_name: 'x',
            pay_type: '1',
            date: '2026-03-18 00:00:00',
          }),
        });
        const res = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({
            id: 1,
            amount: 200,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
          });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
      });

      it('should return 500 when database throws', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          update: async () => {
            throw new Error('db down');
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({
            id: 1,
            amount: 200,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
          });
        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
      });
    });

    describe('delete()', () => {
      it('should return error when id is missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({});
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should delete bill successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', { delete: async () => ({ affectedRows: 1 }) });
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({ id: 1 });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
      });

      it('should return 404 when bill does not exist', async () => {
        const token = createToken(1);
        mock(app, 'mysql', { delete: async () => ({ affectedRows: 0 }) });
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({ id: 999 });
        assert(res.status === 200);
        assert(res.body.code === 404);
        assert(res.body.msg === '记录不存在或无权删除');
      });

      it('should return 500 when database throws', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          delete: async () => {
            throw new Error('db down');
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({ id: 1 });
        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '系统错误');
      });
    });

    describe('data()', () => {
      it('should return error when params are missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .get('/api/bill/data')
          .set('Authorization', token);
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should return bill data successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('GROUP BY')) {
              return [{ type_id: 1, type_name: '餐饮', pay_type: 1, amount: 1000 }];
            }
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) return [{ 'SUM(amount)': 1000 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) return [{ 'SUM(amount)': 5000 }];
            return [
              { id: 1, pay_type: '1', amount: 500, type_id: '1', type_name: '餐饮' },
              { id: 2, pay_type: '1', amount: 500, type_id: '1', type_name: '餐饮' },
            ];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/data')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-12-31' });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(res.body.data.total_expense, '1000.00');
        assert.strictEqual(res.body.data.total_income, '5000.00');
        assert.strictEqual(res.body.data.total_data.length, 1);
        assert.strictEqual(res.body.data.total_data[0].type_id, 1);
        assert.strictEqual(res.body.data.total_data[0].type_name, '餐饮');
        assert.strictEqual(res.body.data.total_data[0].pay_type, 1);
        assert.strictEqual(res.body.data.total_data[0].amount, 1000);
        assert.strictEqual(res.body.data.total_data[0].number, 1000);
      });

      it('should handle string SUM(amount) from mysql2 without throwing', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('GROUP BY')) {
              return [{ type_id: 1, type_name: '餐饮', pay_type: '1', amount: '1000.50' }];
            }
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) {
              return [{ 'SUM(amount)': '1000.50' }];
            }
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) {
              return [{ 'SUM(amount)': '5000.00' }];
            }
            return [
              { id: 1, pay_type: '1', amount: '500.00', type_id: '1', type_name: '餐饮' },
              { id: 2, pay_type: '1', amount: '500.50', type_id: '1', type_name: '餐饮' },
            ];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/data')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-12-31' });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(res.body.data.total_expense, '1000.50');
        assert.strictEqual(res.body.data.total_income, '5000.00');
        assert.strictEqual(res.body.data.total_data[0].pay_type, 1);
        assert.strictEqual(res.body.data.total_data[0].amount, 1000.5);
        assert.strictEqual(res.body.data.total_data[0].number, 1000.5);
      });

      it('should build total_data from typeBreakdown with complete fields', async () => {
        const token = createToken(1);
        let breakdownSql = '';
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('GROUP BY')) {
              breakdownSql = sql;
              return [
                { type_id: 1, type_name: '餐饮', pay_type: 1, amount: '1000.50' },
                { type_id: 2, type_name: '工资', pay_type: 2, amount: 5000 },
              ];
            }
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) return [{ 'SUM(amount)': 1000.5 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) return [{ 'SUM(amount)': 5000 }];
            return [
              { id: 1, pay_type: '1', amount: 1000.5, type_id: '1', type_name: '餐饮' },
            ];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/data')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-12-31' });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(breakdownSql.includes('GROUP BY'));
        assert.deepStrictEqual(res.body.data.total_data, [
          { type_id: 1, type_name: '餐饮', pay_type: 1, amount: 1000.5, number: 1000.5 },
          { type_id: 2, type_name: '工资', pay_type: 2, amount: 5000, number: 5000 },
        ]);
      });
    });

    describe('queyBillByMonthly()', () => {
      it('should return 401 when token is invalid', async () => {
        const res = await app.httpRequest()
          .get('/api/bill/queyBillByMonthly')
          .set('Authorization', 'invalid-token');
        assert(res.status === 401);
      });

      it('should return error when params are missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .get('/api/bill/queyBillByMonthly')
          .set('Authorization', token);
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '参数错误');
      });

      it('should return monthly bills successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => [
            { month: '2026-01', total_expense: 1000 },
            { month: '2026-02', total_expense: 1500 },
          ],
        });
        const res = await app.httpRequest()
          .get('/api/bill/queyBillByMonthly')
          .set('Authorization', token)
          .query({ startMonth: '2026-01', endMonth: '2026-12' });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.length === 2);
        assert(res.body.data[0].month === '2026-01');
      });

      it('should handle string total_expense from mysql2 without throwing', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => [
            { month: '2026-01', total_expense: '88.8' },
            { month: '2026-02', total_expense: '120.5' },
          ],
        });
        const res = await app.httpRequest()
          .get('/api/bill/queyBillByMonthly')
          .set('Authorization', token)
          .query({ startMonth: '2026-01', endMonth: '2026-12' });
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(res.body.data[0].total_expense, 88.8);
        assert.strictEqual(res.body.data[1].total_expense, 120.5);
      });
    });

    describe('batchAdd()', () => {
      it('should return error when bills array is empty', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send([]);
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg.includes('参数错误'));
      });

      it('should return error when bills is wrapped in object but empty', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send({ list: [] });
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg.includes('参数错误'));
      });

      it('should return error when bill item is missing required fields', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send([{ amount: 100 }]); // missing type_id, type_name, pay_type, date
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg.includes('参数错误'));
      });

      it('should batch add bills successfully', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => ({ affectedRows: 2 }),
        });
        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send([
            {
              amount: 100,
              type_id: 1,
              type_name: '餐饮',
              pay_type: 1,
              date: '2026-03-18',
              remark: '午餐',
            },
            {
              amount: 200,
              type_id: 2,
              type_name: '交通',
              pay_type: 1,
              date: '2026-03-19',
              remark: '打车',
            },
          ]);
        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
      });

      it('should return 500 when insert fails', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => {
            throw new Error('批量添加账单失败');
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send([
            {
              amount: 100,
              type_id: 1,
              type_name: '餐饮',
              pay_type: 1,
              date: '2026-03-18',
              remark: '午餐',
            },
            {
              amount: 200,
              type_id: 2,
              type_name: '交通',
              pay_type: 1,
              date: '2026-03-19',
              remark: '打车',
            },
          ]);
        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '批量添加账单失败');
      });
    });

    describe('import()', () => {
      it('should return 401 when token is invalid', async () => {
        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', 'invalid-token');
        assert(res.status === 401);
      });

      it('should return error when no file uploaded', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', token)
          .send({});
        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg === '请上传文件');
      });

      it('should import CSV file successfully', async () => {
        const token = createToken(1);
        const csvContent = '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐\n工资,5000,收入,2026-03-01,月薪';
        const tmpDir = path.join(__dirname, '../../../run');
        if (!fs.existsSync(tmpDir)) {
          fs.mkdirSync(tmpDir, { recursive: true });
        }
        const tmpFile = path.join(tmpDir, 'test-import.csv');
        fs.writeFileSync(tmpFile, csvContent);

        let captured: any[] = [];
        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: '餐饮' },
            { id: 2, name: '工资' },
          ],
          insert: async (_table: string, params: any[]) => {
            captured = params;
            return { affectedRows: 2 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', token)
          .attach('file', tmpFile);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '导入成功');
        assert.strictEqual(res.body.data.total, 2);
        assert.strictEqual(res.body.data.imported, 2);
        assert.strictEqual(res.body.data.invalid, 0);
        assert.strictEqual(captured.length, 2);
        // issue #33: 导入固定落默认账本
        assert(captured.every(row => row.book_id === 0));

        // Clean up
        fs.unlinkSync(tmpFile);
      });

      it('should skip invalid rows and import valid rows', async () => {
        const token = createToken(1);
        const csvContent = '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐\n工资,,收入,2026-03-01,月薪\n交通,50,支出,2026-03-19,打车';
        const tmpDir = path.join(__dirname, '../../../run');
        if (!fs.existsSync(tmpDir)) {
          fs.mkdirSync(tmpDir, { recursive: true });
        }
        const tmpFile = path.join(tmpDir, 'test-import-partial.csv');
        fs.writeFileSync(tmpFile, csvContent);

        let captured: any[] = [];
        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: '餐饮' },
            { id: 2, name: '工资' },
          ],
          insert: async (_table: string, params: any[]) => {
            captured = params;
            return { affectedRows: 2 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', token)
          .attach('file', tmpFile);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(res.body.data.total, 3);
        assert.strictEqual(res.body.data.imported, 2);
        assert.strictEqual(res.body.data.invalid, 1);
        assert.strictEqual(captured.length, 2);

        // Clean up
        fs.unlinkSync(tmpFile);
      });

      it('should return 400 when all rows are invalid', async () => {
        const token = createToken(1);
        const csvContent = '账目名称,金额,类型,时间,备注\n餐饮,,支出,2026-03-18,午餐';
        const tmpDir = path.join(__dirname, '../../../run');
        if (!fs.existsSync(tmpDir)) {
          fs.mkdirSync(tmpDir, { recursive: true });
        }
        const tmpFile = path.join(tmpDir, 'test-import-invalid.csv');
        fs.writeFileSync(tmpFile, csvContent);

        let insertCalled = false;
        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: '餐饮' },
            { id: 2, name: '工资' },
          ],
          insert: async () => {
            insertCalled = true;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', token)
          .attach('file', tmpFile);

        assert(res.status === 200);
        assert(res.body.code === 400);
        assert(res.body.msg.includes('没有有效数据行'));
        assert.strictEqual(insertCalled, false);

        // Clean up
        fs.unlinkSync(tmpFile);
      });

      it('should return 500 when batchAdd fails', async () => {
        const token = createToken(1);
        const csvContent = '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐';
        const tmpDir = path.join(__dirname, '../../../run');
        if (!fs.existsSync(tmpDir)) {
          fs.mkdirSync(tmpDir, { recursive: true });
        }
        const tmpFile = path.join(tmpDir, 'test-import-fail.csv');
        fs.writeFileSync(tmpFile, csvContent);

        mock(app, 'mysql', {
          query: async () => [
            { id: 1, name: '餐饮' },
            { id: 2, name: '工资' },
          ],
          insert: async () => {
            throw new Error('db down');
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/import')
          .set('Authorization', token)
          .attach('file', tmpFile);

        assert(res.status === 200);
        assert(res.body.code === 500);

        // Clean up
        fs.unlinkSync(tmpFile);
      });
    });

    describe('update() 越权', () => {
      it('should return 404 and scope where by token user id when bill belongs to another user', async () => {
        const token = createToken(1);
        let capturedWhere: any;
        mock(app, 'mysql', {
          update: async (_table: string, _row: any, option: any) => {
            capturedWhere = option.where;
            return { affectedRows: 0 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({
            id: 999,
            amount: 10,
            type_id: 1,
            type_name: 'x',
            date: '2026-01-01',
            pay_type: 1,
          });

        assert(res.status === 200);
        assert(res.body.code === 404);
        assert(res.body.msg === '记录不存在或无权修改');
        assert.deepEqual(capturedWhere, { id: 999, user_id: 1 });
      });

      it('should update bill scoped by token user id', async () => {
        const token = createToken(1);
        let capturedWhere: any;
        mock(app, 'mysql', {
          update: async (_table: string, _row: any, option: any) => {
            capturedWhere = option.where;
            return { affectedRows: 1 };
          },
          get: async () => ({
            id: 1,
            user_id: 1,
            amount: 10,
            type_id: 1,
            type_name: 'x',
            date: '2026-01-01 00:00:00',
            pay_type: 1,
          }),
        });

        const res = await app.httpRequest()
          .post('/api/bill/update')
          .set('Authorization', token)
          .send({
            id: 1,
            amount: 10,
            type_id: 1,
            type_name: 'x',
            date: '2026-01-01',
            pay_type: 1,
          });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.id === 1);
        assert.deepEqual(capturedWhere, { id: 1, user_id: 1 });
      });
    });

    describe('issue #33 多账本', () => {
      it('list() query book_id=5 时 params 含 5，不带时为 0，非法值回落 0 且返回 200', async () => {
        const token = createToken(1);
        const capturedMainParams: any[][] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('LEFT JOIN type')) {
              capturedMainParams.push(params);
              return [];
            }
            if (sql.includes('SELECT COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)')) return [{ 'SUM(amount)': 0 }];
            return [];
          },
        });
        const baseQuery = { start: '2026-01-01', end: '2026-12-31', page: 1, page_size: 10 };

        const withBook = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ ...baseQuery, book_id: 5 });
        assert.strictEqual(withBook.status, 200);
        assert.strictEqual(withBook.body.code, 200);
        assert(capturedMainParams[0].includes(5));

        const withoutBook = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query(baseQuery);
        assert.strictEqual(withoutBook.body.code, 200);
        assert(capturedMainParams[1].includes(0));

        const invalid = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ ...baseQuery, book_id: 'abc' });
        assert.strictEqual(invalid.status, 200);
        assert.strictEqual(invalid.body.code, 200);
        assert(capturedMainParams[2].includes(0));
      });

      it('add() book_id=9 且无此账本返回 400，book_id=0 不查 books', async () => {
        const token = createToken(1);
        let booksQueryCount = 0;
        let insertCalled = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM books')) {
              booksQueryCount++;
              return [];
            }
            return undefined;
          },
          insert: async () => {
            insertCalled++;
            return { affectedRows: 1, insertId: 1 };
          },
          get: async () => ({
            id: 1,
            user_id: 1,
            amount: 10,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18 00:00:00',
          }),
        });

        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 10,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
            book_id: 9,
          });
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '账本不存在');
        assert.strictEqual(booksQueryCount, 1);
        assert.strictEqual(insertCalled, 0);

        booksQueryCount = 0;
        const ok = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 10,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18',
            book_id: 0,
          });
        assert.strictEqual(ok.body.code, 200);
        assert.strictEqual(booksQueryCount, 0);
        assert.strictEqual(insertCalled, 1);
      });

      it('moveBook() 缺 id 返回 400', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/moveBook')
          .set('Authorization', token)
          .send({ book_id: 1 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '参数错误');
      });

      it('moveBook() 成功返回含 book_id 的账单', async () => {
        const token = createToken(1);
        let capturedRow: any;
        let capturedOption: any;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM books')) return [{ id: 7 }];
            return undefined;
          },
          update: async (_table: string, row: any, option: any) => {
            capturedRow = row;
            capturedOption = option;
            return { affectedRows: 1 };
          },
          get: async () => ({
            id: 2,
            user_id: 1,
            book_id: 7,
            amount: 10,
            type_id: '1',
            type_name: '餐饮',
            pay_type: '1',
            date: '2026-03-18 00:00:00',
          }),
        });

        const res = await app.httpRequest()
          .post('/api/bill/moveBook')
          .set('Authorization', token)
          .send({ id: 2, book_id: 7 });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.id, 2);
        assert.strictEqual(res.body.data.book_id, 7);
        assert.deepStrictEqual(capturedRow, { book_id: 7 });
        assert.deepStrictEqual(capturedOption.where, { id: 2, user_id: 1 });
      });

      it('moveBook() affectedRows 0 返回 404', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          update: async () => ({ affectedRows: 0 }),
        });
        const res = await app.httpRequest()
          .post('/api/bill/moveBook')
          .set('Authorization', token)
          .send({ id: 999, book_id: 0 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '记录不存在或无权修改');
      });
    });
  });
});
