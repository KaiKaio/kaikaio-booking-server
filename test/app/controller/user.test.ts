import { app, mock, assert } from 'egg-mock/bootstrap';
import { createHash } from 'node:crypto';

describe('test/app/controller/user.test.ts', () => {
  describe('UserController', () => {
    // 测试 register - 注册
    describe('register()', () => {
      it('should return error when username is empty', async () => {
        const res = await app.httpRequest()
          .post('/api/user/register')
          .send({ username: '', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '账号密码不能为空');
      });

      it('should return error when password is empty', async () => {
        const res = await app.httpRequest()
          .post('/api/user/register')
          .send({ username: 'test', password: '' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '账号密码不能为空');
      });

      it('should return error when username already exists', async () => {
        // Mock getUserByName to return existing user
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test' }),
        });

        const res = await app.httpRequest()
          .post('/api/user/register')
          .send({ username: 'test', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '账户名已被注册，请重新输入');
      });

      it('should register successfully', async () => {
        // Mock 远程用户服务
        mock(app, 'curl', async () => ({
          status: 200,
          data: { _id: 'remote-user-id-123', msg: 'success' },
        }));

        // Mock getUserByName to return null (user not exists)
        mock(app, 'mysql', {
          get: async () => null,
          insert: async () => ({ affectedRows: 1, insertId: 1 }),
        });

        const res = await app.httpRequest()
          .post('/api/user/register')
          .send({ username: 'newuser', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '注册成功');
      });

      it('should return error when register fails', async () => {
        // Mock 远程用户服务成功返回 _id
        mock(app, 'curl', async () => ({
          status: 200,
          data: { _id: 'remote-user-id-456', msg: 'success' },
        }));

        // Mock getUserByName to return null (user not exists), but insert returns null (fails)
        mock(app, 'mysql', {
          get: async () => null,
          insert: async () => null,
        });

        const res = await app.httpRequest()
          .post('/api/user/register')
          .send({ username: 'newuser', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '注册失败');
      });
    });

    // 测试 login - 登录
    describe('login()', () => {
      it('should return error when user not exists', async () => {
        mock(app, 'curl', async () => ({
          status: 401,
          data: { code: 401, msg: '登录失败' },
        }));

        const res = await app.httpRequest()
          .post('/api/user/login')
          .send({ username: 'notexist', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 401);
        assert(res.body.msg === '登录失败');
      });

      it('should return error when password is wrong', async () => {
        mock(app, 'curl', async () => ({
          status: 401,
          data: { code: 401, msg: '登录失败' },
        }));

        const res = await app.httpRequest()
          .post('/api/user/login')
          .send({ username: 'test', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 401);
        assert(res.body.msg === '登录失败');
      });

      it('should login successfully', async () => {
        mock(app, 'curl', async () => ({
          status: 200,
          data: {
            code: 0,
            msg: '登录成功',
            accessToken: 'access-token',
            refreshToken: 'refresh-token',
          },
        }));

        const res = await app.httpRequest()
          .post('/api/user/login')
          .send({ username: 'test', password: '123456' });

        assert(res.status === 200);
        assert(res.body.code === 0);
        assert(res.body.msg === '登录成功');
        assert(res.body.accessToken === 'access-token');
      });
    });

    // 测试 getUserInfo - 获取用户信息
    describe('getUserInfo()', () => {
      it('should return user info successfully', async () => {
        // Create a mock token
        const token = app.jwt.sign(
          { id: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        // Mock getUserById to return user info
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'hello', avatar: 'http://xxx.png' }),
        });

        const res = await app.httpRequest()
          .get('/api/user/get_userinfo')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.username === 'test');
      });

      it('should return empty info when user not found', async () => {
        const token = app.jwt.sign(
          { id: 999, username: 'notexist' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => null,
        });

        const res = await app.httpRequest()
          .get('/api/user/get_userinfo')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.id === '');
      });
    });

    // 测试 editUserInfo - 编辑用户信息
    describe('editUserInfo()', () => {
      it('should edit user info successfully', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => ({ affectedRows: 1 }),
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ signature: 'new signature', avatar: 'new.png' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.signature === 'new signature');
      });

      it('should return error when user not found', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'nonexistent', userid: 'nonexistent-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => null,
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ signature: 'new signature' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '用户不存在');
      });

      it('should reject changing login username', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        let updated = false;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => {
            updated = true;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ username: 'new-login-name' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '暂不支持修改登录用户名');
        assert(updated === false);
      });

      it('should return error when update affectedRows is 0', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => ({ affectedRows: 0 }),
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ avatar: 'new.png' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '更新用户信息失败');
      });

      it('should return error when local update fails', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => {
            throw new Error('Database error');
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ signature: 'new signature' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '更新用户信息失败');
      });

      it('should clear signature when empty string is passed', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        let updateCalled = false;
        let updateParams: any = null;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async (_table: string, values: any) => {
            updateCalled = true;
            updateParams = values;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ signature: '' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.signature === '');
        assert(updateCalled);
        assert(updateParams && updateParams.signature === '');
      });

      it('should skip update when signature is unchanged', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        let updateCalled = false;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => {
            updateCalled = true;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ signature: 'old' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.signature === 'old');
        assert(updateCalled === false);
      });

      it('should ignore null avatar and skip update', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        let updateCalled = false;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => {
            updateCalled = true;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({ avatar: null });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.avatar === 'old.png');
        assert(updateCalled === false);
      });

      it('should skip update when no editable fields are provided', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        let updateCalled = false;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', signature: 'old', avatar: 'old.png', user_id: 'remote-user-id' }),
          update: async () => {
            updateCalled = true;
            return { affectedRows: 1 };
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/edit_userinfo')
          .set('Authorization', token)
          .send({});

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(updateCalled === false);
      });
    });

    // 测试 modifyPass - 修改密码
    describe('modifyPass()', () => {
      it('should return error when user not found', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'nonexistent-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          get: async () => null,
        });

        const res = await app.httpRequest()
          .post('/api/user/modify_pass')
          .set('Authorization', token)
          .send({ oldPassword: '123', newPassword: '456' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '用户不存在');
      });

      it('should return error when remote service fails', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'curl', async () => ({
          status: 400,
          data: { msg: '原密码错误' },
        }));

        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', password: 'oldpass', user_id: 'remote-user-id' }),
        });

        const res = await app.httpRequest()
          .post('/api/user/modify_pass')
          .set('Authorization', token)
          .send({ oldPassword: 'wrongpass', newPassword: 'newpass' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(res.body.msg === '原密码错误');
      });

      it('should modify password successfully and revoke other device sessions (issue #59)', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        const tokenHash = createHash('sha256').update(token).digest('hex');

        mock(app, 'curl', async () => ({
          status: 200,
          data: { _id: 'remote-user-id', msg: 'success' },
        }));

        let revokeSql = '';
        let revokeParams: any[] = [];
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', password: 'oldpass', user_id: 'remote-user-id' }),
          update: async () => ({ affectedRows: 1 }),
          query: async (sql: string, params: any[]) => {
            if (sql.includes('FROM user_session_token t INNER JOIN user_session s') && sql.includes('t.session_id AS id')) {
              assert.deepStrictEqual(params, [ tokenHash, 'remote-user-id' ]);
              return [{ id: 10 }];
            }
            if (sql.includes('SELECT id FROM user_session WHERE user_id = ? AND token_hash = ?')) {
              return [{ id: 10 }];
            }
            if (sql.includes('UPDATE user_session SET revoked = 1')) {
              revokeSql = sql;
              revokeParams = params;
              return { affectedRows: 2 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/modify_pass')
          .set('Authorization', token)
          .send({ oldPassword: 'oldpass', newPassword: 'newpass' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '密码修改成功，其他设备已下线');
        assert.deepStrictEqual(res.body.data, { revoked: 2 });
        assert(revokeSql.includes('id NOT IN (?)'));
        assert.deepStrictEqual(revokeParams, [ 'remote-user-id', 10 ]);
      });

      it('should not revoke sessions when remote changePassword fails (issue #59)', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test', userid: 'remote-user-id' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'curl', async () => ({
          status: 400,
          data: { msg: '原密码错误' },
        }));

        let revokeCalled = false;
        mock(app, 'mysql', {
          get: async () => ({ id: 1, username: 'test', password: 'oldpass', user_id: 'remote-user-id' }),
          query: async (sql: string) => {
            if (sql.includes('UPDATE user_session SET revoked = 1')) {
              revokeCalled = true;
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/modify_pass')
          .set('Authorization', token)
          .send({ oldPassword: 'wrong', newPassword: 'newpass' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(revokeCalled === false);
      });
    });

    // 测试 verify - 验证 Token
    describe('verify()', () => {
      it('should return 200 for valid token', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        const res = await app.httpRequest()
          .post('/api/user/verify')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
      });

      it('should return 200 for valid token with Bearer prefix', async () => {
        const token = app.jwt.sign(
          { id: 1, username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        const res = await app.httpRequest()
          .post('/api/user/verify')
          .set('Authorization', `Bearer ${token}`);

        assert(res.status === 200);
        assert(res.body.code === 200);
      });

      it('should return 401 for invalid token', async () => {
        const res = await app.httpRequest()
          .post('/api/user/verify')
          .set('Authorization', 'invalid-token');

        assert(res.status === 401);
        assert(res.body.code === 401);
      });
    });

    // 测试会话与登出 (#34)
    describe('sessions()', () => {
      it('should return 200 with session list and without token_hash', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 'u-1', username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );

        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('SELECT revoked FROM user_session WHERE token_hash = ?')) return [];
            if (sql.includes('FROM user_session WHERE user_id = ? AND revoked = 0')) {
              return [
                {
                  id: 11,
                  jti: 'jti-1',
                  device: 'ios',
                  ip: '10.0.0.2',
                  expires_at: '2026-12-26 00:00:00',
                  created_at: '2026-12-25 00:00:00',
                  revoked: 0,
                  token_hash: 'should-not-expose',
                },
              ];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .get('/api/user/sessions')
          .set('Authorization', token);

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === 'success');
        assert(Array.isArray(res.body.data.sessions));
        assert(res.body.data.sessions.length === 1);
        assert(res.body.data.sessions[0].id === 11);
        assert(res.body.data.sessions[0].device === 'ios');
        assert(res.body.data.sessions[0].ip === '10.0.0.2');
        assert(res.body.data.sessions[0].jti === 'jti-1');
        assert(res.body.data.sessions[0].token_hash === undefined);
      });
    });

    describe('revokeSession()', () => {
      const createToken = () => app.jwt.sign(
        { id: 1, userid: 'u-1', username: 'test' },
        app.config.jwt.secret,
        { expiresIn: '1h' }
      );

      it('should return 404 when session not found', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('SELECT revoked FROM user_session WHERE token_hash = ?')) return [];
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE id = ? AND user_id = ?')) {
              return { affectedRows: 0 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/sessions/revoke')
          .set('Authorization', createToken())
          .send({ id: 999 });

        assert(res.status === 404);
        assert(res.body.code === 404);
        assert(res.body.msg === '会话不存在');
      });

      it('should return 200 when session revoked', async () => {
        let updatedId: any = null;
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT revoked FROM user_session WHERE token_hash = ?')) return [];
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE id = ? AND user_id = ?')) {
              updatedId = params[0];
              assert(params[1] === 'u-1');
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/sessions/revoke')
          .set('Authorization', createToken())
          .send({ id: 7 });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert.strictEqual(updatedId, 7);
      });
    });

    describe('logoutAll()', () => {
      it('should revoke all sessions and return 200', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 'u-1', username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        let remoteCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 200 } };
        });
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT revoked FROM user_session WHERE token_hash = ?')) return [];
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0')) {
              assert.deepStrictEqual(params, [ 'u-1' ]);
              return { affectedRows: 3 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout/all')
          .set('Authorization', token)
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.msg === '已全部下线');
        assert(res.body.data.revoked === 3);
        assert(remoteCalled);
      });

      it('should return 400 with clear message when refreshToken is missing', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 'u-1', username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        let remoteCalled = false;
        let revokeCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 200 } };
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE user_session SET revoked = 1')) {
              revokeCalled = true;
              return { affectedRows: 3 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout/all')
          .set('Authorization', token)
          .send({});

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '缺少 refreshToken，无法完成全端下线');
        assert(remoteCalled === false);
        assert(revokeCalled);
      });

      it('should revoke all local sessions by userId even when refreshToken is missing', async () => {
        const token = app.jwt.sign(
          { id: 1, userid: 'u-1', username: 'test' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        let revokeParams: any[] | null = null;
        mock(app, 'curl', async () => {
          throw new Error('remote should not be called');
        });
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0')) {
              revokeParams = params;
              return { affectedRows: 2 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout/all')
          .set('Authorization', token)
          .send({});

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert.deepStrictEqual(revokeParams, [ 'u-1' ]);
      });
    });

    describe('logout() local revoke', () => {
      it('should revoke local session by authorization token', async () => {
        let revokedParams: any[] | null = null;
        mock(app, 'curl', async () => ({
          status: 200,
          data: { code: 200, msg: '登出成功' },
        }));
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?')) {
              revokedParams = params;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout')
          .set('Authorization', 'local-logout-token')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(revokedParams);
        assert.strictEqual(revokedParams!.length, 1);
        assert.strictEqual(revokedParams![0].length, 64);
      });

      it('should revoke local session when Authorization uses Bearer prefix', async () => {
        let revokedParams: any[] | null = null;
        mock(app, 'curl', async () => ({
          status: 200,
          data: { code: 200, msg: '登出成功' },
        }));
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?')) {
              revokedParams = params;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout')
          .set('Authorization', 'Bearer local-logout-token')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(revokedParams);
        assert.strictEqual(
          revokedParams![0],
          createHash('sha256').update('local-logout-token').digest('hex')
        );
      });

      it('should still revoke local session when remote logout fails', async () => {
        let revoked = false;
        mock(app, 'curl', async () => {
          throw new Error('connect ECONNREFUSED');
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?')) {
              revoked = true;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout')
          .set('Authorization', 'local-logout-token')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 200);
        assert(res.body.code === 500);
        assert(revoked);
      });

      it('should return 400 with clear message when refreshToken is missing but still revoke local session', async () => {
        let remoteCalled = false;
        let revoked = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 200 } };
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?')) {
              revoked = true;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/logout')
          .set('Authorization', 'local-logout-token')
          .send({});

        assert(res.status === 400);
        assert(res.body.code === 400);
        assert(res.body.msg === '缺少 refreshToken，无法完成登出');
        assert(remoteCalled === false);
        assert(revoked);
      });
    });

    // 测试 refresh - 刷新 Token
    describe('refresh()', () => {
      it('should pass through body when upstream returns 200', async () => {
        mock(app, 'curl', async () => ({
          status: 200,
          data: { code: 200, data: { accessToken: 'x' } },
        }));

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 200);
        assert(res.body.code === 200);
        assert(res.body.data.accessToken === 'x');
      });

      it('should propagate 401 status and body from upstream', async () => {
        mock(app, 'curl', async () => ({
          status: 401,
          data: { code: 401, msg: 'refresh token invalid', data: null },
        }));

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'invalid-token' });

        assert(res.status === 401);
        assert(res.body.code === 401);
        assert(res.body.msg === 'refresh token invalid');
        assert(res.body.data === null);
      });

      it('should propagate 500 status from upstream', async () => {
        mock(app, 'curl', async () => ({
          status: 500,
          data: { code: 500, msg: 'upstream error', data: null },
        }));

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 500);
        assert(res.body.code === 500);
      });

      it('should return 502 when curl throws', async () => {
        mock(app, 'curl', async () => {
          throw new Error('connect ECONNREFUSED');
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'refresh-token' });

        assert(res.status === 502);
        assert(res.body.code === 502);
        assert(res.body.msg === '无法连接到远程用户服务');
        assert(res.body.data === null);
      });

      it('should return 400 when refreshToken is missing without calling upstream', async () => {
        let remoteCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 0 } };
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({});

        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.code, 400);
        assert.strictEqual(res.body.msg, '缺少 refreshToken，无法完成刷新');
        assert.strictEqual(res.body.data, null);
        assert.strictEqual(remoteCalled, false);
      });

      it('should return 401 when bound session is revoked without calling upstream', async () => {
        let remoteCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: {} };
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('WHERE refresh_hash = ?')) {
              return [{ id: 3, user_id: 'u-1', revoked: 1 }];
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'bound-revoked-refresh' });

        assert.strictEqual(res.status, 401);
        assert.strictEqual(res.body.code, 401);
        assert.strictEqual(res.body.msg, '登录已失效，请重新登录');
        assert.strictEqual(res.body.data, null);
        assert.strictEqual(remoteCalled, false);
      });

      it('should rotate session binding after upstream refresh succeeds for bound session', async () => {
        const newAccess = app.jwt.sign(
          { userid: 'u-1', type: 'access' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        const newRefresh = app.jwt.sign(
          { userid: 'u-1', type: 'refresh' },
          app.config.jwt.secret,
          { expiresIn: '7d' }
        );
        let updateSql = '';
        let updateParams: any[] = [];
        let insertSql = '';
        let insertParams: any[] = [];

        mock(app, 'curl', async () => ({
          status: 200,
          data: { code: 0, accessToken: newAccess, refreshToken: newRefresh },
        }));
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('WHERE refresh_hash = ?')) {
              return [{ id: 3, user_id: 'u-1', revoked: 0 }];
            }
            if (sql.includes('UPDATE user_session SET refresh_hash = COALESCE(?, refresh_hash), expires_at = ?')) {
              updateSql = sql;
              updateParams = params;
              return { affectedRows: 1 };
            }
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              insertSql = sql;
              insertParams = params;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken: 'bound-active-refresh' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 0);
        assert.strictEqual(res.body.accessToken, newAccess);
        assert.strictEqual(res.body.refreshToken, newRefresh);
        assert(updateSql.includes('revoked = 0'));
        assert(updateSql.includes('COALESCE(?, refresh_hash)'));
        assert.strictEqual(updateParams[0], createHash('sha256').update(newRefresh).digest('hex'));
        assert.strictEqual(updateParams[2], 3);
        assert(insertSql.includes('INSERT IGNORE INTO user_session_token'));
        assert.deepStrictEqual(insertParams, [ 3, createHash('sha256').update(newAccess).digest('hex') ]);
      });

      it('should return 401 when unbound refresh token belongs to user with all sessions revoked', async () => {
        const refreshToken = app.jwt.sign(
          { userid: 'u-1', type: 'refresh' },
          app.config.jwt.secret,
          { expiresIn: '7d' }
        );
        let remoteCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 0 } };
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('WHERE refresh_hash = ?')) return [];
            if (sql.includes('COUNT(*) AS total')) return [{ total: 2, active: 0 }];
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken });

        assert.strictEqual(res.status, 401);
        assert.strictEqual(res.body.code, 401);
        assert.strictEqual(res.body.msg, '登录已失效，请重新登录');
        assert.strictEqual(remoteCalled, false);
      });

      it('should forward upstream when unbound refresh token belongs to user with no session rows', async () => {
        const refreshToken = app.jwt.sign(
          { userid: 'u-1', type: 'refresh' },
          app.config.jwt.secret,
          { expiresIn: '7d' }
        );
        let remoteCalled = false;
        mock(app, 'curl', async () => {
          remoteCalled = true;
          return { status: 200, data: { code: 0, msg: 'ok', data: null } };
        });
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('WHERE refresh_hash = ?')) return [];
            if (sql.includes('COUNT(*) AS total')) return [{ total: 0, active: 0 }];
            return [];
          },
        });

        const res = await app.httpRequest()
          .post('/api/user/refresh')
          .send({ refreshToken });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.code, 0);
        assert.strictEqual(remoteCalled, true);
      });
    });
  });
});
