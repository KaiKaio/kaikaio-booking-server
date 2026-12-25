import { app, assert } from 'egg-mock/bootstrap';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const result: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(fullPath));
    else if (entry.isFile()) result.push(fullPath);
  }
  return result;
}

describe('test/app/controller/upload.test.ts', () => {
  describe('UploadController', () => {
    let tempRoot: string;
    let privateDir: string;
    let publicDir: string;
    let originalPrivateDir: string;
    let originalUploadDir: string;
    let originalUploadConfig: any;

    const createToken = (userid = 1001) => app.jwt.sign(
      { userid },
      app.config.jwt.secret,
      { expiresIn: '1h' }
    );

    beforeEach(() => {
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-upload-test-'));
      privateDir = path.join(tempRoot, 'private');
      publicDir = path.join(tempRoot, 'public');
      originalPrivateDir = app.config.privateUploadDir;
      originalUploadDir = app.config.uploadDir;
      originalUploadConfig = (app.config as any).upload;
      app.config.privateUploadDir = privateDir;
      app.config.uploadDir = publicDir;
      (app.config as any).upload = {
        ...originalUploadConfig,
        rateLimitMax: 1000,
      };
    });

    afterEach(() => {
      app.config.privateUploadDir = originalPrivateDir;
      app.config.uploadDir = originalUploadDir;
      (app.config as any).upload = originalUploadConfig;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    it('rejects unauthenticated upload before storing files', async () => {
      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .attach('file', PNG_BYTES, 'avatar.png');

      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.body.code, 401);
      assert.strictEqual(listFiles(privateDir).length, 0);
    });

    it('rejects invalid token upload', async () => {
      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', 'invalid-token')
        .attach('file', PNG_BYTES, 'avatar.png');

      assert.strictEqual(res.status, 401);
      assert.strictEqual(listFiles(privateDir).length, 0);
    });

    it('returns real 400 when authenticated request has no file', async () => {
      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', createToken());

      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.body.code, 400);
      assert.strictEqual(res.body.msg, '请上传文件');
    });

    it('stores uploads privately with random names and serves them only to owner with JWT', async () => {
      const token = createToken(1002);
      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'original.png');

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.code, 200);
      assert.match(res.body.data, /^\/api\/upload\/file\/[a-f0-9]{32}\/\d{8}\/[a-f0-9]{32}\.png$/);
      assert(!res.body.data.includes('original'));

      const storedFiles = listFiles(privateDir);
      assert.strictEqual(storedFiles.length, 1);
      assert(fs.readFileSync(storedFiles[0]).equals(PNG_BYTES));
      assert.strictEqual(listFiles(publicDir).length, 0);

      const anonDownload = await app.httpRequest().get(res.body.data);
      assert.strictEqual(anonDownload.status, 401);

      const ownerDownload = await app.httpRequest()
        .get(res.body.data)
        .set('Authorization', token);
      assert.strictEqual(ownerDownload.status, 200);
      assert.strictEqual(ownerDownload.headers['x-content-type-options'], 'nosniff');
      assert(Buffer.from(ownerDownload.body).equals(PNG_BYTES));

      const otherUserDownload = await app.httpRequest()
        .get(res.body.data)
        .set('Authorization', createToken(9999));
      assert.strictEqual(otherUserDownload.status, 404);

      const traversalDownload = await app.httpRequest()
        .get('/api/upload/file/' + 'a'.repeat(32) + '/20260101/..%2f..%2fpackage.json')
        .set('Authorization', token);
      assert.strictEqual(traversalDownload.status, 404);
    });

    it('uses unpredictable random filenames for repeated uploads', async () => {
      const token = createToken(1003);
      const first = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'same.png');
      const second = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'same.png');

      assert.strictEqual(first.status, 200);
      assert.strictEqual(second.status, 200);
      assert.notStrictEqual(first.body.data, second.body.data);
      assert.strictEqual(listFiles(privateDir).length, 2);
    });

    it('rejects spoofed extension and binary content disguised as CSV', async () => {
      const token = createToken(1004);
      const fakePng = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', Buffer.from('not a real png'), 'fake.png');
      assert.strictEqual(fakePng.status, 400, fakePng.text);
      assert.strictEqual(fakePng.body?.code, 400, fakePng.text);

      const mismatchedExt = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'renamed.mp3');
      assert.strictEqual(mismatchedExt.status, 400);

      const binaryCsv = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', Buffer.from([ 0x3c, 0x73, 0x00, 0x01, 0xff, 0x00 ]), 'evil.csv');
      assert.strictEqual(binaryCsv.status, 400);
      assert.strictEqual(listFiles(privateDir).length, 0);
    });

    it('accepts valid UTF-8 CSV content', async () => {
      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', createToken(1005))
        .attach('file', Buffer.from('名称,金额\n午餐,20', 'utf8'), 'bill.csv');

      assert.strictEqual(res.status, 200, res.text);
      assert.match(res.body.data, /\.csv$/);
    });

    it('enforces per-user upload rate limit and cleans rejected temp files', async () => {
      (app.config as any).upload = { ...originalUploadConfig, rateLimitMax: 2 };
      const token = createToken(91001);

      for (let i = 0; i < 2; i++) {
        const ok = await app.httpRequest()
          .post('/api/upload/upload')
          .set('Authorization', token)
          .attach('file', PNG_BYTES, `ok-${i}.png`);
        assert.strictEqual(ok.status, 200);
      }

      const limited = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'limited.png');
      assert.strictEqual(limited.status, 429);
      assert.strictEqual(limited.body.code, 429);
      assert.strictEqual(listFiles(privateDir).length, 2);
    });

    it('enforces per-user storage quota and rolls back rejected files', async () => {
      (app.config as any).upload = { ...originalUploadConfig, userQuotaBytes: 50 };
      const token = createToken(1006);

      const res = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'too-large-for-quota.png');
      assert.strictEqual(res.status, 429);
      assert.strictEqual(res.body.msg, '用户存储配额不足');
      assert.strictEqual(listFiles(privateDir).length, 0);

      // 调整额度后另一用户独立计算，不受前一用户失败文件影响
      (app.config as any).upload = { ...originalUploadConfig, userQuotaBytes: 200 };
      const otherUser = await app.httpRequest()
        .post('/api/upload/upload')
        .set('Authorization', createToken(1007))
        .attach('file', PNG_BYTES, 'ok.png');
      assert.strictEqual(otherUser.status, 200);
    });

    it('hardens avatar upload with image-only content check and random filenames', async () => {
      const token = createToken(1008);
      const avatar = await app.httpRequest()
        .post('/api/user/upload/avatar')
        .set('Authorization', token)
        .attach('file', PNG_BYTES, 'me.png');

      assert.strictEqual(avatar.status, 200);
      assert.match(avatar.body.data.url, /^\/public\/upload\/[a-f0-9]{32}\/\d{8}\/[a-f0-9]{32}\.png$/);
      assert.strictEqual(listFiles(publicDir).length, 1);

      const csvAsAvatar = await app.httpRequest()
        .post('/api/user/upload/avatar')
        .set('Authorization', token)
        .attach('file', Buffer.from('a,b\n1,2'), 'data.csv');
      assert.strictEqual(csvAsAvatar.status, 400);
      assert.strictEqual(listFiles(publicDir).length, 1);
    });
  });
});
