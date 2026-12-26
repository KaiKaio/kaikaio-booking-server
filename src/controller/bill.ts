import { Controller } from 'egg';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import csvtojson from 'csvtojson';
import { ApiResponse, Bill } from '../types';
import { formatBillDateTime, isValidTimeZone, parseBillCalendarDate, toBillDateTime } from '../utils/billDate';

dayjs.extend(customParseFormat);

// 周期账单 remark 结构化标记：[周期]{name}|cfg:{配置id}|due:{账期YYYY-MM-DD}
const RECURRING_REMARK_RE = /^\[周期\].*\|cfg:([^|]+)\|due:(\d{4}-\d{2}-\d{2})$/;

const formatBillOutput = (bill: any): any => {
  if (!bill) return bill;
  return {
    ...bill,
    date: formatBillDateTime(bill.date),
    ...(bill.deleted_at ? { deleted_at: formatBillDateTime(bill.deleted_at) } : {}),
    ...(bill.expire_at ? { expire_at: formatBillDateTime(bill.expire_at) } : {}),
  };
};

// 墓碑精简字段：避免把回收站完整内容当作活跃账单回给旧客户端
const formatTombstone = (row: any): any => ({
  id: row.id,
  book_id: row.book_id,
  deleted_at: row.deleted_at != null ? formatBillDateTime(row.deleted_at) : row.deleted_at,
  version: row.version !== undefined ? Number(row.version) || 0 : 0,
  ...(row.client_local_id !== undefined && row.client_local_id !== null
    ? { client_local_id: row.client_local_id }
    : {}),
});

const parseBookId = (v: unknown): number => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

