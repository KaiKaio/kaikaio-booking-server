import { assert } from 'egg-mock/bootstrap';
import {
  isLoopbackIp,
  isTokenMatch,
  checkPunchAccess,
  createTicketStore,
} from '../../../src/utils/punchAuth';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('test/app/utils/punchAuth.test.ts', () => {
  describe('isLoopbackIp()', () => {
    it('should return true for whitelisted loopback addresses', () => {
      assert(isLoopbackIp('127.0.0.1') === true);
      assert(isLoopbackIp('::1') === true);
      assert(isLoopbackIp('::ffff:127.0.0.1') === true);
    });

    it('should return false for non-loopback or empty values', () => {
      const invalidIps: any[] = [ '0.0.0.0', '::', '127.0.0.2', '127.1.1.1', '10.242.46.156', '', undefined, null ];
      for (const ip of invalidIps) {
        assert(isLoopbackIp(ip) === false);
      }
    });
  });

  describe('isTokenMatch()', () => {
    it('should return false when configured token is empty', () => {
      assert(isTokenMatch('anything', '') === false);
    });

    it('should return false when provided token is empty or not a string', () => {
      assert(isTokenMatch('', 'secret') === false);
      assert(isTokenMatch(null, 'secret') === false);
      assert(isTokenMatch(123, 'secret') === false);
    });

    it('should return false for wrong token', () => {
      assert(isTokenMatch('wrong', 'secret') === false);
    });

    it('should return true for matching token', () => {
      assert(isTokenMatch('secret', 'secret') === true);
    });
  });

  describe('checkPunchAccess()', () => {
    const token = 'secret';

    it('should allow loopback without token by default', () => {
      assert(checkPunchAccess({ ip: '127.0.0.1', configuredToken: token }) === true);
    });

    it('should allow remote ip with correct header token', () => {
      assert(checkPunchAccess({ ip: '10.242.46.156', headerToken: token, configuredToken: token }) === true);
    });

    it('should reject remote ip with wrong or missing token', () => {
      assert(checkPunchAccess({ ip: '10.242.46.156', headerToken: 'wrong', configuredToken: token }) === false);
      assert(checkPunchAccess({ ip: '10.242.46.156', configuredToken: token }) === false);
    });

    it('should reject loopback when allowLoopback is false and no token', () => {
      assert(checkPunchAccess({ ip: '127.0.0.1', configuredToken: token, allowLoopback: false }) === false);
    });

    it('should allow non-whitelisted address with correct token', () => {
      assert(checkPunchAccess({ ip: '127.0.0.2', headerToken: token, configuredToken: token }) === true);
    });
  });

  describe('createTicketStore()', () => {
    it('should consume ticket only once', () => {
      const store = createTicketStore({ ttlMs: 50 });
      const ticket = store.issue();
      assert(store.consume(ticket) === true);
      assert(store.consume(ticket) === false);
    });

    it('should reject expired ticket', async () => {
      const store = createTicketStore({ ttlMs: 50 });
      const ticket = store.issue();
      await sleep(80);
      assert(store.consume(ticket) === false);
    });
  });
});
