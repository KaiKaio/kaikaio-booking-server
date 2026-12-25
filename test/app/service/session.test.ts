import { app, mock, assert } from 'egg-mock/bootstrap';
import crypto from 'node:crypto';

describe('test/app/service/session.test.ts', () => {
  describe('SessionService', () => {
    let ctx: any;

    beforeEach(() => {
      ctx = app.mockContext();
    });

    const sha256 = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

    describe('register()', () => {
      it('should be idempotent and not insert duplicate rows', async () => {
        let inserted = 0;
        mock(app, 'mysql', {
          query: async () => [{ id: 1 }],
          insert: async () => {
            inserted++;
            return { affectedRows: 1, insertId: 1 };
          },
        });

        await ctx.service.session.register('existing-token', 'device', '127.0.0.1');

        assert.strictEqual(inserted, 0);
      });

      it('should fallback jti to null and expires_at to now + 8h when token has no jti/exp', async () => {
        const token = app.jwt.sign({ userid: 'u-1' }, app.config.jwt.secret);
        let insertedRow: any = null;
        mock(app, 'mysql', {
          query: async () => [],
          insert: async (table: string, row: any) => {
            assert.strictEqual(table, 'user_session');
            insertedRow = row;
            return { affectedRows: 1, insertId: 1 };
          },
        });

        const before = Date.now();
        await ctx.service.session.register(token, 'ios-device', '10.0.0.1');
        const after = Date.now();

        assert(insertedRow);
        assert.strictEqual(insertedRow.user_id, 'u-1');
        assert.strictEqual(insertedRow.jti, null);
        assert.strictEqual(insertedRow.token_hash, sha256(token));
        assert.strictEqual(insertedRow.device, 'ios-device');
        assert.strictEqual(insertedRow.ip, '10.0.0.1');
        assert.strictEqual(insertedRow.revoked, 0);
        assert(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(insertedRow.expires_at));
        const expiresAtMs = new Date(insertedRow.expires_at.replace(' ', 'T')).getTime();
        const eightHours = 8 * 60 * 60 * 1000;
        assert(expiresAtMs >= before + eightHours - 5000 && expiresAtMs <= after + eightHours + 5000);
      });
    });

    describe('isActive()', () => {
      it('should allow when token is not registered', async () => {
        mock(app, 'mysql', {
          query: async () => [],
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'unregistered-token');
        assert.strictEqual(active, true);
      });

      it('should reject when session is revoked', async () => {
        mock(app, 'mysql', {
          query: async () => [{ revoked: 1 }],
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'revoked-token');
        assert.strictEqual(active, false);
      });

      it('should allow when session is active', async () => {
        mock(app, 'mysql', {
          query: async () => [{ revoked: 0 }],
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'active-token');
        assert.strictEqual(active, true);
      });

      it('should fail open when database throws', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db down');
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'any-token');
        assert.strictEqual(active, true);
      });
    });

    describe('revoke methods()', () => {
      it('should revoke by token and return affected rows', async () => {
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            assert(sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?'));
            capturedParams = params;
            return { affectedRows: 1 };
          },
        });

        const affected = await ctx.service.session.revokeByToken('token-x');
        assert.strictEqual(affected, 1);
        assert.deepStrictEqual(capturedParams, [ sha256('token-x') ]);
      });

      it('should revoke by jti with user scoping', async () => {
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            assert(sql.includes('user_id = ? AND jti = ?'));
            assert.deepStrictEqual(params, [ 'u-1', 'jti-1' ]);
            return { affectedRows: 2 };
          },
        });

        const affected = await ctx.service.session.revokeByJti('u-1', 'jti-1');
        assert.strictEqual(affected, 2);
      });

      it('should revoke by id only for the owner', async () => {
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            assert(sql.includes('WHERE id = ? AND user_id = ?'));
            assert.deepStrictEqual(params, [ 9, 'u-1' ]);
            return { affectedRows: 1 };
          },
        });

        const affected = await ctx.service.session.revokeById(9, 'u-1');
        assert.strictEqual(affected, 1);
      });

      it('should revoke all active sessions and return count', async () => {
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            assert(sql.includes('WHERE user_id = ? AND revoked = 0'));
            assert.deepStrictEqual(params, [ 'u-1' ]);
            return { affectedRows: 4 };
          },
        });

        const affected = await ctx.service.session.revokeAll('u-1');
        assert.strictEqual(affected, 4);
      });
    });

    describe('listActive()', () => {
      it('should filter active non-expired sessions ordered by created_at desc', async () => {
        const rows = [
          {
            id: 2,
            jti: null,
            device: 'ios',
            ip: '10.0.0.1',
            expires_at: '2026-12-26 00:00:00',
            created_at: '2026-12-25 00:00:00',
            revoked: 0,
          },
        ];
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return rows;
          },
        });

        const result = await ctx.service.session.listActive('u-1');

        assert(capturedSql.includes('user_id = ?'));
        assert(capturedSql.includes('revoked = 0'));
        assert(capturedSql.includes('expires_at > NOW()'));
        assert(capturedSql.includes('ORDER BY created_at DESC'));
        assert(!capturedSql.includes('token_hash'));
        assert.deepStrictEqual(capturedParams, [ 'u-1' ]);
        assert.strictEqual(result.length, 1);
        assert.strictEqual(result[0].id, 2);
        assert.strictEqual(result[0].jti, null);
        assert.strictEqual(result[0].revoked, 0);
      });
    });
  });
});
