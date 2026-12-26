import { formatBillDateTime, parseBillCalendarDate, toBillDateTime } from './billDate';

// 账单导入/导出可映射字段
export type TransferField = 'type_name' | 'amount' | 'pay_type' | 'date' | 'remark';

export const TRANSFER_FIELDS: TransferField[] = [ 'type_name', 'amount', 'pay_type', 'date', 'remark' ];
export const REQUIRED_TRANSFER_FIELDS: TransferField[] = [ 'type_name', 'amount', 'pay_type', 'date' ];
// 导出列与导入列保持同一套表头，导出文件可直接回导
export const EXPORT_HEADERS = [ '账目名称', '金额', '类型', '时间', '备注' ];
export const MAX_IMPORT_ROWS = 20000;
export const MAX_EXPORT_ROWS = 100000;
export const MAX_ERROR_DETAILS = 100;

export type ImportStrategy = 'allow' | 'skip' | 'overwrite';
export const IMPORT_STRATEGIES: ImportStrategy[] = [ 'allow', 'skip', 'overwrite' ];

export interface NormalizedImportBill {
  type_name: string;
  amount: number;
  pay_type: number;
  date: string;
  remark: string;
}

export interface ParsedImportRow {
  row: number; // CSV 行号（含表头，表头为第 1 行）
  bill?: NormalizedImportBill;
  reasons?: string[];
  raw: Record<string, any>;
}

export interface TransferMappingResult {
  mapping: Partial<Record<TransferField, string>>;
  missingFields: TransferField[];
}

export interface ExportBillRow {
  type_name?: string | null;
  amount?: number | string | null;
  pay_type?: number | string | null;
  date?: string | null;
  remark?: string | null;
}

const FIELD_ALIASES: Record<TransferField, string[]> = {
  type_name: [ '账目名称', '分类', '分类名称', '类型名称', '类别', 'category', 'type_name', 'typename' ],
  amount: [ '金额', '数额', 'amount', 'money', 'price' ],
  pay_type: [ '类型', '收支', '收支类型', 'pay_type', 'paytype', 'direction' ],
  date: [ '时间', '日期', '交易时间', '记账时间', 'date', 'time' ],
  remark: [ '备注', '说明', 'remark', 'note', 'memo', 'comment' ],
};

const EXPENSE_KEYWORDS = [ '1', '支出', '支', 'expense', 'expenses', 'out', 'debit', '消费', '付款' ];
const INCOME_KEYWORDS = [ '2', '收入', '收', 'income', 'in', 'credit', '入账', '收款' ];

export function normalizeHeader(header: unknown): string {
  return String(header ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function suggestMapping(headers: string[]): Partial<Record<TransferField, string>> {
  const candidates = headers.map(header => ({ raw: header, norm: normalizeHeader(header) }));
  const mapping: Partial<Record<TransferField, string>> = {};
  const used = new Set<string>();

  for (const field of TRANSFER_FIELDS) {
    const aliases = FIELD_ALIASES[field].map(normalizeHeader);
    const found = candidates.find(item => !used.has(item.raw) && aliases.includes(item.norm));
    if (found) {
      mapping[field] = found.raw;
      used.add(found.raw);
    }
  }
  return mapping;
}

// 解析请求传入的自定义映射（对象或 JSON 字符串）；未传返回空对象
export function parseMappingInput(input: unknown): {
  mapping?: Partial<Record<TransferField, string>>;
  error?: string;
} {
  if (input === undefined || input === null || input === '') return {};

  let obj: any = input;
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input);
    } catch (e) {
      return { error: 'mapping 格式错误，需为 JSON 对象' };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { error: 'mapping 格式错误，需为 JSON 对象' };
  }

  const mapping: Partial<Record<TransferField, string>> = {};
  for (const field of TRANSFER_FIELDS) {
    const value = obj[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') {
      return { error: `mapping.${field} 需为字符串` };
    }
    mapping[field] = value;
  }
  return { mapping };
}

// 结合自定义映射与自动识别得到最终列映射；自定义映射优先，未映射字段用别名自动补齐
export function resolveMapping(
  headers: string[],
  customMapping?: Partial<Record<TransferField, string>>
): TransferMappingResult {
  if (!customMapping || Object.keys(customMapping).length === 0) {
    const mapping = suggestMapping(headers);
    const missingFields = REQUIRED_TRANSFER_FIELDS.filter(field => !mapping[field]);
    return { mapping, missingFields };
  }

  const mapping: Partial<Record<TransferField, string>> = {};
  const used = new Set<string>();
  for (const field of TRANSFER_FIELDS) {
    const requested = customMapping[field];
    if (!requested) continue;
    const matched = headers.find(header => header === requested)
      || headers.find(header => normalizeHeader(header) === normalizeHeader(requested));
    if (matched && !used.has(matched)) {
      mapping[field] = matched;
      used.add(matched);
    }
  }

  const auto = suggestMapping(headers.filter(header => !used.has(header)));
  for (const field of TRANSFER_FIELDS) {
    if (!mapping[field] && auto[field]) {
      mapping[field] = auto[field];
      used.add(auto[field] as string);
    }
  }

  const missingFields = REQUIRED_TRANSFER_FIELDS.filter(field => !mapping[field]);
  return { mapping, missingFields };
}

