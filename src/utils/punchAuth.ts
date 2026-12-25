import crypto from 'node:crypto';

const LOOPBACK_IPS = new Set([ '127.0.0.1', '::1', '::ffff:127.0.0.1' ]);

/**
 * 仅白名单回环地址；禁止使用 XFF / ctx.ips
 * @param {string | null | undefined} ip 对端地址（来自 socket，不可信输入）
 */
export function isLoopbackIp(ip?: string | null): boolean {
  if (!ip) return false;
  return LOOPBACK_IPS.has(ip);
}

/**
 * timing-safe 比较；configured 为空视为未设置，一律 false
 * @param {unknown} provided 请求携带的 token
 * @param {string} configured 服务端配置的 token
 */
export function isTokenMatch(provided: unknown, configured: string): boolean {
  if (!configured || typeof provided !== 'string' || provided.length === 0) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(configured).digest();
  return crypto.timingSafeEqual(a, b);
}

export interface PunchAccessParams {
  ip?: string | null;
  headerToken?: string | null;
  configuredToken: string;
  /** undefined/true 允许回环豁免；false 关闭 */
  allowLoopback?: boolean;
}

export function checkPunchAccess(params: PunchAccessParams): boolean {
  if (params.allowLoopback !== false && isLoopbackIp(params.ip)) return true;
  return isTokenMatch(params.headerToken, params.configuredToken);
}

export interface TicketStore {
  issue(): string;
  /** 一次性消费：不存在/已过期/已用过均返回 false。@param {string} ticket 待消费的 ticket */
  // eslint-disable-next-line no-unused-vars
  consume(ticket: string): boolean;
}

export function createTicketStore(opts?: { ttlMs?: number }): TicketStore {
  const ttl = opts?.ttlMs ?? 60_000;
  const map = new Map<string, number>();
  return {
    issue(): string {
      const ticket = crypto.randomBytes(16).toString('hex');
      map.set(ticket, Date.now() + ttl);
      return ticket;
    },
    consume(ticket: string): boolean {
      const exp = map.get(ticket);
      if (exp === undefined) return false;
      map.delete(ticket);
      return exp > Date.now();
    },
  };
}
