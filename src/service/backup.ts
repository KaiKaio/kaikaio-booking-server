import { Service } from 'egg';
import dayjs from 'dayjs';
import { formatBillDateTime, parseBillCalendarDate, toBillDateTime } from '../utils/billDate';
import {
  conflictKey,
  MAX_ERROR_DETAILS,
  parseAmountValue,
  parsePayTypeValue,
} from '../utils/billTransfer';
import { normalizeAmount, normalizePayType } from './bill';
import { MAX_BUDGET_AMOUNT } from './budget';

export const BACKUP_FORMAT = 'kaikaio-booking-backup';
export const BACKUP_VERSION = 1;
export type RestoreStrategy = 'skip' | 'overwrite';

export interface BackupPayload {
  format: string;
  version: number;
  exportedAt?: string;
  data: {
    books?: any[];
    types?: any[];
    bills?: any[];
    budgets?: any[];
    budget_monthly?: any[];
    config_sync?: any[];
  };
}

export interface RestoreSummary {
  books: { created: number };
  types: { created: number };
  bills: { total: number; restored: number; updated: number; skipped: number; invalid: number };
  budgets: { restored: number; updated: number; skipped: number; invalid: number };
  budget_monthly: { restored: number; updated: number; skipped: number; invalid: number };
  config_sync: { restored: number; updated: number; skipped: number; invalid: number };
  errors: Array<{ section: string; index: number; reason: string }>;
  errorCount: number;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parsePayload(payload: unknown): any {
  if (payload === null || payload === undefined || payload === '') return null;
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch (e) {
    return payload;
  }
}

function stringifyPayload(payload: unknown): string | null {
  if (payload === null || payload === undefined) return null;
  if (typeof payload === 'string') return payload;
  return JSON.stringify(payload);
}

export default class BackupService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 备份用户全部记账相关数据（账单/账本/分类/预算/月度预算/同步配置），不含回收站墓碑
  async exportData(user_id: number): Promise<BackupPayload | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const [ books, types, bills, budgets, monthlyBudgets, configSyncs ] = await Promise.all([
        app.mysql.query('SELECT id, name FROM books WHERE user_id = ? ORDER BY id ASC', [ user_id ]),
        app.mysql.query('SELECT id, name, type, icon FROM type WHERE user_id = ? AND is_delete = 0 ORDER BY id ASC', [ user_id ]),
        app.mysql.query(
          `
            SELECT b.book_id, b.pay_type, b.amount,
                   DATE_FORMAT(b.date, '%Y-%m-%d %H:%i:%s') AS date,
                   b.type_id, COALESCE(NULLIF(t.name, ''), b.type_name) AS type_name,
                   b.remark, b.client_local_id, b.recurring_cfg_id, b.recurring_due_date
            FROM bill b
            LEFT JOIN type t ON t.id = b.type_id AND t.user_id = b.user_id
            WHERE b.user_id = ? AND b.deleted_at IS NULL
            ORDER BY b.date ASC, b.id ASC
          `,
          [ user_id ]
        ),
        app.mysql.query('SELECT book_id, scope, category_id, amount, updated_at FROM budget WHERE user_id = ? ORDER BY id ASC', [ user_id ]),
        app.mysql.query(
          'SELECT book_id, month, scope, category_id, amount, carried_in, updated_at FROM budget_monthly WHERE user_id = ? ORDER BY id ASC',
          [ user_id ]
        ),
        app.mysql.query(
          'SELECT type, config_id, payload, deleted, updated_at FROM config_sync WHERE user_id = ? ORDER BY rev ASC',
          [ user_id ]
        ),
      ]);

      const bookNameById = new Map<number, string>();
      (books || []).forEach((book: any) => {
        bookNameById.set(Number(book.id), String(book.name));
      });
      const typeNameById = new Map<number, string>();
      (types || []).forEach((type: any) => {
        typeNameById.set(Number(type.id), String(type.name));
      });

