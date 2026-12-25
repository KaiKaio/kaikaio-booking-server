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
  rev: number | string;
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

  // 增量拉取：返回 rev > since 的全部配置（含软删记录）
  // since 为服务端单调 rev 游标，缺省/0 表示全量
  async pull(user_id: string | number, types: string[], since: number): Promise<{
    serverTime: number;
    cursor: number;
    items: any[];
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      let sql = 'SELECT rev, type, config_id, payload, deleted, updated_at FROM config_sync WHERE user_id = ? AND rev > ?';
      let params: (string | number)[] = [ user_id, since ];

      if (types && types.length > 0) {
        sql += ` AND type IN (${types.map(() => '?').join(', ')})`;
        params = params.concat(types);
      }
      sql += ' ORDER BY rev ASC';

      const rows: SyncRow[] = await app.mysql.query(sql, params);
      const items = rows.map(row => ({
        type: row.type,
        id: row.config_id,
        payload: this.parsePayload(row.payload),
        deleted: Number(row.deleted) === 1,
        updatedAt: Number(row.updated_at),
        rev: Number(row.rev),
      }));
      const cursor = rows.length > 0
        ? Math.max(...rows.map(row => Number(row.rev)))
        : since;
      // serverTime 已废弃，仅为兼容旧客户端保留；下次 pull 应传 cursor
      return { serverTime: Date.now(), cursor, items };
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
   * @return {Promise<object | null>} 服务端时间、游标与逐条采纳结果
   */
  async push(user_id: string | number, items: any[]): Promise<{
    serverTime: number;
    cursor: number;
    results: any[];
  } | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    const keyOf = (type: string, configId: string) => `${type}\u0000${configId}`;

    try {
      const tx = await app.mysql.beginTransaction();
      try {
        // 各类型现有未删除条数（用于上限校验）
        const typeCounts: Record<string, number> = {};
        const countRows = await tx.query(
          'SELECT type, COUNT(*) AS cnt FROM config_sync WHERE user_id = ? AND deleted = 0 GROUP BY type',
          [ user_id ]
        );
        countRows.forEach((row: any) => {
          typeCounts[row.type] = Number(row.cnt);
        });

        // 同一请求内重复 (type, config_id) 去重后拼接 IN 元组参数
        const pairParams: Array<string | number> = [];
        const seenKeys = new Set<string>();
        for (const item of items) {
          const key = keyOf(item.type, item.id);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            pairParams.push(item.type, item.id);
          }
        }
        const tupleSql = Array.from({ length: pairParams.length / 2 }, () => '(?, ?)').join(', ');

        // 批量锁定本次涉及的现有记录（FOR UPDATE）
        const existingMap = new Map<string, any>();
        if (pairParams.length > 0) {
          const existingRows: any[] = await tx.query(
            `SELECT type, config_id, payload, deleted, updated_at, rev FROM config_sync WHERE user_id = ? AND (type, config_id) IN (${tupleSql}) FOR UPDATE`,
            [ user_id, ...pairParams ]
          );
          existingRows.forEach(row => {
            existingMap.set(keyOf(row.type, row.config_id), {
              deleted: row.deleted,
              updated_at: row.updated_at,
            });
          });
        }

        const results: any[] = [];
        const limitRejectedIdx = new Set<number>();
        const upsertParams: any[] = [];
        let upsertCount = 0;

        // 在内存中按请求顺序模拟逐条决策，同批重复 key 以前序处理后的状态为准
        for (const item of items) {
          const { type, id: config_id, payload, deleted, updated_at } = item;
          const key = keyOf(type, config_id);
          const existing = existingMap.get(key);

          // LWW：库中版本更新则拒绝
          if (existing && Number(existing.updated_at) > updated_at) {
            results.push({
              type,
              id: config_id,
              accepted: false,
              updatedAt: Number(existing.updated_at),
              rev: 0,
            });
            continue;
          }

          // 新增条目（非软删）超出类型条数上限则拒绝
          const isNew = !existing;
          if (isNew && !deleted && (typeCounts[type] || 0) >= TYPE_LIMITS[type]) {
            limitRejectedIdx.add(results.length);
            results.push({
              type,
              id: config_id,
              accepted: false,
              updatedAt: updated_at,
              rev: 0,
            });
            continue;
          }

          const payloadStr = payload === undefined || payload === null ? null : JSON.stringify(payload);
          const deletedFlag = deleted ? 1 : 0;
          upsertParams.push(user_id, type, config_id, payloadStr, deletedFlag, updated_at);
          upsertCount++;

          if (isNew) {
            typeCounts[type] = (typeCounts[type] || 0) + (deletedFlag ? 0 : 1);
            existingMap.set(key, { deleted: deletedFlag, updated_at });
          } else {
            // 软删转正/转正转软删时同步修正计数
            const wasDeleted = Number(existing.deleted) === 1;
            if (wasDeleted && !deletedFlag) typeCounts[type] = (typeCounts[type] || 0) + 1;
            if (!wasDeleted && deletedFlag) typeCounts[type] = Math.max((typeCounts[type] || 0) - 1, 0);
            existing.deleted = deletedFlag;
            existing.updated_at = updated_at;
          }

          results.push({
            type,
            id: config_id,
            accepted: true,
            updatedAt: updated_at,
            rev: 0,
          });
        }

        // 合并全部 accepted 条目为一条多值 upsert（不手工指定 rev，由 AUTO_INCREMENT 分配）
        if (upsertCount > 0) {
          const valuesSql = Array.from({ length: upsertCount }, () => '(?, ?, ?, ?, ?, ?)').join(', ');
          await tx.query(
            `INSERT INTO config_sync (user_id, type, config_id, payload, deleted, updated_at) VALUES ${valuesSql} ON DUPLICATE KEY UPDATE payload = VALUES(payload), deleted = VALUES(deleted), updated_at = VALUES(updated_at)`,
            upsertParams
          );
        }

        // 批量取回本次涉及的所有 key 的 rev（含 LWW 拒绝项，保持旧语义）
        if (pairParams.length > 0) {
          const revRows: any[] = await tx.query(
            `SELECT type, config_id, rev FROM config_sync WHERE user_id = ? AND (type, config_id) IN (${tupleSql})`,
            [ user_id, ...pairParams ]
          );
          const revMap = new Map<string, number>();
          revRows.forEach(row => {
            revMap.set(keyOf(row.type, row.config_id), Number(row.rev));
          });
          results.forEach((r, idx) => {
            if (!limitRejectedIdx.has(idx)) {
              r.rev = revMap.get(keyOf(r.type, r.id)) ?? 0;
            }
          });
        }

        const cursor = results.reduce((max, r) => Math.max(max, Number(r.rev) || 0), 0);
        await tx.commit();
        // serverTime 已废弃，仅为兼容旧客户端保留；下次 pull 应传 cursor
        return { serverTime: Date.now(), cursor, results };
      } catch (e) {
        await tx.rollback();
        throw e;
      }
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
