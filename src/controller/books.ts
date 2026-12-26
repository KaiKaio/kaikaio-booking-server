import { Controller } from 'egg';
import { ApiResponse } from '../types';

export default class BooksController extends Controller {
  /**
   * @swagger
   * /api/books/add:
   *   post:
   *     summary: 添加账本
   *     tags: [Books]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - name
   *             properties:
   *               name:
   *                 type: string
   *                 description: 账本名称
   *     responses:
   *       200:
   *         description: 添加成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async add(): Promise<void> {
    const { ctx } = this;
    const { name = '' } = ctx.request.body as { name: string };

    if (!name) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const result = await ctx.service.books.add({
        name,
        user_id,
      });
      if (!result) {
        throw new Error();
      }
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: null,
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
   * /api/books/list:
   *   get:
   *     summary: 获取账本列表
   *     tags: [Books]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: 成功获取账本列表
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 code:
   *                   type: integer
   *                   example: 200
   *                 msg:
   *                   type: string
   *                   example: 请求成功
   *                 data:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id:
   *                         type: integer
   *                       name:
   *                         type: string
   *                       user_id:
   *                         type: integer
   */
  async list(): Promise<void> {
    const { ctx } = this;

    try {
      const user_id = ctx.state.user.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const data = (await ctx.service.books.list({
        userId: user_id,
      })) || [];

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data,
      };
    } catch (err) {
      console.log(err, '查询列表抛错');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/books/update:
   *   post:
   *     summary: 更新账本
   *     tags: [Books]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - id
   *               - name
   *             properties:
   *               id:
   *                 type: integer
   *                 description: 账本ID
   *               name:
   *                 type: string
   *                 description: 账本名称
   *     responses:
   *       200:
   *         description: 更新成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async update(): Promise<void> {
    const { ctx } = this;
    const { id, name } = ctx.request.body as { id?: number | string; name?: string };

    if (!id || !name) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const result = await ctx.service.books.update({
        id: parseInt(String(id)),
        user_id,
        name,
      });
      if (!result) {
        ctx.body = {
          code: 404,
          msg: '账本不存在或无权修改',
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
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/books/delete:
   *   post:
   *     summary: 删除账本
   *     description: 删除账本并将该账本下的账单迁回默认账本
   *     tags: [Books]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - id
   *             properties:
   *               id:
   *                 type: integer
   *                 description: 账本ID
   *     responses:
   *       200:
   *         description: 删除成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async delete(): Promise<void> {
    const { ctx } = this;
    const { id } = ctx.request.body as { id?: number | string };

    if (!id) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const result = await ctx.service.books.delete(parseInt(String(id)), user_id);
      if (!result) {
        ctx.body = {
          code: 404,
          msg: '账本不存在或无权删除',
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
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }
}
