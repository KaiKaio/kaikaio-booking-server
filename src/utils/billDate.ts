import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import customParseFormat from 'dayjs/plugin/customParseFormat';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?$/;
const MS_TIMESTAMP_STRING_RE = /^\d{11,14}$/;
const HAS_TZ_OFFSET_RE = /(Z|[+-]\d{2}:?\d{2})$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidTimeZone(timezoneStr: string): boolean {
  if (!timezoneStr || typeof timezoneStr !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezoneStr });
    return true;
  } catch {
    return false;
  }
}

function isValidCalendarDate(dateStr: string): boolean {
  return dayjs(dateStr, 'YYYY-MM-DD', true).isValid();
}

function parseTimestamp(ms: number, timezoneStr: string): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = dayjs(ms);
  if (!d.isValid()) return null;
  // 兼容现有客户端 new Date('YYYY-MM-DD').getTime()：UTC 零点本身编码的就是自然日
  if (ms % DAY_MS === 0) {
    return dayjs.utc(ms).format('YYYY-MM-DD');
  }
  // 非 UTC 零点时间戳（如本地正午）按用户时区还原自然日，未传时区回退进程时区
  return timezoneStr ? d.tz(timezoneStr).format('YYYY-MM-DD') : d.format('YYYY-MM-DD');
}

/**
 * 从请求入参解析用户意图中的自然日（YYYY-MM-DD）。
 * 支持 YYYY-MM-DD、毫秒时间戳（数字或数字字符串）及带/不带时区的日期时间字符串；
 * timezoneStr 非空时必须是合法 IANA 时区，否则返回 null。
 * @param {unknown} value 原始日期入参
 * @param {string} timezoneStr IANA 时区名（可选）
 * @return {string | null} 自然日 YYYY-MM-DD，非法时返回 null
 */
export function parseBillCalendarDate(value: unknown, timezoneStr = ''): string | null {
  if (timezoneStr && !isValidTimeZone(timezoneStr)) return null;
  if (typeof value === 'number') {
    return parseTimestamp(value, timezoneStr);
  }
  if (typeof value !== 'string') return null;

  const str = value.trim();
  if (!str) return null;
  if (CALENDAR_DATE_RE.test(str)) {
    return isValidCalendarDate(str) ? str : null;
  }
  if (MS_TIMESTAMP_STRING_RE.test(str)) {
    return parseTimestamp(Number(str), timezoneStr);
  }
  const localMatch = str.match(LOCAL_DATETIME_RE);
  if (localMatch) {
    return isValidCalendarDate(localMatch[1]) ? localMatch[1] : null;
  }

  const parsed = dayjs(str);
  if (!parsed.isValid()) return null;
  if (HAS_TZ_OFFSET_RE.test(str)) {
    return timezoneStr ? parsed.tz(timezoneStr).format('YYYY-MM-DD') : parsed.format('YYYY-MM-DD');
  }
  return parsed.format('YYYY-MM-DD');
}

// 自然日落库为固定正午墙钟时间，保证 DATE()/月份范围/列表区间查询不跨日且无需迁移列类型
export function toBillDateTime(calendarDate: string): string {
  return `${calendarDate} 12:00:00`;
}

// 输出不带 Z/偏移量的 YYYY-MM-DD HH:mm:ss，客户端 new Date() 按本地时间解析不会偏移一天
export function formatBillDateTime(value: unknown): string {
  if (value instanceof Date) {
    const d = dayjs(value);
    return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : '';
  }
  if (typeof value === 'string') {
    const str = value.trim();
    if (HAS_TZ_OFFSET_RE.test(str)) {
      const d = dayjs(str);
      return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : str;
    }
    const localMatch = str.match(LOCAL_DATETIME_RE);
    if (localMatch) {
      const time = localMatch[2].length === 5 ? `${localMatch[2]}:00` : localMatch[2];
      return `${localMatch[1]} ${time}`;
    }
    if (CALENDAR_DATE_RE.test(str)) {
      return `${str} 12:00:00`;
    }
  }
  const d = dayjs(value as string | number);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : String(value ?? '');
}
