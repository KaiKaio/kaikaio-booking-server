import { assert } from 'egg-mock/bootstrap';
import loadConfig from '../../../config/config.default';

const MANAGED_ENV = [
  'EGG_KEYS',
  'JWT_PUBLIC_KEY',
  'JWT_SECRET_KEY',
  'JWT_ISSUER',
  'JWT_AUDIENCE',
  'MYSQL_DB',
  'MYSQL_DATABASE',
  'MYSQL_HOST',
  'MYSQL_PASSWORD',
  'ENABLE_DATABASE',
  'PORT',
  'APP_PORT',
  'EGG_SERVER_ENV',
];

const appInfo = { baseDir: '/tmp/kaikaio-config-test-no-ssl-key' };

describe('test/app/config/env.test.ts', () => {
  let savedEnv: Record<string, string | undefined>;
  let warnings: string[];
  let originalWarn: typeof console.warn;

  const applyEnv = (overrides: Record<string, string | undefined> = {}) => {
    const env: Record<string, string | undefined> = {
      EGG_KEYS: 'test-egg-keys-0123456789abcdef0123456789',
      JWT_PUBLIC_KEY: 'test-public-key',
      MYSQL_HOST: 'localhost',
      MYSQL_PASSWORD: 'secret',
      ENABLE_DATABASE: 'true',
      PORT: '7009',
      MYSQL_DB: 'canonical-db',
      ...overrides,
    };
    for (const key of MANAGED_ENV) {
      const value = env[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  beforeEach(() => {
    savedEnv = {};
    for (const key of MANAGED_ENV) savedEnv[key] = process.env[key];
    warnings = [];
    originalWarn = console.warn;
    console.warn = (...args: any[]) => {
      warnings.push(args.join(' '));
    };
  });

  afterEach(() => {
    console.warn = originalWarn;
    for (const key of MANAGED_ENV) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('uses canonical MYSQL_DB and PORT without warnings', () => {
    applyEnv();
    const config = loadConfig(appInfo);
    assert.strictEqual(config.mysql.client.database, 'canonical-db');
    assert.strictEqual(config.cluster.listen.port, 7009);
    assert.deepStrictEqual(warnings, []);
  });

  it('falls back to deprecated MYSQL_DATABASE and APP_PORT with warnings', () => {
    applyEnv({ MYSQL_DB: undefined, MYSQL_DATABASE: 'legacy-db', PORT: undefined, APP_PORT: '7100' });
    const config = loadConfig(appInfo);
    assert.strictEqual(config.mysql.client.database, 'legacy-db');
    assert.strictEqual(config.cluster.listen.port, 7100);
    assert.ok(warnings.some(w => w.includes('MYSQL_DATABASE')));
    assert.ok(warnings.some(w => w.includes('APP_PORT')));
  });

  it('prefers canonical vars and warns when deprecated vars are also set', () => {
    applyEnv({ MYSQL_DATABASE: 'legacy-db', APP_PORT: '7100' });
    const config = loadConfig(appInfo);
    assert.strictEqual(config.mysql.client.database, 'canonical-db');
    assert.strictEqual(config.cluster.listen.port, 7009);
    assert.ok(warnings.some(w => w.includes('MYSQL_DATABASE') && w.includes('忽略')));
    assert.ok(warnings.some(w => w.includes('APP_PORT') && w.includes('忽略')));
  });

  it('warns that JWT_SECRET_KEY is deprecated and ignored', () => {
    applyEnv({ JWT_SECRET_KEY: 'legacy-secret' });
    const config = loadConfig(appInfo);
    assert.strictEqual(config.jwt.secret, 'test-public-key');
    assert.ok(warnings.some(w => w.includes('JWT_SECRET_KEY')));
  });

  it('fixes JWT sign/verify algorithm to RS256', () => {
    applyEnv();
    const config = loadConfig(appInfo);
    assert.strictEqual(config.jwt.sign.algorithm, 'RS256');
    assert.deepStrictEqual(config.jwt.verify.algorithms, [ 'RS256' ]);
    assert.strictEqual(config.jwt.verify.issuer, undefined);
    assert.strictEqual(config.jwt.verify.audience, undefined);
  });

  it('enforces JWT issuer/audience only when configured', () => {
    applyEnv({ JWT_ISSUER: 'kaikaio-user-service', JWT_AUDIENCE: 'kaikaio-booking-server' });
    const config = loadConfig(appInfo);
    assert.strictEqual(config.jwt.sign.issuer, 'kaikaio-user-service');
    assert.strictEqual(config.jwt.sign.audience, 'kaikaio-booking-server');
    assert.strictEqual(config.jwt.verify.issuer, 'kaikaio-user-service');
    assert.strictEqual(config.jwt.verify.audience, 'kaikaio-booking-server');
    assert.deepStrictEqual(config.jwt.verify.algorithms, [ 'RS256' ]);
  });

  it('throws when EGG_KEYS is missing', () => {
    applyEnv({ EGG_KEYS: '' });
    assert.throws(() => loadConfig(appInfo), /EGG_KEYS/);
  });

  it('throws when JWT public key is missing', () => {
    applyEnv({ JWT_PUBLIC_KEY: '', EGG_SERVER_ENV: 'prod' });
    assert.throws(() => loadConfig(appInfo), /JWT_PUBLIC_KEY/);
  });

  it('throws when database is enabled but MYSQL_HOST or MYSQL_PASSWORD is missing', () => {
    applyEnv({ MYSQL_HOST: '' });
    assert.throws(() => loadConfig(appInfo), /MYSQL_HOST/);
    applyEnv({ MYSQL_PASSWORD: '' });
    assert.throws(() => loadConfig(appInfo), /MYSQL_PASSWORD/);
  });
});
