import { Service } from 'egg';
import { Bill, MysqlResult } from '../types';

interface ListParams {
  id: number;
  book_id?: number;
  orderBy?: string;
  start: string;
  end: string;
  pageNum?: number;
  pageSize?: number;
  isAll?: boolean;
  type_id?: string | number;
}

interface MonthlyQueryParams {
  user_id: number;
  book_id?: number;
  startMonth: string;
  endMonth: string;
}

interface BillListResult {
  result: Bill[];
  total: { 'COUNT(*)': number }[];
  // SUM(amount) 在 mysql2 下可能返回字符串或 null，出口统一归一化为 number
  expenseTotal: { 'SUM(amount)': number }[];
  incomeTotal: { 'SUM(amount)': number }[];
}

interface TypeBreakdownParams {
  id: number;
  book_id?: number;
  start: string;
  end: string;
}

export interface TypeBreakdownItem {
  type_id: number;
  type_name: string;
  pay_type: number;
  amount: number;
}

// pay_type 归一化：仅接受 1（支出）/ 2（收入），其余一律返回 0
export function normalizePayType(v: unknown): number {
  const n = Number(v);
  return (n === 1 || n === 2) ? n : 0;
}

// 金额归一化：DECIMAL / SUM 聚合可能返回字符串或 null，统一转为有限 number
export function normalizeAmount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// 账单行出口归一化：统一 pay_type / amount 运行时类型
function normalizeBillRow(row: Bill | null): Bill | null {
  if (!row) return null;
  return {
    ...row,
    pay_type: normalizePayType(row.pay_type),
    amount: normalizeAmount(row.amount),
  };
}

