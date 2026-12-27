import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPriceItems } from '../src/providers.js';
import { bestCoupons, expandCouponCodes } from '../src/feast.js';

test('buildPriceItems: overlapping item coupons succeed regardless of combo order', () => {
  const items = [{ code: 'X', qty: 1 }, { code: 'Y', qty: 1 }];
  const wide = { id: 'A', type: 'item', itemCodes: ['X', 'Y'], codes: ['a1'] };
  const narrow = { id: 'B', type: 'item', itemCodes: ['X'], codes: ['b1'] };
  const attached = lines => lines.filter(l => l.couponId).map(l => [l.couponId, l.productCode, l.couponCode]).sort();
  const want = [['A', 'Y', 'a1'], ['B', 'X', 'b1']];
  assert.deepEqual(attached(buildPriceItems(items, [wide, narrow])), want);
  assert.deepEqual(attached(buildPriceItems(items, [narrow, wide])), want);
});

test('bestCoupons keeps a cheaper combo that only prices after reassignment', async () => {
  const items = [{ code: 'X', qty: 1 }, { code: 'Y', qty: 1 }];
  const coupons = [
    { id: 'A', type: 'item', itemCodes: ['X', 'Y'], codes: ['a1'] },
    { id: 'B', type: 'item', itemCodes: ['X'], codes: ['b1'] },
  ];
  const priceFn = async (its, combo) => {
    const lines = buildPriceItems(its, combo);
    if (!lines) return null;
    return { total: 1000 - combo.length * 100, fee: 0 };
  };
  const { best } = await bestCoupons(priceFn, items, coupons);
  assert.deepEqual(best.combo.map(c => c.id).sort(), ['A', 'B']);
  assert.equal(best.total, 800);
});

test('expandCouponCodes: each couponCode is its own usable copy', () => {
  const grouped = [{ id: 'X1', type: 'item', itemCodes: ['A'], codes: ['c1', 'c2'] }];
  assert.deepEqual(expandCouponCodes(grouped).map(c => c.codes), [['c1'], ['c2']]);
  assert.deepEqual(expandCouponCodes([{ id: 'M', type: 'item', itemCode: 'A' }]), [{ id: 'M', type: 'item', itemCode: 'A' }]);
});

test('bestCoupons uses both copies when the cart has two matching units', async () => {
  const items = [{ code: 'A', qty: 2 }];
  const coupons = [{ id: 'X1', type: 'item', title: '派立减', itemCodes: ['A'], codes: ['c1', 'c2'] }];
  const priceFn = async (its, combo) => {
    const lines = buildPriceItems(its, combo);
    if (!lines) return null;
    return { total: 2000 - combo.length * 300, fee: 0, used: lines.filter(l => l.couponCode).map(l => l.couponCode) };
  };
  const { best } = await bestCoupons(priceFn, items, coupons);
  assert.equal(best.combo.length, 2);
  assert.deepEqual(best.combo.map(c => c.codes[0]).sort(), ['c1', 'c2']);
  assert.equal(best.total, 1400);
  assert.deepEqual(best.used.sort(), ['c1', 'c2']);
});

test('bestCoupons does not apply a second copy when only one unit is in the cart', async () => {
  const items = [{ code: 'A', qty: 1 }];
  const coupons = [{ id: 'X1', type: 'item', itemCodes: ['A'], codes: ['c1', 'c2'] }];
  const priceFn = async (its, combo) => {
    const lines = buildPriceItems(its, combo);
    if (!lines) return null;
    return { total: 1000 - combo.length * 300, fee: 0 };
  };
  const { best } = await bestCoupons(priceFn, items, coupons);
  assert.equal(best.combo.length, 1);
  assert.equal(best.total, 700);
});
