import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyBetween, isOrderKey, compareOrder } from '../src/order.js';

// Small deterministic generator, so failures are reproducible.
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('a key between two keys sorts between them', () => {
  for (const [a, b] of [['1', '2'], ['1', '11'], ['V', 'W'], ['0z', '1'], ['Vz', 'W'], ['1', '1001'], ['A', 'z']]) {
    const k = keyBetween(a, b);
    assert.ok(isOrderKey(k), `${k} is a key`);
    assert.ok(a < k && k < b, `${a} < ${k} < ${b}`);
  }
});

test('random inserts keep the list sorted and keys valid', () => {
  const rand = rng(7);
  const keys = [];
  for (let i = 0; i < 3000; i++) {
    const at = Math.floor(rand() * (keys.length + 1));
    const k = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
    assert.ok(isOrderKey(k));
    keys.splice(at, 0, k);
  }
  for (let i = 1; i < keys.length; i++) assert.ok(keys[i - 1] < keys[i]);
});

test('repeatedly adding at either end keeps keys short', () => {
  let top = null;
  let bottom = null;
  for (let i = 0; i < 1000; i++) {
    const t = keyBetween(null, top);
    if (top !== null) assert.ok(t < top);
    top = t;
    const b = keyBetween(bottom, null);
    if (bottom !== null) assert.ok(b > bottom);
    bottom = b;
  }
  assert.ok(top.length <= 20 && bottom.length <= 20, `${top.length}, ${bottom.length}`);
});

test('bad input is rejected', () => {
  assert.throws(() => keyBetween('2', '1'), RangeError);
  assert.throws(() => keyBetween('1', '1'), RangeError);
  assert.throws(() => keyBetween('10', null), TypeError);
  assert.throws(() => keyBetween('a-b', null), TypeError);
});

test('equal keys are ordered by id', () => {
  const items = [{ id: 'b', order: 'V' }, { id: 'a', order: 'V' }, { id: 'c', order: '1' }];
  assert.deepEqual(items.sort(compareOrder).map((i) => i.id), ['c', 'a', 'b']);
});
