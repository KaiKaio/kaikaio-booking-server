import { Service } from 'egg';
import crypto from 'node:crypto';
import dayjs from 'dayjs';
import jwt from 'jsonwebtoken';
import { normalizeAccessToken, verifyAccessToken } from '../utils/jwt';

export interface UserSessionRow {
  id: number;
  jti: string | null;
  device: string | null;
  ip: string | null;
  expires_at: string | Date;
  created_at: string | Date;
  revoked: number;
}

const FALLBACK_TTL_HOURS = 8;

export default class SessionService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private extractUserId(decoded: any): string | null {
    const raw = decoded?.userid || decoded?.id;
    if (raw === undefined || raw === null || raw === '') return null;
    return String(raw);
  }

  // 登记会话：幂等，尽力而为，任何异常都不阻断登录
  async register(
    rawToken: string,
    device?: string | null,
    ip?: string | null,
    refreshToken?: string | null
  ): Promise<void> {
    const token = normalizeAccessToken(rawToken);
    if (!token || !this.checkDatabase()) return;
    const { app } = this;

    try {
      const tokenHash = this.hashToken(token);
      const trimmedRefresh = typeof refreshToken === 'string' ? refreshToken.trim() : '';
      const refreshHash = trimmedRefresh ? this.hashToken(trimmedRefresh) : null;
      const existing: any[] = await app.mysql.query(
        'SELECT id FROM user_session WHERE token_hash = ?',
        [ tokenHash ]
      );
      if (existing && existing.length > 0) {
        if (refreshHash) {
          await app.mysql.query(
            'UPDATE user_session SET refresh_hash = ? WHERE id = ? AND refresh_hash IS NULL',
            [ refreshHash, existing[0].id ]
          );
        }
        return;
      }

      let decoded: any = null;
      try {
        decoded = verifyAccessToken(token, app.config.jwt.secret);
      } catch (error: any) {
        this.logger.warn('[session.register] token verify failed, skip persist: %s', error.message);
        // 解不出 payload（含 userId）则不落库
        return;
      }

      const userId = this.extractUserId(decoded);
      if (!userId) {
        this.logger.warn('[session.register] decoded payload has no userid, skip persist');
        return;
      }

      const jti = decoded?.jti ? String(decoded.jti) : null;
      const expiresAt = typeof decoded.exp === 'number' && decoded.exp > 0
        ? dayjs(decoded.exp * 1000)
        : dayjs().add(FALLBACK_TTL_HOURS, 'hour');

      const insertResult = await app.mysql.insert('user_session', {
        user_id: userId,
        jti,
        token_hash: tokenHash,
        refresh_hash: refreshHash,
        device: device ? String(device).slice(0, 128) : null,
        ip: ip ? String(ip).slice(0, 45) : null,
        expires_at: expiresAt.format('YYYY-MM-DD HH:mm:ss'),
        revoked: 0,
      });

      this.logger.info('[session.register] persisted session id=%s user_id=%s jti=%s', insertResult.insertId, userId, jti);
      if (jti === null) {
        this.logger.info('[session.register] token has no jti, expires_at fallback to +8h');
      }

      try {
        if (insertResult && insertResult.insertId !== undefined && insertResult.insertId !== null) {
          await app.mysql.query(
            'INSERT IGNORE INTO user_session_token (session_id, token_hash) VALUES (?, ?)',
            [ insertResult.insertId, tokenHash ]
          );
        }
      } catch (error: any) {
        this.logger.error('[session.register] insert user_session_token failed: %s', error.message);
      }
    } catch (error: any) {
      this.logger.error('Service - Session - register - Error:', error.message);
    }
  }

  // 按 refresh token 哈希查找绑定的会话
  async findByRefreshToken(rawRefreshToken: string): Promise<{ id: number; user_id: string; revoked: number } | null> {
    const token = typeof rawRefreshToken === 'string' ? rawRefreshToken.trim() : '';
    if (!token || !this.checkDatabase()) return null;
    const { app } = this;
    try {
      const rows: any[] = await app.mysql.query(
        'SELECT id, user_id, revoked FROM user_session WHERE refresh_hash = ? LIMIT 1',
        [ this.hashToken(token) ]
      );
      if (!Array.isArray(rows) || rows.length === 0) return null;
      return rows[0];
    } catch (error: any) {
      this.logger.error('Service - Session - findByRefreshToken - Error:', error.message);
      return null;
    }
  }

  // 统计某用户的会话总数与有效会话数
  async getUserSessionState(userId: string | number): Promise<{ total: number; active: number }> {
    if (!userId || !this.checkDatabase()) return { total: 0, active: 0 };
    const { app } = this;
    try {
      const rows: any = await app.mysql.query(
        'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN revoked = 0 AND expires_at > NOW() THEN 1 ELSE 0 END), 0) AS active FROM user_session WHERE user_id = ?',
        [ String(userId) ]
      );
      if (!Array.isArray(rows) || rows.length === 0) return { total: 0, active: 0 };
      return {
        total: Number(rows[0].total) || 0,
        active: Number(rows[0].active) || 0,
      };
    } catch (error: any) {
      this.logger.error('Service - Session - getUserSessionState - Error:', error.message);
      return { total: 0, active: 0 };
    }
  }

  // 刷新成功后轮换会话绑定：更新 refresh_hash/expires_at 并登记新 access token 哈希
  async rotate(sessionId: number, rawNewAccessToken: string, rawNewRefreshToken?: string): Promise<boolean> {
    const newToken = normalizeAccessToken(rawNewAccessToken);
    if (!sessionId || !newToken || !this.checkDatabase()) return false;
    const { app } = this;
    try {
      const trimmedRefresh = typeof rawNewRefreshToken === 'string' ? rawNewRefreshToken.trim() : '';
      const refreshHash = trimmedRefresh ? this.hashToken(trimmedRefresh) : null;
      const decoded: any = jwt.decode(newToken);
      const expiresAt = typeof decoded?.exp === 'number' && decoded.exp > 0
        ? dayjs(decoded.exp * 1000).format('YYYY-MM-DD HH:mm:ss')
        : dayjs().add(FALLBACK_TTL_HOURS, 'hour').format('YYYY-MM-DD HH:mm:ss');

      const result: any = await app.mysql.query(
        'UPDATE user_session SET refresh_hash = COALESCE(?, refresh_hash), expires_at = ? WHERE id = ? AND revoked = 0',
        [ refreshHash, expiresAt, sessionId ]
      );
      if (Number(result?.affectedRows || 0) === 0) return false;

      await app.mysql.query(
        'INSERT IGNORE INTO user_session_token (session_id, token_hash) VALUES (?, ?)',
        [ sessionId, this.hashToken(newToken) ]
      );
      return true;
    } catch (error: any) {
      this.logger.error('Service - Session - rotate - Error:', error.message);
      return false;
    }
  }

  // 按 token 精确撤销（兼容无 jti 的 token），返回原 token_hash UPDATE 的受影响行数
  async revokeByToken(rawToken: string): Promise<number> {
    const token = normalizeAccessToken(rawToken);
    if (!token || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const tokenHash = this.hashToken(token);
      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE token_hash = ?',
        [ tokenHash ]
      );
      const affected = Number(result?.affectedRows || 0);

      try {
        const linkedRows: any = await app.mysql.query(
          'SELECT session_id FROM user_session_token WHERE token_hash = ?',
          [ tokenHash ]
        );
        if (Array.isArray(linkedRows) && linkedRows.length > 0) {
          const ids = linkedRows.map((row: any) => row?.session_id);
          if (ids.length > 0) {
            const placeholders = ids.map(() => '?').join(',');
            await app.mysql.query(
              `UPDATE user_session SET revoked = 1 WHERE id IN (${placeholders})`,
              ids
            );
          }
        }
      } catch (error: any) {
        this.logger.error('Service - Session - revokeByToken linked - Error:', error.message);
      }

      return affected;
    } catch (error: any) {
      this.logger.error('Service - Session - revokeByToken - Error:', error.message);
      return 0;
    }
  }

  async revokeByJti(userId: string | number, jti: string): Promise<number> {
    if (!userId || !jti || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE user_id = ? AND jti = ?',
        [ String(userId), jti ]
      );
      return Number(result?.affectedRows || 0);
    } catch (error: any) {
      this.logger.error('Service - Session - revokeByJti - Error:', error.message);
      return 0;
    }
  }

  // 单设备撤销，仅允许操作本人的会话
  async revokeById(id: number, userId: string | number): Promise<number> {
    if (!id || !userId || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE id = ? AND user_id = ?',
        [ id, String(userId) ]
      );
      return Number(result?.affectedRows || 0);
    } catch (error: any) {
      this.logger.error('Service - Session - revokeById - Error:', error.message);
      return 0;
    }
  }

  // 撤销该用户除当前会话以外的其他未撤销会话；若当前 token 未命中已登记会话，则降级为撤销全部会话
  async revokeOthers(userId: string | number, rawCurrentToken?: string | null): Promise<number> {
    if (!userId || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const keepIds = new Set<number>();
      const token = rawCurrentToken ? normalizeAccessToken(rawCurrentToken) : '';
      if (token) {
        const tokenHash = this.hashToken(token);
        try {
          const linkedRows: any = await app.mysql.query(
            'SELECT DISTINCT t.session_id AS id FROM user_session_token t INNER JOIN user_session s ON s.id = t.session_id WHERE t.token_hash = ? AND s.user_id = ?',
            [ tokenHash, String(userId) ]
          );
          if (Array.isArray(linkedRows)) {
            for (const row of linkedRows) {
              const sid = Number(row?.id);
              if (Number.isInteger(sid) && sid > 0) keepIds.add(sid);
            }
          }
        } catch (error: any) {
          this.logger.error('Service - Session - revokeOthers linked - Error:', error.message);
        }

        const directRows: any = await app.mysql.query(
          'SELECT id FROM user_session WHERE user_id = ? AND token_hash = ?',
          [ String(userId), tokenHash ]
        );
        if (Array.isArray(directRows)) {
          for (const row of directRows) {
            const sid = Number(row?.id);
            if (Number.isInteger(sid) && sid > 0) keepIds.add(sid);
          }
        }
      }

      if (keepIds.size > 0) {
        const ids = Array.from(keepIds);
        const placeholders = ids.map(() => '?').join(',');
        const result: any = await app.mysql.query(
          `UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND id NOT IN (${placeholders})`,
          [ String(userId), ...ids ]
        );
        return Number(result?.affectedRows || 0);
      }

      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0',
        [ String(userId) ]
      );
      return Number(result?.affectedRows || 0);
    } catch (error: any) {
      this.logger.error('Service - Session - revokeOthers - Error:', error.message);
      return 0;
    }
  }

  // 全端下线：该用户全部未撤销会话置为已撤销，返回受影响行数
  async revokeAll(userId: string | number): Promise<number> {
    if (!userId || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0',
        [ String(userId) ]
      );
      return Number(result?.affectedRows || 0);
    } catch (error: any) {
      this.logger.error('Service - Session - revokeAll - Error:', error.message);
      return 0;
    }
  }

  // 有效会话列表（不返回 token_hash）
  async listActive(userId: string | number): Promise<UserSessionRow[]> {
    if (!userId || !this.checkDatabase()) return [];
    const { app } = this;
    try {
      const rows: any[] = await app.mysql.query(
        'SELECT id, jti, device, ip, expires_at, created_at, revoked FROM user_session WHERE user_id = ? AND revoked = 0 AND expires_at > NOW() ORDER BY created_at DESC',
        [ String(userId) ]
      );
      return rows || [];
    } catch (error: any) {
      this.logger.error('Service - Session - listActive - Error:', error.message);
      return [];
    }
  }

  // 校验 token 是否仍有效：已登记按会话状态判断；未登记放行（历史/未登记 token 不受影响），
  // 但该用户存在会话行且全部撤销/过期时拒绝；DB 异常 fail-open
  async isActive(userId: string | number, decoded: any, rawToken: string): Promise<boolean> {
    void decoded;
    const token = normalizeAccessToken(rawToken);
    if (!token || !this.checkDatabase()) return true;
    const { app } = this;
    try {
      const tokenHash = this.hashToken(token);

      const linkedRows: any = await app.mysql.query(
        'SELECT s.revoked FROM user_session_token t INNER JOIN user_session s ON s.id = t.session_id WHERE t.token_hash = ? LIMIT 1',
        [ tokenHash ]
      );
      if (Array.isArray(linkedRows) && linkedRows.length > 0) {
        return Number(linkedRows[0].revoked) !== 1;
      }

      const rows: any = await app.mysql.query(
        'SELECT revoked FROM user_session WHERE token_hash = ?',
        [ tokenHash ]
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return Number(rows[0].revoked) !== 1;
      }

      if (userId) {
        const state = await this.getUserSessionState(userId);
        if (state.total > 0 && state.active === 0) return false;
      }
      return true;
    } catch (error: any) {
      this.logger.error('Service - Session - isActive - Error:', error.message);
      return true;
    }
  }
}

/* eslint-disable no-unused-vars */
declare module 'egg' {
  interface IService {
    session: SessionService;
  }
}
/* eslint-enable no-unused-vars */
