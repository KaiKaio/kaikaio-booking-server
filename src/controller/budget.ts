import { Controller } from 'egg';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import { ApiResponse } from '../types';
import { MAX_BUDGET_AMOUNT } from '../service/budget';
import { isValidTimeZone } from '../utils/billDate';

dayjs.extend(customParseFormat);

export default class BudgetController extends Controller {
  /**
   * @swagger
   * /api/budget/list:
   *   get:
   *     summary: 预算配置列表
   *     description: 返回月度总预算与分类预算配置
   *     tags: [Budget]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: 成功获取预算配置
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async list(): Promise<void> {
    const { ctx, app } = this;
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

      const result = await ctx.service.budget.list(user_id);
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
      console.log(error, 'Budget - list - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/save:
   *   post:
   *     summary: 新增/更新预算
   *     description: 按 (scope, categoryId) upsert，重复提交视为更新金额
   *     tags: [Budget]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - scope
   *               - amount
   *             properties:
   *               scope:
   *                 type: string
   *                 enum: [total, category]
   *                 description: total=月度总预算，category=分类预算
   *               categoryId:
   *                 type: integer
   *                 description: 分类ID，scope=category 时必填
   *               amount:
   *                 type: number
   *                 description: 预算金额，> 0 且 <= 100000000
   *     responses:
   *       200:
   *         description: 保存成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async save(): Promise<void> {
    const { ctx, app } = this;
    const { scope, categoryId, amount } = ctx.request.body as {
      scope: string;
      categoryId?: number;
      amount: number;
    };

    if (!scope || ![ 'total', 'category' ].includes(scope)) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    const amountNum = Number(amount);
    if (!amount || Number.isNaN(amountNum) || amountNum <= 0 || amountNum > MAX_BUDGET_AMOUNT) {
      ctx.body = {
        code: 400,
        msg: '预算金额不合法',
        data: null,
      } as ApiResponse;
      return;
    }

    if (scope === 'category' && !categoryId) {
      ctx.body = {
        code: 400,
        msg: '请选择分类',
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

      // 分类预算需校验分类归属当前用户
      if (scope === 'category') {
        const valid = await ctx.service.budget.checkCategory(Number(categoryId), user_id);
        if (!valid) {
          ctx.body = {
            code: 400,
            msg: '请选择分类',
            data: null,
          } as ApiResponse;
          return;
        }
      }

      const result = await ctx.service.budget.save({
        user_id,
        scope,
        category_id: scope === 'category' ? Number(categoryId) : 0,
        amount: amountNum,
      });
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
      console.log(error, 'Budget - save - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/delete:
   *   post:
   *     summary: 删除预算
   *     description: 幂等删除，删除不存在的预算也返回成功
   *     tags: [Budget]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - scope
   *             properties:
   *               scope:
   *                 type: string
   *                 enum: [total, category]
   *               categoryId:
   *                 type: integer
   *                 description: 分类ID，scope=category 时必填
   *     responses:
   *       200:
   *         description: 删除成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async delete(): Promise<void> {
    const { ctx, app } = this;
    const { scope, categoryId } = ctx.request.body as {
      scope: string;
      categoryId?: number;
    };

    if (!scope || ![ 'total', 'category' ].includes(scope) || (scope === 'category' && !categoryId)) {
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

      const result = await ctx.service.budget.delete({
        user_id,
        scope,
        category_id: scope === 'category' ? Number(categoryId) : 0,
      });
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
        data: null,
      } as ApiResponse;
    } catch (error) {
      console.log(error, 'Budget - delete - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/progress:
   *   get:
   *     summary: 月度预算进度
   *     description: 返回指定月份各预算维度的已用金额与进度比例
   *     tags: [Budget]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: month
   *         schema:
   *           type: string
   *         required: true
   *         description: 月份 YYYY-MM
   *       - in: query
   *         name: timezone
   *         schema:
   *           type: string
   *         required: true
   *         description: IANA 时区名
   *     responses:
   *       200:
   *         description: 成功获取预算进度
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async progress(): Promise<void> {
    const { ctx, app } = this;
    const { month = '', timezone: timezoneStr = '' } = ctx.query as { month?: string; timezone?: string };

    if (
      !month || !/^\d{4}-\d{2}$/.test(month) || !dayjs(month, 'YYYY-MM', true).isValid()
      || !isValidTimeZone(timezoneStr)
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

      const result = await ctx.service.budget.progress(user_id, month, timezoneStr);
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
      console.log(error, 'Budget - progress - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
