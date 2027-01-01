import { app, mock, assert } from 'egg-mock/bootstrap';
import crypto from 'node:crypto';
import dayjs from 'dayjs';
import jwt from 'jsonwebtoken';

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

      it('should not insert duplicate token rows when session exists', async () => {
        let tokenInserted = false;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInserted = true;
            }
            return [{ id: 1 }];
          },
          insert: async () => ({ affectedRows: 1, insertId: 1 }),
        });

        await ctx.service.session.register('existing-token', 'device', '127.0.0.1');
        assert.strictEqual(tokenInserted, false);
      });

      it('should fallback jti to null and expires_at to now + 8h when token has no jti/exp', async () => {
        const token = app.jwt.sign({ userid: 'u-1' }, app.config.jwt.secret);
        let insertedRow: any = null;
        let tokenInsertSql = '';
        let tokenInsertParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInsertSql = sql;
              tokenInsertParams = params;
            }
            return [];
          },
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
        assert.strictEqual(insertedRow.refresh_hash, null);
        assert.strictEqual(insertedRow.device, 'ios-device');
        assert.strictEqual(insertedRow.ip, '10.0.0.1');
        assert.strictEqual(insertedRow.revoked, 0);
        assert(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(insertedRow.expires_at));
        const expiresAtMs = new Date(insertedRow.expires_at.replace(' ', 'T')).getTime();
        const eightHours = 8 * 60 * 60 * 1000;
        assert(expiresAtMs >= before + eightHours - 5000 && expiresAtMs <= after + eightHours + 5000);
        assert(tokenInsertSql.includes('INSERT IGNORE INTO user_session_token'));
        assert.deepStrictEqual(tokenInsertParams, [ 1, sha256(token) ]);
      });

      it('should persist refresh_hash and token row when refreshToken is provided', async () => {
        const token = app.jwt.sign({ userid: 'u-1' }, app.config.jwt.secret);
        let insertedRow: any = null;
        let tokenInsertParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInsertParams = params;
            }
            return [];
          },
          insert: async (table: string, row: any) => {
            assert.strictEqual(table, 'user_session');
            insertedRow = row;
            return { affectedRows: 1, insertId: 12 };
          },
        });

        await ctx.service.session.register(token, 'device', '127.0.0.1', '  refresh-1  ');

        assert(insertedRow);
        assert.strictEqual(insertedRow.refresh_hash, sha256('refresh-1'));
        assert.deepStrictEqual(tokenInsertParams, [ 12, sha256(token) ]);
      });

      it('should backfill refresh_hash for existing session without inserting token row', async () => {
        let updateSql = '';
        let updateParams: any[] = [];
        let inserted = 0;
        let tokenInserted = false;
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT id FROM user_session WHERE token_hash = ?')) return [{ id: 8 }];
            if (sql.includes('UPDATE user_session SET refresh_hash = ?')) {
              updateSql = sql;
              updateParams = params;
              return { affectedRows: 1 };
            }
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInserted = true;
            }
            return [];
          },
          insert: async () => {
            inserted++;
            return { affectedRows: 1, insertId: 99 };
          },
        });

        await ctx.service.session.register('existing-token', 'device', '127.0.0.1', 'refresh-2');

        assert.strictEqual(inserted, 0);
        assert(!tokenInserted);
        assert(updateSql.includes('WHERE id = ? AND refresh_hash IS NULL'));
        assert.deepStrictEqual(updateParams, [ sha256('refresh-2'), 8 ]);
      });

      it('should skip token row insert when insertId is unavailable', async () => {
        const token = app.jwt.sign({ userid: 'u-1' }, app.config.jwt.secret);
        let tokenInserted = false;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInserted = true;
            }
            return [];
          },
          insert: async () => ({ affectedRows: 1 }),
        });

        await ctx.service.session.register(token, 'device', '127.0.0.1');
        assert.strictEqual(tokenInserted, false);
      });
    });

    describe('findByRefreshToken()', () => {
      it('should return bound session row by refresh hash', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [{ id: 7, user_id: 'u-1', revoked: 0 }];
          },
        });

        const row = await ctx.service.session.findByRefreshToken('  refresh-abc  ');

        assert.deepStrictEqual(row, { id: 7, user_id: 'u-1', revoked: 0 });
        assert(capturedSql.includes('refresh_hash = ?'));
        assert.deepStrictEqual(capturedParams, [ sha256('refresh-abc') ]);
      });

      it('should return null for empty token without querying', async () => {
        let queried = false;
        mock(app, 'mysql', {
          query: async () => {
            queried = true;
            return [];
          },
        });

        const row = await ctx.service.session.findByRefreshToken('   ');

        assert.strictEqual(row, null);
        assert.strictEqual(queried, false);
      });

      it('should return null when query fails', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db error');
          },
        });

        const row = await ctx.service.session.findByRefreshToken('refresh-abc');
        assert.strictEqual(row, null);
      });
    });

    describe('getUserSessionState()', () => {
      it('should return numeric total and active counts', async () => {
        let capturedSql = '';
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedSql = sql;
            capturedParams = params;
            return [{ total: '2', active: '0' }];
          },
        });

        const state = await ctx.service.session.getUserSessionState(123);

        assert.deepStrictEqual(state, { total: 2, active: 0 });
        assert(capturedSql.includes('COUNT(*) AS total'));
        assert(capturedSql.includes('WHERE user_id = ?'));
        assert.deepStrictEqual(capturedParams, [ '123' ]);
      });

      it('should return zeros when query fails', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db error');
          },
        });

        const state = await ctx.service.session.getUserSessionState('u-1');
        assert.deepStrictEqual(state, { total: 0, active: 0 });
      });
    });

    describe('rotate()', () => {
      it('should update refresh_hash and expires_at and insert new token row', async () => {
        const newAccess = app.jwt.sign(
          { userid: 'u-1', type: 'access' },
          app.config.jwt.secret,
          { expiresIn: '2h' }
        );
        const decoded: any = jwt.decode(newAccess);
        const expectedExpiresAt = dayjs(decoded.exp * 1000).format('YYYY-MM-DD HH:mm:ss');
        let updateSql = '';
        let updateParams: any[] = [];
        let insertSql = '';
        let insertParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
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

        const ok = await ctx.service.session.rotate(9, newAccess, 'new-refresh');

        assert.strictEqual(ok, true);
        assert(updateSql.includes('revoked = 0'));
        assert(updateSql.includes('COALESCE(?, refresh_hash)'));
        assert.deepStrictEqual(updateParams, [ sha256('new-refresh'), expectedExpiresAt, 9 ]);
        assert(insertSql.includes('INSERT IGNORE INTO user_session_token'));
        assert.deepStrictEqual(insertParams, [ 9, sha256(newAccess) ]);
      });

      it('should keep existing refresh_hash when new refresh token is not provided', async () => {
        const newAccess = app.jwt.sign(
          { userid: 'u-1', type: 'access' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        let updateParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE user_session SET refresh_hash = COALESCE')) {
              updateParams = params;
              return { affectedRows: 1 };
            }
            return { affectedRows: 1 };
          },
        });

        const ok = await ctx.service.session.rotate(9, newAccess);

        assert.strictEqual(ok, true);
        assert.strictEqual(updateParams[0], null);
        assert.strictEqual(updateParams[2], 9);
      });

      it('should not insert token row when session is revoked or missing', async () => {
        const newAccess = app.jwt.sign(
          { userid: 'u-1', type: 'access' },
          app.config.jwt.secret,
          { expiresIn: '1h' }
        );
        let tokenInserted = false;
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('UPDATE user_session SET refresh_hash = COALESCE')) {
              return { affectedRows: 0 };
            }
            if (sql.includes('INSERT IGNORE INTO user_session_token')) {
              tokenInserted = true;
              return { affectedRows: 1 };
            }
            return [];
          },
        });

        const ok = await ctx.service.session.rotate(9, newAccess, 'new-refresh');

        assert.strictEqual(ok, false);
        assert.strictEqual(tokenInserted, false);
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

      it('should hash raw token when header has Bearer prefix', async () => {
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            capturedParams = params;
            return [{ revoked: 0 }];
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'Bearer active-token');
        assert.strictEqual(active, true);
        assert.deepStrictEqual(capturedParams, [ sha256('active-token') ]);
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

      it('should reject when linked token row maps to revoked session', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM user_session_token t')) return [{ revoked: 1 }];
            return [];
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'linked-revoked-token');
        assert.strictEqual(active, false);
      });

      it('should allow when linked token row maps to active session', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('FROM user_session_token t')) return [{ revoked: 0 }];
            return [];
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'linked-active-token');
        assert.strictEqual(active, true);
      });

      it('should reject unregistered token when all user sessions are revoked or expired', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*) AS total')) return [{ total: 2, active: 0 }];
            return [];
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'legacy-token');
        assert.strictEqual(active, false);
      });

      it('should allow unregistered token when user has no session rows', async () => {
        mock(app, 'mysql', {
          query: async (sql: string) => {
            if (sql.includes('COUNT(*) AS total')) return [{ total: 0, active: 0 }];
            return [];
          },
        });

        const active = await ctx.service.session.isActive('u-1', { userid: 'u-1' }, 'legacy-token');
        assert.strictEqual(active, true);
      });
    });

    describe('revoke methods()', () => {
      it('should revoke by token and return affected rows', async () => {
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT session_id FROM user_session_token WHERE token_hash = ?')) return [];
            assert(sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?'));
            capturedParams = params;
            return { affectedRows: 1 };
          },
        });

        const affected = await ctx.service.session.revokeByToken('token-x');
        assert.strictEqual(affected, 1);
        assert.deepStrictEqual(capturedParams, [ sha256('token-x') ]);
      });

      it('should strip Bearer prefix when revoking by token', async () => {
        let capturedParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT session_id FROM user_session_token WHERE token_hash = ?')) return [];
            capturedParams = params;
            return { affectedRows: 1 };
          },
        });

        const affected = await ctx.service.session.revokeByToken('Bearer token-x');
        assert.strictEqual(affected, 1);
        assert.deepStrictEqual(capturedParams, [ sha256('token-x') ]);
      });

      it('should revoke sessions linked via user_session_token and return first affected rows', async () => {
        const calls: Array<{ sql: string; params: any[] }> = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            calls.push({ sql, params });
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE token_hash = ?')) {
              return { affectedRows: 1 };
            }
            if (sql.includes('SELECT session_id FROM user_session_token WHERE token_hash = ?')) {
              return [{ session_id: 3 }, { session_id: 7 }];
            }
            if (sql.includes('UPDATE user_session SET revoked = 1 WHERE id IN (?,?)')) {
              return { affectedRows: 2 };
            }
            return [];
          },
        });

        const affected = await ctx.service.session.revokeByToken('token-y');

        assert.strictEqual(affected, 1);
        assert.strictEqual(calls.length, 3);
        assert(calls[1].sql.includes('SELECT session_id FROM user_session_token'));
        assert.deepStrictEqual(calls[1].params, [ sha256('token-y') ]);
        assert(calls[2].sql.includes('UPDATE user_session SET revoked = 1 WHERE id IN (?,?)'));
        assert.deepStrictEqual(calls[2].params, [ 3, 7 ]);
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

    describe('revokeOthers() (issue #59)', () => {
      it('should revoke all other sessions while keeping current session', async () => {
        let updateSql = '';
        let updateParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('SELECT DISTINCT t.session_id AS id')) {
              return [{ id: 15 }];
            }
            if (sql.includes('SELECT id FROM user_session WHERE user_id = ? AND token_hash = ?')) {
              return [];
            }
            if (sql.includes('UPDATE user_session SET revoked = 1')) {
              updateSql = sql;
              updateParams = params;
              return { affectedRows: 2 };
            }
            return [];
          },
        });

        const affected = await ctx.service.session.revokeOthers('u-1', 'Bearer current-token');

        assert.strictEqual(affected, 2);
        assert(updateSql.includes('WHERE user_id = ? AND revoked = 0 AND id NOT IN (?)'));
        assert.deepStrictEqual(updateParams, [ 'u-1', 15 ]);
      });

      it('should fallback to revoking all sessions when current token is not registered', async () => {
        let updateSql = '';
        let updateParams: any[] = [];
        mock(app, 'mysql', {
          query: async (sql: string, params: any[]) => {
            if (sql.includes('UPDATE user_session SET revoked = 1')) {
              updateSql = sql;
              updateParams = params;
              return { affectedRows: 3 };
            }
            return [];
          },
        });

        const affected = await ctx.service.session.revokeOthers('u-1', 'unregistered-token');

        assert.strictEqual(affected, 3);
        assert.strictEqual(updateSql, 'UPDATE user_session SET revoked = 1 WHERE user_id = ? AND revoked = 0');
        assert.deepStrictEqual(updateParams, [ 'u-1' ]);
      });

      it('should return 0 when database throws error', async () => {
        mock(app, 'mysql', {
          query: async () => {
            throw new Error('db error');
          },
        });

        const affected = await ctx.service.session.revokeOthers('u-1', 'current-token');
        assert.strictEqual(affected, 0);
      });
    });
  });
});
