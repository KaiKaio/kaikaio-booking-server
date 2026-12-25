import { assert } from 'egg-mock/bootstrap';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { cleanupExpiredUploads, processUploadFile } from '../../../src/utils/upload';

describe('test/app/utils/upload.test.ts', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-upload-util-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('canonicalizes jpeg extension and normalizes content type metadata', async () => {
    const jpegBytes = Buffer.from([ 0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46 ]);
    const src = path.join(tempDir, 'src.jpeg');
    fs.writeFileSync(src, jpegBytes);

    const url = await processUploadFile(
      { filepath: src, filename: 'PHOTO.JPEG', mime: 'text/html' },
      path.join(tempDir, 'store'),
      { userId: 42, urlPrefix: '/api/upload/file' }
    );

    assert.match(url, /^\/api\/upload\/file\/[a-f0-9]{32}\/\d{8}\/[a-f0-9]{32}\.jpg$/);
  });

  it('rejects empty files and files exceeding per-file size limit', async () => {
    const empty = path.join(tempDir, 'empty.csv');
    fs.writeFileSync(empty, '');
    await assert.rejects(
      processUploadFile({ filepath: empty, filename: 'empty.csv' }, path.join(tempDir, 'store')),
      /文件内容为空/
    );

    const large = path.join(tempDir, 'large.csv');
    fs.writeFileSync(large, 'a,b\n'.repeat(20));
    await assert.rejects(
      processUploadFile({ filepath: large, filename: 'large.csv' }, path.join(tempDir, 'store'), { maxFileSizeBytes: 10 }),
      /文件大小超出限制/
    );
  });

  it('removes expired files and empty directories while preserving fresh files', async () => {
    const root = path.join(tempDir, 'private');
    const oldDir = path.join(root, 'userA', '20260101');
    const keepDir = path.join(root, 'userA', '20261225');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(keepDir, { recursive: true });

    const oldFile = path.join(oldDir, 'expired.csv');
    const freshFile = path.join(keepDir, 'fresh.csv');
    fs.writeFileSync(oldFile, 'old');
    fs.writeFileSync(freshFile, 'fresh');

    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

    await cleanupExpiredUploads(root, 7 * 24 * 60 * 60 * 1000);

    assert.strictEqual(fs.existsSync(oldFile), false);
    assert.strictEqual(fs.existsSync(oldDir), false);
    assert.strictEqual(fs.existsSync(freshFile), true);
  });
});
