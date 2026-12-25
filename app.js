const { WebSocketServer } = require('ws');

let punchAuth = null;
try {
  punchAuth = require('./app/utils/punchAuth');
} catch (e) {
  console.warn('[App] punchAuth module not found (run npm run tsc first); /ws will reject non-loopback connections');
}

module.exports = app => {
  console.log('[App] App.js Loaded');

  app.punchTask = null;
  app.punchTaskId = 0;
  app.punchWsClients = new Set();
  app.punchWsTickets = punchAuth ? punchAuth.createTicketStore() : null;

  let uploadCleanupTimer = null;
  app.beforeStart(async () => {
    let cleanupExpiredUploads;
    try {
      ({ cleanupExpiredUploads } = require('./app/utils/upload'));
    } catch (e) {
      app.logger.warn('[Upload] upload util not found (run npm run build first), skip expiry cleanup');
      return;
    }

    const privateDir = app.config.privateUploadDir;
    const retentionMs = (app.config.upload && app.config.upload.retentionMs) || 0;
    if (!privateDir || retentionMs <= 0) return;

    const runCleanup = () => cleanupExpiredUploads(privateDir, retentionMs)
      .catch(err => app.logger.warn('[Upload] 过期文件清理失败:', err));
    await runCleanup();
    uploadCleanupTimer = setInterval(runCleanup, 60 * 60 * 1000);
    uploadCleanupTimer.unref();
  });

  app.beforeClose(() => {
    if (uploadCleanupTimer) clearInterval(uploadCleanupTimer);
  });

  const dbEnabled = process.env.ENABLE_DATABASE !== 'false';
  if (!dbEnabled) {
    app.logger.info('[Database] Database connection is disabled by ENABLE_DATABASE=false');
  } else if (!app.mysql) {
    app.logger.warn('[Database] MySQL plugin is not available');
  } else {
    app.logger.info('[Database] MySQL connected successfully');
  }

  app.once('server', server => {
    console.log('HTTP Server Ready');

    const wss = new WebSocketServer({
      noServer: true,
    });

    const isWsAuthorized = (request, url) => {
      if (!punchAuth) return false; // 模块缺失时 fail closed
      const punchConfig = app.config.punch || {};
      const fromHeader = request.headers['x-punch-token'];
      if (punchAuth.checkPunchAccess({
        ip: request.socket && request.socket.remoteAddress,
        headerToken: typeof fromHeader === 'string' ? fromHeader : undefined,
        configuredToken: punchConfig.token || '',
        allowLoopback: punchConfig.allowLoopback,
      })) return true;
      // 浏览器 WebSocket 不能发自定义请求头，用 /api/punch/ws-ticket 签发的一次性 ticket
      const ticket = new URL(url, 'http://localhost').searchParams.get('ticket');
      if (ticket && app.punchWsTickets) return app.punchWsTickets.consume(ticket);
      return false;
    };

    server.on('upgrade', (request, socket, head) => {
      const url = request.url || '';
      const pathname = url.split('?')[0];

      if (pathname !== '/ws') {
        socket.destroy();
        return;
      }
      if (!isWsAuthorized(request, url)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, ws => {
        wss.emit('connection', ws, request);
      });
    });

    wss.on('connection', ws => {
      console.log('WebSocket Connected');
      app.punchWsClients.add(ws);

      // 标记连接活跃
      ws.isAlive = true;

      // 心跳检测：收到 pong 回复标记为活跃
      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('close', () => {
        console.log('WebSocket Disconnected');
        app.punchWsClients.delete(ws);
      });

      ws.on('error', () => {
        app.punchWsClients.delete(ws);
      });
    });

    app.punchWss = wss;

    // 心跳保活定时器：每 30 秒 ping 一次，断开无响应的连接
    const heartbeatInterval = setInterval(() => {
      wss.clients.forEach(ws => {
        if (ws.isAlive === false) {
          console.log('WebSocket heartbeat timeout, terminating');
          app.punchWsClients.delete(ws);
          return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);

    // 服务关闭时清理定时器
    app.beforeClose(() => {
      clearInterval(heartbeatInterval);
    });
  });
};
