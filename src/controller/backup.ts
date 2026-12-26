import { Controller } from 'egg';
import { ApiResponse } from '../types';
import { BACKUP_FORMAT, BACKUP_VERSION, BackupPayload, RestoreStrategy } from '../service/backup';
import { MAX_IMPORT_ROWS } from '../utils/billTransfer';

export default class BackupController extends Controller {
  /**
   * @swagger
   * /api/backup/export:
   *   get:
   *     summary: 导出用户数据备份(JSON)
   *     description: 导出当前用户的账本、自定义分类、活跃账单（不含回收站）、预算、月度预算快照与配置同步数据，可用于 /api/backup/restore 恢复
   *     tags: [Backup]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: 备份内容，data 包含 format、version、exportedAt 与 data（books/types/bills/budgets/budget_monthly/config_sync）
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       500:
   *         description: 系统错误
   */
  async export(): Promise<void> {
    const { ctx } = this;
    try {
      const user_id = ctx.state.user.userid;
      if (user_id === undefined) {
        ctx.body = {
          code: 401,
          msg: 'token无效',
          data: null,
        } as ApiResponse;
        return;
      }

      const data = await ctx.service.backup.exportData(user_id);
      if (!data) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data,
      } as ApiResponse;
    } catch (error) {
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/backup/restore:
   *   post:
   *     summary: 从备份恢复用户数据
   *     description: 请求体为 /api/backup/export 返回的 data 备份对象；事务内合并写入，不删除现有数据。账本/分类按名称匹配并自动补建，账单/预算/配置按唯一键冲突策略处理（默认 skip 跳过，overwrite 覆盖）
   *     tags: [Backup]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: strategy
   *         schema:
   *           type: string
   *           enum: [skip, overwrite]
   *           default: skip
   *         description: 冲突策略：skip=跳过已存在，overwrite=覆盖已存在
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [format, version, data]
   *             properties:
   *               format:
   *                 type: string
   *                 example: kaikaio-booking-backup
   *               version:
   *                 type: integer
   *                 example: 1
   *               data:
   *                 type: object
   *     responses:
   *       200:
   *         description: 恢复成功，data 为各模块 restored/updated/skipped/invalid 汇总与 errors 明细
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       400:
   *         description: 备份格式错误 / 策略非法 / 超过账单条数上限
   *       500:
   *         description: 系统错误
   */
  async restore(): Promise<void> {
    const { ctx } = this;
    try {
      const user_id = ctx.state.user.userid;
      if (user_id === undefined) {
        ctx.body = {
          code: 401,
          msg: 'token无效',
          data: null,
        } as ApiResponse;
        return;
      }

      const body = ctx.request.body as any;
      if (
        !body || typeof body !== 'object' || Array.isArray(body)
        || body.format !== BACKUP_FORMAT || body.version !== BACKUP_VERSION
        || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)
      ) {
        ctx.body = {
          code: 400,
          msg: '备份文件格式错误',
          data: null,
        } as ApiResponse;
        return;
      }

      const query = ctx.query as Record<string, any>;
      const strategyRaw = query.strategy !== undefined ? query.strategy : (body.strategy !== undefined ? body.strategy : 'skip');
      const strategy = String(strategyRaw || 'skip');
      if (![ 'skip', 'overwrite' ].includes(strategy)) {
        ctx.body = {
          code: 400,
          msg: '参数错误：不支持的恢复策略',
          data: null,
        } as ApiResponse;
        return;
      }

      const backup = body as BackupPayload;
      const bills = Array.isArray(backup.data.bills) ? backup.data.bills : [];
      if (bills.length > MAX_IMPORT_ROWS) {
        ctx.body = {
          code: 400,
          msg: `备份账单数超过上限（${MAX_IMPORT_ROWS} 条）`,
          data: null,
        } as ApiResponse;
        return;
      }

      const summary = await ctx.service.backup.restoreData(user_id, backup, strategy as RestoreStrategy);
      if (!summary) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }

      ctx.body = {
        code: 200,
        msg: '恢复成功',
        data: summary,
      } as ApiResponse;
    } catch (error) {
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
