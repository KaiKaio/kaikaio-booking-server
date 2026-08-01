const { WebSocketServer } = require('ws');

module.exports = app => {
  console.log('[App] App.js Loaded');

  app.punchTask = null;
  app.punchWsClients = new Set();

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

    server.on('upgrade', (request, socket, head) => {
      const url = request.url || '';

      if (url === '/ws') {
        wss.handleUpgrade(request, socket, head, ws => {
          wss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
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