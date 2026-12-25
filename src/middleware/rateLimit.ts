import { Context } from 'egg';

export interface RateLimitOptions {
  profile?: string;
  windowMs?: number;
  max?: number;
  keyBy?: 'ip' | 'ipAndAccount' | 'user';
  message?: string;
  maxBuckets?: number;
}

interface FailureRecord {
  count: number;
  lockUntil: number;
  updatedAt: number;
}

const buckets = new Map<string, number[]>();
const failures = new Map<string, FailureRecord>();

export function resetRateLimitState(): void {
  buckets.clear();
  failures.clear();
}

function positive(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function buildSubject(ctx: Context, keyBy: RateLimitOptions['keyBy']): string {
  if (keyBy === 'ipAndAccount') {
    const body: any = ctx.request.body || {};
    const account = String(body.username || body.userName || '')
      .trim()
      .toLowerCase()
      .slice(0, 128);
    return `${ctx.ip}:${account || '-'}`;
  }
  if (keyBy === 'user') {
    const user: any = ctx.state.user;
    return String(user?.id || user?.userid || ctx.ip);
  }
  return ctx.ip || 'unknown';
}

function setLimitHeaders(ctx: Context, limit: number, remaining: number, resetSeconds: number): void {
  ctx.set('X-RateLimit-Limit', String(limit));
  ctx.set('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  ctx.set('X-RateLimit-Reset', String(resetSeconds));
}

function rejectTooMany(ctx: Context, retryAfterSeconds: number, message: string): void {
  ctx.set('Retry-After', String(Math.max(1, retryAfterSeconds)));
  ctx.status = 429;
  ctx.body = { code: 429, msg: message, data: null };
}

function pruneStores(now: number, windowMs: number, maxBuckets: number): void {
  for (const [ key, times ] of buckets) {
    const active = times.filter(time => now - time < windowMs);
    if (active.length === 0) buckets.delete(key);
    else buckets.set(key, active);
  }
  for (const [ key, record ] of failures) {
    if (record.lockUntil <= now && now - record.updatedAt >= windowMs) failures.delete(key);
  }
  if (buckets.size > maxBuckets) {
    const overflow = buckets.size - maxBuckets;
    let removed = 0;
    for (const key of buckets.keys()) {
      buckets.delete(key);
      if (++removed >= overflow) break;
    }
  }
}

export default function rateLimit(options: RateLimitOptions = {}): any {
  const namespace = options.profile || 'default';
  const keyBy = options.keyBy || 'ip';
  const maxBuckets = positive(options.maxBuckets, 20000);

  return async function rateLimitMiddleware(ctx: Context, next: () => Promise<any>): Promise<void> {
    // 每次请求读取配置，支持环境调整与测试覆盖
    const rateLimitConfig: any = (ctx.app.config as any).rateLimit || {};
    const profileConfig: any = (options.profile && rateLimitConfig[options.profile]) || {};
    if (rateLimitConfig.enable === false || profileConfig.enable === false) {
      await next();
      return;
    }

    const windowMs = positive(profileConfig.windowMs ?? options.windowMs, 60 * 1000);
    const max = positive(profileConfig.max ?? options.max, 60);
    const message = profileConfig.message || options.message || '请求过于频繁，请稍后再试';
    const maxFailures = positive(profileConfig.maxFailures, 0);
    const backoffBaseMs = positive(profileConfig.backoffBaseMs, 30 * 1000);
    const backoffMaxMs = positive(profileConfig.backoffMaxMs, 15 * 60 * 1000);
    const failureWindowMs = positive(profileConfig.failureWindowMs, Math.max(windowMs, 15 * 60 * 1000));

    const now = Date.now();
    const bucketKey = `${namespace}:${buildSubject(ctx, keyBy)}`;

    if (buckets.size > maxBuckets || failures.size > maxBuckets) {
      pruneStores(now, failureWindowMs, maxBuckets);
    }

    let failureRecord = failures.get(bucketKey);
    if (failureRecord && failureRecord.lockUntil <= now && now - failureRecord.updatedAt > failureWindowMs) {
      failureRecord = undefined;
    }

    if (maxFailures > 0 && failureRecord && failureRecord.lockUntil > now) {
      const retryAfter = Math.ceil((failureRecord.lockUntil - now) / 1000);
      setLimitHeaders(ctx, max, 0, retryAfter);
      rejectTooMany(ctx, retryAfter, '登录失败次数过多，请稍后再试');
      return;
    }

    const recent = (buckets.get(bucketKey) || []).filter(time => now - time < windowMs);
    if (recent.length >= max) {
      const retryAfter = Math.ceil((recent[0] + windowMs - now) / 1000);
      setLimitHeaders(ctx, max, 0, retryAfter);
      rejectTooMany(ctx, retryAfter, message);
      return;
    }

    recent.push(now);
    buckets.set(bucketKey, recent);
    setLimitHeaders(ctx, max, max - recent.length, Math.ceil(windowMs / 1000));

    await next();

    if (maxFailures > 0) {
      const body: any = ctx.body || {};
      // 远程用户服务不可达不计入账号失败次数，避免上游故障导致正常用户被锁
      const isUpstreamUnavailable = body.code === 502 || body.code === 503 ||
        /无法连接到远程用户服务/.test(String(body.msg || ''));
      if (isUpstreamUnavailable) return;

      const hasToken = Boolean(body.accessToken || body.data?.accessToken || body.token || body.data?.token);
      const isSuccess = ctx.status >= 200 && ctx.status < 300 && (body.code === 200 || hasToken);

      if (isSuccess) {
        failures.delete(bucketKey);
        return;
      }

      const count = (failureRecord?.count || 0) + 1;
      let lockUntil = 0;
      if (count >= maxFailures) {
        const exponent = Math.min(count - maxFailures, 10);
        const lockMs = Math.min(backoffBaseMs * Math.pow(2, exponent), backoffMaxMs);
        lockUntil = Date.now() + lockMs;
      }
      failures.set(bucketKey, { count, lockUntil, updatedAt: Date.now() });
    }
  };
}
