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

export default class BudgetService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 查询用户预算配置列表（分类预算联表取分类名）
  async list(user_id: string | number): Promise<{ totalBudget: any; categoryBudgets: any[] } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const sql = `
        SELECT b.id, b.scope, b.category_id, b.amount, b.updated_at, t.name AS category_name
        FROM budget b
        LEFT JOIN type t ON t.id = b.category_id AND t.is_delete = 0
        WHERE b.user_id = ?
        ORDER BY b.category_id ASC
      `;
      const rows: BudgetRow[] = await app.mysql.query(sql, [ user_id ]);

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

  // 按 (scope, categoryId) upsert 预算
  async save(params: {
    user_id: string | number;
    scope: string;
    category_id: number;
    amount: number;
  }): Promise<any | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const updatedAt = Date.now();
    try {
      const sql = `
        INSERT INTO budget (user_id, scope, category_id, amount, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE amount = VALUES(amount), updated_at = VALUES(updated_at)
      `;
      await app.mysql.query(sql, [
        params.user_id,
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
        WHERE b.user_id = ? AND b.scope = ? AND b.category_id = ?
        `,
        [ params.user_id, params.scope, params.category_id ]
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
    scope: string;
    category_id: number;
  }): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.query(
        'DELETE FROM budget WHERE user_id = ? AND scope = ? AND category_id = ?',
        [ params.user_id, params.scope, params.category_id ]
      );
      return result as unknown as MysqlResult;
    } catch (error: any) {
      this.logger.error('Service - Budget - delete - Error:', error.message);
      return null;
    }
  }

  // 统计当月支出：总维度 + 分类维度（pay_type = 1），月份边界按传入 IANA 时区计算
  async getMonthExpense(user_id: string | number, month: string, timezoneStr = 'UTC'): Promise<{
    total: number;
    byCategory: Record<number, number>;
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      // 月初（含）到下月初（不含）边界：使用左闭右开区间替代 DATE_FORMAT，便于走 date 索引
      const monthStart = dayjs.tz(`${month}-01`, timezoneStr).startOf('month');
      const startStr = monthStart.format('YYYY-MM-DD HH:mm:ss');
      const endStr = monthStart.add(1, 'month').startOf('month').format('YYYY-MM-DD HH:mm:ss');
      const rangeParams = [ user_id, startStr, endStr ];

      const totalSql = `
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM bill
        WHERE user_id = ? AND pay_type = 1 AND date >= ? AND date < ?
      `;
      const totalRows = await app.mysql.query(totalSql, rangeParams);
      const total = Number(totalRows[0].total) || 0;

      const categorySql = `
        SELECT type_id, COALESCE(SUM(amount), 0) AS total
        FROM bill
        WHERE user_id = ? AND pay_type = 1 AND date >= ? AND date < ?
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
  async progress(user_id: string | number, month: string, timezoneStr = 'UTC'): Promise<any | null> {
    const config = await this.list(user_id);
    if (!config) return null;
    const expense = await this.getMonthExpense(user_id, month, timezoneStr);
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
}
