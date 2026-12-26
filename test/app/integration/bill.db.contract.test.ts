import mysql from 'mysql2/promise';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import { assert } from 'egg-mock/bootstrap';
import { normalizePayType, normalizeAmount } from '../../../src/service/bill';

// Set INTEGRATION_TEST_DB=true (and valid MYSQL_* env) to run. Read-only — does not modify data.
const enabled = process.env.INTEGRATION_TEST_DB === 'true';

interface RawBillRow extends RowDataPacket {
  id: number;
  pay_type: string;
  amount: string;
}

(enabled ? describe : describe.skip)('integration: real DB bill type contract', () => {
  let conn: Connection | null = null;
  let connectError = '';

  before(async () => {
    if (!enabled || !process.env.MYSQL_USER || !process.env.MYSQL_PASSWORD) return;

    try {
      conn = await mysql.createConnection({
        host: process.env.MYSQL_HOST || '127.0.0.1',
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
        database: process.env.MYSQL_DB || 'kaikaio-booking-db',
      });
    } catch (err) {
      connectError = err instanceof Error ? err.message : String(err);
      console.warn(`Skipping integration DB test: MySQL connection failed (${connectError})`);
    }
  });

  after(async () => {
    if (conn) {
      await conn.end();
      conn = null;
    }
  });

  it('should return varchar pay_type and normalize pay_type and amount to number', async function() {
    if (!process.env.MYSQL_USER || !process.env.MYSQL_PASSWORD) {
      console.warn('Skipping integration DB test: MYSQL_USER and MYSQL_PASSWORD must be set');
      this.skip();
      return;
    }
    if (!conn) {
      console.warn(`Skipping integration DB test: no MySQL connection (${connectError})`);
      this.skip();
      return;
    }

    const [ rows ] = await conn.query<RawBillRow[]>(
      'SELECT id, pay_type, amount FROM bill WHERE pay_type IN (1,2) LIMIT 1'
    );
    if (rows.length === 0) {
      assert.fail('no sample bill row found');
    }

    const raw = rows[0];
    assert.strictEqual(typeof raw.pay_type, 'string');

    const normalizedPay = normalizePayType(raw.pay_type);
    assert.strictEqual(typeof normalizedPay, 'number');
    assert.strictEqual(normalizedPay, Number(raw.pay_type));
    assert([ 1, 2 ].includes(normalizedPay));

    const normalizedAmount = normalizeAmount(raw.amount);
    assert.strictEqual(typeof normalizedAmount, 'number');
    assert(Number.isFinite(normalizedAmount));
  });

  it('should have deleted_at/version columns and idx_user_book_deleted index after p9 migration', async function() {
    if (!conn) {
      this.skip();
      return;
    }
    const [ deletedCol ] = await conn.query<RowDataPacket[]>("SHOW COLUMNS FROM bill LIKE 'deleted_at'");
    assert.strictEqual(deletedCol.length, 1);
    assert.strictEqual(deletedCol[0].Null, 'YES');
    assert.strictEqual(deletedCol[0].Default, null);

    const [ versionCol ] = await conn.query<RowDataPacket[]>("SHOW COLUMNS FROM bill LIKE 'version'");
    assert.strictEqual(versionCol.length, 1);
    assert.strictEqual(Number(versionCol[0].Default), 0);

    const [ indexes ] = await conn.query<RowDataPacket[]>('SHOW INDEX FROM bill');
    const indexNames = indexes.map((row: any) => row.Key_name);
    assert(indexNames.includes('idx_user_book_deleted'));
  });
});
