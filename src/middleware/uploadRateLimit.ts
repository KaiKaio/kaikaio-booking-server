import { Context } from 'egg';
import { getUploadUserId } from '../utils/upload';

const buckets = new Map<string, number[]>();

export default function uploadRateLimit(): any {
  return async function uploadRateLimitMiddleware(ctx: Context, next: () => Promise<any>): Promise<void> {
    const userId = getUploadUserId(ctx.state.user);
    if (!userId) {
      if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
      ctx.status = 401;
      ctx.body = { code: 401, msg: '未授权', data: null };
      return;
    }

    // 每次请求读取配置，避免测试或动态配置调整被闭包缓存
    const uploadConfig: any = (ctx.app.config as any).upload || {};
    const windowMs = uploadConfig.rateLimitWindowMs || 60 * 1000;
    const maxRequests = uploadConfig.rateLimitMax || 20;
    const now = Date.now();
    const recent = (buckets.get(userId) || []).filter(time => now - time < windowMs);

    if (recent.length >= maxRequests) {
      if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
      ctx.status = 429;
      ctx.body = { code: 429, msg: '上传过于频繁，请稍后再试', data: null };
      return;
    }

    recent.push(now);
    buckets.set(userId, recent);

    // 防止长生命周期进程中恶意构造大量用户 ID 撑大内存
    if (buckets.size > 10000) {
      for (const [ key, times ] of buckets) {
        const active = times.filter(time => now - time < windowMs);
        if (active.length === 0) buckets.delete(key);
        else buckets.set(key, active);
      }
    }

    await next();
  };
}
