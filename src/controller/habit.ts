import { Controller } from 'egg';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import { ApiResponse } from '../types';

dayjs.extend(customParseFormat);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default class HabitController extends Controller {
  /**
   * @swagger
   * /api/habit/checkIn:
   *   post:
   *     summary: 记账打卡
   *     description: 客户端记账成功后调用，同一天重复调用幂等；返回连记数据与本次新达成的里程碑
   *     tags: [Habit]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - dates
   *               - timezone
   *             properties:
   *               dates:
   *                 type: array
   *                 items:
   *                   type: string
   *                 description: 发生记账的自然日列表（1~31 条，YYYY-MM-DD）
   *               timezone:
   *                 type: string
   *                 description: IANA 时区名
   *     responses:
   *       200:
   *         description: 打卡成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async checkIn(): Promise<void> {
    const { ctx, app } = this;
    const { dates, timezone: timezoneStr } = ctx.request.body as {
      dates: string[];
      timezone: string;
    };

    if (
      !Array.isArray(dates) || dates.length < 1 || dates.length > 31
      || dates.some(d => typeof d !== 'string' || !DATE_RE.test(d) || !dayjs(d, 'YYYY-MM-DD', true).isValid())
      || !timezoneStr
    ) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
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

      const result = await ctx.service.habit.checkIn(user_id, timezoneStr);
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
      console.log(error, 'Habit - checkIn - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/habit/streak:
   *   get:
   *     summary: 查询连记数据
   *     description: 客户端进入统计页/"我的"页时拉取，milestonesReached 恒为空数组
   *     tags: [Habit]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: timezone
   *         schema:
   *           type: string
   *         required: true
   *         description: IANA 时区名
   *     responses:
   *       200:
   *         description: 成功获取连记数据
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async streak(): Promise<void> {
    const { ctx, app } = this;
    const { timezone: timezoneStr = '' } = ctx.query as { timezone?: string };

    if (!timezoneStr) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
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

      const result = await ctx.service.habit.getStreakData(user_id, timezoneStr);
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
      console.log(error, 'Habit - streak - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
