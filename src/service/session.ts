import { Service } from 'egg';
import crypto from 'node:crypto';
import dayjs from 'dayjs';
import { verifyAccessToken } from '../utils/jwt';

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
  async register(token: string, device?: string | null, ip?: string | null): Promise<void> {
    if (!token || !this.checkDatabase()) return;
    const { app } = this;

    try {
      const tokenHash = this.hashToken(token);
      const existing: any[] = await app.mysql.query(
        'SELECT id FROM user_session WHERE token_hash = ?',
        [ tokenHash ]
      );
      if (existing && existing.length > 0) return;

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
        device: device ? String(device).slice(0, 128) : null,
        ip: ip ? String(ip).slice(0, 45) : null,
        expires_at: expiresAt.format('YYYY-MM-DD HH:mm:ss'),
        revoked: 0,
      });

      this.logger.info('[session.register] persisted session id=%s user_id=%s jti=%s', insertResult.insertId, userId, jti);
      if (jti === null) {
        this.logger.info('[session.register] token has no jti, expires_at fallback to +8h');
      }
    } catch (error: any) {
      this.logger.error('Service - Session - register - Error:', error.message);
    }
  }

  // 按 token 精确撤销（兼容无 jti 的 token），返回受影响行数
  async revokeByToken(token: string): Promise<number> {
    if (!token || !this.checkDatabase()) return 0;
    const { app } = this;
    try {
      const tokenHash = this.hashToken(token);
      const result: any = await app.mysql.query(
        'UPDATE user_session SET revoked = 1 WHERE token_hash = ?',
        [ tokenHash ]
      );
      return Number(result?.affectedRows || 0);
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

  // 校验 token 是否仍有效：未登记行放行（历史/未登记 token 不受影响），DB 异常 fail-open
  async isActive(userId: string | number, decoded: any, token: string): Promise<boolean> {
    void userId;
    void decoded;
    if (!token || !this.checkDatabase()) return true;
    const { app } = this;
    try {
      const tokenHash = this.hashToken(token);
      const rows: any[] = await app.mysql.query(
        'SELECT revoked FROM user_session WHERE token_hash = ?',
        [ tokenHash ]
      );
      if (!rows || rows.length === 0) return true;
      return Number(rows[0].revoked) !== 1;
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
