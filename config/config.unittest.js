'use strict';

const { generateKeyPairSync } = require('node:crypto');

// 测试环境生成临时 RSA 密钥对，验签路径与生产一致走 RS256
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

exports.mysql = {
  client: {
    host: 'localhost',
    port: '3306',
    user: 'root',
    password: '',
    database: 'test',
  },
  app: false,
  agent: false,
};

exports.jwt = {
  // 测试用例用同一私钥签发，jsonwebtoken 验签时会自动提取对应公钥
  secret: privateKey,
};

exports.middleware = [];

// 默认关闭路由级限流，避免存量用例共享回环 IP 相互影响；限流用例会显式开启并覆盖阈值
exports.rateLimit = {
  enable: false,
};
