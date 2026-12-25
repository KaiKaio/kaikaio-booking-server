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

  /**
   * @swagger
   * /api/budget/monthly:
   *   get:
   *     summary: 月度预算配置（快照优先）
   *     description: 返回指定月份预算配置，该月存在快照时返回快照，否则回退默认配置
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
   *         description: 成功获取月度预算配置
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async monthly(): Promise<void> {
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

      const result = await ctx.service.budget.getMonthlyConfig(user_id, month);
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
      console.log(error, 'Budget - monthly - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/monthly/save:
   *   post:
   *     summary: 保存月度预算快照
   *     description: 按 month + scope + categoryId upsert 指定月份预算金额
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
   *               - month
   *               - scope
   *               - amount
   *             properties:
   *               month:
   *                 type: string
   *                 description: 预算月份 YYYY-MM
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
  async monthlySave(): Promise<void> {
    const { ctx, app } = this;
    const { month, scope, categoryId, amount } = ctx.request.body as {
      month?: string;
      scope?: string;
      categoryId?: number;
      amount?: number;
    };

    if (
      !month || !/^\d{4}-\d{2}$/.test(month) || !dayjs(month, 'YYYY-MM', true).isValid()
      || !scope || ![ 'total', 'category' ].includes(scope)
    ) {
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

      const result = await ctx.service.budget.saveMonthly({
        user_id,
        month,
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
      console.log(error, 'Budget - monthlySave - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/monthly/delete:
   *   post:
   *     summary: 删除月度预算快照
   *     description: 幂等删除指定月份预算快照，删除不存在的快照也返回成功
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
   *               - month
   *               - scope
   *             properties:
   *               month:
   *                 type: string
   *                 description: 预算月份 YYYY-MM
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
  async monthlyDelete(): Promise<void> {
    const { ctx, app } = this;
    const { month, scope, categoryId } = ctx.request.body as {
      month?: string;
      scope?: string;
      categoryId?: number;
    };

    if (
      !month || !/^\d{4}-\d{2}$/.test(month) || !dayjs(month, 'YYYY-MM', true).isValid()
      || !scope || ![ 'total', 'category' ].includes(scope)
      || (scope === 'category' && !categoryId)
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

      const result = await ctx.service.budget.deleteMonthly({
        user_id,
        month,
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
      console.log(error, 'Budget - monthlyDelete - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/monthly/progress:
   *   get:
   *     summary: 月度预算进度（含结余滚入）
   *     description: 返回指定月份总预算与分类预算的已用金额、可用金额与进度比例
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
   *         description: 成功获取月度预算进度
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async monthlyProgress(): Promise<void> {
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

      const result = await ctx.service.budget.monthlyProgress(user_id, month, timezoneStr);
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
      console.log(error, 'Budget - monthlyProgress - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/budget/history:
   *   get:
   *     summary: 历史预算达成率
   *     description: 返回起止月份（含首尾，最多 12 个月）逐月预算、结余滚入、支出与达成率
   *     tags: [Budget]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: startMonth
   *         schema:
   *           type: string
   *         required: true
   *         description: 起始月份 YYYY-MM
   *       - in: query
   *         name: endMonth
   *         schema:
   *           type: string
   *         required: true
   *         description: 结束月份 YYYY-MM
   *       - in: query
   *         name: timezone
   *         schema:
   *           type: string
   *         required: true
   *         description: IANA 时区名
   *     responses:
   *       200:
   *         description: 成功获取历史预算达成率
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async history(): Promise<void> {
    const { ctx, app } = this;
    const { startMonth = '', endMonth = '', timezone: timezoneStr = '' } = ctx.query as {
      startMonth?: string;
      endMonth?: string;
      timezone?: string;
    };

    if (
      !startMonth || !/^\d{4}-\d{2}$/.test(startMonth) || !dayjs(startMonth, 'YYYY-MM', true).isValid()
      || !endMonth || !/^\d{4}-\d{2}$/.test(endMonth) || !dayjs(endMonth, 'YYYY-MM', true).isValid()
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

      const result = await ctx.service.budget.history(user_id, startMonth, endMonth, timezoneStr);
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
      console.log(error, 'Budget - history - error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
