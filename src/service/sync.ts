import { Service } from 'egg';

// 配置类型枚举及单用户单类型条数上限
const TYPE_LIMITS: Record<string, number> = {
  recurring_bill: 50,
  bill_template: 30,
  reminder_settings: 1,
};

// 校验配置类型是否合法
export function isValidSyncType(type: any): boolean {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(TYPE_LIMITS, type);
}

interface SyncRow {
  id: number;
  user_id: string;
  type: string;
  config_id: string;
  payload: string | null;
  deleted: number;
  updated_at: number | string;
}

export default class SyncService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 增量拉取：返回 updatedAt > since 的全部配置（含软删记录）
  async pull(user_id: string | number, types: string[], since: number): Promise<{
    serverTime: number;
    items: any[];
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      let sql = 'SELECT type, config_id, payload, deleted, updated_at FROM config_sync WHERE user_id = ? AND updated_at > ?';
      let params: (string | number)[] = [ user_id, since ];

      if (types && types.length > 0) {
        sql += ` AND type IN (${types.map(() => '?').join(', ')})`;
        params = params.concat(types);
      }
      sql += ' ORDER BY updated_at ASC, id ASC';

      const rows: SyncRow[] = await app.mysql.query(sql, params);
      const items = rows.map(row => ({
        type: row.type,
        id: row.config_id,
        payload: this.parsePayload(row.payload),
        deleted: Number(row.deleted) === 1,
        updatedAt: Number(row.updated_at),
      }));
      return { serverTime: Date.now(), items };
    } catch (error: any) {
      this.logger.error('Service - Sync - pull - Error:', error.message);
      return null;
    }
  }

  /**
   * 批量推送（LWW 冲突解决）：
   * 同一 (type, id)，仅当请求 updatedAt >= 库中 updatedAt 时覆盖，否则保留库中版本
   * @param {string | number} user_id 用户ID
   * @param {any[]} items 待推送的配置条目列表
   * @return {Promise<object | null>} 服务端时间与逐条采纳结果
   */
  async push(user_id: string | number, items: any[]): Promise<{
    serverTime: number;
    results: any[];
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;

    // 各类型现有未删除条数（用于上限校验）
    const typeCounts: Record<string, number> = {};
    try {
      const countRows = await app.mysql.query(
        'SELECT type, COUNT(*) AS cnt FROM config_sync WHERE user_id = ? AND deleted = 0 GROUP BY type',
        [ user_id ]
      );
      countRows.forEach((row: any) => {
        typeCounts[row.type] = Number(row.cnt);
      });
    } catch (error: any) {
      this.logger.error('Service - Sync - push - count - Error:', error.message);
      return null;
    }

    const results: any[] = [];
    try {
      for (const item of items) {
        const { type, id: config_id, payload, deleted, updated_at } = item;

        const existing: SyncRow[] = await app.mysql.query(
          'SELECT payload, deleted, updated_at FROM config_sync WHERE user_id = ? AND type = ? AND config_id = ?',
          [ user_id, type, config_id ]
        );

        // LWW：库中版本更新则拒绝
        if (existing.length > 0 && Number(existing[0].updated_at) > updated_at) {
          results.push({
            type,
            id: config_id,
            accepted: false,
            updatedAt: Number(existing[0].updated_at),
          });
          continue;
        }

        // 新增条目（非软删）超出类型条数上限则拒绝
        const isNew = existing.length === 0;
        if (isNew && !deleted && (typeCounts[type] || 0) >= TYPE_LIMITS[type]) {
          results.push({
            type,
            id: config_id,
            accepted: false,
            updatedAt: updated_at,
          });
          continue;
        }

        const payloadStr = payload === undefined || payload === null ? null : JSON.stringify(payload);
        const deletedFlag = deleted ? 1 : 0;

        if (isNew) {
          await app.mysql.insert('config_sync', {
            user_id,
            type,
            config_id,
            payload: payloadStr,
            deleted: deletedFlag,
            updated_at,
          });
          typeCounts[type] = (typeCounts[type] || 0) + (deletedFlag ? 0 : 1);
        } else {
          // 软删转正/转正转软删时同步修正计数
          const wasDeleted = Number(existing[0].deleted) === 1;
          await app.mysql.query(
            'UPDATE config_sync SET payload = ?, deleted = ?, updated_at = ? WHERE user_id = ? AND type = ? AND config_id = ?',
            [ payloadStr, deletedFlag, updated_at, user_id, type, config_id ]
          );
          if (wasDeleted && !deletedFlag) typeCounts[type] = (typeCounts[type] || 0) + 1;
          if (!wasDeleted && deletedFlag) typeCounts[type] = Math.max((typeCounts[type] || 0) - 1, 0);
        }

        results.push({
          type,
          id: config_id,
          accepted: true,
          updatedAt: updated_at,
        });
      }
      return { serverTime: Date.now(), results };
    } catch (error: any) {
      this.logger.error('Service - Sync - push - Error:', error.message);
      return null;
    }
  }

  private parsePayload(payload: string | null): any {
    if (payload === null || payload === undefined || payload === '') return null;
    try {
      return JSON.parse(payload);
    } catch (e) {
      return payload;
    }
  }
}
