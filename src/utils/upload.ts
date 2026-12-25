import * as fs from 'node:fs';
import * as path from 'node:path';
import crypto from 'node:crypto';
import dayjs from 'dayjs';

type FileKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'mp3' | 'csv';

interface FileTypeInfo {
  kind: FileKind;
  ext: string;
  mime: string;
}

const FILE_TYPES: Record<string, FileTypeInfo> = {
  '.png': { kind: 'png', ext: '.png', mime: 'image/png' },
  '.jpg': { kind: 'jpeg', ext: '.jpg', mime: 'image/jpeg' },
  '.jpeg': { kind: 'jpeg', ext: '.jpg', mime: 'image/jpeg' },
  '.gif': { kind: 'gif', ext: '.gif', mime: 'image/gif' },
  '.webp': { kind: 'webp', ext: '.webp', mime: 'image/webp' },
  '.mp3': { kind: 'mp3', ext: '.mp3', mime: 'audio/mpeg' },
  '.csv': { kind: 'csv', ext: '.csv', mime: 'text/csv' },
};

export class UploadError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'UploadError';
    this.status = status;
  }
}

export interface ProcessUploadOptions {
  userId?: string | number | null;
  maxFileSizeBytes?: number;
  userQuotaBytes?: number;
  retentionMs?: number;
  urlPrefix?: string;
  allowedExtensions?: string[];
}

export function getUploadUserId(user: any): string | null {
  const id = user?.userid ?? user?.id;
  if (id === undefined || id === null || String(id) === '') return null;
  return String(id);
}

export function getUserStorageKey(userId: string): string {
  return crypto.createHash('sha256')
    .update(userId)
    .digest('hex')
    .slice(0, 32);
}

export function getUploadMimeType(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpeg') return null;
  return FILE_TYPES[ext]?.mime || null;
}

/* eslint-disable no-bitwise */
function isMp3Header(head: Buffer, length: number): boolean {
  if (length >= 10 && head.toString('ascii', 0, 3) === 'ID3') {
    return (head[6] & 0x80) === 0 && (head[7] & 0x80) === 0 &&
      (head[8] & 0x80) === 0 && (head[9] & 0x80) === 0;
  }
  return length >= 3 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0 &&
    (head[1] & 0x18) !== 0x08 && (head[2] & 0xf0) !== 0x00 && (head[2] & 0xf0) !== 0xf0;
}
/* eslint-enable no-bitwise */

async function validateCsvContent(handle: fs.promises.FileHandle): Promise<void> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const buffer = Buffer.alloc(64 * 1024);
  let position = 0;
  let bytesRead = 0;

  do {
    ({ bytesRead } = await handle.read(buffer, 0, buffer.length, position));
    if (bytesRead === 0) break;
    for (let i = 0; i < bytesRead; i++) {
      const byte = buffer[i];
      if (byte === 0 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte === 0x7f) {
        throw new UploadError(400, 'CSV 文件包含非法二进制内容');
      }
    }
    try {
      decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
    } catch {
      throw new UploadError(400, 'CSV 文件编码无效，请使用 UTF-8 编码');
    }
    position += bytesRead;
  } while (bytesRead > 0);

  try {
    decoder.decode();
  } catch {
    throw new UploadError(400, 'CSV 文件编码无效，请使用 UTF-8 编码');
  }
}

async function detectAndValidateType(handle: fs.promises.FileHandle, declaredExt: string): Promise<FileTypeInfo> {
  const declaredType = FILE_TYPES[declaredExt];
  if (!declaredType) {
    throw new UploadError(400, '不支持的文件格式');
  }

  const head = Buffer.alloc(4100);
  const { bytesRead } = await handle.read(head, 0, head.length, 0);
  if (bytesRead === 0) {
    throw new UploadError(400, '文件内容为空');
  }

  let detectedKind: FileKind | null = null;
  if (bytesRead >= 24 && head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    head.toString('ascii', 12, 16) === 'IHDR') {
    detectedKind = 'png';
  } else if (bytesRead >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    detectedKind = 'jpeg';
  } else if (bytesRead >= 6 && (head.toString('ascii', 0, 6) === 'GIF87a' || head.toString('ascii', 0, 6) === 'GIF89a')) {
    detectedKind = 'gif';
  } else if (bytesRead >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') {
    detectedKind = 'webp';
  } else if (isMp3Header(head, bytesRead)) {
    detectedKind = 'mp3';
  }

  if (declaredType.kind === 'csv') {
    if (detectedKind) {
      throw new UploadError(400, '文件内容与扩展名不匹配');
    }
    await validateCsvContent(handle);
  } else if (!detectedKind || detectedKind !== declaredType.kind) {
    throw new UploadError(400, '文件内容与扩展名不匹配');
  }

  return declaredType;
}

