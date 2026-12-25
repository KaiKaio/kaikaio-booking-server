import { Controller } from 'egg';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiResponse } from '../types';
import {
  getUploadMimeType,
  getUploadUserId,
  getUserStorageKey,
  processUploadFile,
  UploadError,
} from '../utils/upload';

export default class UploadController extends Controller {
  /**
   * @swagger
   * /api/upload/upload:
   *   post:
   *     summary: 上传文件（需登录，按用户限流与配额，文件私有存储）
   *     tags: [Upload]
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
   *                 description: 上传的文件（csv/png/jpg/jpeg/gif/webp/mp3）
   *     responses:
   *       200:
   *         description: 上传成功，返回需携带 JWT 访问的私有文件 URL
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
   *                   example: 上传成功
   *                 data:
   *                   type: string
   *                   description: 需鉴权访问的文件 URL
   *       400:
   *         description: 未上传文件、格式不支持或文件内容与扩展名不匹配
   *       401:
   *         description: 未登录或 token 无效
   *       413:
   *         description: 文件大小超出限制
   *       429:
   *         description: 上传过于频繁或用户存储配额不足
   */
  async upload(): Promise<void> {
    const { ctx } = this;
    const userId = getUploadUserId(ctx.state.user);
    if (!userId) {
      if (ctx.request.files?.length) await ctx.cleanupRequestFiles();
      ctx.status = 401;
      ctx.body = { code: 401, msg: '未授权', data: null } as ApiResponse;
      return;
    }

    if (!ctx.request.files || ctx.request.files.length === 0) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        msg: '请上传文件',
        data: null,
      } as ApiResponse;
      return;
    }

    const file = ctx.request.files[0];
    const uploadConfig: any = (this.config as any).upload || {};

    try {
      const fileUrl = await processUploadFile(file, path.resolve(this.config.privateUploadDir), {
        userId,
        maxFileSizeBytes: uploadConfig.maxFileSizeBytes,
        userQuotaBytes: uploadConfig.userQuotaBytes,
        retentionMs: uploadConfig.retentionMs,
        urlPrefix: '/api/upload/file',
      });

      ctx.body = {
        code: 200,
        msg: '上传成功',
        data: fileUrl,
      };
    } catch (error) {
      if (error instanceof UploadError) {
        ctx.status = error.status;
        ctx.body = { code: error.status, msg: error.message, data: null } as ApiResponse;
      } else {
        ctx.app.logger.error(error);
        ctx.status = 500;
        ctx.body = {
          code: 500,
          msg: '上传失败',
          data: null,
        } as ApiResponse;
      }
    } finally {
      await ctx.cleanupRequestFiles();
    }
  }

  /**
   * @swagger
   * /api/upload/file/{userKey}/{day}/{filename}:
   *   get:
   *     summary: 下载本人上传的私有文件
   *     tags: [Upload]
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: path
   *         name: userKey
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: day
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: filename
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: 文件内容
   *       401:
   *         description: 未登录或 token 无效
   *       404:
   *         description: 文件不存在或不属于当前用户
   */
  async download(): Promise<void> {
    const { ctx } = this;
    const userId = getUploadUserId(ctx.state.user);
    const { userKey, day, filename } = ctx.params;

    const validName = typeof filename === 'string' &&
      /^[a-f0-9]{32}\.(png|jpg|gif|webp|mp3|csv)$/.test(filename);
    if (!userId || userKey !== getUserStorageKey(userId) || !/^\d{8}$/.test(day || '') || !validName) {
      ctx.status = 404;
      ctx.body = { code: 404, msg: '文件不存在', data: null } as ApiResponse;
      return;
    }

    const mime = getUploadMimeType(filename);
    const rootDir = path.resolve(this.config.privateUploadDir);
    const filePath = path.resolve(rootDir, userKey, day, filename);
    if (!mime || !filePath.startsWith(rootDir + path.sep)) {
      ctx.status = 404;
      ctx.body = { code: 404, msg: '文件不存在', data: null } as ApiResponse;
      return;
    }

    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) throw new Error('Not a regular file');

      ctx.status = 200;
      ctx.type = mime;
      ctx.length = stat.size;
      ctx.set('X-Content-Type-Options', 'nosniff');
      ctx.set('Content-Disposition', `${mime.startsWith('image/') ? 'inline' : 'attachment'}; filename="${filename}"`);
      ctx.body = fs.createReadStream(filePath);
    } catch {
      ctx.status = 404;
      ctx.body = { code: 404, msg: '文件不存在', data: null } as ApiResponse;
    }
  }
}