export function parseAmountValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
  }
  const str = String(value).trim().replace(/[,\s¥￥$]/g, '');
  if (!str) return null;
  const amount = Number(str);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount * 100) / 100;
}

export function parsePayTypeValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return value === 1 || value === 2 ? value : null;
  }
  const str = String(value ?? '').trim().toLowerCase();
  if (!str) return null;
  if (EXPENSE_KEYWORDS.includes(str)) return 1;
  if (INCOME_KEYWORDS.includes(str)) return 2;
  return null;
}

// 逐行校验并归一化为可落库账单，错误行给出原因明细
export function parseImportRecords(
  records: Record<string, any>[],
  mapping: Partial<Record<TransferField, string>>
): { rows: ParsedImportRow[]; validCount: number; invalidCount: number } {
  const rows: ParsedImportRow[] = [];
  let validCount = 0;
  let invalidCount = 0;

  records.forEach((record, index) => {
    const row = index + 2;
    const raw: Record<string, any> = {};
    for (const field of TRANSFER_FIELDS) {
      const column = mapping[field];
      if (column) raw[field] = record[column];
    }

    const reasons: string[] = [];
    const typeName = raw.type_name === undefined || raw.type_name === null ? '' : String(raw.type_name).trim();
    if (!typeName) reasons.push('分类名称不能为空');

    const amount = parseAmountValue(raw.amount);
    if (amount === null) reasons.push('金额需为大于 0 的数字');

    const payType = parsePayTypeValue(raw.pay_type);
    if (payType === null) reasons.push('收支类型需为 支出/收入 或 1/2');

    const calendarDate = parseBillCalendarDate(raw.date);
    if (!calendarDate) reasons.push('时间格式无法识别');

    const remark = raw.remark === undefined || raw.remark === null ? '' : String(raw.remark).trim();

    if (reasons.length > 0) {
      invalidCount++;
      rows.push({ row, reasons, raw });
      return;
    }

    validCount++;
    rows.push({
      row,
      raw,
      bill: {
        type_name: typeName,
        amount: amount as number,
        pay_type: payType as number,
        date: toBillDateTime(calendarDate as string),
        remark,
      },
    });
  });

  return { rows, validCount, invalidCount };
}

// 冲突判定自然键：账本 + 自然日 + 金额(两位小数) + 收支 + 分类名
export function conflictKey(input: {
  book_id?: number | string;
  date?: string | null;
  amount?: number | string | null;
  pay_type?: number | string | null;
  type_name?: string | null;
}): string {
  const day = String(input.date || '').slice(0, 10);
  const amount = Number(input.amount);
  const amountStr = Number.isFinite(amount) ? amount.toFixed(2) : String(input.amount ?? '');
  const payType = Number(input.pay_type) || 0;
  return `${Number(input.book_id) || 0}|${day}|${amountStr}|${payType}|${String(input.type_name || '').trim()}`;
}

export function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function billsToCsv(rows: ExportBillRow[]): string {
  const lines = [ EXPORT_HEADERS.join(',') ];
  for (const row of rows) {
    const cells = [
      row.type_name ?? '',
      Number(row.amount || 0).toFixed(2),
      Number(row.pay_type) === 2 ? '收入' : '支出',
      formatBillDateTime(row.date),
      row.remark ?? '',
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  // UTF-8 BOM 便于 Excel 正确识别中文
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function xmlEscape(value: unknown): string {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/* eslint-disable no-bitwise */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

// 极简 ZIP（store 无压缩）打包，用于生成单表 XLSX，避免引入额外依赖
function buildStoredZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([ ...localParts, ...centralParts, eocd ]);
}
/* eslint-enable no-bitwise */

export function billsToXlsx(rows: ExportBillRow[]): Buffer {
  const sheetRows: string[] = [];
  const headerCells = EXPORT_HEADERS
    .map((header, index) => `<c r="${columnName(index)}1" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(header)}</t></is></c>`)
    .join('');
  sheetRows.push(`<row r="1">${headerCells}</row>`);

  rows.forEach((row, index) => {
    const r = index + 2;
    const amount = Number(row.amount || 0);
    const amountText = Number.isFinite(amount) ? amount.toFixed(2) : '0.00';
    const cells = [
      `<c r="A${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(row.type_name ?? '')}</t></is></c>`,
      `<c r="B${r}"><v>${amountText}</v></c>`,
      `<c r="C${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(Number(row.pay_type) === 2 ? '收入' : '支出')}</t></is></c>`,
      `<c r="D${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(formatBillDateTime(row.date))}</t></is></c>`,
      `<c r="E${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(row.remark ?? '')}</t></is></c>`,
    ];
    sheetRows.push(`<row r="${r}">${cells.join('')}</row>`);
  });

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows.join('')}</sheetData></worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="账单" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  return buildStoredZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);
}
