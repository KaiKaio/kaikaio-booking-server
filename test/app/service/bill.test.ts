import { app, mock, assert } from 'egg-mock/bootstrap';
import dayjs from 'dayjs';
import { normalizePayType, normalizeAmount, TRASH_RETENTION_DAYS } from '../../../src/service/bill';

// Mock data type convention (after #37 migration: bill.pay_type TINYINT, bill.amount DECIMAL(14,2)):
// - pay_type (TINYINT): mysql2 returns number in real DB; mocks keep string '1'/'2' to exercise defensive normalizePayType
// - amount (DECIMAL): mysql2 returns DECIMAL as string by default — mocks keep string, normalizeAmount converts
// - SUM(amount) aggregate: DECIMAL SUM also returns string in mysql2
// - Dirty/legacy data tests (e.g. pay_type:'x'): keep string to exercise normalizePayType
// The service layer (normalizePayType/normalizeAmount, #19) remains as the defensive API-boundary normalization (#37).

describe('test/app/service/bill.test.ts', () => {
  describe('BillService', () => {
    let ctx: any;

    // 在每个测试运行前初始化 mock 上下文
    beforeEach(() => {
      // 创建模拟的请求上下文
      ctx = app.mockContext();
    });

    /**
     * 测试 list 方法：获取账单列表
     * 包含分页、筛选、统计总收支等功能
     */
    describe('list()', () => {
      it('should return bill list with correct structure', async () => {
        // 模拟数据库返回的账单列表数据
        const mockResult = [
          {
            id: 1,
            pay_type: '1',
            amount: '50.00',
            date: '2026-01-15',
            type_id: '1',
            type_name: '餐饮',
            remark: '午餐',
          },
        ];
        // 模拟数据库返回的总记录数
        const mockTotal = [{ 'COUNT(*)': 10 }];
        // 模拟数据库返回的总支出
        const mockExpenseTotal = [{ 'SUM(amount)': 500.00 }];

        // 模拟 app.mysql.query 方法
        // 优化：根据 SQL 语句特征返回对应的 Mock 数据，避免依赖调用顺序
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (!sql) return [];
            // SQL 包含 COUNT(*) -> 返回总数
            if (sql.includes('COUNT(*)')) return mockTotal;
            // SQL 包含 SUM(amount) 且 pay_type = ? -> 返回支出或收入总数
            // 注意：参数值（1 或 2）在 params 数组中，不在 SQL 字符串中
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) {
              return mockExpenseTotal; // 两个 SUM 查询用同样的结构，params 会区分支出和收入
            }
            // 默认返回账单列表
            return mockResult;
          },
        });

        // 调用 service 方法
        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        // 验证返回结果结构
        assert(result);
        assert(result.result); // 账单列表
        assert(result.total); // 总页数
        assert(result.expenseTotal); // 总支出
        assert(result.incomeTotal); // 总收入
        assert(Array.isArray(result.result));
        assert(result.result[0].id === 1); // 验证具体数据
      });

      it('should handle pagination', async () => {
        const mockResult: any[] = [];
        const mockTotal = [{ 'COUNT(*)': 50 }];
        const mockExpenseTotal = [{ 'SUM(amount)': 0 }];

        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (!sql) return [];
            if (sql.includes('COUNT(*)')) return mockTotal;
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) return mockExpenseTotal;
            return mockResult;
          },
        });

        // 测试分页参数
        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 2,
          pageSize: 20,
        });

        assert(result);
        assert(Array.isArray(result.result));
      });

      it('should filter by type_id', async () => {
        const mockResult: any[] = [];
        const mockTotal = [{ 'COUNT(*)': 5 }];
        const mockExpenseTotal = [{ 'SUM(amount)': 100.00 }];

        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (!sql) return [];
            if (sql.includes('COUNT(*)')) return mockTotal;
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) return mockExpenseTotal;
            return mockResult;
          },
        });

        // 测试类型筛选参数 type_id
        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          type_id: '1',
          pageNum: 1,
          pageSize: 10,
        });

        assert(result);
      });

      it('should normalize string SUM(amount) and bill row types', async () => {
        const mockResult = [
          {
            id: 1,
            pay_type: 1,
            amount: '20.50',
            date: '2026-01-15',
            type_id: '1',
            type_name: '餐饮',
            remark: '午餐',
          },
          {
            id: 2,
            pay_type: '1',
            amount: '30.00',
            date: '2026-01-16',
            type_id: '1',
            type_name: '餐饮',
            remark: '晚餐',
          },
          {
            id: 3,
            pay_type: 'x',
            amount: '10.00',
            date: '2026-01-17',
            type_id: '1',
            type_name: '餐饮',
            remark: '未知',
          },
        ];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (!sql) return [];
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 3 }];
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 1) {
              return [{ 'SUM(amount)': '123.45' }];
            }
            if (sql.includes('SUM(amount)') && params[params.length - 1] === 2) {
              return [{ 'SUM(amount)': '50.00' }];
            }
            return mockResult;
          },
        });

        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        assert(result);
        assert.strictEqual(typeof result.expenseTotal[0]['SUM(amount)'], 'number');
        assert.strictEqual(result.expenseTotal[0]['SUM(amount)'], 123.45);
        assert.strictEqual(result.incomeTotal[0]['SUM(amount)'], 50);
        assert.strictEqual(typeof result.result[0].pay_type, 'number');
        assert.strictEqual(result.result[0].pay_type, 1);
        assert.strictEqual(result.result[0].amount, 20.5);
        assert.strictEqual(result.result[1].pay_type, 1);
        assert.strictEqual(result.result[1].amount, 30);
        assert.strictEqual(result.result[2].pay_type, 0);
        assert.strictEqual(result.result[2].amount, 10);
      });

      it('should normalize null SUM(amount) to 0', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (!sql) return [];
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) {
              return [{ 'SUM(amount)': null }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        assert(result);
        assert.strictEqual(result.expenseTotal[0]['SUM(amount)'], 0);
        assert.strictEqual(result.incomeTotal[0]['SUM(amount)'], 0);
      });

      it('should issue four SQL queries in parallel and sort by b.date without function wrapper', async () => {
        const capturedSqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            capturedSqls.push(sql);
            if (!sql) return [];
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 1 }];
            if (sql.includes('SUM(amount)') && sql.includes('pay_type = ?')) return [{ 'SUM(amount)': 10 }];
            return [];
          },
        });

        const result = await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        assert(result);
        assert(capturedSqls.length >= 4);
        const mainSql = capturedSqls.find(item => item.includes('LEFT JOIN type'));
        assert(mainSql);
        assert(mainSql.includes('ORDER BY b.date'));
        assert(!mainSql.includes('UNIX_TIMESTAMP('));
      });
    });

    describe('typeBreakdown()', () => {
      it('should aggregate in SQL and normalize amount/pay_type', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [
              { type_id: 1, type_name: '餐饮', pay_type: '1', amount: '1100.50' },
              { type_id: 2, type_name: '工资', pay_type: 2, amount: 5000 },
              { type_id: 3, type_name: '未知', pay_type: 'x', amount: null },
            ];
          },
        });

        const result = await ctx.service.bill.typeBreakdown({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
        });

        assert(result);
        assert(capturedSql.includes('LEFT JOIN type'));
        assert(capturedSql.includes('b.deleted_at IS NULL'));
        assert(capturedSql.includes('GROUP BY b.type_id'));
        assert(capturedSql.includes('COALESCE(NULLIF(t.name, \'\'), b.type_name)'));
        assert(capturedSql.includes('ORDER BY amount DESC'));
        assert.deepStrictEqual(capturedParams, [ 1, 0, '2026-01-01 00:00:00', '2026-12-31 23:59:59' ]); // issue #33 新增 book_id 参数
        assert.strictEqual(result[0].type_id, 1);
        assert.strictEqual(result[0].type_name, '餐饮');
        assert.strictEqual(typeof result[0].amount, 'number');
        assert.strictEqual(result[0].amount, 1100.5);
        assert.strictEqual(result[0].pay_type, 1);
        assert.strictEqual(result[1].amount, 5000);
        assert.strictEqual(result[2].amount, 0);
        assert.strictEqual(result[2].pay_type, 0);
      });

      it('should keep full datetime bounds untouched', async () => {
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (_sql: string, params: any[]) => {
            capturedParams = params;
            return [];
          },
        });

        const result = await ctx.service.bill.typeBreakdown({
          id: 1,
          start: '2026-01-01 08:00:00',
          end: '2026-12-31 18:00:00',
        });

        assert(result);
        assert.deepStrictEqual(capturedParams, [ 1, 0, '2026-01-01 08:00:00', '2026-12-31 18:00:00' ]); // issue #33 新增 book_id 参数
      });

      it('should return null on query error', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('Database error');
          },
        });

        const result = await ctx.service.bill.typeBreakdown({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
        });

        assert(result === null);
      });
    });

    /**
     * 测试 getEarliestItemDate 方法：获取最早一笔账单的日期
     */
    describe('getEarliestItemDate()', () => {
      it('should return earliest bill date', async () => {
        const mockResult = [{ EarliestDate: '2026-01-01' }];
        mock(app, 'mysql', {
          query: async () => mockResult,
        });

        const result = await ctx.service.bill.getEarliestItemDate({
          user_id: 1,
          type_id: '1',
        });

        assert(result);
        assert(Array.isArray(result));
        assert(result[0].EarliestDate);
      });

      it('should work without type_id filter', async () => {
        const mockResult = [{ EarliestDate: '2026-01-01' }];
        mock(app, 'mysql', {
          query: async () => mockResult,
        });

        const result = await ctx.service.bill.getEarliestItemDate({
          user_id: 1,
        });

        assert(result);
        assert(Array.isArray(result));
      });
    });

    /**
     * 测试 add 方法：添加新账单
     */
    describe('add()', () => {
      it('should add a bill successfully', async () => {
        // 构造添加账单的参数
        const billParams = {
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
        };

        // 模拟事务和数据库操作
        // 优化：统一使用 mock(app, 'mysql', ...) 替代 app.mockDataScope
        mock(app, 'mysql', {
          query: async () => undefined, // 模拟 query 操作 (SET NAMES utf8mb4)
          insert: async () => ({
            affectedRows: 1, // 模拟插入成功
            insertId: 10, // 模拟新记录ID
          }),
          get: async () => ({
            affectedRows: 1, // 模拟插入成功
            insertId: 10, // 模拟新记录ID
          }), // 添加 get 方法
        });

        const result = await ctx.service.bill.add(billParams);

        // 验证插入结果
        assert(result);
        assert(result.affectedRows === 1);
        assert(result.insertId === 10);
      });

      it('should handle errors', async () => {
        // 模拟数据库查询抛出异常的情况
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('Database error');
          },
        });

        // 调用 service.bill.add 方法，传入测试数据
        const result = await ctx.service.bill.add({
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
        });

        // 断言结果为 null，验证错误是否被正确捕获并处理
        assert(result === null);
      });

      it('should add a bill with client_local_id successfully', async () => {
        let insertedParams: any = null;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            // 查重未命中；SET NAMES utf8mb4 返回 undefined
            if (sql.includes('client_local_id = ?')) return [];
            return undefined;
          },
          insert: async (_table: string, params: any) => {
            insertedParams = params;
            return { affectedRows: 1, insertId: 11 };
          },
          get: async () => ({
            id: 11,
            user_id: 1,
            pay_type: '1',
            amount: '50.00',
            date: '2026-01-15',
            type_id: '1',
            type_name: '餐饮',
            remark: '午餐',
            client_local_id: 'local-1',
          }),
        });

        const result = await ctx.service.bill.add({
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
          client_local_id: 'local-1',
        } as any);

        assert(result);
        assert(result.id === 11);
        assert(result.client_local_id === 'local-1');
        assert(insertedParams);
        assert(insertedParams.client_local_id === 'local-1');
      });

      it('should return existing bill when client_local_id duplicates', async () => {
        const existingBill = {
          id: 5,
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
          client_local_id: 'local-dup',
        };
        let insertCalled = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('client_local_id = ?')) return [ existingBill ];
            return undefined;
          },
          insert: async () => {
            insertCalled++;
            return { affectedRows: 1, insertId: 99 };
          },
        });

        const result = await ctx.service.bill.add({
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
          client_local_id: 'local-dup',
        } as any);

        assert(result);
        assert(result.id === 5);
        assert(result.client_local_id === 'local-dup');
        assert.strictEqual(insertCalled, 0);
      });

      it('should return existing bill when insert throws ER_DUP_ENTRY with client_local_id', async () => {
        const existingBill = {
          id: 6,
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
          client_local_id: 'local-race',
        };
        let findCount = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('client_local_id = ?')) {
              findCount++;
              // 第一次查重未命中，insert 冲突后回查命中
              return findCount === 1 ? [] : [ existingBill ];
            }
            return undefined;
          },
          insert: async () => {
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });

        const result = await ctx.service.bill.add({
          user_id: 1,
          pay_type: '1',
          amount: '50.00',
          date: '2026-01-15',
          type_id: '1',
          type_name: '餐饮',
          remark: '午餐',
          client_local_id: 'local-race',
        } as any);

        assert(result);
        assert(result.id === 6);
        assert(result.client_local_id === 'local-race');
        assert.strictEqual(findCount, 2);
      });
    });

    /**
     * 测试 detail 方法：获取账单详情
     */
    describe('detail()', () => {
      it('should return bill detail and scope get by deleted_at: null', async () => {
        let capturedTable = '';
        let capturedWhere: any = null;
        mock(app, 'mysql', {
          get: async (table: string, where: any) => {
            capturedTable = table;
            capturedWhere = where;
            return {
              id: 1,
              user_id: 1,
              pay_type: '1',
              amount: '50.00',
              date: '2026-01-15',
              type_id: '1',
              type_name: '餐饮',
              remark: '午餐',
              deleted_at: null,
              version: '2',
            };
          },
        });

        const result = await ctx.service.bill.detail(1, 1);

        assert(result);
        assert(capturedTable === 'bill');
        assert.deepStrictEqual(capturedWhere, { id: 1, user_id: 1, deleted_at: null });
        assert.strictEqual(result.id, 1);
        assert.strictEqual(result.user_id, 1);
        assert.strictEqual(result.version, 2);
      });

      it('detail() should exclude soft-deleted bill', async () => {
        // 数据库 WHERE deleted_at IS NULL 过滤后 mysql.get 返回 null（模拟已删行查不到）
        mock(app, 'mysql', {
          get: async (_table: string, where: any) => (where.deleted_at === null ? null : { id: 1, deleted_at: '2026-12-20 09:30:00' }),
        });

        const result = await ctx.service.bill.detail(1, 1);
        assert(result === null);
      });

      it('should return null for non-existent bill', async () => {
        mock(app, 'mysql', {
          get: async () => null,
        });

        const result = await ctx.service.bill.detail(999, 1);

        assert(result === null);
      });
    });

    /**
     * 测试 update 方法：更新账单信息
     */
    describe('update()', () => {
      it('should update bill via parameterized SQL with version+1 and deleted_at IS NULL', async () => {
        const queries: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            queries.push({ sql, params });
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT')) {
              return [{
                id: 1,
                user_id: 1,
                pay_type: '2',
                amount: '100.00',
                date: '2026-01-15',
                type_id: 2,
                type_name: '工资',
                remark: '工资',
                deleted_at: null,
                version: '3',
              }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.update({
          id: 1,
          user_id: 1,
          pay_type: '2',
          amount: '100.00',
          date: '2026-01-15',
          type_id: 2,
          type_name: '工资',
          remark: '工资',
        } as any);

        assert(result);
        assert.strictEqual(result.version, 3);
        assert.strictEqual(result.amount, 100);
        const updateCall = queries.find(q => q.sql.includes('UPDATE bill'));
        assert(updateCall);
        assert(updateCall.sql.includes('version = version + 1'));
        assert(updateCall.sql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        const setPart = updateCall.sql.split('WHERE')[0];
        assert(!setPart.includes('user_id'));
        assert(!/(?:^|[\s,])id\s*=/.test(setPart));
        assert.deepStrictEqual(updateCall.params.slice(-2), [ 1, 1 ]);
        const selectCall = queries.find(q => q.sql.includes('SELECT'));
        assert(selectCall);
        assert(selectCall.sql.includes('deleted_at IS NULL'));
        assert.deepStrictEqual(selectCall.params, [ 1, 1 ]);
      });

      it('update() should return null when affectedRows is 0 (missing or deleted)', async () => {
        const queries: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            queries.push(sql);
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });

        const result = await ctx.service.bill.update({ id: 999, user_id: 1, amount: 50 } as any);
        assert(result === null);
        assert(!queries.some(sql => sql.includes('SELECT')));
      });

      it('should rethrow database errors so controller can return 500', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) throw new Error('Database error');
            return [];
          },
        });

        let threw = false;
        try {
          await ctx.service.bill.update({ id: 1, user_id: 1, amount: 50 });
        } catch (e) {
          threw = true;
        }
        assert(threw === true);
      });
    });

    /**
     * 测试 delete 方法：软删除账单到回收站
     */
    describe('delete()', () => {
      it('delete() should soft delete and return tombstone', async () => {
        const queries: { sql: string; params: any[] }[] = [];
        const now = dayjs().format('YYYY-MM-DD HH:mm:ss');
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            queries.push({ sql, params });
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT id, book_id, deleted_at')) {
              return [{
                id: 1,
                book_id: 2,
                deleted_at: now,
                version: '1',
                client_local_id: 'local-del',
              }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.delete(1, 1);

        assert(result);
        assert.strictEqual(result.id, 1);
        assert.strictEqual(result.book_id, 2);
        assert.strictEqual(result.deleted_at, now);
        assert.strictEqual(result.version, 1);
        assert.strictEqual(result.client_local_id, 'local-del');
        assert(!result.alreadyDeleted);

        const updateCall = queries.find(q => q.sql.includes('UPDATE bill'));
        assert(updateCall);
        assert(updateCall.sql.includes('version = version + 1'));
        assert(updateCall.sql.includes('deleted_at IS NULL'));
        assert.strictEqual(updateCall.params.length, 3);
        assert.strictEqual(updateCall.params[1], 1);
        assert.strictEqual(updateCall.params[2], 1);

        // delete 前先触发 purgeExpired
        assert(queries[0].sql.includes('DELETE FROM bill'));
        assert.deepStrictEqual(queries[0].params, [ 1, dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss') ]);
      });

      it('delete() should be idempotent when bill already in trash', async () => {
        const tombstoneDate = '2026-12-20 09:30:00';
        let updateCount = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) {
              updateCount++;
              return { affectedRows: 0 };
            }
            if (sql.includes('SELECT id, book_id, deleted_at')) {
              return [{ id: 5, book_id: 0, deleted_at: tombstoneDate, version: '4', client_local_id: 'loc-5' }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.delete(5, 1);
        assert(result);
        assert.strictEqual(result.deleted_at, tombstoneDate);
        assert.strictEqual(result.version, 4);
        assert.strictEqual(result.alreadyDeleted, true);
        assert.strictEqual(updateCount, 1);
      });

      it('should handle non-existent bill', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            if (sql.includes('SELECT')) return [];
            return [];
          },
        });

        const result = await ctx.service.bill.delete(999, 1);
        assert(result === null);
      });

      it('should rethrow database errors so controller can return 500', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 0 };
            if (sql.includes('UPDATE bill')) throw new Error('Database error');
            return [];
          },
        });

        let threw = false;
        try {
          await ctx.service.bill.delete(1, 1);
        } catch (e) {
          threw = true;
        }
        assert(threw === true);
      });
    });

    /**
     * 测试 queryBillByMonthly 方法：按月统计账单
     * 注意：方法名疑似拼写错误，建议改为 queryBillByMonthly
     */
    describe('queryBillByMonthly()', () => {
      it('should return monthly expense summary', async () => {
        // 模拟数据库返回按月统计数据
        mock(app, 'mysql', {
          query: async () => [
            {
              month: '2026-01',
              total_expense: 1000.00,
            },
            {
              month: '2026-02',
              total_expense: 800.00,
            },
          ],
        });

        const result = await ctx.service.bill.queyBillByMonthly({
          user_id: 1,
          startMonth: '2026-01-01',
          endMonth: '2026-12-31',
        });

        // 验证统计结果
        assert(result);
        assert(Array.isArray(result));
        assert(result.length >= 2);
        assert(result[0].month);
        assert(result[0].total_expense);
      });

      it('should normalize string total_expense to number', async () => {
        mock(app, 'mysql', {
          query: async () => [
            { month: '2026-01', total_expense: '88.8' },
          ],
        });

        const result = await ctx.service.bill.queyBillByMonthly({
          user_id: 1,
          startMonth: '2026-01-01',
          endMonth: '2026-12-31',
        });

        assert(result);
        assert.strictEqual(typeof result[0].total_expense, 'number');
        assert.strictEqual(result[0].total_expense, 88.8);
      });

      it('should handle errors', async () => {
        // 模拟数据库查询异常
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('Database error');
          },
        });

        const result = await ctx.service.bill.queyBillByMonthly({
          user_id: 1,
          startMonth: '2026-01-01',
          endMonth: '2026-12-31',
        });

        // 验证异常处理
        assert(result === null);
      });
    });

    /**
     * 测试 batchAdd 方法：批量添加账单
     */
    describe('batchAdd()', () => {
      it('should batch add bills successfully', async () => {
        const bills = [
          {
            user_id: 1,
            pay_type: '1',
            amount: '50.00',
            date: '2026-01-15',
            type_id: '1',
            type_name: '餐饮',
            remark: '午餐',
          },
          {
            user_id: 1,
            pay_type: '2',
            amount: '100.00',
            date: '2026-01-16',
            type_id: '2',
            type_name: '工资',
            remark: '月薪',
          },
        ];

        mock(app, 'mysql', {
          query: async () => undefined, // for SET NAMES utf8mb4
          insert: async () => ({
            affectedRows: 2,
            insertId: 10,
          }),
        });

        const result = await ctx.service.bill.batchAdd(bills);

        assert(result);
        assert(result.affectedRows === 2);
      });

      it('should handle empty array', async () => {
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => ({
            affectedRows: 0,
            insertId: 0,
          }),
        });

        const result = await ctx.service.bill.batchAdd([]);

        assert(result);
        assert(result.affectedRows === 0);
      });

      it('should return Error when insert fails', async () => {
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async () => {
            throw new Error('insert failed');
          },
        });

        const result = await ctx.service.bill.batchAdd([
          {
            user_id: 1,
            pay_type: '1',
            amount: '50.00',
            date: '2026-01-15',
            type_id: '1',
            type_name: '餐饮',
            remark: '午餐',
          },
        ]);

        assert(result instanceof Error);
      });
    });

    describe('update() 越权回归', () => {
      it('WHERE 必须同时约束 id 和 user_id 与 deleted_at IS NULL，SET 不得包含 id/user_id', async () => {
        let capturedUpdateSql = '';
        let capturedUpdateParams: any[] = [];
        const rawBill = {
          id: 2,
          user_id: 1,
          amount: '66.00',
          type_id: 1,
          type_name: '餐饮',
          date: '2026-01-02 00:00:00',
          pay_type: 1,
        };
        const expectedBill = {
          ...rawBill,
          amount: 66,
        };
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE bill')) {
              capturedUpdateSql = sql;
              capturedUpdateParams = params;
              return { affectedRows: 1 };
            }
            if (sql.includes('SELECT')) return [ rawBill ];
            return [];
          },
        });

        const result = await ctx.service.bill.update({
          id: 2,
          user_id: 1,
          amount: 66,
          type_id: 1,
          type_name: '餐饮',
          date: '2026-01-02',
          pay_type: 1,
          client_local_id: 'local-2',
        } as any);

        const setPart = capturedUpdateSql.split('WHERE')[0];
        assert(!/(?:^|[\s,])id\s*=/.test(setPart));
        assert(!setPart.includes('user_id'));
        assert(!setPart.includes('client_local_id'));
        assert(capturedUpdateSql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        assert(capturedUpdateSql.includes('version = version + 1'));
        assert.deepStrictEqual(capturedUpdateParams.slice(-2), [ 2, 1 ]);
        assert.deepEqual(result, expectedBill);
      });

      it('affectedRows 为 0 时返回 null', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });

        const result = await ctx.service.bill.update({
          id: 2,
          user_id: 1,
          amount: 66,
          type_id: 1,
          type_name: '餐饮',
          date: '2026-01-02',
          pay_type: 1,
        } as any);

        assert(result === null);
      });
    });
    describe('issue #33 多账本 book_id', () => {
      it('list() 缺省 book_id 时四条 SQL 均含 book_id 条件且 params 含 0，SELECT 含 b.book_id', async () => {
        const captured: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)')) return [{ 'SUM(amount)': 0 }];
            return [];
          },
        });

        await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        const main = captured.find(c => c.sql.includes('LEFT JOIN type'));
        assert(main);
        assert(main.sql.includes('b.book_id'));
        assert(main.sql.includes('b.book_id = ?'));
        assert.deepStrictEqual(main.params, [ 1, 0, '2026-01-01 00:00:00', '2026-12-31 23:59:59', 10, 0 ]);
        assert.strictEqual(captured.length, 4);
        assert(captured.every(c => c.sql.includes('book_id = ?')));
        assert(captured.every(c => c.params.includes(0)));
      });

      it('list() 显式 book_id 时 params 含 5', async () => {
        const captured: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)')) return [{ 'SUM(amount)': 0 }];
            return [];
          },
        });

        await ctx.service.bill.list({
          id: 1,
          book_id: 5,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        assert.strictEqual(captured.length, 4);
        assert(captured.every(c => c.sql.includes('book_id = ?')));
        assert(captured.every(c => c.params.includes(5)));
      });

      it('typeBreakdown() SQL 含 book_id 条件且 params 顺序正确', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [];
          },
        });

        await ctx.service.bill.typeBreakdown({
          id: 1,
          book_id: 5,
          start: '2026-01-01',
          end: '2026-12-31',
        });

        assert(capturedSql.includes('b.book_id = ?'));
        assert.deepStrictEqual(capturedParams, [ 1, 5, '2026-01-01 00:00:00', '2026-12-31 23:59:59' ]);
      });

      it('getEarliestItemDate() / getMonthList() SQL 含 book_id 条件', async () => {
        const captured: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            return [];
          },
        });

        await ctx.service.bill.getEarliestItemDate({ user_id: '1', book_id: 5 });
        await ctx.service.bill.getMonthList({ user_id: '1', book_id: 5 });

        assert(captured[0].sql.includes('book_id = ?'));
        assert.deepStrictEqual(captured[0].params, [ '1', 5 ]);
        assert(captured[1].sql.includes('book_id = ?'));
        assert.deepStrictEqual(captured[1].params, [ '1', 5 ]);
      });

      it('queyBillByMonthly() SQL 含 book_id 条件且 params 含 book_id', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [];
          },
        });

        await ctx.service.bill.queyBillByMonthly({
          user_id: 1,
          book_id: 5,
          startMonth: '2026-01-01',
          endMonth: '2026-12-31',
        });

        assert(capturedSql.includes('book_id = ?'));
        assert.deepStrictEqual(capturedParams, [ 1, 5, '2026-01-01 00:00:00', '2026-12-31 23:59:59' ]);
      });

      it('findRecurring() SQL 与 params 含 book_id（缺省 0 / 显式 7）', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [];
          },
        });

        await ctx.service.bill.findRecurring(1, 'cfg-1', '2026-01-01');
        assert(capturedSql.includes('book_id = ?'));
        assert.deepStrictEqual(capturedParams, [ 1, 0, 'cfg-1', '2026-01-01' ]);

        capturedParams = [];
        await ctx.service.bill.findRecurring(1, 'cfg-1', '2026-01-01', 7);
        assert.deepStrictEqual(capturedParams, [ 1, 7, 'cfg-1', '2026-01-01' ]);
      });

      it('add() insert 参数含 book_id（缺省 0 / 显式 7）', async () => {
        let inserted: any = null;
        mock(app, 'mysql', {
          query: async () => undefined,
          insert: async (_table: string, params: any) => {
            inserted = params;
            return { affectedRows: 1, insertId: 10 };
          },
          get: async () => ({
            id: 10,
            user_id: 1,
            book_id: inserted.book_id,
            pay_type: 1,
            amount: '10.00',
            date: '2026-01-01 00:00:00',
            type_id: 1,
            type_name: '餐饮',
          }),
        });

        await ctx.service.bill.add({
          user_id: 1,
          pay_type: 1,
          amount: 10,
          date: '2026-01-01',
          type_id: 1,
          type_name: '餐饮',
        });
        assert.strictEqual(inserted.book_id, 0);

        await ctx.service.bill.add({
          user_id: 1,
          book_id: 7,
          pay_type: 1,
          amount: 10,
          date: '2026-01-01',
          type_id: 1,
          type_name: '餐饮',
        });
        assert.strictEqual(inserted.book_id, 7);
      });

      it('moveBook() UPDATE 含 version+1 与 deleted_at IS NULL，回查活跃行', async () => {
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
              assert(sql.includes('deleted_at IS NULL'));
              return [{
                id: 2,
                user_id: 1,
                book_id: 7,
                pay_type: 1,
                amount: '10.00',
                date: '2026-01-02 00:00:00',
                type_id: 1,
                type_name: '餐饮',
              }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.moveBook(2, 1, 7);
        assert(capturedSql.includes('UPDATE bill SET book_id = ?, version = version + 1'));
        assert(capturedSql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        assert.deepStrictEqual(capturedParams, [ 7, 2, 1 ]);
        assert(result);
        assert.strictEqual(result.book_id, 7);
      });

      it('moveBook() affectedRows 0（已删行或不存在）返回 null', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });
        const missing = await ctx.service.bill.moveBook(999, 1, 0);
        assert.strictEqual(missing, null);
      });
    });

    describe('issue #30 软删除与回收站', () => {
      it('list() should filter deleted bills in all four SQL queries', async () => {
        const captured: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            if (sql.includes('COUNT(*)')) return [{ 'COUNT(*)': 0 }];
            if (sql.includes('SUM(amount)')) return [{ 'SUM(amount)': 0 }];
            return [];
          },
        });

        await ctx.service.bill.list({
          id: 1,
          start: '2026-01-01',
          end: '2026-12-31',
          pageNum: 1,
          pageSize: 10,
        });

        assert.strictEqual(captured.length, 4);
        for (const c of captured) {
          assert(c.sql.includes('deleted_at IS NULL'));
        }
        const main = captured.find(c => c.sql.includes('LEFT JOIN type'));
        assert(main);
        assert(main.sql.includes('b.deleted_at IS NULL'));
        assert(main.sql.includes('b.version'));
        assert.deepStrictEqual(main.params, [ 1, 0, '2026-01-01 00:00:00', '2026-12-31 23:59:59', 10, 0 ]);
        const nonMain = captured.filter(c => c !== main);
        for (const c of nonMain) {
          assert(c.sql.includes('deleted_at IS NULL'));
          assert(!c.sql.includes('b.deleted_at IS NULL'));
        }
      });

      it('typeBreakdown / getEarliestItemDate / getMonthList / queyBillByMonthly 均过滤 deleted_at IS NULL 且 params 不变', async () => {
        const captured: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            return [];
          },
        });

        await ctx.service.bill.typeBreakdown({ id: 1, book_id: 5, start: '2026-01-01', end: '2026-12-31' });
        await ctx.service.bill.getEarliestItemDate({ user_id: '1', type_id: '3', book_id: 5 });
        await ctx.service.bill.getMonthList({ user_id: '1', type_id: '3', book_id: 5 });
        await ctx.service.bill.queyBillByMonthly({ user_id: 1, book_id: 5, startMonth: '2026-01', endMonth: '2026-12' });

        assert.strictEqual(captured.length, 4);
        assert(captured.every(c => c.sql.includes('deleted_at IS NULL')));
        assert(captured[0].sql.includes('b.deleted_at IS NULL'));
        assert.deepStrictEqual(captured[0].params, [ 1, 5, '2026-01-01 00:00:00', '2026-12-31 23:59:59' ]);
        assert.deepStrictEqual(captured[1].params, [ '1', 5, 3 ]);
        assert.deepStrictEqual(captured[2].params, [ '1', 5, 3 ]);
        // params 原样透传：实现只对 10 位完整日期补时间后缀，'2026-01' 保持原值
        assert.deepStrictEqual(captured[3].params, [ 1, 5, '2026-01', '2026-12' ]);
      });

      it('restore() should restore tombstone and bump version', async () => {
        const queries: { sql: string; params: any[] }[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            queries.push({ sql, params });
            if (sql.includes('UPDATE bill')) return { affectedRows: 1 };
            if (sql.includes('SELECT')) {
              return [{ id: 7, user_id: 1, book_id: 0, pay_type: '1', amount: '20.00', date: '2026-12-01 12:00:00', type_id: 1, deleted_at: null, version: '5' }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.restore(7, 1);
        assert(result);
        assert.strictEqual(result.status, 'restored');
        if (result.status === 'restored') {
          assert.strictEqual(result.bill.version, 5);
          assert.strictEqual(result.bill.deleted_at, null);
        }
        const update = queries.find(q => q.sql.includes('UPDATE bill'));
        assert(update);
        assert(update.sql.includes('SET deleted_at = NULL, version = version + 1'));
        assert(update.sql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL AND deleted_at >= ?'));
        assert.deepStrictEqual(update.params, [ 7, 1, dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss') ]);
        assert.strictEqual(queries.filter(q => q.sql.includes('UPDATE bill')).length, 1);
      });

      it('restore() should return already_active without second UPDATE when bill is active', async () => {
        let updateCount = 0;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) {
              updateCount++;
              return { affectedRows: 0 };
            }
            if (sql.includes('SELECT')) return [{ id: 8, user_id: 1, deleted_at: null, version: 2 }];
            return [];
          },
        });

        const result = await ctx.service.bill.restore(8, 1);
        assert(result);
        assert.strictEqual(result.status, 'already_active');
        assert.strictEqual(updateCount, 1);
      });

      it('restore() should return expired when deleted_at older than 30 days', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            if (sql.includes('SELECT')) return [{ id: 9, user_id: 1, deleted_at: new Date(Date.now() - 40 * 24 * 3600 * 1000), version: 3 }];
            return [];
          },
        });

        const result = await ctx.service.bill.restore(9, 1);
        assert(result);
        assert.strictEqual(result.status, 'expired');
      });

      it('restore() should return not_found when bill missing', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE bill')) return { affectedRows: 0 };
            return [];
          },
        });
        const result = await ctx.service.bill.restore(999, 1);
        assert(result);
        assert.strictEqual(result.status, 'not_found');
      });

      it('trashList() should paginate 30-day window and include expire_at after purgeExpired', async () => {
        const queries: { sql: string; params: any[] }[] = [];
        const deletedAt = dayjs().subtract(1, 'day').format('YYYY-MM-DD HH:mm:ss');
        const expireAt = dayjs().subtract(1, 'day').add(30, 'day')
          .format('YYYY-MM-DD HH:mm:ss');
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            queries.push({ sql, params });
            if (sql.includes('DELETE FROM bill')) return { affectedRows: 2 };
            if (sql.includes('COUNT(*)')) return [{ total: 25 }];
            if (sql.includes('FROM bill b')) {
              return [{
                id: 101,
                book_id: 3,
                pay_type: '1',
                amount: '25.50',
                date: '2026-12-01 12:00:00',
                type_id: 2,
                type_name: '餐饮',
                remark: '午餐',
                client_local_id: 'local-abc',
                version: '2',
                deleted_at: deletedAt,
                expire_at: expireAt,
              }];
            }
            return [];
          },
        });

        const result = await ctx.service.bill.trashList({ id: 1, book_id: 3, pageNum: 2, pageSize: 20 });
        assert(result);
        assert.strictEqual(result.total, 25);
        assert.strictEqual(result.list.length, 1);
        assert.strictEqual(result.list[0].pay_type, 1);
        assert.strictEqual(result.list[0].amount, 25.5);
        assert.strictEqual(result.list[0].version, 2);
        assert.strictEqual(result.list[0].expire_at, expireAt);

        const cutoff = dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss');
        assert(queries[0].sql.includes('DELETE FROM bill WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?'));
        assert.deepStrictEqual(queries[0].params, [ 1, cutoff ]);

        const listCall = queries.find(q => q.sql.includes('ORDER BY'));
        assert(listCall);
        assert(listCall.sql.includes('deleted_at IS NOT NULL'));
        assert(listCall.sql.includes('deleted_at >= ?'));
        assert(listCall.sql.includes('DATE_FORMAT(b.deleted_at'));
        assert(listCall.sql.includes('expire_at'));
        assert(listCall.sql.includes('ORDER BY b.deleted_at DESC, b.id DESC'));
        assert(listCall.sql.includes('LIMIT ? OFFSET ?'));
        assert.deepStrictEqual(listCall.params, [ 1, 3, cutoff, 20, 20 ]);
      });

      it('trashList() 在 purgeExpired 失败时不阻断列表查询', async () => {
        const queries: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            queries.push(sql);
            if (sql.includes('DELETE FROM bill')) throw new Error('purge failed');
            if (sql.includes('COUNT(*)')) return [{ total: 0 }];
            return [];
          },
        });

        const result = await ctx.service.bill.trashList({ id: 1 });
        assert(result);
        assert.strictEqual(result.total, 0);
        assert.deepStrictEqual(result.list, []);
        assert(queries.some(sql => sql.includes('COUNT(*)')));
      });

      it('purgeExpired() 删除过期墓碑返回 affectedRows，异常时记日志返回 0', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return { affectedRows: 4 };
          },
        });
        const deleted = await ctx.service.bill.purgeExpired(9);
        assert.strictEqual(deleted, 4);
        assert(capturedSql.includes('DELETE FROM bill WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?'));
        assert.deepStrictEqual(capturedParams, [ 9, dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss') ]);

        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db error');
          },
        });
        assert.strictEqual(await ctx.service.bill.purgeExpired(9), 0);
      });

      it('purge() should only delete bills in trash', async () => {
        // purged
        let deleteSql = '';
        let deleteParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.startsWith('DELETE') || sql.trim().startsWith('DELETE')) {
              deleteSql = sql;
              deleteParams = params;
              return { affectedRows: 1 };
            }
            return [];
          },
        });
        const purged = await ctx.service.bill.purge(10, 1);
        assert.deepStrictEqual(purged, { status: 'purged' });
        assert(deleteSql.includes('DELETE FROM bill WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL'));
        assert.deepStrictEqual(deleteParams, [ 10, 1 ]);

        // not_in_trash（活跃行）
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.trim().startsWith('DELETE')) return { affectedRows: 0 };
            return [{ id: 10, deleted_at: null }];
          },
        });
        assert.deepStrictEqual(await ctx.service.bill.purge(10, 1), { status: 'not_in_trash' });

        // not_found（无行）
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.trim().startsWith('DELETE')) return { affectedRows: 0 };
            return [];
          },
        });
        assert.deepStrictEqual(await ctx.service.bill.purge(10, 1), { status: 'not_found' });
      });

      it('findByClientLocalId() 默认过滤墓碑，includeDeleted=true 可查到墓碑', async () => {
        const sqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            sqls.push(sql);
            if (sql.includes('deleted_at IS NULL')) return [];
            return [{ id: 11, user_id: 1, client_local_id: 'loc-del', deleted_at: '2026-12-20 09:30:00', version: '1', pay_type: 1, amount: '5' }];
          },
        });

        const active = await ctx.service.bill.findByClientLocalId(1, 'loc-del');
        assert.strictEqual(active, null);
        assert(sqls[0].includes('deleted_at IS NULL'));

        const tombstone = await ctx.service.bill.findByClientLocalId(1, 'loc-del', true);
        assert(tombstone);
        assert.strictEqual(tombstone.deleted_at, '2026-12-20 09:30:00');
        assert(!sqls[1].includes('deleted_at IS NULL'));
      });

      it('findRecurring() should ignore deleted rows unless includeDeleted', async () => {
        const sqls: string[] = [];
        mock(app, 'mysql', {
          query: async (sql: string) => {
            sqls.push(sql);
            if (sql.includes('deleted_at IS NULL')) return [];
            return [{ id: 12, user_id: 1, deleted_at: '2026-12-20 09:30:00', version: 2, pay_type: 1, amount: '10' }];
          },
        });

        const active = await ctx.service.bill.findRecurring(1, 'cfg-1', '2026-12-01', 0);
        assert.strictEqual(active, null);
        assert(sqls[0].includes('deleted_at IS NULL'));

        const tombstone = await ctx.service.bill.findRecurring(1, 'cfg-1', '2026-12-01', 0, true);
        assert(tombstone);
        assert.strictEqual(tombstone.id, 12);
        assert(!sqls[1].includes('deleted_at IS NULL'));
      });

      it('add() should return tombstone on ER_DUP_ENTRY client_local_id conflict and omit deleted_at/version on insert', async () => {
        let insertPayload: any = null;
        let lookupIncludeDeleted = false;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('client_local_id = ?')) {
              if (sql.includes('deleted_at IS NULL')) return [];
              lookupIncludeDeleted = true;
              return [{ id: 20, user_id: 1, deleted_at: '2026-12-20 09:30:00', version: 1, pay_type: 1, amount: '10' }];
            }
            return undefined;
          },
          insert: async (_table: string, row: any) => {
            insertPayload = row;
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });

        const result = await ctx.service.bill.add({
          user_id: 1,
          pay_type: 1,
          amount: 10,
          date: '2026-12-01 12:00:00',
          type_id: 1,
          client_local_id: 'loc-tomb',
          deleted_at: '2026-01-01 00:00:00',
          version: 5,
        } as any);

        assert(result);
        assert.strictEqual(result.id, 20);
        assert.strictEqual(result.deleted_at, '2026-12-20 09:30:00');
        assert(lookupIncludeDeleted);
        assert(!('deleted_at' in insertPayload));
        assert(!('version' in insertPayload));
      });

      it('add() ER_DUP_ENTRY 周期墓碑冲突返回墓碑，并发活跃冲突仍返回活跃行', async () => {
        // 周期墓碑冲突
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('recurring_cfg_id = ?')) {
              if (sql.includes('deleted_at IS NULL')) return [];
              return [{ id: 21, user_id: 1, deleted_at: '2026-12-20 09:30:00', version: 1, pay_type: 1, amount: '100' }];
            }
            return undefined;
          },
          insert: async () => {
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });

        const tomb = await ctx.service.bill.add({
          user_id: 1,
          pay_type: 1,
          amount: 100,
          date: '2026-12-01 12:00:00',
          type_id: 1,
          recurring_cfg_id: 'cfg-tomb',
          recurring_due_date: '2026-12-01',
        });
        assert(tomb);
        assert.strictEqual(tomb.id, 21);
        assert(tomb.deleted_at);

        // 并发活跃冲突：includeDeleted=true 回查也返回活跃行
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('recurring_cfg_id = ?')) {
              return [{ id: 22, user_id: 1, deleted_at: null, version: 0, pay_type: 1, amount: '100' }];
            }
            return undefined;
          },
          insert: async () => {
            const err: any = new Error('Duplicate entry');
            err.code = 'ER_DUP_ENTRY';
            throw err;
          },
        });
        const active = await ctx.service.bill.add({
          user_id: 1,
          pay_type: 1,
          amount: 100,
          date: '2026-12-01 12:00:00',
          type_id: 1,
          recurring_cfg_id: 'cfg-race',
          recurring_due_date: '2026-12-01',
        });
        assert(active);
        assert.strictEqual(active.id, 22);
        assert(!active.deleted_at);
      });
    });

    describe('normalizePayType() / normalizeAmount()', () => {
      it('normalizePayType should accept number, numeric string and whitespace string', () => {
        assert.strictEqual(normalizePayType(1), 1);
        assert.strictEqual(normalizePayType(2), 2);
        assert.strictEqual(normalizePayType('1'), 1);
        assert.strictEqual(normalizePayType('2'), 2);
        assert.strictEqual(normalizePayType(' 1'), 1);
        assert.strictEqual(normalizePayType('1.0'), 1);
      });

      it('normalizePayType should return 0 for invalid values', () => {
        assert.strictEqual(normalizePayType(null), 0);
        assert.strictEqual(normalizePayType(undefined), 0);
        assert.strictEqual(normalizePayType(''), 0);
        assert.strictEqual(normalizePayType('abc'), 0);
        assert.strictEqual(normalizePayType('1.5'), 0);
        assert.strictEqual(normalizePayType(3), 0);
      });

      it('normalizeAmount should return finite numbers and zero for invalid values', () => {
        assert.strictEqual(normalizeAmount(123.45), 123.45);
        assert.strictEqual(normalizeAmount('123.45'), 123.45);
        assert.strictEqual(normalizeAmount('1.5'), 1.5);
        assert.strictEqual(normalizeAmount(null), 0);
        assert.strictEqual(normalizeAmount(undefined), 0);
        assert.strictEqual(normalizeAmount(''), 0);
        assert.strictEqual(normalizeAmount('abc'), 0);
        assert.strictEqual(normalizeAmount(Infinity), 0);
      });
    });

    describe('issue #31 导入冲突与导出', () => {
      it('findActiveBillsInRange() 查询活跃账单并归一化类型', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [
              { id: '5', book_id: '2', pay_type: '1', amount: '100.00', date: '2026-03-18 12:00:00', type_name: '餐饮' },
            ];
          },
        });

        const rows = await ctx.service.bill.findActiveBillsInRange({
          user_id: 1,
          book_id: 2,
          startDate: '2026-03-01',
          endDate: '2026-03-31',
        });

        assert(rows && rows.length === 1);
        assert.strictEqual(rows[0].id, 5);
        assert.strictEqual(rows[0].book_id, 2);
        assert.strictEqual(rows[0].amount, 100);
        assert.strictEqual(rows[0].pay_type, 1);
        assert.strictEqual(rows[0].type_name, '餐饮');
        assert(capturedSql.includes('b.deleted_at IS NULL'));
        assert(capturedSql.includes('b.date BETWEEN ? AND ?'));
        assert.deepStrictEqual(capturedParams, [ 1, 2, '2026-03-01 00:00:00', '2026-03-31 23:59:59' ]);
      });

      it('findActiveBillsInRange() 数据库异常返回 null', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db down');
          },
        });
        const rows = await ctx.service.bill.findActiveBillsInRange({
          user_id: 1,
          startDate: '2026-03-01',
          endDate: '2026-03-31',
        });
        assert.strictEqual(rows, null);
      });

      it('overwriteBills() 按 id + user_id 覆盖并递增 version', async () => {
        const captured: Array<{ sql: string; params: any[] }> = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            captured.push({ sql, params });
            return { affectedRows: 1 };
          },
        });

        const result = await ctx.service.bill.overwriteBills(1, [
          { id: 9, type_id: 3, type_name: '餐饮', date: '2026-03-18 12:00:00', remark: '新备注' },
        ]);

        assert.strictEqual(result, 1);
        assert.strictEqual(captured.length, 1);
        assert(captured[0].sql.includes('version = version + 1'));
        assert(captured[0].sql.includes('WHERE id = ? AND user_id = ? AND deleted_at IS NULL'));
        assert.deepStrictEqual(captured[0].params, [ 3, '餐饮', '2026-03-18 12:00:00', '新备注', 9, 1 ]);
      });

      it('overwriteBills() 空列表不查询且异常返回 Error', async () => {
        let called = false;
        mock(app, 'mysql', {
          query: async () => {
            called = true;
            throw new Error('db down');
          },
        });
        const empty = await ctx.service.bill.overwriteBills(1, []);
        assert.strictEqual(empty, 0);
        assert.strictEqual(called, false);

        const failed = await ctx.service.bill.overwriteBills(1, [
          { id: 9, type_id: 3, type_name: '餐饮', date: '2026-03-18 12:00:00', remark: '' },
        ]);
        assert(failed instanceof Error);
      });

      it('exportList() 支持时间范围/账本/分类/limit 过滤并归一化输出', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [
              { id: 1, book_id: 0, pay_type: '2', amount: '88.50', date: '2026-03-01 12:00:00', type_id: '2', type_name: '工资', remark: '' },
            ];
          },
        });

        const rows = await ctx.service.bill.exportList({
          user_id: 1,
          book_id: 0,
          start: '2026-03-01',
          end: '2026-03-31',
          type_id: 2,
          limit: 101,
        });

        assert(rows && rows.length === 1);
        assert.strictEqual(rows[0].pay_type, 2);
        assert.strictEqual(rows[0].amount, 88.5);
        assert(capturedSql.includes('b.deleted_at IS NULL'));
        assert(capturedSql.includes('b.date >= ?'));
        assert(capturedSql.includes('b.date <= ?'));
        assert(capturedSql.includes('b.type_id = ?'));
        assert(capturedSql.includes('LIMIT ?'));
        assert.deepStrictEqual(capturedParams, [ 1, 0, '2026-03-01 00:00:00', '2026-03-31 23:59:59', 2, 101 ]);
      });

      it('exportList() 无范围时不加日期条件，异常返回 null', async () => {
        let capturedSql = '';
        mock(app, 'mysql', {
          query: async (sql: string) => {
            capturedSql = sql;
            return [];
          },
        });
        const empty = await ctx.service.bill.exportList({ user_id: 1 });
        assert(Array.isArray(empty) && empty.length === 0);
        assert(!capturedSql.includes('b.date >='));
        assert(!capturedSql.includes('LIMIT ?'));

        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db down');
          },
        });
        const failed = await ctx.service.bill.exportList({ user_id: 1 });
        assert.strictEqual(failed, null);
      });
    });
  });
});
