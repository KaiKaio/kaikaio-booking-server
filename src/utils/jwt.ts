import jwt from 'jsonwebtoken';
import { JwtPayload } from '../types';

// 固定验签算法，禁止调用方降级为 HS256/none 等算法
export const ACCESS_TOKEN_ALGORITHM = 'RS256';

export interface VerifyAccessTokenOptions {
  issuer?: jwt.VerifyOptions['issuer'];
  audience?: jwt.VerifyOptions['audience'];
}

// 统一 access token 验签入口：固定 RS256；配置了 issuer / audience 时强制校验对应声明
export function verifyAccessToken(
  token: string,
  publicKey: string,
  options: VerifyAccessTokenOptions = {}
): JwtPayload {
  const verifyOptions: jwt.VerifyOptions = {
    algorithms: [ ACCESS_TOKEN_ALGORITHM ],
  };

  if (options.issuer) {
    verifyOptions.issuer = options.issuer;
  }
  if (options.audience) {
    verifyOptions.audience = options.audience;
  }

  return jwt.verify(token, publicKey, verifyOptions) as JwtPayload;
}
