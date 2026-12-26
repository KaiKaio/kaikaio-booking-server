/* eslint valid-jsdoc: "off" */

'use strict';

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');

const envValue = name => {
  const value = process.env[name];
  return value === undefined || value === '' ? '' : value;
};

// 兼容已废弃的环境变量名：优先使用当前变量名，旧变量给出明确告警
const resolveEnvAlias = (currentName, legacyName) => {
  const current = envValue(currentName);
  const legacy = envValue(legacyName);
  if (!legacy) return current;
  if (!current) {
    console.warn(`[config] 环境变量 ${legacyName} 已废弃，请改用 ${currentName}；当前已按 ${currentName} 兼容读取`);
    return legacy;
  }
  console.warn(`[config] 环境变量 ${legacyName} 已废弃且被忽略，请改用 ${currentName}`);
  return current;
};

/**
 * @param {Egg.EggAppInfo} appInfo app info
 */
module.exports = appInfo => {
  /**
   * built-in config
   * @type {Egg.EggAppConfig}
   **/
  const config = exports = {};

  const mysqlDatabase = resolveEnvAlias('MYSQL_DB', 'MYSQL_DATABASE') || 'kaikaio-booking-db';
  const appPort = Number(resolveEnvAlias('PORT', 'APP_PORT')) || 7009;

  if (envValue('JWT_SECRET_KEY')) {
    console.warn('[config] 环境变量 JWT_SECRET_KEY 已废弃且不会被读取；JWT 使用 RSA 公钥，请配置 JWT_PUBLIC_KEY 或放置 config/ssl_key/rsa_public_key.pem');
  }

  let public_key = process.env.JWT_PUBLIC_KEY || '';

  if (!public_key) {
    const keyPath = path.join(appInfo.baseDir, 'config/ssl_key/rsa_public_key.pem');
    if (fs.existsSync(keyPath)) {
      public_key = fs.readFileSync(keyPath, 'utf8');
    }
  } else {
    // Fix for PowerShell/Docker env var flattening newlines
    const header = '-----BEGIN PUBLIC KEY-----';
    const footer = '-----END PUBLIC KEY-----';
    if (public_key.includes(header) && public_key.includes(footer) && !public_key.includes('\n')) {
      // Remove header, footer, and spaces, then reconstruct
      const body = public_key.replace(header, '').replace(footer, '').replace(/\s/g, '');
      public_key = `${header}\n${body}\n${footer}`;
    }
  }

  if (!public_key && process.env.EGG_SERVER_ENV !== 'unittest') {
    throw new Error('[config] 缺少 JWT 公钥：请设置环境变量 JWT_PUBLIC_KEY，或将公钥文件放到 config/ssl_key/rsa_public_key.pem');
  }

  // use for cookie sign key, should change to your own and keep security
  config.keys = process.env.EGG_KEYS || '';
  if (!config.keys) {
    throw new Error('[config] 缺少环境变量 EGG_KEYS，请在 .env 或环境变量中设置随机字符串（≥32 位）');
  }

  const positiveNumber = (value, fallback) => {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : fallback;
  };
  const nonNegativeNumber = (value, fallback) => {
    if (value === undefined || value === '') return fallback;
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  };
  const rateLimitProfile = (prefix, windowMs, max, extra = {}) => ({
    windowMs: positiveNumber(process.env[`RATE_LIMIT_${prefix}_WINDOW_MS`], windowMs),
    max: positiveNumber(process.env[`RATE_LIMIT_${prefix}_MAX`], max),
    ...extra,
  });

  // add your middleware config here
  config.middleware = [ 'apiLogger' ];

  // 访问日志默认 10% 采样 + 内存队列批量写库，并排除高频只读/静态路径
  config.apiLogger = {
    excludePaths: [
      '/', '/health', '/favicon.ico', '/swagger.json',
      '/api/user/public_key', '/api/user/get_userinfo',
      '/api/bill/list', '/api/bill/data', '/api/type/list',
      '/api/punch/status', '/api/nodes',
    ],
    excludePrefixes: [ '/public/', '/api-docs' ],
    sampleRate: nonNegativeNumber(process.env.API_LOG_SAMPLE_RATE, 0.1),
    batchSize: positiveNumber(process.env.API_LOG_BATCH_SIZE, 50),
    flushIntervalMs: positiveNumber(process.env.API_LOG_FLUSH_INTERVAL_MS, 5000),
    maxQueueSize: positiveNumber(process.env.API_LOG_MAX_QUEUE_SIZE, 1000),
  };

  // 公共接口分维度限流；登录按 IP+账号 计数并在连续失败后指数退避锁定
  config.rateLimit = {
    loginIp: rateLimitProfile('LOGIN_IP', 60 * 1000, 50),
    login: rateLimitProfile('LOGIN', 60 * 1000, 10, {
      maxFailures: positiveNumber(process.env.LOGIN_MAX_FAILURES, 5),
      backoffBaseMs: positiveNumber(process.env.LOGIN_BACKOFF_BASE_MS, 30 * 1000),
      backoffMaxMs: positiveNumber(process.env.LOGIN_BACKOFF_MAX_MS, 15 * 60 * 1000),
    }),
    register: rateLimitProfile('REGISTER', 10 * 60 * 1000, 10),
    refresh: rateLimitProfile('REFRESH', 60 * 1000, 30),
    publicAuth: rateLimitProfile('PUBLIC_AUTH', 60 * 1000, 120),
    uploadIp: rateLimitProfile('UPLOAD_IP', 60 * 1000, 30),
    punch: rateLimitProfile('PUNCH', 60 * 1000, 60),
    punchControl: rateLimitProfile('PUNCH_CONTROL', 60 * 1000, 10),
  };

  // Punch 内网探测工具鉴权：PUNCH_TOKEN 为共享密钥（≥32 位随机，经环境变量注入）。
  // 未设置时仅本机回环地址可访问 /api/punch*、/api/nodes、/ws。
  // PUNCH_ALLOW_LOOPBACK=false 可关闭回环豁免（仅认 token）。
  config.punch = {
    token: process.env.PUNCH_TOKEN || '',
    allowLoopback: process.env.PUNCH_ALLOW_LOOPBACK !== 'false',
  };

  const jwtIssuer = envValue('JWT_ISSUER');
  const jwtAudience = envValue('JWT_AUDIENCE');

  config.jwt = {
    // secret: 'Kaikaio',
    secret: public_key,
    sign: { // jwt.sign(***,***,[options,***])方法中，options的默认设置可以在这里配置；
      // 固定 RS256，避免签发端使用 HS256/none 等可降级算法
      algorithm: 'RS256',
      // 过期时间8小时
      expiresIn: 8 * (60 * 60), // 多少s后过期。actionToken.js中,jwt.sing(plyload,secret,{expiresIn:number})会被合并，调用时设置优先级更高;
      ...(jwtIssuer ? { issuer: jwtIssuer } : {}),
      ...(jwtAudience ? { audience: jwtAudience } : {}),
    },
    verify: {
      // 验签固定 RS256，拒绝 HS256 算法混淆与 none 算法伪造
      algorithms: [ 'RS256' ],
      // 可选：配置后强制校验签发者与受众（需上游签发服务同步写入对应 iss/aud 声明）
      ...(jwtIssuer ? { issuer: jwtIssuer } : {}),
      ...(jwtAudience ? { audience: jwtAudience } : {}),
    },
  };

  config.multipart = {
    mode: 'file',
    fileSize: '25mb',
    whitelist: [ '.csv', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp3' ],
  };

  // 上传安全：真实内容校验 + 随机文件名在 utils/upload.ts 强制执行
  config.upload = {
    maxFileSizeBytes: positiveNumber(process.env.UPLOAD_MAX_FILE_SIZE_BYTES, 25 * 1024 * 1024),
    userQuotaBytes: positiveNumber(process.env.UPLOAD_USER_QUOTA_BYTES, 200 * 1024 * 1024),
    avatarQuotaBytes: positiveNumber(process.env.AVATAR_USER_QUOTA_BYTES, 20 * 1024 * 1024),
    rateLimitWindowMs: positiveNumber(process.env.UPLOAD_RATE_LIMIT_WINDOW_MS, 60 * 1000),
    rateLimitMax: positiveNumber(process.env.UPLOAD_RATE_LIMIT_MAX, 20),
    // 通用私有上传默认保留 7 天；头像不做过期清理
    retentionMs: positiveNumber(process.env.UPLOAD_RETENTION_DAYS, 7) * 24 * 60 * 60 * 1000,
  };

  // 备份恢复接口提交完整 JSON 备份，放宽请求体上限（默认 1mb 对大备份不足）
  config.bodyParser = {
    jsonLimit: '10mb',
  };

  config.security = {
    csrf: {
      enable: false,
      ignoreJSON: true,
    },
    domainWhiteList: [ '*' ], // 配置白名单
  };
  config.cors = {
    // origin:'*', //允许所有跨域访问，注释掉则允许上面 白名单 访问
    // App 使用请求头 Authorization 传递 token，不依赖 Cookie，因此关闭 credentials，
    // 避免 domainWhiteList:['*'] + credentials:true 这一跨域高危组合。
    credentials: false, // 不允许 Cookie 跨域
    allowMethods: 'GET,HEAD,PUT,POST,DELETE,PATCH',
  };


  // add your user config here
  const userConfig = {
    // myAppName: 'egg',
    // 头像继续放公开静态目录；通用上传改存非公开私有目录，通过鉴权接口下载
    uploadDir: process.env.UPLOAD_DIR || 'app/public/upload',
    privateUploadDir: path.resolve(appInfo.baseDir, process.env.PRIVATE_UPLOAD_DIR || 'data/upload'),
  };

  exports.mysql = {
    enable: process.env.ENABLE_DATABASE !== 'false',
    client: {
      connectionLimit: 3, // 最大连接数
      waitForConnections: true,
      queueLimit: 0, // 队列中的请求数限制，0为不限制
      host: process.env.MYSQL_HOST,
      port: process.env.MYSQL_PORT || '3306',
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD,
      database: mysqlDatabase,
      charset: 'utf8mb4',
    },
    app: true,
    agent: false,
  };

  if (exports.mysql.enable && (!process.env.MYSQL_HOST || !process.env.MYSQL_PASSWORD)) {
    throw new Error('[config] 数据库已启用但缺少环境变量 MYSQL_HOST / MYSQL_PASSWORD，请设置后重启（或 ENABLE_DATABASE=false 关闭数据库）');
  }

  config.cluster = {
    listen: {
      path: '',
      port: appPort,
      // 生产建议绑定 ZeroTier 网卡 IP 收窄暴露面
      hostname: process.env.BIND_HOST || '0.0.0.0',
    },
  };

  return {
    ...config,
    ...userConfig,
  };
};
