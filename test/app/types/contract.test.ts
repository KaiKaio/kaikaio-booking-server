import { assert } from 'egg-mock/bootstrap';
import swaggerDefault from '../../../src/config/swagger';
import { Bill } from '../../../src/types';

const swagger = swaggerDefault();
const billProps = swagger.definition.components!.schemas!.Bill.properties;

type AssertEqual<T, U> = [T] extends [U] ? ([U] extends [T] ? true : false) : false;

// Compile-time: if Bill['pay_type'] / Bill['amount'] is not number, these
// assignments fail `tsc --noEmit`.
// eslint-disable-next-line no-unused-vars
const payTypeIsNumber: AssertEqual<Bill['pay_type'], number> = true;
// eslint-disable-next-line no-unused-vars
const amountIsNumber: AssertEqual<Bill['amount'], number> = true;

describe('Swagger <-> Bill type contract', () => {
  it('should keep swagger Bill pay_type and amount aligned with TS Bill', () => {
    assert.strictEqual(billProps.pay_type.type, 'integer');
    assert(Array.isArray(billProps.pay_type.enum));
    assert.strictEqual(Array.from(billProps.pay_type.enum).sort().join(','), '1,2');
    assert.strictEqual(billProps.amount.type, 'number');
  });
});
