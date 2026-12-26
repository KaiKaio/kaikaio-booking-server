import { assert } from 'egg-mock/bootstrap';
import {
  billsToCsv,
  billsToXlsx,
  conflictKey,
  parseAmountValue,
  parseImportRecords,
  parseMappingInput,
  parsePayTypeValue,
  resolveMapping,
  suggestMapping,
} from '../../../src/utils/billTransfer';

describe('test/app/utils/billTransfer.test.ts', () => {
  describe('field mapping', () => {
    it('should suggest mapping for Chinese headers including BOM and spaces', () => {
      const mapping = suggestMapping([ '\uFEFF账目名称', ' 金额 ', '类型', '时间', '备注', '无关列' ]);
      assert.strictEqual(mapping.type_name, '\uFEFF账目名称');
      assert.strictEqual(mapping.amount, ' 金额 ');
      assert.strictEqual(mapping.pay_type, '类型');
      assert.strictEqual(mapping.date, '时间');
      assert.strictEqual(mapping.remark, '备注');
    });

    it('should suggest mapping for English aliases', () => {
      const mapping = suggestMapping([ 'date', 'amount', 'category', 'pay_type', 'memo' ]);
      assert.strictEqual(mapping.type_name, 'category');
      assert.strictEqual(mapping.amount, 'amount');
      assert.strictEqual(mapping.pay_type, 'pay_type');
      assert.strictEqual(mapping.date, 'date');
      assert.strictEqual(mapping.remark, 'memo');
    });

    it('should report missing required fields when headers cannot be recognized', () => {
      const { mapping, missingFields } = resolveMapping([ 'foo', 'bar' ]);
      assert.deepStrictEqual(mapping, {});
      assert.deepStrictEqual(missingFields, [ 'type_name', 'amount', 'pay_type', 'date' ]);
    });

    it('should prefer custom mapping and auto-fill the remaining fields', () => {
      const headers = [ '消费分类', '价格', '类型', '日期', '说明' ];
      const { mapping, missingFields } = resolveMapping(headers, {
        type_name: '消费分类',
        amount: '价格',
      });
      assert.strictEqual(mapping.type_name, '消费分类');
      assert.strictEqual(mapping.amount, '价格');
      assert.strictEqual(mapping.pay_type, '类型');
      assert.strictEqual(mapping.date, '日期');
      assert.strictEqual(mapping.remark, '说明');
      assert.deepStrictEqual(missingFields, []);
    });

    it('should match custom mapping header by normalized name', () => {
      const headers = [ ' 金额 ', '账目名称', '类型', '时间' ];
      const { mapping, missingFields } = resolveMapping(headers, { amount: '金额' });
      assert.strictEqual(mapping.amount, ' 金额 ');
      assert.deepStrictEqual(missingFields, []);
    });

    it('should parse mapping input from object or JSON string and reject invalid input', () => {
      const fromObj = parseMappingInput({ type_name: '分类', amount: '金额' });
      assert.deepStrictEqual(fromObj.mapping, { type_name: '分类', amount: '金额' });
      const fromStr = parseMappingInput('{"type_name":"分类"}');
      assert.deepStrictEqual(fromStr.mapping, { type_name: '分类' });
      assert.deepStrictEqual(parseMappingInput(''), {});
      assert(parseMappingInput('{bad').error);
      assert(parseMappingInput('[]').error);
      assert(parseMappingInput({ amount: 123 }).error);
    });
  });

  describe('row parsing and validation', () => {
    it('should parse amount with commas and currency symbols', () => {
      assert.strictEqual(parseAmountValue('1,234.567'), 1234.57);
      assert.strictEqual(parseAmountValue('￥12.5'), 12.5);
      assert.strictEqual(parseAmountValue('0'), null);
      assert.strictEqual(parseAmountValue('-5'), null);
      assert.strictEqual(parseAmountValue('abc'), null);
      assert.strictEqual(parseAmountValue(''), null);
    });

    it('should parse pay_type values and reject unknown values', () => {
      assert.strictEqual(parsePayTypeValue('支出'), 1);
      assert.strictEqual(parsePayTypeValue('expense'), 1);
      assert.strictEqual(parsePayTypeValue('1'), 1);
      assert.strictEqual(parsePayTypeValue(1), 1);
      assert.strictEqual(parsePayTypeValue('收入'), 2);
      assert.strictEqual(parsePayTypeValue('income'), 2);
      assert.strictEqual(parsePayTypeValue('2'), 2);
      assert.strictEqual(parsePayTypeValue(2), 2);
      assert.strictEqual(parsePayTypeValue('转账'), null);
      assert.strictEqual(parsePayTypeValue(''), null);
    });

    it('should normalize valid rows and report invalid rows with row numbers and reasons', () => {
      const mapping = { type_name: '分类', amount: '金额', pay_type: '类型', date: '日期', remark: '备注' };
      const records = [
        { 分类: '餐饮', 金额: '100.5', 类型: '支出', 日期: '2026-03-18 08:30:00', 备注: '午餐' },
        { 分类: '', 金额: 'abc', 类型: '转账', 日期: 'bad-date', 备注: '' },
        { 分类: '工资', 金额: '5000', 类型: '收入', 日期: '2026-03-01', 备注: '' },
      ];

      const { rows, validCount, invalidCount } = parseImportRecords(records, mapping);
      assert.strictEqual(validCount, 2);
      assert.strictEqual(invalidCount, 1);
      assert.strictEqual(rows.length, 3);

      assert.strictEqual(rows[0].row, 2);
      assert.deepStrictEqual(rows[0].bill, {
        type_name: '餐饮',
        amount: 100.5,
        pay_type: 1,
        date: '2026-03-18 12:00:00',
        remark: '午餐',
      });

      assert.strictEqual(rows[1].row, 3);
      assert.strictEqual(rows[1].bill, undefined);
      assert.strictEqual((rows[1].reasons || []).length, 4);

      assert.strictEqual(rows[2].row, 4);
      assert.strictEqual(rows[2].bill?.pay_type, 2);
      assert.strictEqual(rows[2].bill?.date, '2026-03-01 12:00:00');
    });
  });

  describe('conflictKey()', () => {
    it('should normalize date to day and amount to two decimals', () => {
      const a = conflictKey({ book_id: 0, date: '2026-03-18 12:00:00', amount: 100, pay_type: 1, type_name: '餐饮' });
      const b = conflictKey({ book_id: '0', date: '2026-03-18 08:00:00', amount: '100.00', pay_type: '1', type_name: ' 餐饮 ' });
      assert.strictEqual(a, b);
      assert.notStrictEqual(a, conflictKey({ book_id: 1, date: '2026-03-18', amount: 100, pay_type: 1, type_name: '餐饮' }));
    });
  });

  describe('CSV export', () => {
    it('should output BOM, headers, escaped cells and readable pay_type', () => {
      const csv = billsToCsv([
        { type_name: '餐饮', amount: 12.5, pay_type: 1, date: '2026-03-18 12:00:00', remark: '含"引号",逗号' },
        { type_name: '工资', amount: '5000', pay_type: 2, date: '2026-03-01 12:00:00', remark: '多行\n备注' },
      ]);
      assert(csv.startsWith('\uFEFF账目名称,金额,类型,时间,备注\r\n'));
      assert(csv.includes('餐饮,12.50,支出,2026-03-18 12:00:00,"含""引号"",逗号"'));
      assert(csv.includes('工资,5000.00,收入,2026-03-01 12:00:00,"多行\n备注"'));
    });
  });

  describe('XLSX export', () => {
    it('should generate a stored ZIP workbook with sheet XML and escaped content', () => {
      const buf = billsToXlsx([
        { type_name: '餐饮<&>', amount: 12.5, pay_type: 1, date: '2026-03-18 12:00:00', remark: '午餐' },
      ]);
      assert(Buffer.isBuffer(buf));
      // ZIP local file header signature
      assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
      // EOCD signature and entry count
      assert.strictEqual(buf.readUInt32LE(buf.length - 22), 0x06054b50);
      assert.strictEqual(buf.readUInt16LE(buf.length - 12), 5);

      const text = buf.toString('utf8');
      assert(text.includes('[Content_Types].xml'));
      assert(text.includes('xl/worksheets/sheet1.xml'));
      assert(text.includes('<t xml:space="preserve">账目名称</t>'));
      assert(text.includes('餐饮&lt;&amp;&gt;'));
      assert(text.includes('<v>12.50</v>'));
      assert(text.includes('支出'));
    });
  });
});
