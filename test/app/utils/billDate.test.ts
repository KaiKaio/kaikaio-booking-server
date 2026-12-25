import { assert } from 'egg-mock/bootstrap';
import {
  formatBillDateTime,
  isValidTimeZone,
  parseBillCalendarDate,
  toBillDateTime,
} from '../../../src/utils/billDate';

describe('test/app/utils/billDate.test.ts', () => {
  describe('isValidTimeZone()', () => {
    it('should accept IANA timezones and reject invalid ones', () => {
      assert.strictEqual(isValidTimeZone('America/New_York'), true);
      assert.strictEqual(isValidTimeZone('Australia/Sydney'), true);
      assert.strictEqual(isValidTimeZone('Asia/Shanghai'), true);
      assert.strictEqual(isValidTimeZone('UTC'), true);
      assert.strictEqual(isValidTimeZone('Invalid/Zone'), false);
      assert.strictEqual(isValidTimeZone(''), false);
    });
  });

  describe('parseBillCalendarDate()', () => {
    it('should parse strict YYYY-MM-DD strings independent of timezone', () => {
      assert.strictEqual(parseBillCalendarDate('2026-08-01', 'America/New_York'), '2026-08-01');
      assert.strictEqual(parseBillCalendarDate('2026-08-01', 'Australia/Sydney'), '2026-08-01');
      assert.strictEqual(parseBillCalendarDate('2026-08-01 08:30:00'), '2026-08-01');
      assert.strictEqual(parseBillCalendarDate('2026-02-30'), null);
      assert.strictEqual(parseBillCalendarDate('not-a-date'), null);
      assert.strictEqual(parseBillCalendarDate('', 'America/New_York'), null);
    });

    it('should treat UTC-midnight timestamps as calendar date for UTC-5 and UTC+10', () => {
      const ts = new Date('2026-09-01').getTime();
      assert.strictEqual(parseBillCalendarDate(ts, 'America/New_York'), '2026-09-01');
      assert.strictEqual(parseBillCalendarDate(String(ts), 'America/New_York'), '2026-09-01');
      assert.strictEqual(parseBillCalendarDate(ts, 'Australia/Sydney'), '2026-09-01');
      assert.strictEqual(parseBillCalendarDate(ts), '2026-09-01');
    });

    it('should interpret local-noon timestamps in the provided user timezone', () => {
      // 纽约 2026-09-01 正午 = 16:00Z（东八区已是 09-02 00:00）
      const nyNoon = new Date('2026-09-01T16:00:00.000Z').getTime();
      assert.strictEqual(parseBillCalendarDate(nyNoon, 'America/New_York'), '2026-09-01');

      // 悉尼 2026-09-01 正午 = 02:00Z（纽约仍是 08-31 22:00）
      const sydneyNoon = new Date('2026-09-01T02:00:00.000Z').getTime();
      assert.strictEqual(parseBillCalendarDate(sydneyNoon, 'Australia/Sydney'), '2026-09-01');
      assert.strictEqual(parseBillCalendarDate(sydneyNoon, 'America/New_York'), '2026-08-31');
    });

    it('should reject invalid timestamps and invalid timezones', () => {
      assert.strictEqual(parseBillCalendarDate('2026-09-01', 'Bad/Zone'), null);
      assert.strictEqual(parseBillCalendarDate(NaN, 'UTC'), null);
      assert.strictEqual(parseBillCalendarDate(-1000), null);
      assert.strictEqual(parseBillCalendarDate(null), null);
    });
  });

  describe('storage and response formatting', () => {
    it('should store canonical noon datetime and format local Date without Z', () => {
      assert.strictEqual(toBillDateTime('2026-09-01'), '2026-09-01 12:00:00');
      assert.strictEqual(formatBillDateTime('2026-09-01 12:00:00'), '2026-09-01 12:00:00');
      assert.strictEqual(formatBillDateTime(new Date(2026, 8, 1, 12, 0, 0)), '2026-09-01 12:00:00');
      assert.strictEqual(formatBillDateTime('2026-09-01T12:00:00'), '2026-09-01 12:00:00');
    });
  });
});