export default class BillController extends Controller {
  /**
   * @swagger
   * /api/bill/list:
   *   get:
   *     summary: 获取账单列表
   *     description: 默认仅返回未删除账单（deleted_at IS NULL）；响应 Bill 含 version
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: start
   *         schema:
   *           type: string
   *         description: 开始日期
   *       - in: query
   *         name: end
   *         schema:
   *           type: string
   *         description: 结束日期
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *         description: 页码
   *       - in: query
   *         name: page_size
   *         schema:
   *           type: integer
   *           default: 10
   *         description: 每页数量
   *       - in: query
   *         name: type_id
   *         schema:
   *           type: string
   *         description: 类型ID
   *       - in: query
   *         name: orderBy
   *         schema:
   *           type: string
   *         description: 排序字段
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 成功获取账单列表
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async list(): Promise<void> {
    const { ctx } = this;
    const {
      start,
      end,
      page,
      orderBy,
      page_size = 10,
      type_id = '',
    } = ctx.query as {
			start: string;
			end: string;
			page: string;
			orderBy: string;
			page_size: string;
			type_id: string;
		};
    try {
      const user_id = ctx.state.user.userid;
      if (!user_id) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const bookIdParam = (ctx.query as any).book_id;
      const result = await ctx.service.bill.list({
        id: user_id,
        book_id: parseBookId(bookIdParam),
        start,
        end,
        type_id,
        orderBy,
        pageNum: parseInt(page),
        pageSize: parseInt(page_size as string),
      });

      if (!result) {
        ctx.body = {
          code: 500,
          msg: '查询失败',
          data: null,
        } as ApiResponse;
        return;
      }

      const { result: list, total, expenseTotal, incomeTotal } = result;

      const totalNum = total[0]['COUNT(*)'] || 0;
      const expenseReuslt = expenseTotal[0]['SUM(amount)'] || 0;
      const incomeReuslt = incomeTotal[0]['SUM(amount)'] || 0;

      // 格式化：统一输出不带 Z 的本地日期时间字符串，避免非东八区客户端解析偏移一天
      const dateMap = new Map<string, any[]>();
      list.forEach((item: any) => {
        const formatItemDate = formatBillDateTime(item.date);
        const calendarDate = formatItemDate.slice(0, 10);
        const itemDateList = dateMap.get(calendarDate) || [];
        dateMap.set(calendarDate, [ ...itemDateList, formatBillOutput(item) ]);
      });

      const _list: { bills: any[]; date: string }[] = [];
      dateMap.forEach((value, key) => {
        _list.push({
          bills: value,
          date: key,
        });
      });

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          totalExpense: expenseReuslt,
          totalIncome: incomeReuslt,
          totalPage: Math.ceil(totalNum / parseInt(page_size as string)),
          list: _list,
        },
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
   * /api/bill/getEarliestItemDate:
   *   get:
   *     summary: 查询账单最早日期
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: type_id
   *         schema:
   *           type: string
   *         description: 类型ID
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 成功获取最早日期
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
   *                   type: string
   *                   description: 最早日期
   */
  async getEarliestItemDate(): Promise<void> {
    const { ctx } = this;
    const {
      type_id = '',
    } = ctx.query as { type_id?: string };
    const bookIdParam = (ctx.query as any).book_id;
    try {
      const user_id = ctx.state.user.userid;

      const earliestList = await ctx.service.bill.getEarliestItemDate({
        user_id: String(user_id),
        type_id,
        book_id: parseBookId(bookIdParam),
      });

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: earliestList && earliestList.length ? earliestList[0].EarliestDate : '',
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
   * /api/bill/getMonthList:
   *   get:
   *     summary: 查询月份列表
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: type_id
   *         schema:
   *           type: string
   *         description: 类型ID
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 成功获取月份列表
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
   *                     type: string
   */
  async getMonthList(): Promise<void> {
    const { ctx } = this;
    const {
      type_id = '',
    } = ctx.query as { type_id?: string };
    const bookIdParam = (ctx.query as any).book_id;
    try {
      const user_id = ctx.state.user.userid;

      const monthList = await ctx.service.bill.getMonthList({
        user_id: String(user_id),
        type_id,
        book_id: parseBookId(bookIdParam),
      });

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: monthList || [],
      };
    } catch (err) {
      console.log(err, '查询月份列表抛错');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/bill/add:
   *   post:
   *     summary: 添加账单
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - amount
   *               - type_id
   *               - type_name
   *               - pay_type
   *               - date
   *             properties:
   *               amount:
   *                 type: number
   *                 description: 金额
   *               type_id:
   *                 type: integer
   *                 description: 类型ID
   *               type_name:
   *                 type: string
   *                 description: 类型名称
   *               pay_type:
   *                 type: integer
   *                 enum: [1, 2]
   *                 description: '1: 支出, 2: 收入'
   *               date:
   *                 type: string
   *                 description: 日期（推荐 YYYY-MM-DD；兼容 UTC 零点或本地正午毫秒时间戳）
   *               timezone:
   *                 type: string
   *                 description: IANA 时区名（可选，用于按用户时区解释时间戳）
   *               remark:
   *                 type: string
   *                 description: 备注
   *               book_id:
   *                 type: integer
   *                 default: 0
   *                 description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 添加成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       409:
   *         description: 业务码 409（HTTP 仍 200）：周期账期或 client_local_id 命中回收站墓碑，账单已删除，不能重新创建
   */
  async add(): Promise<void> {
    const { ctx } = this;
    const { amount, type_id, type_name, pay_type, remark = '', date, client_local_id = '', timezone: bodyTimezone = '', book_id: bodyBookId } = ctx.request.body as {
			amount: number;
			type_id: number;
			type_name: string;
			pay_type: number;
			remark?: string;
			date: string | number;
			client_local_id?: string;
			timezone?: string;
			book_id?: number | string;
		};
    const timezoneStr = String(bodyTimezone || ctx.query.timezone || '');

    if (!amount || !type_id || !type_name || !pay_type || !date || (timezoneStr && !isValidTimeZone(timezoneStr))) {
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

      const bookId = parseBookId(bodyBookId);
      if (bookId !== 0 && !(await ctx.service.books.assertOwned(user_id, bookId))) {
        ctx.body = {
          code: 400,
          msg: '账本不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      // 解析周期账单结构化标记，解析失败按普通账单处理（兼容历史数据与手动记账）
      const recurringMatch = remark ? remark.match(RECURRING_REMARK_RE) : null;
      if (recurringMatch) {
        const [ , cfgId, dueDate ] = recurringMatch;
        // 命中 (用户, 账本, cfg id, due 账期) 唯一键：不新增，返回已存在账单，客户端静默去重
        const existing = await ctx.service.bill.findRecurring(user_id, cfgId, dueDate, bookId);
        if (existing) {
          ctx.body = {
            code: 200,
            msg: '请求成功',
            data: {
              ...formatBillOutput(existing),
              client_local_id,
            },
          } as ApiResponse;
          return;
        }
      }

      // 周期账单优先以 remark 中明确的 due 账期为准，避免时间戳在时区换算后偏离账期
      const dueCalendarDate = recurringMatch ? parseBillCalendarDate(recurringMatch[2], timezoneStr) : null;
      const calendarDate = dueCalendarDate || parseBillCalendarDate(date, timezoneStr);
      if (!calendarDate) {
        ctx.body = {
          code: 400,
          msg: '日期格式错误',
          data: null,
        } as ApiResponse;
        return;
      }

      const result = await ctx.service.bill.add({
        amount,
        type_id,
        type_name,
        date: toBillDateTime(calendarDate),
        pay_type,
        remark,
        user_id,
        book_id: bookId,
        recurring_cfg_id: recurringMatch ? recurringMatch[1] : null,
        recurring_due_date: recurringMatch ? recurringMatch[2] : null,
        client_local_id: client_local_id || undefined,
      } as Bill);
      if (!result) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }
      if (result.deleted_at) {
        // 唯一键命中回收站墓碑（并发窗口或离线重放）：不复活已删账单，返回 409 墓碑信号
        ctx.body = {
          code: 409,
          msg: '账单已删除，不能重新创建',
          data: formatTombstone(result),
        } as ApiResponse;
        return;
      }
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          ...formatBillOutput(result),
          client_local_id,
        },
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
   * /api/bill/batchAdd:
   *   post:
   *     summary: 批量添加账单
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: array
   *             items:
   *               type: object
   *               required:
   *                 - amount
   *                 - type_id
   *                 - type_name
   *                 - pay_type
   *                 - date
   *               properties:
   *                 amount:
   *                   type: number
   *                 type_id:
   *                   type: integer
   *                 type_name:
   *                   type: string
   *                 pay_type:
   *                   type: integer
   *                   enum: [1, 2]
   *                 date:
   *                   type: string
   *                 remark:
   *                   type: string
   *                 book_id:
   *                   type: integer
   *                   default: 0
   *                   description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 批量添加成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async batchAdd(): Promise<void> {
    const { ctx } = this;
    const list = ctx.request.body; // Expecting an array directly or a wrapper object

    // Extract list if wrapped in an object like { list: [...] }
    const bills = Array.isArray(list) ? list : list && Array.isArray(list.list) ? list.list : [];

    if (bills.length === 0) {
      ctx.body = {
        code: 400,
        msg: '参数错误：需要提供账单数组',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;

      const bodyTimezone = !Array.isArray(list) && list && typeof list.timezone === 'string' ? list.timezone : '';
      const queryTimezone = String(ctx.query.timezone || '');
      const bodyBookId = !Array.isArray(list) && list && typeof list === 'object'
        ? parseBookId((list as any).book_id)
        : 0;
      const resolveBookId = (item: any): number =>
        parseBookId(item.book_id !== undefined ? item.book_id : bodyBookId);

      // 写路径归属校验：相同 bookId 只查一次
      const checkedBookIds = new Set<number>();
      for (const item of bills) {
        const itemBookId = resolveBookId(item);
        if (itemBookId !== 0 && !checkedBookIds.has(itemBookId)) {
          checkedBookIds.add(itemBookId);
          if (!(await ctx.service.books.assertOwned(user_id, itemBookId))) {
            ctx.body = {
              code: 400,
              msg: '账本不存在',
              data: null,
            } as ApiResponse;
            return;
          }
        }
      }

      const params = bills.map((item: any) => {
        const { amount, type_id, type_name, pay_type, remark = '', date } = item;
        const timezoneStr = String(item.timezone || bodyTimezone || queryTimezone || '');
        const calendarDate = timezoneStr && !isValidTimeZone(timezoneStr) ? null : parseBillCalendarDate(date, timezoneStr);
        if (!amount || !type_id || !type_name || !pay_type || !calendarDate) {
          throw new Error('参数错误');
        }
        return {
          amount,
          type_id,
          type_name,
          date: toBillDateTime(calendarDate),
          pay_type,
          remark,
          user_id,
          book_id: resolveBookId(item),
        } as Bill;
      });

      const result = await ctx.service.bill.batchAdd(params);
      if (result instanceof Error || !result || result.affectedRows === 0) {
        ctx.body = {
          code: 500,
          msg: result instanceof Error ? result.message : '批量添加账单失败',
          data: null,
        } as ApiResponse;
        return;
      }

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: null,
      } as ApiResponse;
    } catch (error: any) {
      ctx.body = {
        code: error.message === '参数错误' ? 400 : 500,
        msg: error.message === '参数错误' ? '参数错误：缺少必要字段' : '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/bill/detail:
   *   get:
   *     summary: 获取账单详情
   *     description: 已删除账单视为不存在（detail 返回 data=null）
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: id
   *         schema:
   *           type: integer
   *         required: true
   *         description: 账单ID
   *     responses:
   *       200:
   *         description: 成功获取账单详情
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
   *                   $ref: '#/components/schemas/Bill'
   */
  async detail(): Promise<void> {
    const { ctx } = this;
    const { id = '' } = ctx.query as { id?: string };
    // 获取用户 user_id
    const user_id = ctx.state.user.userid;

    if (!user_id && user_id !== 0) {
      ctx.body = {
        code: 500,
        msg: '用户id不能为空',
        data: null,
      } as ApiResponse;
      return;
    }

    if (!id) {
      ctx.body = {
        code: 500,
        msg: '订单id不能为空',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const detail = await ctx.service.bill.detail(parseInt(id), user_id);
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: formatBillOutput(detail),
      };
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
   * /api/bill/update:
   *   post:
   *     summary: 更新账单
   *     description: 已删除账单视为不存在（update 返回 code=404「记录不存在或无权修改」）
   *     tags: [Bill]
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
   *               - amount
   *               - type_id
   *               - type_name
   *               - pay_type
   *               - date
   *             properties:
   *               id:
   *                 type: integer
   *               amount:
   *                 type: number
   *               type_id:
   *                 type: integer
   *               type_name:
   *                 type: string
   *               pay_type:
   *                 type: integer
   *                 enum: [1, 2]
   *               date:
   *                 type: string
   *               remark:
   *                 type: string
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
    const { id, amount, type_id, type_name, date, pay_type, remark = '', client_local_id = '', timezone: bodyTimezone = '' } = ctx.request.body as {
			id: number;
			amount: number;
			type_id: number;
			type_name: string;
			date: string | number;
			pay_type: number;
			remark?: string;
			client_local_id?: string;
			timezone?: string;
		};
    const timezoneStr = String(bodyTimezone || ctx.query.timezone || '');

    if (!amount || !type_id || !type_name || !date || !pay_type || (timezoneStr && !isValidTimeZone(timezoneStr))) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;
      const calendarDate = parseBillCalendarDate(date, timezoneStr);
      if (!calendarDate) {
        ctx.body = {
          code: 400,
          msg: '日期格式错误',
          data: null,
        } as ApiResponse;
        return;
      }
      const result = await ctx.service.bill.update({
        id,
        amount,
        type_id,
        type_name,
        date: toBillDateTime(calendarDate),
        pay_type,
        remark,
        user_id,
      } as Bill);
      if (!result) {
        ctx.body = {
          code: 404,
          msg: '记录不存在或无权修改',
          data: null,
        } as ApiResponse;
        return;
      }
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          ...formatBillOutput(result),
          client_local_id,
        },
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
   * /api/bill/delete:
   *   post:
   *     summary: 删除账单（软删除到回收站）
   *     description: 软删除写入 deleted_at 并递增 version；已在本用户回收站中的账单重复删除仍返回 code=200 与同一墓碑（幂等，deleted_at 不变、version 不再增加）；不存在或他人账单返回 code=404「记录不存在或无权删除」
   *     tags: [Bill]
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
   *     responses:
   *       200:
   *         description: 删除成功或幂等命中已删账单，data 为 { id, book_id, deleted_at, version }（可选带 client_local_id）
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
   *                   type: object
   *                   properties:
   *                     id:
   *                       type: integer
   *                     book_id:
   *                       type: integer
   *                     deleted_at:
   *                       type: string
   *                       example: '2026-12-20 09:30:00'
   *                     version:
   *                       type: integer
   *       400:
   *         description: 参数错误（业务码 400）
   *       404:
   *         description: 记录不存在或无权删除（业务码 404）
   *       500:
   *         description: 系统错误（业务码 500）
   */
  async delete(): Promise<void> {
    const { ctx } = this;
    const { id } = ctx.request.body as { id: number };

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

      const result = await ctx.service.bill.delete(Number(id), user_id);
      if (!result) {
        // DB 不可用为 500；数据库正常但查无此行/他人账单返回 404（前端按幂等删除处理）
        if (!ctx.app.mysql) {
          ctx.body = {
            code: 500,
            msg: '系统错误',
            data: null,
          } as ApiResponse;
          return;
        }
        ctx.body = {
          code: 404,
          msg: '记录不存在或无权删除',
          data: null,
        } as ApiResponse;
        return;
      }
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: formatTombstone(result),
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
   * /api/bill/trashList:
   *   get:
   *     summary: 回收站列表
   *     description: 返回本用户指定账本 30 天保留期内的已删除账单（先惰性清理过期墓碑），按 deleted_at DESC, id DESC 排序
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *           default: 1
   *         description: 页码（默认 1）
   *       - in: query
   *         name: page_size
   *         schema:
   *           type: integer
   *           default: 10
   *         description: 每页数量（默认 10，上限 100）
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 查询成功，data 为 { total, totalPage, list }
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
   *                   type: object
   *                   properties:
   *                     total:
   *                       type: integer
   *                     totalPage:
   *                       type: integer
   *                     list:
   *                       type: array
   *                       items:
   *                         type: object
   *                         properties:
   *                           id:
   *                             type: integer
   *                           book_id:
   *                             type: integer
   *                           pay_type:
   *                             type: integer
   *                           amount:
   *                             type: number
   *                           date:
   *                             type: string
   *                           type_id:
   *                             type: integer
   *                           type_name:
   *                             type: string
   *                           remark:
   *                             type: string
   *                           client_local_id:
   *                             type: string
   *                           version:
   *                             type: integer
   *                           deleted_at:
   *                             type: string
   *                           expire_at:
   *                             type: string
   *       500:
   *         description: 查询失败或系统错误（业务码 500）
   */
  async trashList(): Promise<void> {
    const { ctx } = this;
    try {
      const user_id = ctx.state.user.userid;
      const rawPage = parseInt(String(ctx.query.page || '')) || 1;
      const rawPageSize = parseInt(String(ctx.query.page_size || '')) || 10;
      const page = Math.max(1, rawPage);
      const pageSize = Math.min(100, Math.max(1, rawPageSize));
      const bookId = parseBookId(ctx.query.book_id);

      const result = await ctx.service.bill.trashList({
        id: user_id,
        book_id: bookId,
        pageNum: page,
        pageSize,
      });
      if (!result) {
        ctx.body = {
          code: 500,
          msg: '查询失败',
          data: null,
        } as ApiResponse;
        return;
      }

      const totalNum = Number(result.total) || 0;
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          total: totalNum,
          totalPage: Math.ceil(totalNum / pageSize),
          list: (result.list || []).map(item => formatBillOutput(item)),
        },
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
   * /api/bill/restore:
   *   post:
   *     summary: 恢复回收站账单
   *     description: 将 30 天保留期内的墓碑恢复为正常账单（version+1）；已恢复的账单重复调用幂等返回 200（不再递增 version）
   *     tags: [Bill]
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
   *                 description: 账单ID
   *     responses:
   *       200:
   *         description: 恢复成功或已恢复幂等成功，data 为恢复后的完整账单（deleted_at=null）
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       400:
   *         description: 参数错误（业务码 400）
   *       404:
   *         description: 记录不存在或无权恢复（业务码 404）
   *       410:
   *         description: 账单已超过30天保留期，无法恢复（业务码 410，HTTP 仍为 200）
   *       500:
   *         description: 系统错误（业务码 500）
   */
  async restore(): Promise<void> {
    const { ctx } = this;
    const { id } = ctx.request.body as { id?: number | string };

    if (!id || !Number.isInteger(Number(id)) || Number(id) <= 0) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const user_id = ctx.state.user.userid;
      const result = await ctx.service.bill.restore(Number(id), user_id);
      if (!result) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }

      switch (result.status) {
        case 'restored':
        case 'already_active':
          ctx.body = {
            code: 200,
            msg: '请求成功',
            data: formatBillOutput(result.bill),
          } as ApiResponse;
          return;
        case 'not_found':
          ctx.body = {
            code: 404,
            msg: '记录不存在或无权恢复',
            data: null,
          } as ApiResponse;
          return;
        case 'expired':
          ctx.body = {
            code: 410,
            msg: '账单已超过30天保留期，无法恢复',
            data: null,
          } as ApiResponse;
          return;
        default:
          ctx.body = {
            code: 500,
            msg: '系统错误',
            data: null,
          } as ApiResponse;
      }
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
   * /api/bill/purge:
   *   post:
   *     summary: 彻底删除回收站账单
   *     description: 物理删除回收站中的单条墓碑并释放唯一键，不可恢复；活跃账单不可直接彻底删除
   *     tags: [Bill]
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
   *                 description: 账单ID
   *     responses:
   *       200:
   *         description: 彻底删除成功，data 为 { id }
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       400:
   *         description: 参数错误或「仅回收站中的账单可彻底删除」（业务码 400）
   *       404:
   *         description: 记录不存在或无权删除（业务码 404）
   *       500:
   *         description: 系统错误（业务码 500）
   */
  async purge(): Promise<void> {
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
      const result = await ctx.service.bill.purge(Number(id), user_id);
      if (!result) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }

      switch (result.status) {
        case 'purged':
          ctx.body = {
            code: 200,
            msg: '请求成功',
            data: { id: Number(id) },
          } as ApiResponse;
          return;
        case 'not_in_trash':
          ctx.body = {
            code: 400,
            msg: '仅回收站中的账单可彻底删除',
            data: null,
          } as ApiResponse;
          return;
        case 'not_found':
          ctx.body = {
            code: 404,
            msg: '记录不存在或无权删除',
            data: null,
          } as ApiResponse;
          return;
        default:
          ctx.body = {
            code: 500,
            msg: '系统错误',
            data: null,
          } as ApiResponse;
      }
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
   * /api/bill/data:
   *   get:
   *     summary: 获取账单数据统计
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: start
   *         schema:
   *           type: string
   *         required: true
   *         description: 开始日期
   *       - in: query
   *         name: end
   *         schema:
   *           type: string
   *         required: true
   *         description: 结束日期
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 成功获取统计数据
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
   *                   type: object
   *                   properties:
   *                     total_expense:
   *                       type: string
   *                     total_income:
   *                       type: string
   *                     total_data:
   *                       type: array
   *                       items:
   *                         type: object
   */
  async data(): Promise<void> {
    const { ctx } = this;
    const { start = '', end = '' } = ctx.query as { start?: string; end?: string };
    const bookId = parseBookId((ctx.query as any).book_id);

    const user_id = ctx.state.user.userid;

    if (!start || !end) {
      ctx.body = {
        code: 400,
        msg: '参数错误',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      if (!user_id) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const [ result, breakdown ] = await Promise.all([
        ctx.service.bill.list({
          id: user_id,
          book_id: bookId,
          start,
          end,
          isAll: true,
        }),
        ctx.service.bill.typeBreakdown({
          id: user_id,
          book_id: bookId,
          start,
          end,
        }),
      ]);

      if (!result || !breakdown) {
        ctx.body = {
          code: 500,
          msg: '查询失败',
          data: null,
        } as ApiResponse;
        return;
      }

      const { expenseTotal, incomeTotal } = result;

      const expenseReuslt = Number(expenseTotal[0]['SUM(amount)'] || 0);
      const incomeReuslt = Number(incomeTotal[0]['SUM(amount)'] || 0);

      // 收支构成：SQL 聚合按金额降序（原 JS reduce 为出现顺序，排序变化为预期行为）
      const total_data = breakdown.map(item => ({
        type_id: item.type_id,
        type_name: item.type_name,
        pay_type: item.pay_type,
        amount: item.amount,
        number: Number(Number(item.amount).toFixed(2)),
      }));

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          total_expense: expenseReuslt.toFixed(2),
          total_income: incomeReuslt.toFixed(2),
          total_data: total_data || [],
        },
      };
    } catch (error) {
      console.log(error, 'Controller - Bill - Error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/bill/queyBillByMonthly:
   *   get:
   *     summary: 按月查询账单
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: startMonth
   *         schema:
   *           type: string
   *         required: true
   *         description: 开始月份 (YYYY-MM)
   *       - in: query
   *         name: endMonth
   *         schema:
   *           type: string
   *         required: true
   *         description: 结束月份 (YYYY-MM)
   *       - in: query
   *         name: book_id
   *         schema:
   *           type: integer
   *           default: 0
   *         description: 账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 成功获取账单数据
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
   */
  async queyBillByMonthly(): Promise<void> {
    const { ctx } = this;
    const { startMonth = '', endMonth = '' } = ctx.query as { startMonth?: string; endMonth?: string };
    const bookId = parseBookId((ctx.query as any).book_id);

    try {
      const user_id = ctx.state.user.userid;

      if (!startMonth || !endMonth) {
        ctx.body = {
          code: 400,
          msg: '参数错误',
          data: null,
        } as ApiResponse;
        return;
      }

      // 使用moment.js解析传入的年月字符串，将日期设置为该月的最后一天
      const startMonthFormat = dayjs(startMonth, 'YYYY-MM').startOf('month').format('YYYY-MM-DD');
      const endMonthFormat = dayjs(endMonth, 'YYYY-MM').endOf('month').format('YYYY-MM-DD');
      if (!user_id && user_id !== 0) {
        ctx.body = {
          code: 500,
          msg: '用户id不能为空',
          data: null,
        } as ApiResponse;
        return;
      }
      const result = await ctx.service.bill.queyBillByMonthly({
        user_id,
        book_id: bookId,
        startMonth: startMonthFormat,
        endMonth: endMonthFormat,
      });
      if (!result) {
        ctx.body = {
          code: 500,
          msg: '查询失败',
          data: null,
        } as ApiResponse;
        return;
      }
      const formateResult = result.map((item: any) => {
        return {
          ...item,
          total_expense: Number(Number(item.total_expense).toFixed(2)),
        };
      });
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: formateResult,
      };
    } catch (err) {
      ctx.body = {
        code: 500,
        msg: '服务器错误',
        data: null,
      };
      console.log(err, 'queyBillByMonthly - con -error');
    }
  }

  /**
   * @swagger
   * /api/bill/import:
   *   post:
   *     summary: 导入账单(CSV)
   *     tags: [Bill]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             properties:
   *               file:
   *                 type: string
   *                 format: binary
   *                 description: CSV文件
   *     responses:
   *       200:
   *         description: 导入成功，data 结构为 { total: number, imported: number, invalid: number }
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       400:
   *         description: 请上传文件 / 没有有效数据行
   *       500:
   *         description: 系统错误
   */
  async import(): Promise<void> {
    const { ctx } = this;
    const files = ctx.request.files;
    if (!files || files.length === 0) {
      ctx.body = {
        code: 400,
        msg: '请上传文件',
        data: null,
      } as ApiResponse;
      return;
    }
    const file = files[0];

    if (!file.filepath) {
      ctx.body = {
        code: 400,
        msg: '请上传文件',
        data: null,
      } as ApiResponse;
      return;
    }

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

      const typeList = await ctx.service.type.list(String(user_id));

      const dataMapIsTimiApp: Record<string, number> = {};
      if (typeList) {
        typeList.forEach((item: any) => {
          dataMapIsTimiApp[item.name] = item.id;
        });
      }

      const res = await csvtojson().fromFile(file.filepath);

      let invalid = 0;
      const valid: Bill[] = [];
      res.forEach((item: any) => {
        const amount = Number(item['金额']);
        const time = item['时间'];
        if (!Number.isFinite(amount) || amount <= 0 || !time || !dayjs(time).isValid()) {
          invalid++;
          return;
        }
        valid.push({
          amount,
          type_id: dataMapIsTimiApp[item['账目名称']] || 999,
          type_name: item['账目名称'],
          date: dayjs(time).format('YYYY-MM-DD HH:mm:ss'),
          pay_type: item['类型'] === '支出' ? 1 : 2,
          remark: item['备注'],
          user_id,
          // 导入固定落默认账本
          book_id: 0,
        });
      });

      if (valid.length === 0) {
        ctx.body = {
          code: 400,
          msg: '导入失败：没有有效数据行',
          data: null,
        } as ApiResponse;
        return;
      }

      const result = await ctx.service.bill.batchAdd(valid);
      if (!result || result instanceof Error || result.affectedRows === 0) {
        ctx.body = {
          code: 500,
          msg: '系统错误',
          data: null,
        } as ApiResponse;
        return;
      }

      ctx.body = {
        code: 200,
        msg: '导入成功',
        data: {
          total: res.length,
          imported: result.affectedRows,
          invalid,
        },
      } as ApiResponse;
    } catch (error) {
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    } finally {
      ctx.cleanupRequestFiles();
    }
  }

  /**
   * @swagger
   * /api/bill/moveBook:
   *   post:
   *     summary: 移动账单到指定账本
   *     description: 已删除账单视为不存在（moveBook 返回 code=404「记录不存在或无权修改」）
   *     tags: [Bill]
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
   *               - book_id
   *             properties:
   *               id:
   *                 type: integer
   *                 description: 账单ID
   *               book_id:
   *                 type: integer
   *                 default: 0
   *                 description: 目标账本ID，0=默认账本
   *     responses:
   *       200:
   *         description: 移动成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async moveBook(): Promise<void> {
    const { ctx } = this;
    const { id, book_id: bookIdParam } = ctx.request.body as {
      id?: number | string;
      book_id?: number | string;
    };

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

      const bookId = parseBookId(bookIdParam);
      if (bookId !== 0 && !(await ctx.service.books.assertOwned(user_id, bookId))) {
        ctx.body = {
          code: 400,
          msg: '账本不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      const result = await ctx.service.bill.moveBook(parseInt(String(id)), user_id, bookId);
      if (!result) {
        ctx.body = {
          code: 404,
          msg: '记录不存在或无权修改',
          data: null,
        } as ApiResponse;
        return;
      }
      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: formatBillOutput(result),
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