async function getDirectorySize(dir: string): Promise<number> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code === 'ENOENT') return 0;
    throw error;
  }

  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await getDirectorySize(fullPath);
    } else if (entry.isFile()) {
      total += (await fs.promises.stat(fullPath)).size;
    }
  }
  return total;
}

async function removeExpiredInDir(dir: string, cutoff: number): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await fs.promises.unlink(fullPath);
    } else if (entry.isDirectory()) {
      await removeExpiredInDir(fullPath, cutoff);
      await fs.promises.rmdir(fullPath).catch(() => undefined);
    } else if (entry.isFile()) {
      const stat = await fs.promises.stat(fullPath);
      if (stat.mtimeMs < cutoff) {
        await fs.promises.unlink(fullPath).catch(() => undefined);
      }
    }
  }
}

export async function cleanupExpiredUploads(rootDir: string, retentionMs: number): Promise<void> {
  if (!rootDir || retentionMs <= 0) return;
  await removeExpiredInDir(rootDir, Date.now() - retentionMs);
}

/**
 * 校验文件真实内容与扩展名、随机命名并按用户目录写入；配额按用户目录实际占用计算。
 * @param {any} file 上传的文件对象
 * @param {string} uploadDirConfig 上传存储根目录
 * @param {ProcessUploadOptions} options 用户配额、保留期与 URL 前缀配置
 */
export const processUploadFile = async (
  file: any,
  uploadDirConfig: string,
  options: ProcessUploadOptions = {}
): Promise<string> => {
  if (!file?.filepath || typeof file.filename !== 'string' || !uploadDirConfig) {
    throw new UploadError(400, '请上传文件');
  }

  const declaredExt = path.extname(file.filename).toLowerCase();
  const allowedExtensions = options.allowedExtensions;
  if (allowedExtensions && !allowedExtensions.includes(declaredExt)) {
    throw new UploadError(400, '不支持的文件格式');
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(file.filepath);
  } catch {
    throw new UploadError(400, '上传临时文件不存在');
  }
  if (!stat.isFile() || stat.size === 0) {
    throw new UploadError(400, '文件内容为空');
  }
  if (options.maxFileSizeBytes && options.maxFileSizeBytes > 0 && stat.size > options.maxFileSizeBytes) {
    throw new UploadError(413, '文件大小超出限制');
  }

  const handle = await fs.promises.open(file.filepath, 'r');
  let typeInfo: FileTypeInfo;
  try {
    typeInfo = await detectAndValidateType(handle, declaredExt);
  } finally {
    await handle.close();
  }

  const userId = options.userId !== undefined && options.userId !== null && String(options.userId) !== ''
    ? String(options.userId)
    : '';
  const userKey = userId ? getUserStorageKey(userId) : '';
  const userDir = userKey ? path.join(uploadDirConfig, userKey) : uploadDirConfig;

  if (options.retentionMs && options.retentionMs > 0) {
    await cleanupExpiredUploads(userDir, options.retentionMs);
  }

  if (options.userQuotaBytes && options.userQuotaBytes > 0) {
    const usedBytes = await getDirectorySize(userDir);
    if (usedBytes + stat.size > options.userQuotaBytes) {
      throw new UploadError(429, '用户存储配额不足');
    }
  }

  const day = dayjs().format('YYYYMMDD');
  const dir = path.join(userDir, day);
  await fs.promises.mkdir(dir, { recursive: true });

  // 文件名完全由服务端随机生成，扩展名取自服务端识别出的类型
  const filename = crypto.randomBytes(16).toString('hex') + typeInfo.ext;
  const targetPath = path.join(dir, filename);
  if (!path.resolve(targetPath).startsWith(path.resolve(dir) + path.sep)) {
    throw new UploadError(400, '非法存储路径');
  }

  await fs.promises.copyFile(file.filepath, targetPath, fs.constants.COPYFILE_EXCL);

  // 并发上传后再校验一次实际落盘占用，超限则回滚本次文件
  if (options.userQuotaBytes && options.userQuotaBytes > 0) {
    const usedAfterWrite = await getDirectorySize(userDir);
    if (usedAfterWrite > options.userQuotaBytes) {
      await fs.promises.unlink(targetPath).catch(() => undefined);
      throw new UploadError(429, '用户存储配额不足');
    }
  }

  const relativePath = `${userKey ? userKey + '/' : ''}${day}/${filename}`;
  const prefix = (options.urlPrefix || '').replace(/\/+$/, '');
  return prefix ? `${prefix}/${relativePath}` : `/${relativePath}`;
};
