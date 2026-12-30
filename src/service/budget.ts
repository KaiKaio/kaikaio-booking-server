import { Service } from 'egg';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { MysqlResult } from '../types';

dayjs.extend(utc);
dayjs.extend(timezone);

// 预算金额上限
export const MAX_BUDGET_AMOUNT = 100000000;

interface BudgetRow {
  id: number;
  user_id: string;
  scope: string;
  category_id: number;
  amount: number | string;
  updated_at: number | string;
  category_name?: string | null;
}

interface MonthlyBudgetRow {
  id: number;
  month: string;
  scope: string;
  category_id: number;
  amount: number | string;
  carried_in: number | string;
  updated_at: number | string;
  category_name?: string | null;
}

export default class BudgetService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 查询用户预算配置列表（分类预算联表取分类名）
  async list(user_id: string | number, book_id: number = 0): Promise<{ totalBudget: any; categoryBudgets: any[] } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const sql = `
        SELECT b.id, b.book_id, b.scope, b.category_id, b.amount, b.updated_at, t.name AS category_name
        FROM budget b
        LEFT JOIN type t ON t.id = b.category_id AND t.is_delete = 0
        WHERE b.user_id = ? AND b.book_id = ?
          AND (b.scope = 'total' OR t.name IS NOT NULL)
        ORDER BY b.category_id ASC
      `;
      const rows: BudgetRow[] = await app.mysql.query(sql, [ user_id, safeBookId ]);

      let totalBudget: any = null;
      const categoryBudgets: any[] = [];
      rows.forEach(row => {
        if (row.scope === 'total') {
          totalBudget = {
            amount: Number(row.amount),
            updatedAt: Number(row.updated_at),
          };
        } else {
          categoryBudgets.push({
            id: row.id,
            categoryId: row.category_id,
            categoryName: row.category_name || '',
            amount: Number(row.amount),
            updatedAt: Number(row.updated_at),
          });
        }
      });
      return { totalBudget, categoryBudgets };
    } catch (error: any) {
      this.logger.error('Service - Budget - list - Error:', error.message);
      return null;
    }
  }

  // 校验分类归属当前用户
  async checkCategory(category_id: number, user_id: string | number): Promise<boolean> {
    if (!this.checkDatabase()) return false;
    const { app } = this;
    try {
      const result = await app.mysql.query(
        'SELECT id FROM type WHERE id = ? AND user_id = ? AND is_delete = 0',
        [ category_id, user_id ]
      );
      return result.length > 0;
    } catch (error: any) {
      this.logger.error('Service - Budget - checkCategory - Error:', error.message);
      return false;
    }
  }

  // 按 (book_id, scope, categoryId) upsert 预算
  async save(params: {
    user_id: string | number;
    book_id?: number;
    scope: string;
    category_id: number;
    amount: number;
  }): Promise<any | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const bookId = Number(params.book_id) || 0;
    const updatedAt = Date.now();
    try {
      const sql = `
        INSERT INTO budget (user_id, book_id, scope, category_id, amount, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE amount = VALUES(amount), updated_at = VALUES(updated_at)
      `;
      await app.mysql.query(sql, [
        params.user_id,
        bookId,
        params.scope,
        params.category_id,
        params.amount.toFixed(2),
        updatedAt,
      ]);

      const rows: BudgetRow[] = await app.mysql.query(
        `
        SELECT b.id, b.scope, b.category_id, b.amount, b.updated_at, t.name AS category_name
        FROM budget b
        LEFT JOIN type t ON t.id = b.category_id AND t.is_delete = 0
        WHERE b.user_id = ? AND b.book_id = ? AND b.scope = ? AND b.category_id = ?
        `,
        [ params.user_id, bookId, params.scope, params.category_id ]
      );
      if (!rows || rows.length === 0) return null;
      const row = rows[0];
      if (row.scope === 'total') {
        return {
          amount: Number(row.amount),
          updatedAt: Number(row.updated_at),
        };
      }
      return {
        id: row.id,
        categoryId: row.category_id,
        categoryName: row.category_name || '',
        amount: Number(row.amount),
        updatedAt: Number(row.updated_at),
      };
    } catch (error: any) {
      this.logger.error('Service - Budget - save - Error:', error.message);
      return null;
    }
  }

  // 删除预算（幂等：删除不存在的预算也返回成功）
  async delete(params: {
    user_id: string | number;
    book_id?: number;
    scope: string;
    category_id: number;
  }): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const bookId = Number(params.book_id) || 0;
    try {
      const result = await app.mysql.query(
        'DELETE FROM budget WHERE user_id = ? AND book_id = ? AND scope = ? AND category_id = ?',
        [ params.user_id, bookId, params.scope, params.category_id ]
      );
      return result as unknown as MysqlResult;
    } catch (error: any) {
      this.logger.error('Service - Budget - delete - Error:', error.message);
      return null;
    }
  }

  // 统计当月支出：总维度 + 分类维度（pay_type = 1），月份边界按传入 IANA 时区计算
  async getMonthExpense(user_id: string | number, month: string, timezoneStr = 'UTC', book_id: number = 0): Promise<{
    total: number;
    byCategory: Record<number, number>;
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      // 月初（含）到下月初（不含）边界：使用左闭右开区间替代 DATE_FORMAT，便于走 date 索引
      const monthStart = dayjs.tz(`${month}-01`, timezoneStr).startOf('month');
      const startStr = monthStart.format('YYYY-MM-DD HH:mm:ss');
      const endStr = monthStart.add(1, 'month').startOf('month').format('YYYY-MM-DD HH:mm:ss');
      const rangeParams = [ user_id, safeBookId, startStr, endStr ];

      const totalSql = `
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM bill
        WHERE user_id = ? AND book_id = ? AND pay_type = 1 AND date >= ? AND date < ? AND deleted_at IS NULL
      `;
      const totalRows = await app.mysql.query(totalSql, rangeParams);
      const total = Number(totalRows[0].total) || 0;

      const categorySql = `
        SELECT type_id, COALESCE(SUM(amount), 0) AS total
        FROM bill
        WHERE user_id = ? AND book_id = ? AND pay_type = 1 AND date >= ? AND date < ? AND deleted_at IS NULL
        GROUP BY type_id
      `;
      const categoryRows = await app.mysql.query(categorySql, rangeParams);
      const byCategory: Record<number, number> = {};
      categoryRows.forEach((row: any) => {
        byCategory[Number(row.type_id)] = Number(row.total) || 0;
      });
      return { total, byCategory };
    } catch (error: any) {
      this.logger.error('Service - Budget - getMonthExpense - Error:', error.message);
      return null;
    }
  }

  // 月度预算进度
  async progress(user_id: string | number, month: string, timezoneStr = 'UTC', book_id: number = 0): Promise<any | null> {
    const config = await this.list(user_id, book_id);
    if (!config) return null;
    const expense = await this.getMonthExpense(user_id, month, timezoneStr, book_id);
    if (!expense) return null;

    const round4 = (num: number) => Math.round(num * 10000) / 10000;

    let totalBudget: any = null;
    if (config.totalBudget) {
      const used = round4(expense.total);
      totalBudget = {
        amount: config.totalBudget.amount,
        used,
        ratio: config.totalBudget.amount > 0 ? round4(used / config.totalBudget.amount) : 0,
      };
    }

    const categoryBudgets = config.categoryBudgets.map(item => {
      const used = round4(expense.byCategory[item.categoryId] || 0);
      return {
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        amount: item.amount,
        used,
        ratio: item.amount > 0 ? round4(used / item.amount) : 0,
      };
    });

    return { month, totalBudget, categoryBudgets };
  }

  // 月度快照只覆盖对应的总预算或分类，未设置的项沿用当前账本的默认配置
  async getMonthlyConfig(user_id: string | number, month: string, book_id: number = 0): Promise<any | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    try {
      const rows: MonthlyBudgetRow[] = await app.mysql.query(
        `
        SELECT m.id, m.month, m.scope, m.category_id, m.amount, m.carried_in, m.updated_at, t.name AS category_name
        FROM budget_monthly m
        LEFT JOIN type t ON t.id = m.category_id AND t.is_delete = 0
        WHERE m.user_id = ? AND m.book_id = ? AND m.month = ?
          AND (m.scope = 'total' OR t.name IS NOT NULL)
        ORDER BY m.category_id ASC
        `,
        [ user_id, safeBookId, month ]
      );
      const defaults = await this.list(user_id, safeBookId);
      if (!defaults) return null;
      if (!rows || rows.length === 0) {
        return { ...defaults, source: 'config' };
      }

      let totalBudget = defaults.totalBudget;
      const byCategory = new Map<number, any>();
      defaults.categoryBudgets.forEach(item => byCategory.set(item.categoryId, item));
      rows.forEach(row => {
        if (row.scope === 'total') {
          totalBudget = {
            amount: Number(row.amount),
            carriedIn: Number(row.carried_in) || 0,
            updatedAt: Number(row.updated_at),
          };
        } else {
          byCategory.set(row.category_id, {
            id: row.id,
            categoryId: row.category_id,
            categoryName: row.category_name || '',
            amount: Number(row.amount),
            carriedIn: Number(row.carried_in) || 0,
            updatedAt: Number(row.updated_at),
          });
        }
      });
      const categoryBudgets = Array.from(byCategory.values()).sort((a, b) => a.categoryId - b.categoryId);
      return { totalBudget, categoryBudgets, source: 'snapshot' };
    } catch (error: any) {
      this.logger.error('Service - Budget - getMonthlyConfig - Error:', error.message);
      return null;
    }
  }

  // 保存月度预算快照（按 user_id + book_id + month + scope + category_id upsert）
  async saveMonthly(params: {
    user_id: string | number;
    book_id?: number;
    month: string;
    scope: string;
    category_id: number;
    amount: number;
  }): Promise<any | null> {
    if (!this.checkDatabase()) return null;
    if (!params.month || !/^\d{4}-\d{2}$/.test(params.month)) return null;
    const { app } = this;
    const bookId = Number(params.book_id) || 0;
    const updatedAt = Date.now();
    try {
      const sql = `
        INSERT INTO budget_monthly (user_id, book_id, month, scope, category_id, amount, carried_in, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?)
        ON DUPLICATE KEY UPDATE amount = VALUES(amount), updated_at = VALUES(updated_at)
      `;
      await app.mysql.query(sql, [
        params.user_id,
        bookId,
        params.month,
        params.scope,
        params.category_id,
        params.amount.toFixed(2),
        updatedAt,
      ]);

      const rows: MonthlyBudgetRow[] = await app.mysql.query(
        `
        SELECT m.id, m.month, m.scope, m.category_id, m.amount, m.carried_in, m.updated_at, t.name AS category_name
        FROM budget_monthly m
        LEFT JOIN type t ON t.id = m.category_id AND t.is_delete = 0
        WHERE m.user_id = ? AND m.book_id = ? AND m.month = ? AND m.scope = ? AND m.category_id = ?
        `,
        [ params.user_id, bookId, params.month, params.scope, params.category_id ]
      );
      if (!rows || rows.length === 0) return null;
      const row = rows[0];
      const result: any = {
        scope: row.scope,
        month: row.month,
        amount: Number(row.amount),
        carriedIn: Number(row.carried_in) || 0,
        updatedAt: Number(row.updated_at),
      };
      if (row.scope === 'category') {
        result.categoryId = row.category_id;
        result.categoryName = row.category_name || '';
      }
      return result;
    } catch (error: any) {
      this.logger.error('Service - Budget - saveMonthly - Error:', error.message);
      return null;
    }
  }

  // 删除月度预算快照（幂等）
  async deleteMonthly(params: {
    user_id: string | number;
    book_id?: number;
    month: string;
    scope: string;
    category_id: number;
  }): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const bookId = Number(params.book_id) || 0;
    try {
      const result = await app.mysql.query(
        'DELETE FROM budget_monthly WHERE user_id = ? AND book_id = ? AND month = ? AND scope = ? AND category_id = ?',
        [ params.user_id, bookId, params.month, params.scope, params.category_id ]
      );
      return result as unknown as MysqlResult;
    } catch (error: any) {
      this.logger.error('Service - Budget - deleteMonthly - Error:', error.message);
      return null;
    }
  }

  // 计算指定月份可滚入结余 = 上月（总预算 + 滚入 − 实际支出），下限 0（超支不滚负数）
  async getCarryForward(user_id: string | number, month: string, timezoneStr = 'UTC', book_id: number = 0): Promise<number | null> {
    const prevMonth = dayjs.tz(`${month}-01`, timezoneStr).subtract(1, 'month').format('YYYY-MM');
    const prevConfig = await this.getMonthlyConfig(user_id, prevMonth, book_id);
    if (!prevConfig) return null;

    const prevAmount = prevConfig.totalBudget?.amount ?? 0;
    const prevCarriedIn = Number(prevConfig.totalBudget?.carriedIn ?? 0);
    const prevExpense = await this.getMonthExpense(user_id, prevMonth, timezoneStr, book_id);
    if (!prevExpense) return null;

    const round2 = (num: number) => Math.round(num * 100) / 100;
    return Math.max(0, round2(prevAmount + prevCarriedIn - prevExpense.total));
  }

  // 月度预算进度（含结余滚入；分类不做滚动）
  async monthlyProgress(user_id: string | number, month: string, timezoneStr = 'UTC', book_id: number = 0): Promise<any | null> {
    const config = await this.getMonthlyConfig(user_id, month, book_id);
    if (!config) return null;
    const expense = await this.getMonthExpense(user_id, month, timezoneStr, book_id);
    if (!expense) return null;

    const round2 = (num: number) => Math.round(num * 100) / 100;
    const round4 = (num: number) => Math.round(num * 10000) / 10000;

    let totalBudget: any = null;
    if (config.totalBudget) {
      const amount = Number(config.totalBudget.amount) || 0;
      const carriedIn = Number(config.totalBudget.carriedIn ?? 0) || 0;
      const used = round4(expense.total);
      totalBudget = {
        amount,
        carriedIn,
        used,
        available: round2(amount + carriedIn - used),
        ratio: amount > 0 ? round4(used / amount) : 0,
      };
    }

    const categoryBudgets = config.categoryBudgets.map((item: any) => {
      const used = round4(expense.byCategory[item.categoryId] || 0);
      return {
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        amount: item.amount,
        used,
        ratio: item.amount > 0 ? round4(used / item.amount) : 0,
      };
    });

    return {
      month,
      source: config.source,
      totalBudget,
      categoryBudgets,
    };
  }

  // 历史预算达成率：区间内一次性聚合支出与快照，避免逐月 N+1
  async history(
    user_id: string | number,
    startMonth: string,
    endMonth: string,
    timezoneStr = 'UTC',
    book_id: number = 0
  ): Promise<{ months: any[] } | null> {
    if (!this.checkDatabase()) return null;
    if (
      !startMonth || !/^\d{4}-\d{2}$/.test(startMonth)
      || !endMonth || !/^\d{4}-\d{2}$/.test(endMonth)
      || startMonth > endMonth
    ) {
      return null;
    }

    const { app } = this;
    const safeBookId = Number(book_id) || 0;
    const round2 = (num: number) => Math.round(num * 100) / 100;
    const round4 = (num: number) => Math.round(num * 10000) / 10000;
    try {
      const [ startYear, startMon ] = startMonth.split('-').map(Number);
      const [ endYear, endMon ] = endMonth.split('-').map(Number);
      const monthCount = ((endYear - startYear) * 12) + (endMon - startMon) + 1;
      if (monthCount > 12) return null;

      const startCursor = dayjs.tz(`${startMonth}-01`, timezoneStr).startOf('month');
      const endCursor = dayjs.tz(`${endMonth}-01`, timezoneStr).startOf('month');
      const months: string[] = [];
      for (let i = 0; i < monthCount; i++) {
        months.push(startCursor.add(i, 'month').format('YYYY-MM'));
      }

      const rangeStart = startCursor.format('YYYY-MM-DD HH:mm:ss');
      const rangeEnd = endCursor.add(1, 'month').format('YYYY-MM-DD HH:mm:ss');

      // 单条 SQL 聚合整个区间各月支出（DATE_FORMAT 仅用于分组，区间过滤仍走 date 索引）
      const expenseSql = `
        SELECT DATE_FORMAT(date, '%Y-%m') AS month, COALESCE(SUM(amount), 0) AS total
        FROM bill
        WHERE user_id = ? AND book_id = ? AND pay_type = 1 AND date >= ? AND date < ? AND deleted_at IS NULL
        GROUP BY DATE_FORMAT(date, '%Y-%m')
      `;
      const expenseRows: any[] = await app.mysql.query(expenseSql, [ user_id, safeBookId, rangeStart, rangeEnd ]);
      const expenseByMonth: Record<string, number> = {};
      (expenseRows || []).forEach(row => {
        expenseByMonth[String(row.month)] = Number(row.total) || 0;
      });

      // 单条 SQL 拉取区间快照，在内存按月份分组
      const snapshotSql = `
        SELECT month, scope, category_id, amount, carried_in, updated_at
        FROM budget_monthly
        WHERE user_id = ? AND book_id = ? AND month BETWEEN ? AND ?
      `;
      const snapshotRows: any[] = await app.mysql.query(snapshotSql, [ user_id, safeBookId, startMonth, endMonth ]);
      const snapshotByMonth: Record<string, { amount: number; carriedIn: number }> = {};
      (snapshotRows || []).forEach(row => {
        // 历史达成率只统计总预算，分类快照不能替代该月的默认总额。
        if (row.scope !== 'total') return;
        snapshotByMonth[row.month] = {
          amount: Number(row.amount) || 0,
          carriedIn: Number(row.carried_in) || 0,
        };
      });

      // 缺少总预算快照的月份取当前默认配置，整个区间只查一次 list()
      let defaultAmount = 0;
      const hasConfigMonth = months.some(month => !snapshotByMonth[month]);
      if (hasConfigMonth) {
        const defaultConfig = await this.list(user_id, book_id);
        if (!defaultConfig) return null;
        defaultAmount = Number(defaultConfig.totalBudget?.amount ?? 0);
      }

      const resultMonths = months.map(month => {
        const snapshot = snapshotByMonth[month];
        const source = snapshot ? 'snapshot' : 'config';
        const budgetAmount = snapshot ? snapshot.amount : defaultAmount;
        const carriedIn = snapshot ? snapshot.carriedIn : 0;
        const expense = round2(expenseByMonth[month] || 0);
        const available = round2(budgetAmount + carriedIn - expense);
        const achievementRatio = budgetAmount > 0 ? round4(expense / budgetAmount) : 0;
        return {
          month,
          source,
          budgetAmount,
          carriedIn,
          expense,
          available,
          achievementRatio,
        };
      });

      return { months: resultMonths };
    } catch (error: any) {
      this.logger.error('Service - Budget - history - Error:', error.message);
      return null;
    }
  }
}
