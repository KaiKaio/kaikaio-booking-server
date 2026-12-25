import { Context } from 'egg';
import { checkPunchAccess } from '../utils/punchAuth';

export default function punchGuard(): any {
  return async function punchGuardMiddleware(ctx: Context, next: () => Promise<any>): Promise<void> {
    // 每次请求时读 config，禁止在工厂闭包提前捕获
    const punchConfig: any = (ctx.app.config as any).punch || {};
    const ok = checkPunchAccess({
      ip: ctx.ip,
      headerToken: ctx.get('x-punch-token') || undefined,
      configuredToken: punchConfig.token || '',
      allowLoopback: punchConfig.allowLoopback,
    });
    if (!ok) {
      ctx.status = 401;
      ctx.body = { code: 401, msg: '未授权' };
      return;
    }
    await next();
  };
}
