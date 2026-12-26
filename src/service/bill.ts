import { Service } from 'egg';
import dayjs from 'dayjs';
import { Bill, MysqlResult } from '../types';
import { formatBillDateTime } from '../utils/billDate';

// 回收站保留天数：超过该天数的墓碑由 trashList/delete 惰性清除（purgeExpired）
export const TRASH_RETENTION_DAYS = 30;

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
  // amount 列已迁移为 DECIMAL(14,2)（#37），但 mysql2 默认将 DECIMAL / SUM(amount) 返回字符串或 null，出口统一归一化为 number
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

export interface ConflictBillRow {
  id: number;
  book_id: number;
  date: string;
  amount: number;
  pay_type: number;
  type_name: string;
  remark?: string;
}

export interface OverwriteBillItem {
  id: number;
  type_id: number;
  type_name: string;
  date: string;
  remark: string;
}

export interface ExportListParams {
  user_id: number;
  book_id?: number;
  start?: string;
  end?: string;
  type_id?: number;
  limit?: number;
}

export interface TrashListParams {
  id: number; // user_id（沿用 list 的命名习惯）
  book_id?: number;
  pageNum?: number;
  pageSize?: number;
}

export interface TrashListResult {
  list: (Bill & { expire_at?: string })[];
  total: number;
}

export interface TombstoneResult {
  id: number;
  book_id?: number;
  deleted_at: string | null;
  version: number;
  client_local_id?: string;
  alreadyDeleted?: boolean;
}

export type RestoreResult =
  | { status: 'restored' | 'already_active'; bill: Bill }
  | { status: 'not_found' }
  | { status: 'expired' };

export type PurgeResult =
  | { status: 'purged' }
  | { status: 'not_found' }
  | { status: 'not_in_trash' };

// pay_type 归一化：bill.pay_type 已迁移为 TINYINT（#37），此处保留作为脏值/兼容兜底：仅接受 1（支出）/ 2（收入），其余返回 0
export function normalizePayType(v: unknown): number {
  const n = Number(v);
  return (n === 1 || n === 2) ? n : 0;
}

// 金额归一化：bill.amount 已迁移为 DECIMAL(14,2)（#37），但 mysql2 默认将 DECIMAL / SUM 聚合返回为字符串或 null，统一转为有限 number
export function normalizeAmount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// 账单行出口归一化：统一 pay_type / amount / version 运行时类型，并格式化 Date 类型的 deleted_at
function normalizeBillRow(row: Bill | null): Bill | null {
  if (!row) return null;
  const normalized: Bill = {
    ...row,
    pay_type: normalizePayType(row.pay_type),
    amount: normalizeAmount(row.amount),
  };
  if (row.version !== undefined) {
    normalized.version = Number(row.version) || 0;
  }
  const rawDeletedAt = (row as any).deleted_at;
  if (rawDeletedAt instanceof Date) {
    normalized.deleted_at = formatBillDateTime(rawDeletedAt);
  }
  return normalized;
}

