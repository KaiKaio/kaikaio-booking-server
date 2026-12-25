import { Context } from 'egg';
import { verifyAccessToken, VerifyAccessTokenOptions } from '../utils/jwt';

export default function jwtErr(options: { secret: string } & VerifyAccessTokenOptions): any {
  return async function jwtErrMiddleware(ctx: Context, next: () => Promise<any>): Promise<void> {
    const token = ctx.request.header.authorization;
    if (token !== 'null' && token) {
      try {
        const decoded = verifyAccessToken(token as string, options.secret, {
          issuer: options.issuer,
          audience: options.audience,
        });
        const decodedAny = decoded as any;
        const userId = decodedAny.userid || decodedAny.id;
        const active = await ctx.service.session.isActive(userId, decoded, token as string);
        if (!active) {
          if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
          ctx.status = 401;
          ctx.body = {
            code: 401,
            msg: '登录已失效，请重新登录',
          };
          return;
        }
        ctx.state.user = decoded;
        await next();
      } catch (error) {
        console.log('error', error);
        if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
        ctx.status = 401;
        ctx.body = {
          msg: '登录已过期，请重新登录',
          code: 401,
        };
        return;
      }
    } else {
      if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
      ctx.status = 401;
      ctx.body = {
        code: 401,
      };
      return;
    }
  };
}
