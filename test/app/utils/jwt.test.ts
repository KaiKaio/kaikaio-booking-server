import { assert } from 'egg-mock/bootstrap';
import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verifyAccessToken } from '../../../src/utils/jwt';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const { privateKey: otherPrivateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const base64url = (value: string | Buffer) => Buffer.from(value)
  .toString('base64')
  .replace(/=/g, '')
  .replace(/\+/g, '-')
  .replace(/\//g, '_');

describe('test/app/utils/jwt.test.ts', () => {
  describe('verifyAccessToken()', () => {
    it('accepts a valid RS256 token', () => {
      const token = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
      });

      const decoded = verifyAccessToken(token, publicKey);
      assert.strictEqual(decoded.userid, 'user-1');
    });

    it('rejects HS256 token forged with the RSA public key as HMAC secret', () => {
      const forged = jwt.sign({ userid: 'attacker' }, publicKey, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });

      assert.throws(() => verifyAccessToken(forged, publicKey), /invalid algorithm/);
    });

    it('rejects unsigned alg=none token', () => {
      const header = base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }));
      const payload = base64url(JSON.stringify({ userid: 'attacker', exp: Math.floor(Date.now() / 1000) + 3600 }));
      const forged = `${header}.${payload}.`;

      assert.throws(() => verifyAccessToken(forged, publicKey));
    });

    it('rejects a token signed by another RSA private key', () => {
      const forged = jwt.sign({ userid: 'attacker' }, otherPrivateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
      });

      assert.throws(() => verifyAccessToken(forged, publicKey), /invalid signature/);
    });

    it('rejects expired token', () => {
      const expired = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: -10,
      });

      assert.throws(() => verifyAccessToken(expired, publicKey), /jwt expired/);
    });

    it('enforces issuer and audience when configured', () => {
      const valid = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
        issuer: 'kaikaio-user-service',
        audience: 'kaikaio-booking-server',
      });
      const wrongIssuer = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
        issuer: 'evil-service',
        audience: 'kaikaio-booking-server',
      });
      const wrongAudience = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
        issuer: 'kaikaio-user-service',
        audience: 'other-app',
      });
      const missingClaims = jwt.sign({ userid: 'user-1' }, privateKey, {
        algorithm: 'RS256',
        expiresIn: '1h',
      });

      const options = { issuer: 'kaikaio-user-service', audience: 'kaikaio-booking-server' };

      const decoded = verifyAccessToken(valid, publicKey, options);
      assert.strictEqual(decoded.userid, 'user-1');
      assert.throws(() => verifyAccessToken(wrongIssuer, publicKey, options), /jwt issuer invalid/);
      assert.throws(() => verifyAccessToken(wrongAudience, publicKey, options), /jwt audience invalid/);
      assert.throws(() => verifyAccessToken(missingClaims, publicKey, options), /jwt audience invalid/);
    });
  });
});