export default class BillService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 获取账单列表
  async list({
    id,
    book_id = 0,
    orderBy = 'DESC',
    start,
    end,
    pageNum = 1,
    pageSize = 10,
    isAll = false,
    type_id = '',
  }: ListParams): Promise<BillListResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;

    // 验证 orderBy（白名单）
    const validOrderBy = [ 'ASC', 'DESC' ];
    const safeOrderBy = validOrderBy.includes(orderBy) ? orderBy : 'DESC';

    // 验证数字参数
    const safePageNum = parseInt(String(pageNum)) || 1;
    const safePageSize = parseInt(String(pageSize)) || 10;
    const safeTypeId = parseInt(String(type_id)) || 0;

    // 构建 WHERE 条件
    const whereConditions = [ 'user_id = ?', 'book_id = ?' ];
    const params: (string | number)[] = [ id, safeBookId ];

    if (safeTypeId) {
      whereConditions.push('type_id = ?');
      params.push(safeTypeId);
    }

    const startStr = start.length === 10 ? `${start} 00:00:00` : start;
    const endStr = end.length === 10 ? `${end} 23:59:59` : end;

    whereConditions.push('date BETWEEN ? AND ?');
    params.push(startStr, endStr);

    // 构建主查询 SQL（LEFT JOIN type 取当前分类名，快照 type_name 仅作兜底）
    const mainWhereConditions = whereConditions.map(condition => `b.${condition}`);
    let sql = `
      SELECT b.id, b.book_id, b.pay_type, b.amount, DATE_FORMAT(b.date, '%Y-%m-%d %H:%i:%s') AS date, b.type_id,
             COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name, b.remark
      FROM bill b
      LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
      WHERE ${mainWhereConditions.join(' AND ')}
      ORDER BY b.date ${safeOrderBy}, b.id DESC
    `;

    if (!isAll) {
      sql += ' LIMIT ? OFFSET ?';
      params.push(safePageSize, (safePageNum - 1) * safePageSize);
    }

    // 构建总数查询 SQL
    const baseParams = isAll ? params : params.slice(0, -2);
    const totalSql = `
      SELECT COUNT(*) FROM bill
      WHERE ${whereConditions.join(' AND ')}
    `;
    const totalParams = baseParams;

    // 构建支出总额查询 SQL
    const expenseParams = [ ...baseParams, 1 ];
    const expenseSql = `
      SELECT SUM(amount) FROM bill
      WHERE ${whereConditions.join(' AND ')} AND pay_type = ?
    `;

    // 构建收入总额查询 SQL
    const incomeParams = [ ...baseParams, 2 ];
    const inComeSql = `
      SELECT SUM(amount) FROM bill
      WHERE ${whereConditions.join(' AND ')} AND pay_type = ?
    `;

    try {
      // 四条 SQL 无数据依赖，并行发出减少串行往返；任一失败整体失败（与原串行行为一致）
      const [ result, total, expenseTotal, incomeTotal ] = await Promise.all([
        app.mysql.query<Bill[]>(sql, params),
        app.mysql.query<{ 'COUNT(*)': number }[]>(totalSql, totalParams),
        app.mysql.query<{ 'SUM(amount)': number }[]>(expenseSql, expenseParams),
        app.mysql.query<{ 'SUM(amount)': number }[]>(inComeSql, incomeParams),
      ]);
      const normalizedResult = result.map((row: any) => ({
        ...row,
        pay_type: normalizePayType(row.pay_type),
        amount: normalizeAmount(row.amount),
      }));
      const normalizedExpenseTotal = expenseTotal.map((row: any) => ({
        ...row,
        'SUM(amount)': normalizeAmount(row['SUM(amount)']),
      }));
      const normalizedIncomeTotal = incomeTotal.map((row: any) => ({
        ...row,
        'SUM(amount)': normalizeAmount(row['SUM(amount)']),
      }));
      return {
        result: normalizedResult,
        total,
        expenseTotal: normalizedExpenseTotal,
        incomeTotal: normalizedIncomeTotal,
      };
    } catch (error: any) {
      this.logger.error('Service - Bill - list - Error:', error.message);
      return null;
    }
  }

  // 按分类与收支类型聚合金额（/api/bill/data 收支构成），聚合下推到 SQL，按金额降序
  async typeBreakdown({ id, book_id = 0, start, end }: TypeBreakdownParams): Promise<TypeBreakdownItem[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    const startStr = start.length === 10 ? `${start} 00:00:00` : start;
    const endStr = end.length === 10 ? `${end} 23:59:59` : end;
    try {
      const sql = `
        SELECT b.type_id,
               COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name,
               b.pay_type,
               SUM(b.amount) AS amount
        FROM bill b
        LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
        WHERE b.user_id = ? AND b.book_id = ? AND b.date BETWEEN ? AND ?
        GROUP BY b.type_id, type_name, b.pay_type
        ORDER BY amount DESC
      `;
      const result = await app.mysql.query(sql, [ id, safeBookId, startStr, endStr ]);
      return result.map((row: any) => ({
        type_id: row.type_id,
        type_name: row.type_name,
        pay_type: normalizePayType(row.pay_type),
        amount: normalizeAmount(row.amount),
      }));
    } catch (error: any) {
      this.logger.error('Service - Bill - typeBreakdown - Error:', error.message);
      return null;
    }
  }

  async getEarliestItemDate({
    type_id = '',
    user_id = '',
    book_id = 0,
  }: {
    type_id?: string;
    user_id?: string;
    book_id?: number;
  }): Promise<any[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      let sql = "SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') as EarliestDate FROM bill WHERE user_id = ? AND book_id = ?";
      const params: (string | number)[] = [ user_id, safeBookId ];

      if (type_id) {
        sql += ' AND type_id = ?';
        params.push(parseInt(type_id));
      }

      const result = await app.mysql.query(sql, params);
      return result;
    } catch (error: any) {
      this.logger.error('Service - Bill - getEarliestItemDate - Error:', error.message);
      return null;
    }
  }

  async getMonthList({
    type_id = '',
    user_id = '',
    book_id = 0,
  }: {
    type_id?: string;
    user_id?: string;
    book_id?: number;
  }): Promise<string[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      let sql = 'SELECT DISTINCT YEAR(date) as year, MONTH(date) as month FROM bill WHERE user_id = ? AND book_id = ?';
      const params: (string | number)[] = [ user_id, safeBookId ];

      if (type_id) {
        sql += ' AND type_id = ?';
        params.push(parseInt(type_id));
      }

      sql += ' ORDER BY year, month';

      const result = await app.mysql.query(sql, params);
      const monthList = result.map((item: any) => `${item.year}/${String(item.month).padStart(2, '0')}`);
      return monthList;
    } catch (error: any) {
      this.logger.error('Service - Bill - getMonthList - Error:', error.message);
      return null;
    }
  }

  async add(params: Bill): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(params.book_id) || 0;
    try {
      await app.mysql.query('SET NAMES utf8mb4');
      // 普通账单幂等：client_local_id 非空时先查重，命中直接返回已存在账单（不新增）
      if (params.client_local_id) {
        const existing = await this.findByClientLocalId(params.user_id, params.client_local_id);
        if (existing) return normalizeBillRow(existing);
      }
      // 仅非空时才写入 client_local_id，空/undefined 时保持历史行为
      const insertParams: Bill = { ...params, book_id: safeBookId };
      if (!insertParams.client_local_id) {
        delete insertParams.client_local_id;
      }
      const result = await app.mysql.insert('bill', insertParams);
      if (result && result.insertId) {
        const bill = await app.mysql.get('bill', { id: result.insertId, user_id: params.user_id });
        return normalizeBillRow(bill as Bill | null);
      }
      return null;
    } catch (error: any) {
      // client_local_id 唯一键冲突（并发重复提交）：回查并返回已存在账单，实现幂等
      if (error.code === 'ER_DUP_ENTRY' && params.client_local_id) {
        const existing = await this.findByClientLocalId(params.user_id, params.client_local_id);
        return normalizeBillRow(existing);
      }
      // 周期账单唯一键冲突（并发重复提交）：返回已存在的账单，实现幂等
      if (error.code === 'ER_DUP_ENTRY' && params.recurring_cfg_id && params.recurring_due_date) {
        const existing = await this.findRecurring(params.user_id, params.recurring_cfg_id, params.recurring_due_date, safeBookId);
        return normalizeBillRow(existing);
      }
      this.logger.error('Service - Bill - add - Error:', error.message);
      return null;
    }
  }

  // 按 (用户, client_local_id) 查重，用于普通账单新增幂等
  async findByClientLocalId(user_id: string | number, client_local_id: string): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const sql = `
        SELECT * FROM bill
        WHERE user_id = ? AND client_local_id = ?
        LIMIT 1
      `;
      const result = await app.mysql.query(sql, [ user_id, client_local_id ]);
      return result && result.length > 0 ? normalizeBillRow(result[0] as Bill) : null;
    } catch (error: any) {
      this.logger.error('Service - Bill - findByClientLocalId - Error:', error.message);
      return null;
    }
  }

  // 按 (用户, 账本, 周期配置 id, 账期) 查重，用于周期账单幂等生成
  async findRecurring(
    user_id: string | number,
    recurring_cfg_id: string,
    recurring_due_date: string,
    book_id = 0
  ): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const sql = `
        SELECT * FROM bill
        WHERE user_id = ? AND book_id = ? AND recurring_cfg_id = ? AND recurring_due_date = ?
        LIMIT 1
      `;
      const result = await app.mysql.query(sql, [ user_id, safeBookId, recurring_cfg_id, recurring_due_date ]);
      return result && result.length > 0 ? normalizeBillRow(result[0] as Bill) : null;
    } catch (error: any) {
      this.logger.error('Service - Bill - findRecurring - Error:', error.message);
      return null;
    }
  }

  async batchAdd(params: Bill[]): Promise<MysqlResult | Error> {
    if (!this.checkDatabase()) return new Error('Database is disabled');
    const { app } = this;
    try {
      await app.mysql.query('SET NAMES utf8mb4');
      const result = await app.mysql.insert('bill', params);
      return result;
    } catch (error: any) {
      this.logger.error('Service - Bill - batchAdd - Error:', error.message);
      return new Error('批量添加账单失败');
    }
  }

  async detail(id: number, user_id: number): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.get('bill', { id, user_id });
      return normalizeBillRow(result as Bill | null);
    } catch (error: any) {
      this.logger.error('Service - Bill - detail - Error:', error.message);
      return null;
    }
  }

  async update(params: Bill): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const updateRow: Partial<Bill> = {};
      if (params.amount !== undefined) updateRow.amount = params.amount;
      if (params.type_id !== undefined) updateRow.type_id = params.type_id;
      if (params.type_name !== undefined) updateRow.type_name = params.type_name;
      if (params.date !== undefined) updateRow.date = params.date;
      if (params.pay_type !== undefined) updateRow.pay_type = params.pay_type;
      if (params.remark !== undefined) updateRow.remark = params.remark;
      if (params.create_time !== undefined) updateRow.create_time = params.create_time;
      if (params.recurring_cfg_id !== undefined) {
        updateRow.recurring_cfg_id = params.recurring_cfg_id;
      }
      if (params.recurring_due_date !== undefined) {
        updateRow.recurring_due_date = params.recurring_due_date;
      }
      const result = await app.mysql.update(
        'bill',
        updateRow,
        {
          where: {
            id: params.id,
            user_id: params.user_id,
          },
        }
      );
      if (result.affectedRows === 0) return null;
      const bill = await app.mysql.get('bill', { id: params.id, user_id: params.user_id });
      return normalizeBillRow(bill as Bill | null);
    } catch (error: any) {
      this.logger.error('Service - Bill - update - Error:', error.message);
      // 数据库异常向上抛，由 controller 统一回 500；仅 affectedRows === 0 才返回 null（404）
      throw error;
    }
  }

  async delete(id: number, user_id: number): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.delete('bill', {
        id,
        user_id,
      });
      return result;
    } catch (error: any) {
      this.logger.error('Service - Bill - delete - Error:', error.message);
      // 数据库异常向上抛，由 controller 统一回 500；仅 affectedRows === 0 由 controller 回 404
      throw error;
    }
  }

  async queyBillByMonthly({
    user_id,
    book_id = 0,
    startMonth,
    endMonth,
  }: MonthlyQueryParams): Promise<any[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const startStr = startMonth.length === 10 ? `${startMonth} 00:00:00` : startMonth;
      const endStr = endMonth.length === 10 ? `${endMonth} 23:59:59` : endMonth;

      const sql = `
        SELECT
          DATE_FORMAT(date, '%Y-%m') AS month,
          SUM(amount) AS total_expense
        FROM bill
        WHERE
          user_id = ?
          AND book_id = ?
          AND pay_type = 1
          AND date BETWEEN ? AND ?
        GROUP BY month
        ORDER BY month
      `;
      const result = await app.mysql.query(sql, [ user_id, safeBookId, startStr, endStr ]);
      return result.map((row: any) => ({
        ...row,
        total_expense: normalizeAmount(row.total_expense),
      }));
    } catch (error: any) {
      this.logger.error('Service - Bill - queyBillByMonthly - Error:', error.message);
      return null;
    }
  }

  // 账单移动账本（不支持修改 user_id/id）
  async moveBook(id: number, user_id: number, book_id: number): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const result = await app.mysql.update('bill', { book_id: safeBookId }, { where: { id, user_id } });
      if (result.affectedRows === 0) return null;
      const bill = await app.mysql.get('bill', { id, user_id });
      return normalizeBillRow(bill as Bill | null);
    } catch (error: any) {
      this.logger.error('Service - Bill - moveBook - Error:', error.message);
      throw error;
    }
  }
}
