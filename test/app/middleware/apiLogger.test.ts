import assert from 'assert';
import apiLogger, { ApiLogQueue } from '../../../src/middleware/apiLogger';

describe('test/app/middleware/apiLogger.test.ts', () => {
  const makeRow = (path = '/api/test') => ({
    method: 'GET',
    path,
    status: 200,
    duration: 5,
    user_id: null,
    ip: '127.0.0.1',
    user_agent: null,
    request_id: `${Date.now()}-${Math.random()}`,
    created_at: new Date(),
  });

  const tick = () => new Promise(resolve => setImmediate(resolve));

  it('flushes rows in batch inserts instead of per-request inserts', async () => {
    const batches: any[][] = [];
    const fakeMysql = {
      insert: async (table: string, rows: any) => {
        assert.strictEqual(table, 'api_logs');
        assert.ok(Array.isArray(rows));
        batches.push(rows);
        return { affectedRows: rows.length };
      },
    };
    const logger = { warn: () => {}, error: () => {} };
    const queue = new ApiLogQueue(() => fakeMysql, logger, 2, 60000, 100);

    queue.push(makeRow('/1'));
    queue.push(makeRow('/2'));
    queue.push(makeRow('/3'));
    await queue.close();

    assert.deepStrictEqual(batches.map(b => b.length), [ 2, 1 ]);
  });

  it('caps memory queue and survives database insert failures', async () => {
    const insertedCounts: number[] = [];
    const errors: any[] = [];
    const warnings: string[] = [];
    let shouldFail = true;
    const fakeMysql = {
      insert: async (_table: string, rows: any[]) => {
        if (shouldFail) throw new Error('db down');
        insertedCounts.push(rows.length);
        return { affectedRows: rows.length };
      },
    };
    const logger = {
      warn: (msg: string) => warnings.push(msg),
      error: (...args: any[]) => errors.push(args),
    };
    const queue = new ApiLogQueue(() => fakeMysql, logger, 2, 60000, 3);

    queue.push(makeRow());
    queue.push(makeRow());
    queue.push(makeRow());
    queue.push(makeRow()); // exceeds maxQueueSize=3, dropped

    await queue.flush();
    assert.strictEqual(errors.length, 2); // two batches of [2, 1]
    assert.deepStrictEqual(insertedCounts, []);

    shouldFail = false;
    queue.push(makeRow());
    queue.push(makeRow());
    await queue.close();

    assert.deepStrictEqual(insertedCounts, [ 2 ]);
    assert.ok(warnings.some(msg => msg.includes('dropped')));
  });

  it('skips excluded paths, disabled sampling and unittest writes', async () => {
    const inserts: any[] = [];
    const fakeMysql = { insert: async (_t: string, rows: any) => { inserts.push(rows); } };
    const logger = { warn: () => {}, error: () => {} };

    const makeMockCtx = (path: string, env = 'production', mysql: any = fakeMysql): any => ({
      path,
      method: 'GET',
      status: 200,
      state: {},
      ip: '127.0.0.1',
      app: { config: { env }, mysql, logger },
      get: () => '',
    });
    const next = async () => {};

    const handler = apiLogger({
      excludePaths: [ '/health' ],
      excludePrefixes: [ '/public/' ],
      sampleRate: 1,
      batchSize: 10,
      flushIntervalMs: 50,
    });

    await handler(makeMockCtx('/health'), next);
    await handler(makeMockCtx('/public/upload/a.png'), next);
    await handler(makeMockCtx('/api/user/login', 'unittest'), next);
    await handler(makeMockCtx('/api/no-db', 'production', null), next);
    await new Promise(r => setTimeout(r, 80));
    assert.strictEqual(inserts.length, 0);

    const disabled = apiLogger({ sampleRate: 0 });
    await disabled(makeMockCtx('/api/user/login'), next);
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(inserts.length, 0);
  });

  it('enqueues sampled requests and writes them in a batch', async () => {
    const inserts: any[] = [];
    const fakeMysql = {
      insert: async (_table: string, rows: any[]) => {
        inserts.push(rows);
        return { affectedRows: rows.length };
      },
    };
    const logger = { warn: () => {}, error: () => {} };
    const handler = apiLogger({ sampleRate: 1, batchSize: 2, flushIntervalMs: 60000 }, undefined);

    const makeCtx = (path: string) => ({
      path,
      method: 'POST',
      status: 200,
      state: { user: { userid: 'u-1' } },
      ip: '127.0.0.1',
      app: { config: { env: 'production' }, mysql: fakeMysql, logger },
      get: () => '',
    });

    await handler(makeCtx('/api/a'), async () => {});
    await handler(makeCtx('/api/b'), async () => {});
    await tick();
    await tick();

    assert.strictEqual(inserts.length, 1);
    assert.strictEqual(inserts[0].length, 2);
    assert.strictEqual(inserts[0][0].user_id, 'u-1');
  });
});