function toTombstoneResult(row: any, alreadyDeleted = false): TombstoneResult {
  return {
    id: row.id,
    book_id: row.book_id,
    deleted_at: row.deleted_at != null ? formatBillDateTime(row.deleted_at) : null,
    version: Number(row.version) || 0,
    ...(row.client_local_id !== undefined && row.client_local_id !== null
      ? { client_local_id: row.client_local_id }
      : {}),
    ...(alreadyDeleted ? { alreadyDeleted: true } : {}),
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

    // 构建 WHERE 条件（统一排除回收站墓碑，墓碑仅由回收站接口/墓碑回包可见）
    const whereConditions = [ 'user_id = ?', 'book_id = ?', 'deleted_at IS NULL' ];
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
             COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name, b.remark, b.version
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
        ...(row.version !== undefined ? { version: Number(row.version) || 0 } : {}),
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
        WHERE b.user_id = ? AND b.book_id = ? AND b.date BETWEEN ? AND ? AND b.deleted_at IS NULL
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
      let sql = "SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') as EarliestDate FROM bill WHERE user_id = ? AND book_id = ? AND deleted_at IS NULL";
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
      let sql = 'SELECT DISTINCT YEAR(date) as year, MONTH(date) as month FROM bill WHERE user_id = ? AND book_id = ? AND deleted_at IS NULL';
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
      // 仅非空时才写入 client_local_id，空/undefined 时保持历史行为；deleted_at/version 由列默认值落库
      const insertParams: Bill = { ...params, book_id: safeBookId };
      if (!insertParams.client_local_id) {
        delete insertParams.client_local_id;
      }
      delete insertParams.deleted_at;
      delete insertParams.version;
      const result = await app.mysql.insert('bill', insertParams);
      if (result && result.insertId) {
        const bill = await app.mysql.get('bill', { id: result.insertId, user_id: params.user_id, deleted_at: null });
        return normalizeBillRow(bill as Bill | null);
      }
      return null;
    } catch (error: any) {
      // client_local_id 唯一键冲突：回查（含墓碑）区分并发重复与已删墓碑冲突
      if (error.code === 'ER_DUP_ENTRY' && params.client_local_id) {
        const existing = await this.findByClientLocalId(params.user_id, params.client_local_id, true);
        return normalizeBillRow(existing);
      }
      // 周期账单唯一键冲突：回查（含墓碑）区分并发重复与已删墓碑冲突
      if (error.code === 'ER_DUP_ENTRY' && params.recurring_cfg_id && params.recurring_due_date) {
        const existing = await this.findRecurring(params.user_id, params.recurring_cfg_id, params.recurring_due_date, safeBookId, true);
        return normalizeBillRow(existing);
      }
      this.logger.error('Service - Bill - add - Error:', error.message);
      return null;
    }
  }

  // 按 (用户, client_local_id) 查重，用于普通账单新增幂等；includeDeleted=true 时用于墓碑冲突诊断
  async findByClientLocalId(user_id: string | number, client_local_id: string, includeDeleted = false): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const deletedFilter = includeDeleted ? '' : ' AND deleted_at IS NULL';
      const sql = `
        SELECT * FROM bill
        WHERE user_id = ? AND client_local_id = ?${deletedFilter}
        LIMIT 1
      `;
      const result = await app.mysql.query(sql, [ user_id, client_local_id ]);
      return result && result.length > 0 ? normalizeBillRow(result[0] as Bill) : null;
    } catch (error: any) {
      this.logger.error('Service - Bill - findByClientLocalId - Error:', error.message);
      return null;
    }
  }

  // 按 (用户, 账本, 周期配置 id, 账期) 查重，用于周期账单幂等生成；includeDeleted=true 时用于墓碑冲突诊断
  async findRecurring(
    user_id: string | number,
    recurring_cfg_id: string,
    recurring_due_date: string,
    book_id = 0,
    includeDeleted = false
  ): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const deletedFilter = includeDeleted ? '' : ' AND deleted_at IS NULL';
      const sql = `
        SELECT * FROM bill
        WHERE user_id = ? AND book_id = ? AND recurring_cfg_id = ? AND recurring_due_date = ?${deletedFilter}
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

  // 导入冲突检测：查询指定账本/日期范围内的活跃账单
  async findActiveBillsInRange({
    user_id,
    book_id = 0,
    startDate,
    endDate,
  }: {
    user_id: number;
    book_id?: number;
    startDate: string;
    endDate: string;
  }): Promise<ConflictBillRow[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const sql = `
        SELECT b.id, b.book_id, b.pay_type, b.amount,
               DATE_FORMAT(b.date, '%Y-%m-%d %H:%i:%s') AS date,
               COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name
        FROM bill b
        LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
        WHERE b.user_id = ? AND b.book_id = ? AND b.deleted_at IS NULL AND b.date BETWEEN ? AND ?
        ORDER BY b.id ASC
      `;
      const rows = await app.mysql.query(sql, [
        user_id,
        safeBookId,
        `${startDate} 00:00:00`,
        `${endDate} 23:59:59`,
      ]);
      return (rows || []).map((row: any) => ({
        id: Number(row.id),
        book_id: Number(row.book_id) || 0,
        date: formatBillDateTime(row.date),
        amount: normalizeAmount(row.amount),
        pay_type: normalizePayType(row.pay_type),
        type_name: String(row.type_name || ''),
        remark: row.remark,
      }));
    } catch (error: any) {
      this.logger.error('Service - Bill - findActiveBillsInRange - Error:', error.message);
      return null;
    }
  }

  // 冲突策略 overwrite：按 id 覆盖命中账单的关键字段并递增版本号
  async overwriteBills(user_id: number, items: OverwriteBillItem[]): Promise<number | Error> {
    if (!this.checkDatabase()) return new Error('Database is disabled');
    if (items.length === 0) return 0;
    const { app } = this;
    let affected = 0;
    try {
      for (const item of items) {
        const result: any = await app.mysql.query(
          `
            UPDATE bill SET type_id = ?, type_name = ?, date = ?, remark = ?, version = version + 1
            WHERE id = ? AND user_id = ? AND deleted_at IS NULL
          `,
          [ item.type_id, item.type_name, item.date, item.remark, item.id, user_id ]
        );
        affected += Number(result && result.affectedRows) || 0;
      }
      return affected;
    } catch (error: any) {
      this.logger.error('Service - Bill - overwriteBills - Error:', error.message);
      return new Error('覆盖导入账单失败');
    }
  }

  // 导出账单（支持时间范围/账本/分类过滤，按时间升序）
  async exportList({
    user_id,
    book_id = 0,
    start,
    end,
    type_id = 0,
    limit,
  }: ExportListParams): Promise<Bill[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    const safeTypeId = Number(type_id) || 0;
    try {
      const whereConditions = [ 'b.user_id = ?', 'b.book_id = ?', 'b.deleted_at IS NULL' ];
      const params: (string | number)[] = [ user_id, safeBookId ];
      if (start) {
        whereConditions.push('b.date >= ?');
        params.push(`${start} 00:00:00`);
      }
      if (end) {
        whereConditions.push('b.date <= ?');
        params.push(`${end} 23:59:59`);
      }
      if (safeTypeId) {
        whereConditions.push('b.type_id = ?');
        params.push(safeTypeId);
      }

      let sql = `
        SELECT b.id, b.book_id, b.pay_type, b.amount,
               DATE_FORMAT(b.date, '%Y-%m-%d %H:%i:%s') AS date, b.type_id,
               COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name, b.remark
        FROM bill b
        LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
        WHERE ${whereConditions.join(' AND ')}
        ORDER BY b.date ASC, b.id ASC
      `;
      if (limit && limit > 0) {
        sql += ' LIMIT ?';
        params.push(limit);
      }

      const rows = await app.mysql.query(sql, params);
      return (rows || []).map((row: any) => ({
        ...row,
        pay_type: normalizePayType(row.pay_type),
        amount: normalizeAmount(row.amount),
      }));
    } catch (error: any) {
      this.logger.error('Service - Bill - exportList - Error:', error.message);
      return null;
    }
  }

  async detail(id: number, user_id: number): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.get('bill', { id, user_id, deleted_at: null });
      return normalizeBillRow(result as Bill | null);
    } catch (error: any) {
      this.logger.error('Service - Bill - detail - Error:', error.message);
      return null;
    }
  }

  async update(params: Bill): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    // 字段白名单硬编码列名（绝不包含 id/user_id/book_id/deleted_at/version），值全部走占位符
    const whitelist = [
      'amount',
      'type_id',
      'type_name',
      'date',
      'pay_type',
      'remark',
      'create_time',
      'recurring_cfg_id',
      'recurring_due_date',
    ] as const;
    try {
      const setClauses: string[] = [];
      const values: any[] = [];
      for (const field of whitelist) {
        if (params[field] !== undefined) {
          setClauses.push(`${field} = ?`);
          values.push(params[field]);
        }
      }

      const selectActiveSql = 'SELECT * FROM bill WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1';
      const selectParams = [ params.id, params.user_id ];

      // 白名单字段全空时不做无意义 UPDATE/version 递增，直接返回当前活跃行
      if (setClauses.length > 0) {
        const updateSql = `
          UPDATE bill SET ${setClauses.join(', ')}, version = version + 1
          WHERE id = ? AND user_id = ? AND deleted_at IS NULL
        `;
        const result: any = await app.mysql.query(updateSql, [ ...values, ...selectParams ]);
        if (!result || result.affectedRows === 0) return null;
      }

      const rows: any[] = await app.mysql.query(selectActiveSql, selectParams);
      return rows && rows.length > 0 ? normalizeBillRow(rows[0] as Bill) : null;
    } catch (error: any) {
      this.logger.error('Service - Bill - update - Error:', error.message);
      // 数据库异常向上抛，由 controller 统一回 500；仅 affectedRows === 0 才返回 null（404）
      throw error;
    }
  }

  // 软删除到回收站；已在本用户回收站中的账单重复删除幂等返回墓碑（alreadyDeleted=true），不存在返回 null
  async delete(id: number, user_id: number): Promise<TombstoneResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const tombstoneSelectSql = 'SELECT id, book_id, deleted_at, version, client_local_id FROM bill WHERE id = ? AND user_id = ? LIMIT 1';
    const softDeleteSql = `
      UPDATE bill SET deleted_at = ?, version = version + 1
      WHERE id = ? AND user_id = ? AND deleted_at IS NULL
    `;

    const runSoftDelete = async (): Promise<number> => {
      const now = dayjs().format('YYYY-MM-DD HH:mm:ss');
      const result: any = await app.mysql.query(softDeleteSql, [ now, id, user_id ]);
      return result ? Number(result.affectedRows) || 0 : 0;
    };

    try {
      // 惰性清理本用户过期墓碑（内部 catch 不阻断删除主流程）
      await this.purgeExpired(user_id);

      const affected = await runSoftDelete();
      if (affected === 1) {
        const rows: any[] = await app.mysql.query(tombstoneSelectSql, [ id, user_id ]);
        if (rows && rows.length > 0) return toTombstoneResult(rows[0]);
        // 刚 UPDATE 命中理论上必存在；极端情况下返回已知时间兜底
        return { id, deleted_at: dayjs().format('YYYY-MM-DD HH:mm:ss'), version: 1 };
      }

      const rows: any[] = await app.mysql.query(tombstoneSelectSql, [ id, user_id ]);
      if (!rows || rows.length === 0) return null;
      if (rows[0].deleted_at != null) {
        return toTombstoneResult(rows[0], true);
      }

      // 并发 delete/restore 极窄窗口：行仍活跃，重试 UPDATE 一次
      const retryAffected = await runSoftDelete();
      if (retryAffected === 1) {
        const retryRows: any[] = await app.mysql.query(tombstoneSelectSql, [ id, user_id ]);
        if (retryRows && retryRows.length > 0) return toTombstoneResult(retryRows[0]);
      } else {
        const againRows: any[] = await app.mysql.query(tombstoneSelectSql, [ id, user_id ]);
        if (againRows && againRows.length > 0 && againRows[0].deleted_at != null) {
          return toTombstoneResult(againRows[0], true);
        }
      }
      throw new Error('Concurrent soft delete conflict');
    } catch (error: any) {
      this.logger.error('Service - Bill - delete - Error:', error.message);
      // 数据库异常向上抛，由 controller 统一回 500
      throw error;
    }
  }

  // 恢复回收站账单：未过期墓碑 UPDATE 恢复；已活跃幂等返回不重复加版本；过期返回 expired（不物理删）
  async restore(id: number, user_id: number): Promise<RestoreResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const cutoff = dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss');
      const updateResult: any = await app.mysql.query(
        `
          UPDATE bill SET deleted_at = NULL, version = version + 1
          WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL AND deleted_at >= ?
        `,
        [ id, user_id, cutoff ]
      );

      if (updateResult && updateResult.affectedRows === 1) {
        const rows: any[] = await app.mysql.query(
          'SELECT * FROM bill WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1',
          [ id, user_id ]
        );
        const bill = rows && rows.length > 0 ? normalizeBillRow(rows[0] as Bill) : null;
        return bill ? { status: 'restored', bill } : null;
      }

      const rows: any[] = await app.mysql.query(
        'SELECT * FROM bill WHERE id = ? AND user_id = ? LIMIT 1',
        [ id, user_id ]
      );
      if (!rows || rows.length === 0) return { status: 'not_found' };
      const row = rows[0];
      if (row.deleted_at == null) {
        return { status: 'already_active', bill: normalizeBillRow(row as Bill) as Bill };
      }
      // 非空 deleted_at 且未命中 deleted_at >= cutoff，即已过期（不立即物理删，保持 410 语义稳定）
      return { status: 'expired' };
    } catch (error: any) {
      this.logger.error('Service - Bill - restore - Error:', error.message);
      throw error;
    }
  }

  // 彻底删除回收站中的墓碑（释放唯一键）；活跃行拒绝删除
  async purge(id: number, user_id: number): Promise<PurgeResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result: any = await app.mysql.query(
        'DELETE FROM bill WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL',
        [ id, user_id ]
      );
      if (result && result.affectedRows === 1) {
        return { status: 'purged' };
      }

      const rows: any[] = await app.mysql.query(
        'SELECT id, deleted_at FROM bill WHERE id = ? AND user_id = ? LIMIT 1',
        [ id, user_id ]
      );
      if (!rows || rows.length === 0) return { status: 'not_found' };
      if (rows[0].deleted_at == null) return { status: 'not_in_trash' };
      return { status: 'not_found' };
    } catch (error: any) {
      this.logger.error('Service - Bill - purge - Error:', error.message);
      throw error;
    }
  }

  // 惰性清除超过保留期的墓碑；失败内部记日志并返回 0，不阻断主流程
  async purgeExpired(user_id: number): Promise<number> {
    if (!this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const cutoff = dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss');
      const result: any = await app.mysql.query(
        'DELETE FROM bill WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?',
        [ user_id, cutoff ]
      );
      return result ? Number(result.affectedRows) || 0 : 0;
    } catch (error: any) {
      this.logger.error('Service - Bill - purgeExpired - Error:', error.message);
      return 0;
    }
  }

  // 回收站分页列表（仅本用户、指定账本、30 天保留窗口内墓碑）
  async trashList(params: TrashListParams): Promise<TrashListResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      // purgeExpired 内部已捕获异常并记日志，不会阻断后续列表查询
      await this.purgeExpired(params.id);

      const safeBookId = Number(params.book_id) || 0;
      const page = Math.max(1, parseInt(String(params.pageNum)) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(params.pageSize)) || 10));
      const cutoff = dayjs().subtract(TRASH_RETENTION_DAYS, 'day').format('YYYY-MM-DD HH:mm:ss');

      // INTERVAL 后常量来自代码常量 TRASH_RETENTION_DAYS（非用户入参），保持 SQL 参数仅绑定值
      const countSql = `
        SELECT COUNT(*) AS total FROM bill b
        WHERE b.user_id = ? AND b.book_id = ? AND b.deleted_at IS NOT NULL AND b.deleted_at >= ?
      `;
      const listSql = `
        SELECT b.id, b.book_id, b.pay_type, b.amount,
               DATE_FORMAT(b.date, '%Y-%m-%d %H:%i:%s') AS date,
               b.type_id, COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name,
               b.remark, b.client_local_id, b.version,
               DATE_FORMAT(b.deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at,
               DATE_FORMAT(DATE_ADD(b.deleted_at, INTERVAL ${TRASH_RETENTION_DAYS} DAY), '%Y-%m-%d %H:%i:%s') AS expire_at
        FROM bill b
        LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
        WHERE b.user_id = ? AND b.book_id = ? AND b.deleted_at IS NOT NULL AND b.deleted_at >= ?
        ORDER BY b.deleted_at DESC, b.id DESC
        LIMIT ? OFFSET ?
      `;

      const [ countRows, rows ] = await Promise.all([
        app.mysql.query(countSql, [ params.id, safeBookId, cutoff ]),
        app.mysql.query(listSql, [ params.id, safeBookId, cutoff, pageSize, (page - 1) * pageSize ]),
      ]);
      const total = countRows && countRows.length > 0 ? Number(countRows[0].total) || 0 : 0;
      const list = (rows || []).map((row: any) => ({
        ...row,
        pay_type: normalizePayType(row.pay_type),
        amount: normalizeAmount(row.amount),
        version: row.version !== undefined ? Number(row.version) || 0 : 0,
      })) as (Bill & { expire_at?: string })[];

      return { list, total };
    } catch (error: any) {
      this.logger.error('Service - Bill - trashList - Error:', error.message);
      return null;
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
          AND deleted_at IS NULL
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

  // 账单移动账本（不支持修改 user_id/id；已删账单不可移动）
  async moveBook(id: number, user_id: number, book_id: number): Promise<Bill | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const result: any = await app.mysql.query(
        `
          UPDATE bill SET book_id = ?, version = version + 1
          WHERE id = ? AND user_id = ? AND deleted_at IS NULL
        `,
        [ safeBookId, id, user_id ]
      );
      if (!result || result.affectedRows === 0) return null;
      const rows: any[] = await app.mysql.query(
        'SELECT * FROM bill WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1',
        [ id, user_id ]
      );
      return rows && rows.length > 0 ? normalizeBillRow(rows[0] as Bill) : null;
    } catch (error: any) {
      this.logger.error('Service - Bill - moveBook - Error:', error.message);
      throw error;
    }
  }
}
