import { Controller } from 'egg';
import { ApiResponse } from '../types';
import { isValidSyncType } from '../service/sync';

const MAX_PUSH_ITEMS = 100;

export default class SyncController extends Controller {
  /**
   * @swagger
   * /api/sync/pull:
   *   post:
   *     summary: 增量拉取配置
   *     description: 返回 rev > since 的全部配置（含软删记录）；data.cursor 为服务端单调游标，下次 pull 的 since 应传上次响应的 cursor（serverTime 已废弃，仅为兼容保留）
   *     tags: [Sync]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               types:
   *                 type: array
   *                 items:
   *                   type: string
   *                   enum: [recurring_bill, bill_template, reminder_settings]
   *                 description: 缺省拉取全部类型
   *               since:
   *                 type: number
   *                 description: 服务端单调游标（上次 pull 响应的 data.cursor），缺省/0 表示全量
   *     responses:
   *       200:
   *         description: 拉取成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async pull(): Promise<void> {
    const { ctx, app } = this;
    const { types, since } = ctx.request.body as {
      types?: string[];
      since?: number;
    };

    if (types !== undefined && types !== null) {
      if (!Array.isArray(types) || types.some(t => !isValidSyncType(t))) {
        ctx.body = {
          code: 400,
          msg: '参数错误',
          data: null,
        } as ApiResponse;
        return;
      }
    }

    const sinceNum = Number(since) || 0;

    try {
      const token = ctx.request.header.authorization as string;
      const decode = await app.jwt.verify(token, app.config.jwt.secret);
      if (!decode) return;
      const user_id = decode.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }

      const result = await ctx.service.sync.pull(user_id, Array.isArray(types) ? types : [], sinceNum);
      if (!result) {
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
        data: result,
      } as ApiResponse;
    } catch (error) {
      console.log(error, 'Sync - pull - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/sync/push:
   *   post:
   *     summary: 批量推送配置
   *     description: 单次最多 100 条；冲突按 updatedAt 最后写入优先（LWW）；响应 data.cursor 为服务端单调游标，供下次 pull 作为 since（serverTime 已废弃，仅为兼容保留）
   *     tags: [Sync]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - items
   *             properties:
   *               items:
   *                 type: array
   *                 items:
   *                   type: object
   *                   required: [type, id, updatedAt]
   *                   properties:
   *                     type:
   *                       type: string
   *                       enum: [recurring_bill, bill_template, reminder_settings]
   *                     id:
   *                       type: string
   *                     payload:
   *                       type: object
   *                     deleted:
   *                       type: boolean
   *                     updatedAt:
   *                       type: number
   *     responses:
   *       200:
   *         description: 推送成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async push(): Promise<void> {
    const { ctx, app } = this;
    const { items } = ctx.request.body as { items?: any[] };

    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PUSH_ITEMS) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    // 校验每条数据结构，转换为 service 层字段
    const normalized: any[] = [];
    for (const item of items) {
      const { type, id, payload, deleted, updatedAt } = item || {};
      if (
        !isValidSyncType(type)
        || !id || typeof id !== 'string' || id.length > 128
        || !updatedAt || Number.isNaN(Number(updatedAt))
      ) {
        ctx.body = {
          code: 400,
          msg: '参数错误',
          data: null,
        } as ApiResponse;
        return;
      }
      normalized.push({
        type,
        id,
        payload: payload === undefined ? null : payload,
        deleted: Boolean(deleted),
        updated_at: Number(updatedAt),
      });
    }

    try {
      const token = ctx.request.header.authorization as string;
      const decode = await app.jwt.verify(token, app.config.jwt.secret);
      if (!decode) return;
      const user_id = decode.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }

      const result = await ctx.service.sync.push(user_id, normalized);
      if (!result) {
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
        data: result,
      } as ApiResponse;
    } catch (error) {
      console.log(error, 'Sync - push - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
