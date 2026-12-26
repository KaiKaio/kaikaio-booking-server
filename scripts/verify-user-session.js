#!/usr/bin/env node
/**
 * 工单 #36 端到端验证脚本（登录成功判定 + 会话落库 + 会话列表 + 登出撤销）
 *
 * 背景：#36 上线后验证发现 user_session 为 0 行，根因是 login 成功判定错误导致
 * SessionService.register 从未被调用。本脚本一条命令依次验证：
 *   A. RSA 密钥配对预检（可选，需设置 VERIFY_JWT_PRIVATE_KEY_PATH）
 *   B. user_session 基线计数 / 最近创建时间
 *   C. POST /api/user/login 登录并提取 token
 *   D. 按 sha256(token) 核实 user_session 落库行
 *   E. GET /api/user/sessions 包含该会话
 *   F. POST /api/user/logout 后 get_userinfo 返回 401 且 DB revoked=1
 *
 * 用法：
 *   node scripts/verify-user-session.js --user=<账号> --pass=<密码>
 * 凭据也可通过环境变量 VERIFY_LOGIN_USER / VERIFY_LOGIN_PASS 提供。
 * 配置读取仓库根目录 .env（环境变量优先），仅使用 node 内置模块 + 仓库已有依赖
 * mysql2 / jsonwebtoken，不新增依赖。
 *
 * 安全：不打印明文密码，不打印 token 全文（仅打印 sha256 前 8 位）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');

const REPO_ROOT = path.resolve(__dirname, '..');

function parseEnvFile(filePath) {
  const result = {};
  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return result;
  }
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
      }
    }
    result[key] = value;
  }
  return result;
}

const fileEnv = parseEnvFile(path.join(REPO_ROOT, '.env'));

// 环境变量优先于 .env
function getConfig(name, fallback) {
  if (process.env[name] !== undefined) return process.env[name];
  if (fileEnv[name] !== undefined) return fileEnv[name];
  return fallback;
}

function normalizePublicKey(raw) {
  if (!raw) return '';
  let key = String(raw).replace(/\\n/g, '\n');
  const header = '-----BEGIN PUBLIC KEY-----';
  const footer = '-----END PUBLIC KEY-----';
  if (key.includes(header) && key.includes(footer) && !key.includes('\n')) {
    const body = key.replace(header, '').replace(footer, '').replace(/\s/g, '');
    key = `${header}\n${body}\n${footer}`;
  }
  return key;
}

function parseArgValue(prefix) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith(prefix)) return args[i].slice(prefix.length);
  }
  return undefined;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function displayValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function sendHttpRequest(method, targetUrl, options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 10000;
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(targetUrl);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = url.protocol === 'https:' ? https : http;
    const headers = { ...(opts.headers || {}) };
    const payload = opts.body === undefined
      ? null
      : Buffer.from(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    if (payload) {
      const hasContentType = Object.keys(headers).some(key => key.toLowerCase() === 'content-type');
      if (!hasContentType) headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    const req = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers,
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        resolve({ status: res.statusCode, data, text });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`request timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const results = [];

function record(step, status, message) {
  results.push({ step, status });
  console.log(`[${status}] Step ${step}: ${message}`);
}

function skipSteps(steps, reason) {
  for (let i = 0; i < steps.length; i += 1) {
    record(steps[i], 'SKIP', `SKIPPED ${reason}`);
  }
}

function stepA() {
  const privateKeyPath = getConfig('VERIFY_JWT_PRIVATE_KEY_PATH', '');
  if (!privateKeyPath) {
    record('A', 'SKIP', 'SKIPPED 密钥配对预检（未设置 VERIFY_JWT_PRIVATE_KEY_PATH）');
    return;
  }
  try {
    const privateKey = fs.readFileSync(privateKeyPath, 'utf8');
    const publicKey = normalizePublicKey(getConfig('JWT_PUBLIC_KEY', ''));
    if (!publicKey) throw new Error('JWT_PUBLIC_KEY 未配置');
    const token = jwt.sign({ userid: 'verify-user', type: 'access' }, privateKey, {
      algorithm: 'RS256',
      expiresIn: '1h',
    });
    const decoded = jwt.verify(token, publicKey, { algorithms: [ 'RS256' ] });
    if (!decoded || typeof decoded !== 'object' || decoded.userid !== 'verify-user') {
      throw new Error('验签成功但 payload 缺少 userid');
    }
    record('A', 'PASS', `密钥配对预检通过（测试 token sha256=${sha256(token).slice(0, 8)}）`);
  } catch (error) {
    record('A', 'FAIL', `密钥配对预检失败: ${error.message}`);
  }
}

async function stepB() {
  const conn = await mysql.createConnection({
    host: getConfig('MYSQL_HOST', ''),
    port: Number(getConfig('MYSQL_PORT', '3306')) || 3306,
    user: getConfig('MYSQL_USER', ''),
    password: getConfig('MYSQL_PASSWORD', ''),
    database: getConfig('MYSQL_DB', 'kaikaio-booking-db'),
    dateStrings: true,
    connectTimeout: 10000,
  });
  try {
    const [ rows ] = await conn.query('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM user_session');
    const row = rows && rows[0] ? rows[0] : {};
    record('B', 'PASS', `DB 基线 user_session count=${displayValue(row.n)} last_created_at=${displayValue(row.last)}`);
  } catch (error) {
    try {
      await conn.end();
    } catch {
      // ignore close error
    }
    throw error;
  }
  return conn;
}

async function stepC() {
  const argUser = parseArgValue('--user=');
  const argPass = parseArgValue('--pass=');
  const username = argUser !== undefined ? argUser : getConfig('VERIFY_LOGIN_USER', '');
  const password = argPass !== undefined ? argPass : getConfig('VERIFY_LOGIN_PASS', '');
  if (!username || !password) {
    record('C', 'FAIL', '缺少登录凭据（--user=/--pass= 或 VERIFY_LOGIN_USER/VERIFY_LOGIN_PASS）');
    return null;
  }
  const bookingBaseUrl = (getConfig('BOOKING_BASE_URL', 'http://127.0.0.1:7009') || 'http://127.0.0.1:7009')
    .replace(/\/+$/, '');

  let response;
  try {
    response = await sendHttpRequest('POST', `${bookingBaseUrl}/api/user/login`, {
      body: { username, password },
      timeoutMs: 10000,
    });
  } catch (error) {
    record('C', 'FAIL', `登录请求失败: ${error.message}`);
    return null;
  }

  if (!response || response.status < 200 || response.status >= 300) {
    record('C', 'FAIL', `登录 HTTP 状态异常: ${response ? response.status : 'no response'}`);
    return null;
  }
  const body = response.data && typeof response.data === 'object' ? response.data : {};
  const payload = body.data && typeof body.data === 'object' ? body.data : {};
  const token = body.token || body.accessToken || payload.token || payload.accessToken;
  if (!token || typeof token !== 'string') {
    record('C', 'FAIL', `登录响应中未找到 token（http=${response.status} code=${displayValue(body.code)} msg=${displayValue(body.msg || body.message)}）`);
    return null;
  }
  const tokenHash = sha256(token);
  record('C', 'PASS', `登录成功 http=${response.status} code=${displayValue(body.code)} tokenHash=${tokenHash.slice(0, 8)}`);
  return { token, tokenHash, bookingBaseUrl };
}

async function stepD(conn, tokenHash) {
  try {
    const [ rows ] = await conn.query(
      'SELECT id, user_id, jti, device, ip, expires_at, revoked FROM user_session WHERE token_hash = ?',
      [ tokenHash ]
    );
    if (!rows || rows.length === 0) {
      record('D', 'FAIL', `user_session 未找到 tokenHash=${tokenHash.slice(0, 8)} 的记录，请检查服务日志中的 [session.register] 前缀`);
      return null;
    }
    const row = rows[0];
    if (row.jti === null || row.jti === undefined || row.jti === '') {
      console.log('[WARN] Step D: jti 为 NULL（远程 token 无 jti，属预期行为）');
    }
    if (row.device === null || row.device === undefined || row.device === '') {
      console.log('[WARN] Step D: device 为空（属正常，不计为失败）');
    }
    const missing = [];
    if (row.ip === null || row.ip === undefined || row.ip === '') missing.push('ip');
    if (row.expires_at === null || row.expires_at === undefined || row.expires_at === '') missing.push('expires_at');
    if (missing.length > 0) {
      record('D', 'FAIL', `会话 id=${displayValue(row.id)} 缺少必要字段: ${missing.join(', ')}`);
      return row;
    }
    record('D', 'PASS', `会话已落库 id=${displayValue(row.id)} user_id=${displayValue(row.user_id)} jti=${displayValue(row.jti)} device=${displayValue(row.device)} ip=${displayValue(row.ip)} expires_at=${displayValue(row.expires_at)} revoked=${displayValue(row.revoked)}`);
    return row;
  } catch (error) {
    record('D', 'FAIL', `查询 user_session 失败: ${error.message}`);
    return null;
  }
}

async function stepE(bookingBaseUrl, token, sessionRow) {
  if (!sessionRow || sessionRow.id === undefined || sessionRow.id === null) {
    record('E', 'FAIL', '步骤 D 未取得会话 id，无法校验会话列表');
    return;
  }
  try {
    let response = await sendHttpRequest('GET', `${bookingBaseUrl}/api/user/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 10000,
    });
    if (response.status === 401) {
      // 兼容当前服务端 jwtErr 直接校验原始 authorization 的实现
      console.log('[WARN] Step E: Authorization Bearer 被拒绝(401)，改用原始 token 重试');
      response = await sendHttpRequest('GET', `${bookingBaseUrl}/api/user/sessions`, {
        headers: { Authorization: token },
        timeoutMs: 10000,
      });
    }
    if (response.status !== 200) {
      record('E', 'FAIL', `会话列表 HTTP 状态异常: ${response.status}`);
      return;
    }
    const body = response.data && typeof response.data === 'object' ? response.data : {};
    const sessions = body.data && Array.isArray(body.data.sessions) ? body.data.sessions : null;
    if (body.code !== 200 || !sessions) {
      record('E', 'FAIL', `会话列表响应异常 code=${displayValue(body.code)} sessions=${sessions ? 'array' : 'missing'}`);
      return;
    }
    const found = sessions.some(item => item && Number(item.id) === Number(sessionRow.id));
    if (!found) {
      record('E', 'FAIL', `会话列表未包含会话 id=${displayValue(sessionRow.id)}（共 ${sessions.length} 条）`);
      return;
    }
    record('E', 'PASS', `会话列表包含会话 id=${displayValue(sessionRow.id)}（共 ${sessions.length} 条）`);
  } catch (error) {
    record('E', 'FAIL', `会话列表请求失败: ${error.message}`);
  }
}

async function stepF(conn, bookingBaseUrl, token, tokenHash, sessionRow) {
  if (!sessionRow || sessionRow.id === undefined || sessionRow.id === null) {
    record('F', 'FAIL', '步骤 D 未取得会话记录，无法确认登出撤销目标');
    return;
  }

  try {
    await sendHttpRequest('POST', `${bookingBaseUrl}/api/user/logout`, {
      headers: { Authorization: `Bearer ${token}` },
      body: {},
      timeoutMs: 10000,
    });
  } catch (error) {
    record('F', 'FAIL', `登出请求失败: ${error.message}`);
    return;
  }

  const userInfoResponse = await sendHttpRequest('GET', `${bookingBaseUrl}/api/user/get_userinfo`, {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 10000,
  }).catch(error => {
    record('F', 'FAIL', `登出后 get_userinfo 请求失败: ${error.message}`);
    return null;
  });
  if (!userInfoResponse) return;
  if (userInfoResponse.status !== 401) {
    record('F', 'FAIL', `登出后 get_userinfo 期望 HTTP 401，实际 ${userInfoResponse.status}`);
    return;
  }

  let revoked = null;
  try {
    const [ rows ] = await conn.query('SELECT revoked FROM user_session WHERE token_hash = ?', [ tokenHash ]);
    revoked = rows && rows.length > 0 ? Number(rows[0].revoked) : null;
  } catch (error) {
    record('F', 'FAIL', `查询 user_session revoked 失败: ${error.message}`);
    return;
  }

  if (revoked !== 1) {
    // 兼容当前服务端 logout 直接用原始 authorization 计算 token_hash 的实现
    console.log(`[WARN] Step F: Bearer 登出后 revoked=${displayValue(revoked)}，改用原始 token 重试登出`);
    try {
      await sendHttpRequest('POST', `${bookingBaseUrl}/api/user/logout`, {
        headers: { Authorization: token },
        body: {},
        timeoutMs: 10000,
      });
      const rawUserInfo = await sendHttpRequest('GET', `${bookingBaseUrl}/api/user/get_userinfo`, {
        headers: { Authorization: token },
        timeoutMs: 10000,
      });
      if (rawUserInfo.status !== 401) {
        record('F', 'FAIL', `原始 token 登出后 get_userinfo 期望 HTTP 401，实际 ${rawUserInfo.status}`);
        return;
      }
      const [ rows ] = await conn.query('SELECT revoked FROM user_session WHERE token_hash = ?', [ tokenHash ]);
      revoked = rows && rows.length > 0 ? Number(rows[0].revoked) : null;
    } catch (error) {
      record('F', 'FAIL', `原始 token 重试登出失败: ${error.message}`);
      return;
    }
  }

  if (revoked !== 1) {
    record('F', 'FAIL', `登出后 user_session.revoked 期望 1，实际 ${displayValue(revoked)}`);
    return;
  }
  record('F', 'PASS', '登出成功：get_userinfo 返回 401，user_session.revoked=1');
}

async function main() {
  console.log('=== 工单 #36 用户会话端到端验证 ===');
  let conn = null;
  try {
    stepA();

    try {
      conn = await stepB();
    } catch (error) {
      record('B', 'FAIL', `DB 基线查询失败: ${error.message}`);
      skipSteps([ 'C', 'D', 'E', 'F' ], 'DB 基线失败');
      return;
    }

    const login = await stepC();
    if (!login) {
      skipSteps([ 'D', 'E', 'F' ], '登录未成功');
      return;
    }

    const sessionRow = await stepD(conn, login.tokenHash);
    await stepE(login.bookingBaseUrl, login.token, sessionRow);
    await stepF(conn, login.bookingBaseUrl, login.token, login.tokenHash, sessionRow);
  } finally {
    if (conn) {
      try {
        await conn.end();
      } catch {
        // ignore close error
      }
    }
    const failed = results.some(item => item.status === 'FAIL');
    console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
    process.exitCode = failed ? 1 : 0;
  }
}

main().catch(error => {
  console.error(`[FAIL] 未预期错误: ${error.message}`);
  console.log('RESULT: FAIL');
  process.exitCode = 1;
});
