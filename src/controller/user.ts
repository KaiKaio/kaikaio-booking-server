import { Controller } from 'egg';
import { User, ApiResponse } from '../types';
import { getUploadUserId, processUploadFile, UploadError } from '../utils/upload';
import { normalizeAccessToken, verifyAccessToken, verifyRefreshToken } from '../utils/jwt';

// 默认头像留空：外部示例图（s.yezgea02.com）已失效（404），客户端对空头像会显示用户名首字母占位（issue #37）
const defaultAvatar = '';

export default class UserController extends Controller {
  /**
   * @swagger
   * /api/user/register:
   *   post:
   *     summary: 用户注册
   *     tags: [User]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - username
   *               - password
   *             properties:
   *               username:
   *                 type: string
   *                 description: 用户名
   *               password:
   *                 type: string
   *                 description: 密码
   *     responses:
   *       200:
   *         description: 注册成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async register(): Promise<void> {
    const { ctx, app } = this;
    const { username, password } = ctx.request.body as { username: string; password: string };

    if (!username || !password) {
      ctx.body = {
        code: 500,
        msg: '账号密码不能为空',
        data: null,
      } as ApiResponse;
      return;
    }

    // 验证数据库内是否已经有该账户名
    const userInfo = await ctx.service.user.getUserByName(username);

    if (userInfo && userInfo.id) {
      ctx.body = {
        code: 500,
        msg: '账户名已被注册，请重新输入',
        data: null,
      } as ApiResponse;
      return;
    }

    // 调用远程用户服务获取 _id
    let remoteUserId: string | null = null;
    try {
      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      const remoteResponse = await app.curl<{
        _id: string;
        msg: string;
      }>(`${remoteServiceUrl}/api/user/register`, {
        method: 'POST',
        contentType: 'json',
        data: { userName: username, password },
        dataType: 'json',
        timeout: 10000,
      });

      const _id = remoteResponse.data._id;

      if (_id) {
        remoteUserId = _id;
      } else {
        ctx.body = {
          code: 500,
          msg: remoteResponse.data?.msg || '远程服务注册失败',
          data: null,
        } as ApiResponse;
        return;
      }
    } catch (error: any) {
      ctx.body = {
        code: 500,
        msg: '无法连接到远程用户服务',
        data: null,
      } as ApiResponse;
      return;
    }

    // 使用远程获取的 user_id 存入本地 user 表
    const result = await ctx.service.user.register({
      username,
      password,
      signature: '世界和平。',
      avatar: defaultAvatar,
      user_id: remoteUserId!,
    });

    if (result) {
      // 注册成功后，初始化用户预设类型
      await ctx.service.type.initUserTypes(remoteUserId!);
      ctx.body = {
        code: 200,
        msg: '注册成功',
        data: { user_id: remoteUserId },
      } as ApiResponse;
    } else {
      ctx.body = {
        code: 500,
        msg: '注册失败',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/user/login:
   *   post:
   *     summary: 用户登录
   *     tags: [User]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - username
   *               - password
   *             properties:
   *               username:
   *                 type: string
   *                 description: 用户名
   *               password:
   *                 type: string
   *                 description: 密码
   *     responses:
   *       200:
   *         description: 登录成功，返回 JWT token
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 code:
   *                   type: integer
   *                   example: 200
   *                 message:
   *                   type: string
   *                   example: 登录成功
   *                 data:
   *                   type: object
   *                   properties:
   *                     token:
   *                       type: string
   */
  async login(): Promise<void> {
    const { ctx, app } = this;
    const { username, password } = ctx.request.body as { username: string; password: string };

    if (!username || !password) {
      ctx.body = {
        code: 500,
        msg: '账号密码不能为空',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      const remoteResponse = await app.curl<{
        code: number;
        msg?: string;
        token?: string;
        accessToken?: string;
        refreshToken?: string;
      }>(`${remoteServiceUrl}/api/user/login`, {
        method: 'POST',
        contentType: 'json',
        data: { userName: username, password },
        dataType: 'json',
        timeout: 10000,
      });

      const data: any = remoteResponse.data;
      const remoteOk = remoteResponse.status >= 200 && remoteResponse.status < 300 && data && (data.code === 0 || data.code === 200);
      if (remoteOk) {
        const token = data.token || data.accessToken;
        if (token) {
          try {
            await ctx.service.session.register(
              token,
              (ctx.get('user-agent') || '').slice(0, 128),
              ctx.ip,
              typeof data.refreshToken === 'string' ? data.refreshToken : undefined
            );
          } catch (error: any) {
            console.log(error, '=> login session register error');
          }
        }
      }

      ctx.body = remoteResponse.data;
    } catch (error: any) {
      console.log(error, '=> login error');
      ctx.body = {
        code: 500,
        msg: '无法连接到远程用户服务',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/user/get_userinfo:
   *   get:
   *     summary: 获取用户信息
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: 成功获取用户信息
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
   *                   example: success
   *                 data:
   *                   $ref: '#/components/schemas/User'
   *       401:
   *         description: 未授权，token 无效或过期
   */
  async getUserInfo(): Promise<void> {
    const { ctx } = this;
    const user_id = ctx.state.user.userid || ctx.state.user.id;
    const userInfo = await ctx.service.user.getUserById(user_id);
    ctx.body = {
      code: 200,
      msg: 'success',
      data: {
        id: userInfo?.id || '',
        username: userInfo?.username || '',
        signature: userInfo?.signature || '',
        avatar: userInfo?.avatar || '',
      },
    };
  }

  /**
   * @swagger
   * /api/user/edit_userinfo:
   *   post:
   *     summary: 编辑用户信息
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               signature:
   *                 type: string
   *                 description: 个性签名
   *               avatar:
   *                 type: string
   *                 description: 头像URL
   *               username:
   *                 type: string
   *                 description: 登录用户名（暂不支持修改）
   *     responses:
   *       200:
   *         description: 编辑成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async editUserInfo(): Promise<void> {
    const { ctx } = this;
    const { signature, avatar, username } = ctx.request.body as {
      signature?: string | null; avatar?: string | null; username?: string;
    };

    try {
      const user_id = ctx.state.user.userid;
      if (!user_id) {
        ctx.body = {
          code: 500,
          msg: '用户不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      const userInfo = await ctx.service.user.getUserById(user_id);
      if (!userInfo) {
        ctx.body = {
          code: 500,
          msg: '用户不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      if (username !== undefined && username !== userInfo.username) {
        ctx.body = {
          code: 500,
          msg: '暂不支持修改登录用户名',
          data: null,
        } as ApiResponse;
        return;
      }

      const params = {
        id: userInfo.id,
      } as User;

      let hasChanges = false;

      if (signature !== undefined && signature !== null && signature !== (userInfo.signature ?? '')) {
        params.signature = signature;
        hasChanges = true;
      }
      if (avatar !== undefined && avatar !== null && avatar !== (userInfo.avatar ?? '')) {
        params.avatar = avatar;
        hasChanges = true;
      }

      if (hasChanges) {
        const result = await ctx.service.user.editUserInfo(params);
        if (!result || result.affectedRows < 1) {
          ctx.body = {
            code: 500,
            msg: '更新用户信息失败',
            data: null,
          } as ApiResponse;
          return;
        }
      }

      ctx.body = {
        code: 200,
        msg: '请求成功',
        data: {
          id: user_id,
          signature: signature ?? userInfo.signature,
          username: userInfo.username,
          avatar: avatar ?? userInfo.avatar,
        },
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
   * /api/user/modify_pass:
   *   post:
   *     summary: 修改用户密码
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - oldPassword
   *               - newPassword
   *             properties:
   *               oldPassword:
   *                 type: string
   *                 description: 旧密码
   *               newPassword:
   *                 type: string
   *                 description: 新密码
   *     responses:
   *       200:
   *         description: 修改成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async modifyPass(): Promise<void> {
    const { ctx, app } = this;
    const { oldPassword = '', newPassword = '' } = ctx.request.body as {
      oldPassword: string;
      newPassword: string;
    };

    try {
      const token = normalizeAccessToken(ctx.request.header.authorization);
      const user_id = ctx.state.user.userid;
      if (!user_id) return;
      const userInfo = await ctx.service.user.getUserById(user_id);
      if (!userInfo) {
        ctx.body = {
          code: 500,
          msg: '用户不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      const remoteResponse = await app.curl<{
        _id: string;
        msg: string;
      }>(`${remoteServiceUrl}/api/user/changePassword`, {
        method: 'POST',
        contentType: 'json',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        data: { oldPassword, newPassword },
        dataType: 'json',
        timeout: 10000,
      });

      if (remoteResponse.status !== 200) {
        ctx.body = {
          code: 500,
          msg: remoteResponse.data?.msg || '修改密码失败',
          data: null,
        } as ApiResponse;
        return;
      }

      await ctx.service.user.modifyPass({
        ...userInfo,
        password: newPassword,
      } as User);

      // 改密成功后立即撤销该用户其他设备的会话，保留当前设备会话
      const revoked = await ctx.service.session.revokeOthers(user_id, token);

      ctx.body = {
        code: 200,
        msg: '密码修改成功，其他设备已下线',
        data: {
          revoked,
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
   * /api/user/verify:
   *   post:
   *     summary: 验证token是否有效
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: token有效
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 code:
   *                   type: integer
   *                   example: 200
   *       401:
   *         description: token无效或过期
   */
  async verify(): Promise<void> {
    const { ctx, app } = this;
    const { authorization } = ctx.request.header;
    try {
      verifyAccessToken(normalizeAccessToken(authorization), app.config.jwt.secret, {
        issuer: app.config.jwt.verify?.issuer,
        audience: app.config.jwt.verify?.audience,
      });
      ctx.body = {
        code: 200,
      };
    } catch (error) {
      console.error(error, 'verify-error');
      ctx.status = 401;
      ctx.body = {
        code: 401,
      };
    }
  }

  /**
   * @swagger
   * /api/user/upload/avatar:
   *   post:
   *     summary: 上传用户头像
   *     tags: [User]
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
   *                 description: 头像文件
   *     responses:
   *       200:
   *         description: 上传成功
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
   *                   type: object
   *                   properties:
   *                     url:
   *                       type: string
   *                       description: 头像URL
   *       400:
   *         description: 请上传头像或图片格式不合法
   *       401:
   *         description: 未登录或 token 无效
   *       429:
   *         description: 上传过于频繁或头像存储配额不足
   */
  async uploadAvatar(): Promise<void> {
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
        msg: '请上传头像',
        data: null,
      } as ApiResponse;
      return;
    }

    const file = ctx.request.files[0];
    const uploadConfig: any = (this.config as any).upload || {};
    let fileUrl = '';

    try {
      fileUrl = await processUploadFile(file, this.config.uploadDir, {
        userId,
        maxFileSizeBytes: uploadConfig.maxFileSizeBytes,
        userQuotaBytes: uploadConfig.avatarQuotaBytes,
        retentionMs: 0,
        urlPrefix: '/public/upload',
        allowedExtensions: [ '.png', '.jpg', '.jpeg', '.gif', '.webp' ],
      });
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
      return;
    } finally {
      await ctx.cleanupRequestFiles();
    }

    ctx.body = {
      code: 200,
      msg: '上传成功',
      data: {
        url: fileUrl,
      },
    };
  }

  async getPublicKey(): Promise<void> {
    const { ctx } = this;
    ctx.body = {
      code: 200,
      msg: 'success',
      data: {
        // 与签发 JWT 的密钥同源：config.jwt.secret 的来源见 config/config.default.js
        // （优先 process.env.JWT_PUBLIC_KEY，缺失时回退读取 config/ssl_key/rsa_public_key.pem）
        publicKey: this.app.config.jwt?.secret || '',
      },
    };
  }

  /**
   * @swagger
   * /api/user/refresh:
   *   post:
   *     summary: 刷新Token
   *     tags: [User]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - refreshToken
   *             properties:
   *               refreshToken:
   *                 type: string
   *                 description: 刷新令牌
   *     responses:
   *       200:
   *         description: 刷新成功；上游返回非 2xx 时原样传播上游状态码与 body
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 code:
   *                   type: integer
   *                 msg:
   *                   type: string
   *                 data:
   *                   type: object
   *                   properties:
   *                     accessToken:
   *                       type: string
   *                     refreshToken:
   *                       type: string
   *       502:
   *         description: 无法连接到远程用户服务，body 为 ApiResponse，code=502
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   */
  async refresh(): Promise<void> {
    const { ctx, app } = this;

    try {
      const body = (ctx.request.body || {}) as { refreshToken?: string };
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
      if (!refreshToken) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          msg: '缺少 refreshToken，无法完成刷新',
          data: null,
        } as ApiResponse;
        return;
      }

      let bound: { id: number; user_id: string; revoked: number } | null = null;
      try {
        bound = await ctx.service.session.findByRefreshToken(refreshToken);
      } catch (error: any) {
        console.log(error, '=> refresh findByRefreshToken error');
        bound = null;
      }

      if (bound && Number(bound.revoked) === 1) {
        ctx.status = 401;
        ctx.body = {
          code: 401,
          msg: '登录已失效，请重新登录',
          data: null,
        } as ApiResponse;
        return;
      }

      let payload: any = null;
      if (!bound) {
        payload = verifyRefreshToken(refreshToken, app.config.jwt.secret, {
          issuer: app.config.jwt.verify?.issuer,
          audience: app.config.jwt.verify?.audience,
        });
        if (payload && payload.userid) {
          const state = await ctx.service.session.getUserSessionState(payload.userid);
          if (state.total > 0 && state.active === 0) {
            ctx.status = 401;
            ctx.body = {
              code: 401,
              msg: '登录已失效，请重新登录',
              data: null,
            } as ApiResponse;
            return;
          }
        }
      }

      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      const remoteResponse = await app.curl(`${remoteServiceUrl}/api/user/refresh`, {
        method: 'POST',
        contentType: 'json',
        data: ctx.request.body,
        dataType: 'json',
        timeout: 10000,
      });

      if (remoteResponse.status >= 200 && remoteResponse.status < 300) {
        ctx.body = remoteResponse.data;

        try {
          const data: any = remoteResponse.data || {};
          const newAccessToken = data.accessToken || data.token || (data.data && data.data.accessToken) || '';
          const newRefreshToken = data.refreshToken || (data.data && data.data.refreshToken) || '';
          if (newAccessToken) {
            if (bound) {
              await ctx.service.session.rotate(bound.id, newAccessToken, newRefreshToken || refreshToken);
            } else if (payload && payload.userid) {
              let activeRows: any[] = [];
              try {
                activeRows = await ctx.service.session.listActive(payload.userid);
              } catch (error: any) {
                console.log(error, '=> refresh listActive error');
                activeRows = [];
              }
              if (Array.isArray(activeRows) && activeRows.length === 1) {
                await ctx.service.session.rotate(activeRows[0].id, newAccessToken, newRefreshToken || refreshToken);
              } else {
                await ctx.service.session.register(
                  newAccessToken,
                  ctx.get('user-agent') || '',
                  ctx.ip,
                  newRefreshToken || refreshToken
                );
              }
            }
          }
        } catch (error: any) {
          console.log(error, '=> refresh session rotate/register error');
        }
      } else {
        ctx.status = remoteResponse.status;
        const remoteData = remoteResponse.data;
        ctx.body = remoteData && typeof remoteData === 'object'
          ? remoteData
          : {
            code: remoteResponse.status,
            msg: '远程用户服务返回异常',
            data: null,
          };
      }
    } catch (error: any) {
      console.log(error, '=> refresh error');
      ctx.status = 502;
      ctx.body = {
        code: 502,
        msg: '无法连接到远程用户服务',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/user/logout:
   *   post:
   *     summary: 用户登出
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - refreshToken
   *             properties:
   *               refreshToken:
   *                 type: string
   *                 description: 刷新令牌（远程用户服务登出必填）
   *     responses:
   *       200:
   *         description: 登出成功
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ApiResponse'
   *       400:
   *         description: 缺少 refreshToken
   */
  async logout(): Promise<void> {
    const { ctx, app } = this;

    try {
      const body = (ctx.request.body || {}) as { refreshToken?: string };
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
      if (!refreshToken) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          msg: '缺少 refreshToken，无法完成登出',
          data: null,
        } as ApiResponse;
        return;
      }

      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      const remoteResponse = await app.curl(`${remoteServiceUrl}/api/user/logout`, {
        method: 'POST',
        contentType: 'json',
        data: ctx.request.body,
        dataType: 'json',
        timeout: 10000,
      });

      ctx.body = remoteResponse.data;
    } catch (error: any) {
      console.log(error, '=> logout error');
      ctx.body = {
        code: 500,
        msg: '无法连接到远程用户服务',
        data: null,
      } as ApiResponse;
    } finally {
      // 无论远程成功与否都撤销本地会话，登出语义以本地为准
      try {
        const token = normalizeAccessToken(ctx.request.header.authorization);
        await ctx.service.session.revokeByToken(token);
      } catch (error: any) {
        console.log(error, '=> logout local revoke error');
      }
    }
  }

  /**
   * @swagger
   * /api/user/sessions:
   *   get:
   *     summary: 获取当前有效登录设备列表
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: 成功获取设备列表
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
   *                   example: success
   *                 data:
   *                   type: object
   *                   properties:
   *                     sessions:
   *                       type: array
   *                       items:
   *                         type: object
   *                         properties:
   *                           id:
   *                             type: integer
   *                           jti:
   *                             type: string
   *                             nullable: true
   *                           device:
   *                             type: string
   *                             nullable: true
   *                           ip:
   *                             type: string
   *                             nullable: true
   *                           expires_at:
   *                             type: string
   *                           created_at:
   *                             type: string
   *                           revoked:
   *                             type: integer
   *       401:
   *         description: 未登录或 token 已失效
   */
  async sessions(): Promise<void> {
    const { ctx } = this;
    try {
      const userId = ctx.state.user.userid || ctx.state.user.id;
      if (!userId) {
        ctx.body = {
          code: 500,
          msg: '用户不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      const rows = await ctx.service.session.listActive(userId);
      const sessions = rows.map((row: any) => ({
        id: row.id,
        jti: row.jti,
        device: row.device,
        ip: row.ip,
        expires_at: row.expires_at,
        created_at: row.created_at,
        revoked: row.revoked,
      }));

      ctx.body = {
        code: 200,
        msg: 'success',
        data: {
          sessions,
        },
      };
    } catch (error: any) {
      console.log(error, '=> sessions error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/user/sessions/revoke:
   *   post:
   *     summary: 撤销指定设备会话
   *     tags: [User]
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
   *                 description: 会话ID
   *     responses:
   *       200:
   *         description: 撤销成功
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 code:
   *                   type: integer
   *                   example: 200
   *       400:
   *         description: 会话ID不合法
   *       404:
   *         description: 会话不存在
   */
  async revokeSession(): Promise<void> {
    const { ctx } = this;
    try {
      const { id } = ctx.request.body as { id?: any };
      const sessionId = Number(id);
      if (!id || !Number.isInteger(sessionId) || sessionId <= 0) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          msg: '会话ID不合法',
          data: null,
        } as ApiResponse;
        return;
      }

      const userId = ctx.state.user.userid || ctx.state.user.id;
      if (!userId) {
        ctx.body = {
          code: 500,
          msg: '用户不存在',
          data: null,
        } as ApiResponse;
        return;
      }

      const affected = await ctx.service.session.revokeById(sessionId, userId);
      if (!affected) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          msg: '会话不存在',
        };
        return;
      }

      ctx.body = {
        code: 200,
      };
    } catch (error: any) {
      console.log(error, '=> revokeSession error');
      ctx.body = {
        code: 500,
        msg: '系统错误',
        data: null,
      } as ApiResponse;
    }
  }

  /**
   * @swagger
   * /api/user/logout/all:
   *   post:
   *     summary: 全端下线
   *     tags: [User]
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - refreshToken
   *             properties:
   *               refreshToken:
   *                 type: string
   *                 description: 刷新令牌（远程用户服务登出必填）
   *     responses:
   *       200:
   *         description: 已全部下线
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
   *                   example: 已全部下线
   *                 data:
   *                   type: object
   *                   properties:
   *                     revoked:
   *                       type: integer
   *       400:
   *         description: 缺少 refreshToken
   */
  async logoutAll(): Promise<void> {
    const { ctx, app } = this;

    // 本地全端撤销优先于请求体校验，避免旧客户端缺 refreshToken 时跳过撤销
    const userId = ctx.state.user.userid || ctx.state.user.id;
    const revoked = userId ? await ctx.service.session.revokeAll(userId) : 0;

    const body = (ctx.request.body || {}) as { refreshToken?: string };
    const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (!refreshToken) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        msg: '缺少 refreshToken，无法完成全端下线',
        data: null,
      } as ApiResponse;
      return;
    }

    try {
      const remoteServiceUrl = process.env.REMOTE_USER_SERVICE_URL || 'http://127.0.0.1:4000';
      await app.curl(`${remoteServiceUrl}/api/user/logout`, {
        method: 'POST',
        contentType: 'json',
        data: ctx.request.body,
        dataType: 'json',
        timeout: 10000,
      });
    } catch (error: any) {
      console.log(error, '=> logoutAll remote error');
    }

    ctx.body = {
      code: 200,
      msg: '已全部下线',
      data: {
        revoked,
      },
    };
  }
}
