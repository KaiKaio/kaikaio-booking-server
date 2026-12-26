import { Application } from 'egg';

export default (app: Application): void => {
  const { router, controller, middleware } = app;
  const _jwt = middleware.jwtErr({
    secret: app.config.jwt.secret,
    issuer: app.config.jwt.verify?.issuer,
    audience: app.config.jwt.verify?.audience,
  });
  const _punch = middleware.punchGuard();
  const _uploadRateLimit = middleware.uploadRateLimit();
  const _loginIpRateLimit = middleware.rateLimit({ profile: 'loginIp', keyBy: 'ip', message: '登录请求过于频繁，请稍后再试' });
  const _loginRateLimit = middleware.rateLimit({ profile: 'login', keyBy: 'ipAndAccount', message: '登录请求过于频繁，请稍后再试' });
  const _registerRateLimit = middleware.rateLimit({ profile: 'register', keyBy: 'ip', message: '注册请求过于频繁，请稍后再试' });
  const _refreshRateLimit = middleware.rateLimit({ profile: 'refresh', keyBy: 'ip', message: '刷新令牌过于频繁，请稍后再试' });
  const _publicAuthRateLimit = middleware.rateLimit({ profile: 'publicAuth', keyBy: 'ip' });
  const _uploadIpRateLimit = middleware.rateLimit({ profile: 'uploadIp', keyBy: 'ip', message: '上传过于频繁，请稍后再试' });
  const _punchRateLimit = middleware.rateLimit({ profile: 'punch', keyBy: 'ip', message: 'Punch 请求过于频繁，请稍后再试' });
  const _punchControlRateLimit = middleware.rateLimit({ profile: 'punchControl', keyBy: 'ip', message: 'Punch 控制操作过于频繁，请稍后再试' });

  // 初始化 Swagger API 文档
  require('./middleware/swagger').default(app);
  router.post('/api/user/login', _loginIpRateLimit, _loginRateLimit, controller.user.login);
  router.post('/api/user/register', _registerRateLimit, controller.user.register); // 注册
  router.get('/api/user/get_userinfo', _jwt, controller.user.getUserInfo); // 获取用户信息
  router.post('/api/user/edit_userinfo', _jwt, controller.user.editUserInfo); // 修改用户个性签名、头像、用户名称
  router.post('/api/user/modify_pass', _jwt, controller.user.modifyPass); // 修改用户密码
  router.post('/api/user/upload/avatar', _jwt, _uploadIpRateLimit, _uploadRateLimit, controller.user.uploadAvatar); // 上传用户头像
  router.get('/api/type/list', _jwt, controller.type.list); // 获取消费类型列表
  router.get('/api/type/detail', _jwt, controller.type.detail); // 获取单个类型详情
  router.post('/api/type/add', _jwt, controller.type.add); // 添加消费类型
  router.post('/api/type/update', _jwt, controller.type.update); // 更新消费类型
  router.post('/api/type/delete', _jwt, controller.type.delete); // 删除消费类型

  router.get('/api/bill/list', _jwt, controller.bill.list); // 获取账单列表
  router.post('/api/bill/add', _jwt, controller.bill.add); // 添加账单
  router.post('/api/bill/batchAdd', _jwt, controller.bill.batchAdd); // 批量添加账单
  router.get('/api/bill/detail', _jwt, controller.bill.detail); // 获取详情
  router.post('/api/bill/update', _jwt, controller.bill.update); // 账单更新
  router.post('/api/bill/delete', _jwt, controller.bill.delete); // 获取详情
  router.get('/api/bill/data', _jwt, controller.bill.data); // 获取数据
  router.post('/api/bill/import', _jwt, controller.bill.import); // 导入账单
  router.post('/api/bill/import/preview', _jwt, controller.bill.importPreview); // 导入字段映射预览
  router.get('/api/bill/export', _jwt, controller.bill.export); // 导出账单(CSV/Excel)
  router.get('/api/bill/getEarliestItemDate', _jwt, controller.bill.getEarliestItemDate); // 查询类型最早日期
  router.get('/api/bill/getMonthList', _jwt, controller.bill.getMonthList); // 查询月份列表
  router.get('/api/bill/queyBillByMonthly', _jwt, controller.bill.queyBillByMonthly);
  router.post('/api/bill/moveBook', _jwt, controller.bill.moveBook); // 账单移动账本
  router.get('/api/bill/trashList', _jwt, controller.bill.trashList); // 回收站列表
  router.post('/api/bill/restore', _jwt, controller.bill.restore); // 恢复回收站账单
  router.post('/api/bill/purge', _jwt, controller.bill.purge); // 彻底删除回收站账单

  router.get('/api/books/list', _jwt, controller.books.list); // 获取账本列表
  router.post('/api/books/add', _jwt, controller.books.add); // 添加账本
  router.post('/api/books/update', _jwt, controller.books.update); // 账本改名
  router.post('/api/books/delete', _jwt, controller.books.delete); // 删除账本（账单迁回默认账本）

  // 习惯激励
  router.post('/api/habit/checkIn', _jwt, controller.habit.checkIn); // 记账打卡
  router.get('/api/habit/streak', _jwt, controller.habit.streak); // 查询连记数据

  // 预算辅助
  router.get('/api/budget/list', _jwt, controller.budget.list); // 预算配置列表
  router.post('/api/budget/save', _jwt, controller.budget.save); // 新增/更新预算
  router.post('/api/budget/delete', _jwt, controller.budget.delete); // 删除预算
  router.get('/api/budget/progress', _jwt, controller.budget.progress); // 月度预算进度
  router.get('/api/budget/monthly', _jwt, controller.budget.monthly); // 月度预算配置（快照优先）
  router.post('/api/budget/monthly/save', _jwt, controller.budget.monthlySave); // 保存月度预算快照
  router.post('/api/budget/monthly/delete', _jwt, controller.budget.monthlyDelete); // 删除月度预算快照
  router.get('/api/budget/monthly/progress', _jwt, controller.budget.monthlyProgress); // 月度预算进度（含滚入）
  router.get('/api/budget/history', _jwt, controller.budget.history); // 历史预算达成率

  // 配置同步
  router.post('/api/sync/pull', _jwt, controller.sync.pull); // 增量拉取配置
  router.post('/api/sync/push', _jwt, controller.sync.push); // 批量推送配置

  // 备份恢复
  router.get('/api/backup/export', _jwt, controller.backup.export); // 导出数据备份
  router.post('/api/backup/restore', _jwt, controller.backup.restore); // 从备份恢复

  // Note 路由
  router.get('/api/note/list', _jwt, controller.note.list); // 获取笔记列表
  router.post('/api/note/add', _jwt, controller.note.add); // 添加笔记
  router.post('/api/note/delete', _jwt, controller.note.delete); // 删除笔记
  router.post('/api/note/update', _jwt, controller.note.update); // 更新笔记

  // Upload 路由
  router.post('/api/upload/upload', _jwt, _uploadIpRateLimit, _uploadRateLimit, controller.upload.upload); // 上传文件（私有存储）
  router.get('/api/upload/file/:userKey/:day/:filename', _jwt, controller.upload.download); // 下载本人私有文件

  router.post('/api/user/verify', _publicAuthRateLimit, controller.user.verify); // 验证token
  router.get('/api/user/public_key', _publicAuthRateLimit, controller.user.getPublicKey); // 获取公钥
  router.post('/api/user/refresh', _refreshRateLimit, controller.user.refresh); // 刷新Token
  router.post('/api/user/logout', _publicAuthRateLimit, controller.user.logout); // 用户登出
  router.get('/api/user/sessions', _jwt, controller.user.sessions); // 获取当前有效登录设备列表
  router.post('/api/user/sessions/revoke', _jwt, controller.user.revokeSession); // 撤销指定设备会话
  router.post('/api/user/logout/all', _jwt, controller.user.logoutAll); // 全端下线

  // ZeroTier Punch
  router.get('/punch-local-network', _punchRateLimit, controller.punch.index);
  router.get('/api/nodes', _punchRateLimit, _punch, controller.punch.nodes);
  router.post('/api/punch/start', _punchControlRateLimit, _punch, controller.punch.start);
  router.post('/api/punch/stop', _punchControlRateLimit, _punch, controller.punch.stop);
  router.get('/api/punch/status', _punchRateLimit, _punch, controller.punch.status);
  router.get('/api/punch/ws-ticket', _punchRateLimit, _punch, controller.punch.wsTicket);
};
