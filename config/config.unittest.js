'use strict';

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
  secret: '123456777',
};

exports.middleware = [];

// 默认关闭路由级限流，避免存量用例共享回环 IP 相互影响；限流用例会显式开启并覆盖阈值
exports.rateLimit = {
  enable: false,
};
