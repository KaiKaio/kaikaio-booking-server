import { Service } from 'egg';
import { Book, MysqlResult } from '../types';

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

  // 删除账本：事务内先锁账本行，再把该账本账单迁回默认账本，最后删除账本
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