      return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        data: {
          books: (books || []).map((book: any) => ({ name: book.name })),
          types: (types || []).map((type: any) => ({
            name: type.name,
            type: normalizePayType(type.type),
            icon: type.icon || '',
          })),
          bills: (bills || []).map((bill: any) => ({
            book_name: bookNameById.get(Number(bill.book_id) || 0) || null,
            date: formatBillDateTime(bill.date),
            amount: normalizeAmount(bill.amount),
            pay_type: normalizePayType(bill.pay_type),
            type_name: String(bill.type_name || ''),
            remark: bill.remark || '',
            client_local_id: bill.client_local_id || null,
            recurring_cfg_id: bill.recurring_cfg_id || null,
            recurring_due_date: bill.recurring_due_date ? formatBillDateTime(bill.recurring_due_date).slice(0, 10) : null,
          })),
          budgets: (budgets || []).map((budget: any) => ({
            book_name: bookNameById.get(Number(budget.book_id) || 0) || null,
            scope: budget.scope,
            category_name: typeNameById.get(Number(budget.category_id) || 0) || null,
            amount: normalizeAmount(budget.amount),
            updated_at: toFiniteNumber(budget.updated_at),
          })),
          budget_monthly: (monthlyBudgets || []).map((item: any) => ({
            book_name: bookNameById.get(Number(item.book_id) || 0) || null,
            month: item.month,
            scope: item.scope,
            category_name: typeNameById.get(Number(item.category_id) || 0) || null,
            amount: normalizeAmount(item.amount),
            carried_in: normalizeAmount(item.carried_in),
            updated_at: toFiniteNumber(item.updated_at),
          })),
          config_sync: (configSyncs || []).map((item: any) => ({
            type: item.type,
            config_id: item.config_id,
            payload: parsePayload(item.payload),
            deleted: Number(item.deleted) === 1,
            updated_at: toFiniteNumber(item.updated_at),
          })),
        },
      };
    } catch (error: any) {
      this.logger.error('Service - Backup - exportData - Error:', error.message);
      return null;
    }
  }

  // 从备份恢复：事务内按策略合并写入（skip 默认跳过已存在，overwrite 覆盖已存在），不删除现有数据
  async restoreData(
    user_id: number,
    backup: BackupPayload,
    strategy: RestoreStrategy = 'skip'
  ): Promise<RestoreSummary | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const data = backup.data || {};
    const booksIn = Array.isArray(data.books) ? data.books : [];
    const typesIn = Array.isArray(data.types) ? data.types : [];
    const billsIn = Array.isArray(data.bills) ? data.bills : [];
    const budgetsIn = Array.isArray(data.budgets) ? data.budgets : [];
    const monthlyIn = Array.isArray(data.budget_monthly) ? data.budget_monthly : [];
    const configIn = Array.isArray(data.config_sync) ? data.config_sync : [];

    const summary: RestoreSummary = {
      books: { created: 0 },
      types: { created: 0 },
      bills: { total: billsIn.length, restored: 0, updated: 0, skipped: 0, invalid: 0 },
      budgets: { restored: 0, updated: 0, skipped: 0, invalid: 0 },
      budget_monthly: { restored: 0, updated: 0, skipped: 0, invalid: 0 },
      config_sync: { restored: 0, updated: 0, skipped: 0, invalid: 0 },
      errors: [],
      errorCount: 0,
    };
    const pushError = (section: string, index: number, reason: string) => {
      summary.errorCount++;
      if (summary.errors.length < MAX_ERROR_DETAILS) {
        summary.errors.push({ section, index, reason });
      }
    };

    try {
      const tx = await app.mysql.beginTransaction();
      try {
        // 1. 账本按名称映射（默认账本 0 不落 books 表）
        const existingBooks = await tx.query('SELECT id, name FROM books WHERE user_id = ?', [ user_id ]);
        const bookIdByName = new Map<string, number>();
        (existingBooks || []).forEach((book: any) => {
          if (!bookIdByName.has(String(book.name))) {
            bookIdByName.set(String(book.name), Number(book.id));
          }
        });
        const ensureBook = async (name: unknown): Promise<number> => {
          const bookName = typeof name === 'string' ? name.trim() : '';
          if (!bookName) return 0;
          if (bookIdByName.has(bookName)) return bookIdByName.get(bookName) as number;
          const result: any = await tx.query('INSERT INTO books (user_id, name) VALUES (?, ?)', [ user_id, bookName ]);
          const newId = Number(result && result.insertId) || 0;
          if (newId) bookIdByName.set(bookName, newId);
          summary.books.created++;
          return newId;
        };
        for (const book of booksIn) {
          if (book && book.name) await ensureBook(book.name);
        }

        // 2. 分类按名称映射，缺失时补建
        const existingTypes = await tx.query(
          'SELECT id, name, type FROM type WHERE user_id = ? AND is_delete = 0',
          [ user_id ]
        );
        const typeIdByName = new Map<string, number>();
        (existingTypes || []).forEach((type: any) => {
          if (!typeIdByName.has(String(type.name))) {
            typeIdByName.set(String(type.name), Number(type.id));
          }
        });
        const ensureType = async (name: unknown, typeVal?: unknown, icon?: unknown): Promise<number> => {
          const typeName = typeof name === 'string' ? name.trim() : '';
          if (!typeName) return 0;
          if (typeIdByName.has(typeName)) return typeIdByName.get(typeName) as number;
          const safeType = parsePayTypeValue(typeVal) || 1;
          const safeIcon = typeof icon === 'string' ? icon : '';
          const result: any = await tx.query(
            'INSERT INTO type (name, type, icon, user_id, is_system, is_delete) VALUES (?, ?, ?, ?, 0, 0)',
            [ typeName, safeType, safeIcon, user_id ]
          );
          const newId = Number(result && result.insertId) || 0;
          if (newId) typeIdByName.set(typeName, newId);
          summary.types.created++;
          return newId;
        };
        for (const type of typesIn) {
          if (type && type.name) await ensureType(type.name, type.type, type.icon);
        }

        // 3. 账单：先校验并解析，再查区间内已有活跃账单做冲突判定
        const parsedBills: Array<{
          index: number;
          bookName: string;
          typeName: string;
          amount: number;
          payType: number;
          date: string;
          remark: string;
          clientLocalId: string | null;
          recurringCfgId: string | null;
          recurringDueDate: string | null;
        }> = [];
        for (let index = 0; index < billsIn.length; index++) {
          const item = billsIn[index] || {};
          const typeName = item.type_name === undefined || item.type_name === null ? '' : String(item.type_name).trim();
          const amount = parseAmountValue(item.amount);
          const payType = parsePayTypeValue(item.pay_type);
          const calendarDate = parseBillCalendarDate(item.date);
          const reasons: string[] = [];
          if (!typeName) reasons.push('分类名称不能为空');
          if (amount === null) reasons.push('金额需为大于 0 的数字');
          if (payType === null) reasons.push('收支类型需为 支出/收入 或 1/2');
          if (!calendarDate) reasons.push('时间格式无法识别');
          if (reasons.length > 0) {
            summary.bills.invalid++;
            pushError('bills', index, reasons.join('；'));
            continue;
          }
          const bookName = typeof item.book_name === 'string' ? item.book_name.trim() : '';
          const recurringCfgId = item.recurring_cfg_id ? String(item.recurring_cfg_id) : null;
          const recurringDueDate = item.recurring_due_date ? parseBillCalendarDate(item.recurring_due_date) : null;
          parsedBills.push({
            index,
            bookName,
            typeName: typeName as string,
            amount: amount as number,
            payType: payType as number,
            date: toBillDateTime(calendarDate as string),
            remark: item.remark === undefined || item.remark === null ? '' : String(item.remark).trim(),
            clientLocalId: item.client_local_id ? String(item.client_local_id) : null,
            recurringCfgId: recurringCfgId && recurringDueDate ? recurringCfgId : null,
            recurringDueDate: recurringCfgId && recurringDueDate ? recurringDueDate : null,
          });
        }

        // 解析账本/分类 id（缺失自动创建）
        const resolvedBills: Array<{
          bookId: number;
          typeId: number;
          typeName: string;
          amount: number;
          payType: number;
          date: string;
          remark: string;
          clientLocalId: string | null;
          recurringCfgId: string | null;
          recurringDueDate: string | null;
        }> = [];
        for (const item of parsedBills) {
          const bookId = await ensureBook(item.bookName);
          const typeId = await ensureType(item.typeName, item.payType);
          resolvedBills.push({
            bookId,
            typeId: typeId || 999,
            typeName: item.typeName,
            amount: item.amount,
            payType: item.payType,
            date: item.date,
            remark: item.remark,
            clientLocalId: item.clientLocalId,
            recurringCfgId: item.recurringCfgId,
            recurringDueDate: item.recurringDueDate,
          });
        }

        const existingByKey = new Map<string, any>();
        const recurringByKey = new Map<string, any>();
        if (resolvedBills.length > 0) {
          const dates = resolvedBills.map(item => item.date.slice(0, 10)).sort();
          const existingBills = await tx.query(
            `
              SELECT id, book_id, pay_type, amount, DATE_FORMAT(date, '%Y-%m-%d %H:%i:%s') AS date,
                     type_name, remark, client_local_id, recurring_cfg_id, recurring_due_date
              FROM bill
              WHERE user_id = ? AND deleted_at IS NULL AND date BETWEEN ? AND ?
              ORDER BY id ASC
            `,
            [ user_id, `${dates[0]} 00:00:00`, `${dates[dates.length - 1]} 23:59:59` ]
          );
          (existingBills || []).forEach((row: any) => {
            const normalized = {
              ...row,
              book_id: Number(row.book_id) || 0,
              amount: normalizeAmount(row.amount),
              pay_type: normalizePayType(row.pay_type),
              date: formatBillDateTime(row.date),
            };
            const key = conflictKey(normalized);
            if (!existingByKey.has(key)) existingByKey.set(key, normalized);
            if (row.recurring_cfg_id && row.recurring_due_date) {
              const dueDate = formatBillDateTime(row.recurring_due_date).slice(0, 10);
              const recKey = `${normalized.book_id}|${row.recurring_cfg_id}|${dueDate}`;
              if (!recurringByKey.has(recKey)) recurringByKey.set(recKey, normalized);
            }
          });
        }

        // client_local_id 唯一键含墓碑，恢复时仅在未被占用时写入
        const existingClientIds = await tx.query(
          'SELECT client_local_id FROM bill WHERE user_id = ? AND client_local_id IS NOT NULL',
          [ user_id ]
        );
        const usedClientIds = new Set<string>();
        (existingClientIds || []).forEach((row: any) => usedClientIds.add(String(row.client_local_id)));

        const pendingInserts: any[] = [];
        const pendingByKey = new Map<string, number>();
        const pendingByRecurring = new Map<string, number>();
        const updates: Array<{ id: number; row: any }> = [];

        for (const item of resolvedBills) {
          const key = conflictKey({
            book_id: item.bookId,
            date: item.date,
            amount: item.amount,
            pay_type: item.payType,
            type_name: item.typeName,
          });
          const recKey = item.recurringCfgId && item.recurringDueDate
            ? `${item.bookId}|${item.recurringCfgId}|${item.recurringDueDate}`
            : '';
          const existing = existingByKey.get(key) || (recKey ? recurringByKey.get(recKey) : undefined);
          if (existing) {
            if (strategy === 'skip') {
              summary.bills.skipped++;
            } else {
              updates.push({
                id: Number(existing.id),
                row: {
                  type_id: item.typeId,
                  type_name: item.typeName,
                  amount: item.amount,
                  pay_type: item.payType,
                  date: item.date,
                  remark: item.remark,
                },
              });
              summary.bills.updated++;
            }
            continue;
          }

          const pendingIndex = pendingByKey.get(key) ?? (recKey ? pendingByRecurring.get(recKey) : undefined);
          if (pendingIndex !== undefined) {
            if (strategy === 'skip') {
              summary.bills.skipped++;
            } else {
              const replaced = pendingInserts[pendingIndex];
              pendingInserts[pendingIndex] = {
                ...replaced,
                type_id: item.typeId,
                type_name: item.typeName,
                amount: item.amount,
                pay_type: item.payType,
                date: item.date,
                remark: item.remark,
              };
            }
            continue;
          }

          let clientLocalId: string | null = null;
          if (item.clientLocalId && !usedClientIds.has(item.clientLocalId)) {
            clientLocalId = item.clientLocalId;
            usedClientIds.add(clientLocalId);
          }
          pendingByKey.set(key, pendingInserts.length);
          if (recKey) pendingByRecurring.set(recKey, pendingInserts.length);
          pendingInserts.push({
            user_id,
            book_id: item.bookId,
            pay_type: item.payType,
            amount: item.amount,
            date: item.date,
            type_id: item.typeId,
            type_name: item.typeName,
            remark: item.remark,
            client_local_id: clientLocalId,
            recurring_cfg_id: item.recurringCfgId,
            recurring_due_date: item.recurringDueDate,
          });
        }

        for (const update of updates) {
          await tx.query(
            `
              UPDATE bill SET type_id = ?, type_name = ?, amount = ?, pay_type = ?, date = ?, remark = ?, version = version + 1
              WHERE id = ? AND user_id = ? AND deleted_at IS NULL
            `,
            [
              update.row.type_id,
              update.row.type_name,
              update.row.amount,
              update.row.pay_type,
              update.row.date,
              update.row.remark,
              update.id,
              user_id,
            ]
          );
        }

        const chunkSize = 500;
        for (let i = 0; i < pendingInserts.length; i += chunkSize) {
          const chunk = pendingInserts.slice(i, i + chunkSize);
          const result: any = await tx.insert('bill', chunk);
          summary.bills.restored += Number(result && result.affectedRows) || 0;
        }

        // 4. 预算配置恢复（按 账本+scope+分类 唯一键合并）
        const existingBudgets = await tx.query(
          'SELECT book_id, scope, category_id FROM budget WHERE user_id = ?',
          [ user_id ]
        );
        const budgetKeys = new Set<string>();
        (existingBudgets || []).forEach((row: any) => {
          budgetKeys.add(`${Number(row.book_id) || 0}|${row.scope}|${Number(row.category_id) || 0}`);
        });
        for (let index = 0; index < budgetsIn.length; index++) {
          const item = budgetsIn[index] || {};
          const scope = String(item.scope || '');
          const amount = Number(item.amount);
          if (![ 'total', 'category' ].includes(scope) || !Number.isFinite(amount) || amount <= 0 || amount > MAX_BUDGET_AMOUNT) {
            summary.budgets.invalid++;
            pushError('budgets', index, '预算维度或金额非法');
            continue;
          }
          const bookId = await ensureBook(item.book_name);
          let categoryId = 0;
          if (scope === 'category') {
            const categoryName = typeof item.category_name === 'string' ? item.category_name.trim() : '';
            if (!categoryName) {
              summary.budgets.invalid++;
              pushError('budgets', index, '分类预算缺少分类名称');
              continue;
            }
            categoryId = await ensureType(categoryName, 1);
            if (!categoryId) {
              summary.budgets.invalid++;
              pushError('budgets', index, '分类不存在');
              continue;
            }
          }
          const key = `${bookId}|${scope}|${categoryId}`;
          const updatedAt = toFiniteNumber(item.updated_at, Date.now());
          if (budgetKeys.has(key)) {
            if (strategy === 'skip') {
              summary.budgets.skipped++;
            } else {
              await tx.query(
                'UPDATE budget SET amount = ?, updated_at = ? WHERE user_id = ? AND book_id = ? AND scope = ? AND category_id = ?',
                [ amount, updatedAt, user_id, bookId, scope, categoryId ]
              );
              summary.budgets.updated++;
            }
            continue;
          }
          await tx.query(
            'INSERT INTO budget (user_id, book_id, scope, category_id, amount, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            [ user_id, bookId, scope, categoryId, amount, updatedAt ]
          );
          budgetKeys.add(key);
          summary.budgets.restored++;
        }

        // 5. 月度预算快照恢复
        const existingMonthly = await tx.query(
          'SELECT book_id, month, scope, category_id FROM budget_monthly WHERE user_id = ?',
          [ user_id ]
        );
        const monthlyKeys = new Set<string>();
        (existingMonthly || []).forEach((row: any) => {
          monthlyKeys.add(`${Number(row.book_id) || 0}|${row.month}|${row.scope}|${Number(row.category_id) || 0}`);
        });
        for (let index = 0; index < monthlyIn.length; index++) {
          const item = monthlyIn[index] || {};
          const scope = String(item.scope || '');
          const month = String(item.month || '');
          const amount = Number(item.amount);
          const carriedIn = toFiniteNumber(item.carried_in, 0);
          if (!MONTH_RE.test(month) || ![ 'total', 'category' ].includes(scope) || !Number.isFinite(amount) || amount <= 0 || amount > MAX_BUDGET_AMOUNT) {
            summary.budget_monthly.invalid++;
            pushError('budget_monthly', index, '月份、预算维度或金额非法');
            continue;
          }
          const bookId = await ensureBook(item.book_name);
          let categoryId = 0;
          if (scope === 'category') {
            const categoryName = typeof item.category_name === 'string' ? item.category_name.trim() : '';
            if (!categoryName) {
              summary.budget_monthly.invalid++;
              pushError('budget_monthly', index, '分类预算缺少分类名称');
              continue;
            }
            categoryId = await ensureType(categoryName, 1);
            if (!categoryId) {
              summary.budget_monthly.invalid++;
              pushError('budget_monthly', index, '分类不存在');
              continue;
            }
          }
          const key = `${bookId}|${month}|${scope}|${categoryId}`;
          const updatedAt = toFiniteNumber(item.updated_at, Date.now());
          if (monthlyKeys.has(key)) {
            if (strategy === 'skip') {
              summary.budget_monthly.skipped++;
            } else {
              await tx.query(
                'UPDATE budget_monthly SET amount = ?, carried_in = ?, updated_at = ? WHERE user_id = ? AND book_id = ? AND month = ? AND scope = ? AND category_id = ?',
                [ amount, carriedIn, updatedAt, user_id, bookId, month, scope, categoryId ]
              );
              summary.budget_monthly.updated++;
            }
            continue;
          }
          await tx.query(
            'INSERT INTO budget_monthly (user_id, book_id, month, scope, category_id, amount, carried_in, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [ user_id, bookId, month, scope, categoryId, amount, carriedIn, updatedAt ]
          );
          monthlyKeys.add(key);
          summary.budget_monthly.restored++;
        }

        // 6. 配置同步恢复（按 type+config_id 唯一键合并）
        const existingConfigs = await tx.query(
          'SELECT type, config_id FROM config_sync WHERE user_id = ?',
          [ user_id ]
        );
        const configKeys = new Set<string>();
        (existingConfigs || []).forEach((row: any) => {
          configKeys.add(`${row.type}|${row.config_id}`);
        });
        for (let index = 0; index < configIn.length; index++) {
          const item = configIn[index] || {};
          const type = typeof item.type === 'string' ? item.type.trim() : '';
          const configId = item.config_id === undefined || item.config_id === null ? '' : String(item.config_id);
          if (!type || !configId) {
            summary.config_sync.invalid++;
            pushError('config_sync', index, '配置类型或配置ID为空');
            continue;
          }
          const key = `${type}|${configId}`;
          const payloadStr = stringifyPayload(item.payload);
          const deleted = item.deleted ? 1 : 0;
          const updatedAt = toFiniteNumber(item.updated_at, 0);
          if (configKeys.has(key)) {
            if (strategy === 'skip') {
              summary.config_sync.skipped++;
            } else {
              await tx.query(
                'UPDATE config_sync SET payload = ?, deleted = ?, updated_at = ? WHERE user_id = ? AND type = ? AND config_id = ?',
                [ payloadStr, deleted, updatedAt, user_id, type, configId ]
              );
              summary.config_sync.updated++;
            }
            continue;
          }
          await tx.query(
            'INSERT INTO config_sync (user_id, type, config_id, payload, deleted, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            [ user_id, type, configId, payloadStr, deleted, updatedAt ]
          );
          configKeys.add(key);
          summary.config_sync.restored++;
        }

        await tx.commit();
        return summary;
      } catch (e) {
        await tx.rollback();
        throw e;
      }
    } catch (error: any) {
      this.logger.error('Service - Backup - restoreData - Error:', error.message);
      return null;
    }
  }
}
