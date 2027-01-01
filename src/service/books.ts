import { Service } from 'egg';
import { Book, MysqlResult } from '../types';
import { nextRev } from './sync';

export default class BooksService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  async list({ userId }: { userId: number }): Promise<Book[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;

    const sql = 'SELECT id, name FROM books WHERE user_id = ?';

    try {
      const result = await app.mysql.query(sql, [ userId ]);
      return result as Book[];
    } catch (error: any) {
      this.logger.error(error, 'Service - Books - Error');
      return null;
    }
  }

  async add(params: Omit<Book, 'id'>): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.insert('books', params);
      return result;
    } catch (error: any) {
      this.logger.error(error);
      return null;
    }
  }

  // 校验账本归属当前用户（0=默认账本，不查库）
  async assertOwned(user_id: number | string, book_id: number): Promise<boolean> {
    if (!book_id) return true;
    if (!this.checkDatabase()) return false;
    const { app } = this;
    try {
      const rows = await app.mysql.query(
        'SELECT id FROM books WHERE id = ? AND user_id = ? LIMIT 1',
        [ book_id, user_id ]
      );
      return rows.length > 0;
    } catch (error: any) {
      this.logger.error(error, 'Service - Books - assertOwned - Error');
      return false;
    }
  }

  async update(params: { id: number; user_id: number | string; name: string }): Promise<MysqlResult | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.update(
        'books',
        { name: params.name },
        { where: { id: params.id, user_id: params.user_id } }
      );
      if (!result || result.affectedRows === 0) return null;
      return result;
    } catch (error: any) {
      this.logger.error(error, 'Service - Books - update - Error');
      return null;
    }
  }

  // 删除账本：事务内先锁账本行，再把该账本账单、预算与周期账单配置迁回默认账本，最后删除账本
  async delete(
    id: number,
    user_id: number | string
  ): Promise<{ movedBills: number; deleted: number } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const tx = await app.mysql.beginTransaction();
      try {
        const rows = await tx.query(
          'SELECT id FROM books WHERE id = ? AND user_id = ? FOR UPDATE',
          [ id, user_id ]
        );
        if (!rows || rows.length === 0) {
          await tx.rollback();
          return null;
        }
        const moveResult = await tx.query(
          'UPDATE bill SET book_id = 0, version = version + 1 WHERE user_id = ? AND book_id = ?',
          [ user_id, id ]
        );
        const movedBills = Number(moveResult && moveResult.affectedRows) || 0;
        // 预算迁回默认账本：先删除与默认账本唯一键冲突的行（保留默认账本已有预算），避免 1062 撞键
        await tx.query(
          `
            DELETE b FROM budget b
            JOIN budget keep ON keep.user_id = b.user_id AND keep.book_id = 0
              AND keep.scope = b.scope AND keep.category_id = b.category_id
            WHERE b.user_id = ? AND b.book_id = ?
          `,
          [ user_id, id ]
        );
        await tx.query(
          'UPDATE budget SET book_id = 0 WHERE user_id = ? AND book_id = ?',
          [ user_id, id ]
        );
        await tx.query(
          `
            DELETE bm FROM budget_monthly bm
            JOIN budget_monthly keep ON keep.user_id = bm.user_id AND keep.book_id = 0
              AND keep.month = bm.month AND keep.scope = bm.scope AND keep.category_id = bm.category_id
            WHERE bm.user_id = ? AND bm.book_id = ?
          `,
          [ user_id, id ]
        );
        await tx.query(
          'UPDATE budget_monthly SET book_id = 0 WHERE user_id = ? AND book_id = ?',
          [ user_id, id ]
        );
        // 周期账单配置迁回默认账本：锁定 config_sync 中 recurring_bill 行，改写匹配 bookId/book_id 并递增 rev 与 updated_at
        const recurringRows = await tx.query(
          "SELECT config_id, payload, updated_at FROM config_sync WHERE user_id = ? AND type = 'recurring_bill' AND deleted = 0 FOR UPDATE",
          [ user_id ]
        );
        if (Array.isArray(recurringRows) && recurringRows.length > 0) {
          for (const row of recurringRows) {
            if (!row || row.payload === null || row.payload === undefined || row.payload === '') continue;
            let parsed: any = null;
            if (typeof row.payload === 'string') {
              try {
                parsed = JSON.parse(row.payload);
              } catch (e) {
                continue;
              }
            } else if (typeof row.payload === 'object') {
              parsed = { ...row.payload };
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;

            const hasCamelBookId = parsed.bookId !== undefined && parsed.bookId !== null && Number(parsed.bookId) === id;
            const hasSnakeBookId = parsed.book_id !== undefined && parsed.book_id !== null && Number(parsed.book_id) === id;
            if (!hasCamelBookId && !hasSnakeBookId) continue;

            if (hasCamelBookId) parsed.bookId = 0;
            if (hasSnakeBookId) parsed.book_id = 0;

            const rev = await nextRev(tx);
            const nextUpdatedAt = Math.max(Date.now(), Number(row.updated_at || 0) + 1);
            await tx.query(
              "UPDATE config_sync SET payload = ?, updated_at = ?, rev = ? WHERE user_id = ? AND type = 'recurring_bill' AND config_id = ?",
              [ JSON.stringify(parsed), nextUpdatedAt, rev, user_id, row.config_id ]
            );
          }
        }
        const deleteResult = await tx.query(
          'DELETE FROM books WHERE id = ? AND user_id = ?',
          [ id, user_id ]
        );
        const deleted = Number(deleteResult && deleteResult.affectedRows) || 0;
        await tx.commit();
        return { movedBills, deleted };
      } catch (e) {
        await tx.rollback();
        throw e;
      }
    } catch (error: any) {
      this.logger.error(error, 'Service - Books - delete - Error');
      return null;
    }
  }
}
