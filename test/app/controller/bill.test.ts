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
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT * FROM bill')) {
              return [{ id: 1, user_id: 1, pay_type: '1', amount: 50, date: new Date(2026, 7, 1, 12, 0, 0), type_id: '1', type_name: '餐饮', deleted_at: null, version: 1 }];
            }
            if (sql.includes('SELECT COUNT(*)')) return [{ 'COUNT(*)': 1 }];
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) {
              return [{ 'SUM(amount)': 0 }];
            }
            return [{ id: 1, pay_type: '1', amount: 50, date: new Date(2026, 7, 1, 12, 0, 0), type_id: '1', type_name: '餐饮' }];
          },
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
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT')) {
              return [{
                id: 1,
                user_id: 1,
                amount: 200,
                type_id: '1',
                type_name: 'x',
                pay_type: '1',
                date: '2026-03-18 00:00:00',
                deleted_at: null,
                version: 1,
              }];
            }
            return [];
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
        assert(res.body.code === 200);
        assert(res.body.msg === '请求成功');
      });

      it('should return 404 when bill is deleted or not found', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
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
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '记录不存在或无权修改');
      });

      it('should return 500 when database throws', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) throw new Error('db down');
            return [];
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

      it('should return 401 when token is missing', async () => {
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .send({ id: 1 });
        assert(res.status === 401);
      });

      it('should soft delete bill and return tombstone', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT id, book_id, deleted_at')) {
              return [{ id: 1, book_id: 0, deleted_at: '2026-12-26 10:00:00', version: '1', client_local_id: 'loc-1' }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({ id: 1 });
        assert(res.status === 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.msg, '请求成功');
        assert.strictEqual(res.body.data.id, 1);
        assert.strictEqual(res.body.data.deleted_at, '2026-12-26 10:00:00');
        assert.strictEqual(res.body.data.version, 1);
        assert.strictEqual(res.body.data.book_id, 0);
        assert(!('remark' in res.body.data));
      });

      it('delete() should return 200 tombstone on repeated offline delete', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            if (sql.includes('SELECT id, book_id, deleted_at')) {
              return [{ id: 1, book_id: 0, deleted_at: '2026-12-20 09:30:00', version: '3' }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/delete')
          .set('Authorization', token)
          .send({ id: 1 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.deleted_at, '2026-12-20 09:30:00');
        assert.strictEqual(res.body.data.version, 3);
      });

      it('should return 404 when bill does not exist', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });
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
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) throw new Error('db down');
            return [];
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

    describe('trashList()', () => {
      it('should return 401 without token', async () => {
        const res = await app.httpRequest().get('/api/bill/trashList');
        assert(res.status === 401);
      });

      it('should pass default page=1/page_size=10/book_id=0 and return empty result shape', async () => {
        const token = createToken(1);
        const listParamsList: any[][] = [];
        const sqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            sqls.push(sql);
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('COUNT(*)')) return [{ total: 0 }];
            // 只捕获账单列表查询；jwtErr 中间件的 user_session 查询不算（按 SQL 特征定位）
            if (sql.includes('FROM bill')) listParamsList.push(params);
            return [];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/trashList')
          .set('Authorization', token);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.deepStrictEqual(res.body.data, { total: 0, totalPage: 0, list: [] });
        assert.strictEqual(listParamsList.length, 1);
        assert.deepStrictEqual(listParamsList[0].slice(0, 2), [ 1, 0 ]);
        assert.strictEqual(listParamsList[0][3], 10);
        assert.strictEqual(listParamsList[0][4], 0);
        assert(sqls.some(sql => sql.includes('DELETE FROM bill WHERE user_id = ?')));
        assert(sqls.some(sql => sql.includes('ORDER BY b.deleted_at DESC, b.id DESC')));
      });

      it('should pass pagination params and format list items', async () => {
        const token = createToken(1);
        let listParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('COUNT(*)')) return [{ total: 21 }];
            if (sql.includes('ORDER BY')) {
              listParams = params;
              return [{
                id: 101,
                book_id: 5,
                pay_type: '1',
                amount: '25.50',
                date: '2026-12-01 12:00:00',
                type_id: 2,
                type_name: '餐饮',
                remark: '午餐',
                client_local_id: 'local-abc',
                version: '2',
                deleted_at: '2026-12-20 09:30:00',
                expire_at: '2027-01-19 09:30:00',
              }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/trashList')
          .set('Authorization', token)
          .query({ page: 2, page_size: 20, book_id: 5 });
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.total, 21);
        assert.strictEqual(res.body.data.totalPage, 2);
        assert.deepStrictEqual(listParams.slice(0, 2), [ 1, 5 ]);
        assert.deepStrictEqual(listParams.slice(3), [ 20, 20 ]);
        assert.strictEqual(res.body.data.list[0].amount, 25.5);
        assert.strictEqual(res.body.data.list[0].pay_type, 1);
        assert.strictEqual(res.body.data.list[0].version, 2);
        assert.strictEqual(res.body.data.list[0].expire_at, '2027-01-19 09:30:00');
      });

      it('should return 500 when query fails', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('COUNT(*)')) throw new Error('db down');
            return [];
          },
        });
        const res = await app.httpRequest()
          .get('/api/bill/trashList')
          .set('Authorization', token);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 500);
        assert.strictEqual(res.body.msg, '查询失败');
      });
    });

    describe('restore()', () => {
      it('should return 401 without token', async () => {
        const res = await app.httpRequest().post('/api/bill/restore').send({ id: 1 });
        assert(res.status === 401);
      });

      it('should return 400 when id missing or invalid', async () => {
        const token = createToken(1);
        const missing = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({});
        assert.strictEqual(missing.body.code, 400);
        assert.strictEqual(missing.body.msg, '参数错误');
        const zero = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 0 });
        assert.strictEqual(zero.body.code, 400);
      });

      it('should restore bill and return formatted output', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT')) {
              return [{
                id: 12,
                user_id: 1,
                book_id: 0,
                amount: '30.00',
                pay_type: '1',
                type_id: 1,
                type_name: '餐饮',
                date: new Date(2026, 11, 1, 12, 0, 0),
                deleted_at: null,
                version: '6',
              }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 12 });
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.msg, '请求成功');
        assert.strictEqual(res.body.data.id, 12);
        assert.strictEqual(res.body.data.date, '2026-12-01 12:00:00');
        assert.strictEqual(res.body.data.deleted_at, null);
        assert.strictEqual(res.body.data.version, 6);
      });

      it('should return 200 idempotent when bill already active', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            if (sql.includes('SELECT')) {
              return [{ id: 12, user_id: 1, amount: 30, pay_type: '1', type_id: 1, date: '2026-12-01 12:00:00', deleted_at: null, version: 6 }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 12 });
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.id, 12);
      });

      it('should return 404 when bill not found', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 999 });
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '记录不存在或无权恢复');
      });

      it('restore() should return 410 for expired trash bill', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            if (sql.includes('SELECT')) {
              const expiredDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
              return [{ id: 12, user_id: 1, deleted_at: expiredDate, version: 3 }];
            }
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 12 });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 410);
        assert.strictEqual(res.body.msg, '账单已超过30天保留期，无法恢复');
      });

      it('should return 500 when database throws', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) throw new Error('db down');
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/restore')
          .set('Authorization', token)
          .send({ id: 12 });
        assert.strictEqual(res.body.code, 500);
        assert.strictEqual(res.body.msg, '系统错误');
      });
    });

    describe('purge()', () => {
      it('should return 401 without token', async () => {
        const res = await app.httpRequest().post('/api/bill/purge').send({ id: 1 });
        assert(res.status === 401);
      });

      it('should return 400 when id missing', async () => {
        const token = createToken(1);
        const res = await app.httpRequest()
          .post('/api/bill/purge')
          .set('Authorization', token)
          .send({});
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '参数错误');
      });

      it('should purge trash bill and return { id }', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.trim().startsWith('DELETE')) return { affectedRows: 1 };
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/purge')
          .set('Authorization', token)
          .send({ id: 42 });
        assert.strictEqual(res.body.code, 200);
        assert.deepStrictEqual(res.body.data, { id: 42 });
      });

      it('should return 400 for active bill', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.trim().startsWith('DELETE')) return { affectedRows: 0 };
            return [{ id: 42, deleted_at: null }];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/purge')
          .set('Authorization', token)
          .send({ id: 42 });
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '仅回收站中的账单可彻底删除');
      });

      it('should return 404 when bill missing', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.trim().startsWith('DELETE')) return { affectedRows: 0 };
            return [];
          },
        });
        const res = await app.httpRequest()
          .post('/api/bill/purge')
          .set('Authorization', token)
          .send({ id: 999 });
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '记录不存在或无权删除');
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
        assert(captured.every(row => !('deleted_at' in row) && !('version' in row)));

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
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE bill')) {
              capturedSql = sql;
              capturedParams = params;
              return { affectedRows: 0 };
            }
            return [];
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
        assert(capturedSql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        assert.deepStrictEqual(capturedParams.slice(-2), [ 999, 1 ]);
      });

      it('should update bill scoped by token user id', async () => {
        const token = createToken(1);
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE bill')) {
              capturedSql = sql;
              capturedParams = params;
              return { affectedRows: 1 };
            }
            if (sql.includes('SELECT')) {
              return [{
                id: 1,
                user_id: 1,
                amount: 10,
                type_id: 1,
                type_name: 'x',
                date: '2026-01-01 00:00:00',
                pay_type: 1,
              }];
            }
            return [];
          },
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
        assert(capturedSql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        assert.deepStrictEqual(capturedParams.slice(-2), [ 1, 1 ]);
      });

      it('moveBook() 已删账单返回 404', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async () => ({ affectedRows: 0 }),
        });
        const res = await app.httpRequest()
          .post('/api/bill/moveBook')
          .set('Authorization', token)
          .send({ id: 1, book_id: 0 });
        assert.strictEqual(res.body.code, 404);
        assert.strictEqual(res.body.msg, '记录不存在或无权修改');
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
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('FROM books')) return [{ id: 7 }];
            if (sql.includes('UPDATE bill')) {
              capturedParams = params;
              return { affectedRows: 1 };
            }
            if (sql.includes('SELECT * FROM bill')) {
              return [{
                id: 2,
                user_id: 1,
                book_id: 7,
                amount: 10,
                type_id: '1',
                type_name: '餐饮',
                pay_type: '1',
                date: '2026-03-18 00:00:00',
                deleted_at: null,
                version: 1,
              }];
            }
            return undefined;
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/moveBook')
          .set('Authorization', token)
          .send({ id: 2, book_id: 7 });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 200);
        assert.strictEqual(res.body.data.id, 2);
        assert.strictEqual(res.body.data.book_id, 7);
        assert.deepStrictEqual(capturedParams, [ 7, 2, 1 ]);
      });

      it('moveBook() affectedRows 0 返回 404', async () => {
        const token = createToken(1);
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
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

    describe('issue #30 墓碑冲突与过滤回归', () => {
      it('add() should map deleted tombstone to code 409', async () => {
        const token = createToken(1);
        const tombstone = {
          id: 77,
          user_id: 1,
          book_id: 2,
          amount: 100,
          type_id: 1,
          type_name: '餐饮',
          pay_type: 1,
          date: '2026-03-18 12:00:00',
          remark: '午餐',
          client_local_id: 'local-tomb',
          deleted_at: '2026-12-20 09:30:00',
          version: 3,
        };
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM books')) return [{ id: 2 }];
            if (sql.includes('client_local_id = ?')) {
              // 活跃预查未命中（默认带 deleted_at IS NULL），includeDeleted 回查命中墓碑
              return sql.includes('deleted_at IS NULL') ? [] : [ tombstone ];
            }
            return undefined;
          },
          insert: async () => {
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 100,
            type_id: 1,
            type_name: '餐饮',
            pay_type: 1,
            date: '2026-03-18',
            remark: '午餐',
            client_local_id: 'local-tomb',
            book_id: 2,
          });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 409);
        assert.strictEqual(res.body.msg, '账单已删除，不能重新创建');
        assert.strictEqual(res.body.data.id, 77);
        assert.strictEqual(res.body.data.book_id, 2);
        assert.strictEqual(res.body.data.deleted_at, '2026-12-20 09:30:00');
        assert.strictEqual(res.body.data.version, 3);
        assert(!('amount' in res.body.data));
        assert(!('remark' in res.body.data));
      });

      it('add() 周期 remark 预查 findRecurring 默认带 deleted_at IS NULL，墓碑不阻断但 insert 冲突后回查墓碑返回 409', async () => {
        const token = createToken(1);
        const recurringSqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('recurring_cfg_id = ?')) {
              recurringSqls.push(sql);
              // 默认活跃查询查不到墓碑；includeDeleted 回查才返回墓碑
              return sql.includes('deleted_at IS NULL') ? [] : [{ id: 88, book_id: 0, deleted_at: '2026-12-20 09:30:00', version: 1 }];
            }
            return undefined;
          },
          insert: async () => {
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });

        const res = await app.httpRequest()
          .post('/api/bill/add')
          .set('Authorization', token)
          .send({
            amount: 50,
            type_id: 1,
            type_name: '房租',
            pay_type: 1,
            date: '2026-12-01',
            remark: '[周期]房租|cfg:cfg-deleted|due:2026-12-01',
          });

        assert.strictEqual(recurringSqls.length, 2);
        assert(recurringSqls[0].includes('deleted_at IS NULL'));
        assert(!recurringSqls[1].includes('deleted_at IS NULL'));
        assert.strictEqual(res.body.code, 409);
        assert.strictEqual(res.body.msg, '账单已删除，不能重新创建');
      });

      it('list/data/getEarliestItemDate/getMonthList/queyBillByMonthly 查询均带 deleted_at IS NULL 且响应结构不变', async () => {
        const token = createToken(1);
        const billSqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('FROM bill')) billSqls.push(sql);
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)')) return [{ 'SUM(amount)': 0 }];
            if (sql.includes('GROUP BY b.type_id')) return [];
            if (sql.includes('MIN(date)')) return [{ EarliestDate: '2026-01-01' }];
            if (sql.includes('MONTH(date)')) return [{ year: 2026, month: 1 }];
            assert(params !== undefined);
            return [];
          },
        });

        const listRes = await app.httpRequest()
          .get('/api/bill/list')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-01-31' });
        assert.strictEqual(listRes.body.code, 200);

        const dataRes = await app.httpRequest()
          .get('/api/bill/data')
          .set('Authorization', token)
          .query({ start: '2026-01-01', end: '2026-01-31' });
        assert.strictEqual(dataRes.body.code, 200);
        assert('total_expense' in dataRes.body.data);
        assert('total_income' in dataRes.body.data);
        assert('total_data' in dataRes.body.data);

        await app.httpRequest().get('/api/bill/getEarliestItemDate').set('Authorization', token);
        await app.httpRequest().get('/api/bill/getMonthList').set('Authorization', token);
        await app.httpRequest()
          .get('/api/bill/queyBillByMonthly')
          .set('Authorization', token)
          .query({ startMonth: '2026-01', endMonth: '2026-12' });

        assert(billSqls.length >= 10);
        assert(billSqls.every(sql => sql.includes('deleted_at IS NULL')));
      });

      it('batchAdd insert 参数不包含 deleted_at/version', async () => {
        const token = createToken(1);
        const capturedRows: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM type') || sql.includes('SELECT')) {
              return [{ id: 1, name: '餐饮' }];
            }
            return undefined;
          },
          insert: async (_table: string, rows: any[]) => {
            capturedRows.push(...rows);
            return { affectedRows: rows.length };
          },
        });

        await app.httpRequest()
          .post('/api/bill/batchAdd')
          .set('Authorization', token)
          .send([{ amount: 10, type_id: 1, type_name: '餐饮', pay_type: 1, date: '2026-12-01' }]);

        assert.strictEqual(capturedRows.length, 1);
        assert(!('deleted_at' in capturedRows[0]));
        assert(!('version' in capturedRows[0]));
      });
    });

    describe('issue #31 导入预览/冲突策略/导出', () => {
      const tmpDir = path.join(__dirname, '../../../run');
      const writeCsv = (name: string, content: string) => {
        if (!fs.existsSync(tmpDir)) {
          fs.mkdirSync(tmpDir, { recursive: true });
        }
        const file = path.join(tmpDir, name);
        fs.writeFileSync(file, content);
        return file;
      };

      describe('importPreview()', () => {
        it('should return 401 when token is invalid', async () => {
          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', 'invalid-token');
          assert(res.status === 401);
        });

        it('should return 400 when no file uploaded', async () => {
          const token = createToken(1);
          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', token)
            .send({});
          assert(res.status === 200);
          assert(res.body.code === 400);
          assert(res.body.msg === '请上传文件');
        });

        it('should preview mapping, sample rows and row-level errors without writing DB', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-preview.csv',
            '账目名称,金额,类型,时间,备注,额外列\n餐饮,100,支出,2026-03-18,午餐,x\n工资,,收入,2026-03-01,月薪,y\n交通,50,转账,bad-date,打车,z'
          );
          let insertCalled = false;
          mock(app, 'mysql', {
            insert: async () => {
              insertCalled = true;
              return { affectedRows: 1 };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', token)
            .attach('file', tmpFile);

          assert.strictEqual(res.status, 200);
          assert.strictEqual(res.body.code, 200);
          const data = res.body.data;
          assert.strictEqual(data.total, 3);
          assert.strictEqual(data.valid, 1);
          assert.strictEqual(data.invalid, 2);
          assert.strictEqual(data.mapping.type_name, '账目名称');
          assert.strictEqual(data.mapping.amount, '金额');
          assert.strictEqual(data.mapping.pay_type, '类型');
          assert.strictEqual(data.mapping.date, '时间');
          assert.strictEqual(data.mapping.remark, '备注');
          assert.deepStrictEqual(data.unmappedHeaders, [ '额外列' ]);
          assert.strictEqual(data.sample.length, 1);
          assert.strictEqual(data.sample[0].row, 2);
          assert.strictEqual(data.sample[0].amount, 100);
          assert.strictEqual(data.sample[0].date, '2026-03-18 12:00:00');
          assert.strictEqual(data.errors.length, 2);
          assert.strictEqual(data.errors[0].row, 3);
          assert(data.errors[0].reasons.length >= 1);
          assert.strictEqual(data.errors[1].row, 4);
          assert(data.errors[1].reasons.includes('收支类型需为 支出/收入 或 1/2'));
          assert(data.errors[1].reasons.includes('时间格式无法识别'));
          assert.strictEqual(insertCalled, false);

          fs.unlinkSync(tmpFile);
        });

        it('should preview with custom mapping field', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-preview-mapping.csv',
            '消费分类,价格,方向,日期,说明\n餐饮,66.6,支出,2026-04-01,午饭'
          );

          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', token)
            .field('mapping', JSON.stringify({ type_name: '消费分类', amount: '价格', pay_type: '方向', date: '日期', remark: '说明' }))
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.mapping.type_name, '消费分类');
          assert.strictEqual(res.body.data.mapping.amount, '价格');
          assert.strictEqual(res.body.data.valid, 1);
          assert.strictEqual(res.body.data.sample[0].type_name, '餐饮');
          assert.strictEqual(res.body.data.sample[0].amount, 66.6);

          fs.unlinkSync(tmpFile);
        });

        it('should return 400 with headers and missingFields when required columns missing', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv('test-preview-missing.csv', 'foo,bar\n1,2');

          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', token)
            .attach('file', tmpFile);

          assert.strictEqual(res.status, 200);
          assert.strictEqual(res.body.code, 400);
          assert(res.body.msg.includes('缺少必要列'));
          assert.deepStrictEqual(res.body.data.headers, [ 'foo', 'bar' ]);
          assert(res.body.data.missingFields.includes('type_name'));
          assert(res.body.data.missingFields.includes('amount'));

          fs.unlinkSync(tmpFile);
        });

        it('should return 400 when CSV has no data rows', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv('test-preview-empty.csv', '账目名称,金额,类型,时间,备注\n');

          const res = await app.httpRequest()
            .post('/api/bill/import/preview')
            .set('Authorization', token)
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 400);
          assert(res.body.msg.includes('没有数据行'));

          fs.unlinkSync(tmpFile);
        });
      });

      describe('import() 增强', () => {
        it('should return row-level errors and mapping in import response', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-import-errors.csv',
            '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐\n工资,,收入,2026-03-01,月薪'
          );
          let captured: any[] = [];
          mock(app, 'mysql', {
            query: async (sql: string) => {
              if (sql.includes('FROM type WHERE is_delete')) return [{ id: 1, name: '餐饮' }];
              return [];
            },
            insert: async (_table: string, rows: any[]) => {
              captured = rows;
              return { affectedRows: rows.length };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.total, 2);
          assert.strictEqual(res.body.data.imported, 1);
          assert.strictEqual(res.body.data.invalid, 1);
          assert.strictEqual(res.body.data.errors.length, 1);
          assert.strictEqual(res.body.data.errors[0].row, 3);
          assert(res.body.data.errors[0].reasons.includes('金额需为大于 0 的数字'));
          assert.strictEqual(res.body.data.mapping.type_name, '账目名称');
          assert.strictEqual(captured.length, 1);
          assert.strictEqual(captured[0].type_id, 1);

          fs.unlinkSync(tmpFile);
        });

        it('should skip existing conflicts when conflict=skip', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-import-skip.csv',
            '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐\n交通,50,支出,2026-03-19,打车'
          );
          let captured: any[] = [];
          let conflictSql = '';
          mock(app, 'mysql', {
            query: async (sql: string, params: any[]) => {
              if (sql.includes('FROM type WHERE is_delete')) return [{ id: 1, name: '餐饮' }, { id: 2, name: '交通' }];
              if (sql.includes('LEFT JOIN type') && sql.includes('b.date BETWEEN')) {
                conflictSql = sql;
                assert.deepStrictEqual(params.slice(0, 2), [ 1, 0 ]);
                return [{ id: 88, book_id: 0, pay_type: '1', amount: '100.00', date: '2026-03-18 12:00:00', type_name: '餐饮' }];
              }
              return [];
            },
            insert: async (_table: string, rows: any[]) => {
              captured = rows;
              return { affectedRows: rows.length };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('conflict', 'skip')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.strategy, 'skip');
          assert.strictEqual(res.body.data.imported, 1);
          assert.strictEqual(res.body.data.skipped, 1);
          assert.strictEqual(res.body.data.updated, 0);
          assert.strictEqual(res.body.data.conflicts.length, 1);
          assert.strictEqual(res.body.data.conflicts[0].action, 'skip');
          assert.strictEqual(res.body.data.conflicts[0].existingId, 88);
          assert(captured.length === 1 && captured[0].type_name === '交通');
          assert(conflictSql.includes('b.deleted_at IS NULL'));

          fs.unlinkSync(tmpFile);
        });

        it('should overwrite existing conflicts when conflict=overwrite', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-import-overwrite.csv',
            '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,新备注'
          );
          const updateSqls: string[] = [];
          const updateParams: any[][] = [];
          let insertCalled = false;
          mock(app, 'mysql', {
            query: async (sql: string, params: any[]) => {
              if (sql.includes('FROM type WHERE is_delete')) return [{ id: 1, name: '餐饮' }];
              if (sql.includes('LEFT JOIN type') && sql.includes('b.date BETWEEN')) {
                return [{ id: 77, book_id: 0, pay_type: 1, amount: 100, date: '2026-03-18 12:00:00', type_name: '餐饮' }];
              }
              if (sql.includes('UPDATE bill SET type_id')) {
                updateSqls.push(sql);
                updateParams.push(params);
                return { affectedRows: 1 };
              }
              return [];
            },
            insert: async () => {
              insertCalled = true;
              return { affectedRows: 1 };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('conflict', 'overwrite')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.imported, 0);
          assert.strictEqual(res.body.data.updated, 1);
          assert.strictEqual(res.body.data.skipped, 0);
          assert.strictEqual(updateSqls.length, 1);
          assert(updateSqls[0].includes('version = version + 1'));
          assert(updateSqls[0].includes('deleted_at IS NULL'));
          assert.strictEqual(updateParams[0][3], '新备注');
          assert.strictEqual(updateParams[0][4], 77);
          assert.strictEqual(updateParams[0][5], 1);
          assert.strictEqual(insertCalled, false);

          fs.unlinkSync(tmpFile);
        });

        it('should skip duplicate rows within the same file when conflict=skip', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv(
            'test-import-dup-file.csv',
            '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐\n餐饮,100,支出,2026-03-18,午餐'
          );
          let captured: any[] = [];
          mock(app, 'mysql', {
            query: async (sql: string) => {
              if (sql.includes('FROM type WHERE is_delete')) return [{ id: 1, name: '餐饮' }];
              if (sql.includes('b.date BETWEEN')) return [];
              return [];
            },
            insert: async (_table: string, rows: any[]) => {
              captured = rows;
              return { affectedRows: rows.length };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('conflict', 'skip')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.imported, 1);
          assert.strictEqual(res.body.data.skipped, 1);
          assert.strictEqual(res.body.data.conflicts[0].reason, 'duplicate_in_file');
          assert.strictEqual(captured.length, 1);

          fs.unlinkSync(tmpFile);
        });

        it('should return 400 for unsupported conflict strategy', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv('test-import-bad-strategy.csv', '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐');

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('conflict', 'replace-all')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 400);
          assert(res.body.msg.includes('不支持的冲突策略'));

          fs.unlinkSync(tmpFile);
        });

        it('should reject unknown book_id and not insert', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv('test-import-book.csv', '账目名称,金额,类型,时间,备注\n餐饮,100,支出,2026-03-18,午餐');
          let insertCalled = false;
          mock(app, 'mysql', {
            query: async (sql: string) => {
              if (sql.includes('FROM books')) return [];
              return [];
            },
            insert: async () => {
              insertCalled = true;
              return { affectedRows: 1 };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('book_id', '9')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 400);
          assert.strictEqual(res.body.msg, '账本不存在');
          assert.strictEqual(insertCalled, false);

          fs.unlinkSync(tmpFile);
        });

        it('should import with custom mapping and target book_id', async () => {
          const token = createToken(1);
          const tmpFile = writeCsv('test-import-custom-map.csv', '消费分类,价格,方向,日期,说明\n餐饮,88,支出,2026-05-01,晚饭');
          let captured: any[] = [];
          mock(app, 'mysql', {
            query: async (sql: string) => {
              if (sql.includes('FROM books')) return [{ id: 5, name: '旅行' }];
              if (sql.includes('FROM type WHERE is_delete')) return [{ id: 3, name: '餐饮' }];
              return [];
            },
            insert: async (_table: string, rows: any[]) => {
              captured = rows;
              return { affectedRows: rows.length };
            },
          });

          const res = await app.httpRequest()
            .post('/api/bill/import')
            .set('Authorization', token)
            .field('mapping', JSON.stringify({ type_name: '消费分类', amount: '价格', pay_type: '方向', date: '日期', remark: '说明' }))
            .field('book_id', '5')
            .attach('file', tmpFile);

          assert.strictEqual(res.body.code, 200);
          assert.strictEqual(res.body.data.imported, 1);
          assert.strictEqual(res.body.data.book_id, 5);
          assert.strictEqual(captured[0].book_id, 5);
          assert.strictEqual(captured[0].type_id, 3);
          assert.strictEqual(captured[0].type_name, '餐饮');
          assert.strictEqual(captured[0].remark, '晚饭');

          fs.unlinkSync(tmpFile);
        });
      });

      describe('export()', () => {
        it('should return 401 when token is invalid', async () => {
          const res = await app.httpRequest().get('/api/bill/export');
          assert(res.status === 401);
        });

        it('should export CSV with time range filters and attachment headers', async () => {
          const token = createToken(1);
          let capturedSql = '';
          let capturedParams: any[] = [];
          mock(app, 'mysql', {
            query: async (sql: string, params: any[]) => {
              capturedSql = sql;
              capturedParams = params;
              return [
                { id: 1, book_id: 0, pay_type: '1', amount: '12.50', date: '2026-03-18 12:00:00', type_id: 1, type_name: '餐饮', remark: '午餐' },
                { id: 2, book_id: 0, pay_type: 2, amount: 5000, date: '2026-03-01 12:00:00', type_id: 2, type_name: '工资', remark: '' },
              ];
            },
          });

          const res = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ start: '2026-03-01', end: '2026-03-31', book_id: 0, format: 'csv' });

          assert.strictEqual(res.status, 200);
          assert(res.headers['content-type'].includes('text/csv'));
          assert(res.headers['content-disposition'].includes('bills-2026-03-01-2026-03-31.csv'));
          assert.strictEqual(res.headers['x-export-count'], '2');
          assert(capturedSql.includes('b.deleted_at IS NULL'));
          assert(capturedSql.includes('b.date >= ?'));
          assert(capturedSql.includes('b.date <= ?'));
          assert.deepStrictEqual(capturedParams.slice(0, 4), [ 1, 0, '2026-03-01 00:00:00', '2026-03-31 23:59:59' ]);
          const text = res.text || res.body.toString('utf8');
          assert(text.startsWith('\uFEFF账目名称,金额,类型,时间,备注'));
          assert(text.includes('餐饮,12.50,支出,2026-03-18 12:00:00,午餐'));
          assert(text.includes('工资,5000.00,收入,2026-03-01 12:00:00,'));
        });

        it('should export full history when start/end omitted and support xlsx', async () => {
          const token = createToken(1);
          let capturedSql = '';
          let capturedParams: any[] = [];
          mock(app, 'mysql', {
            query: async (sql: string, params: any[]) => {
              capturedSql = sql;
              capturedParams = params;
              return [
                { id: 1, book_id: 0, pay_type: 1, amount: 20, date: '2026-03-18 12:00:00', type_id: 1, type_name: '餐饮', remark: '午餐' },
              ];
            },
          });

          const res = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ format: 'xlsx' })
            .buffer(true)
            .parse((response: any, callback: any) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('end', () => callback(null, Buffer.concat(chunks)));
            });

          assert.strictEqual(res.status, 200);
          assert(res.headers['content-type'].includes('spreadsheetml.sheet'));
          assert(res.headers['content-disposition'].includes('bills-all-all.xlsx'));
          assert(!capturedSql.includes('b.date >='));
          assert.deepStrictEqual(capturedParams.slice(0, 2), [ 1, 0 ]);
          const buf = res.body as Buffer;
          assert(Buffer.isBuffer(buf));
          assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
          assert(buf.toString('utf8').includes('餐饮'));
        });

        it('should return 400 for invalid export params', async () => {
          const token = createToken(1);
          const badFormat = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ format: 'pdf' });
          assert.strictEqual(badFormat.body.code, 400);

          const onlyStart = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ start: '2026-03-01' });
          assert.strictEqual(onlyStart.body.code, 400);

          const reversed = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ start: '2026-03-31', end: '2026-03-01' });
          assert.strictEqual(reversed.body.code, 400);
          assert(reversed.body.msg.includes('开始日期不能晚于结束日期'));

          const badDate = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token)
            .query({ start: 'bad', end: '2026-03-01' });
          assert.strictEqual(badDate.body.code, 400);
        });

        it('should return 500 when database query fails', async () => {
          const token = createToken(1);
          mock(app, 'mysql', {
            query: async () => {
              throw new Error('db down');
            },
          });
          const res = await app.httpRequest()
            .get('/api/bill/export')
            .set('Authorization', token);
          assert.strictEqual(res.body.code, 500);
        });
      });
    });
  });
});
