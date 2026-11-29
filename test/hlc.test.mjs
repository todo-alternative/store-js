import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Clock, parseStamp, isStamp, formatStamp } from '../src/hlc.js';

test('stamps increase even when the wall clock stands still or goes back', () => {
  let t = 1_000_000;
  const clock = new Clock({ now: () => t });
  const a = clock.next();
  const b = clock.next();
  t -= 5000;
  const c = clock.next();
  t += 10_000;
  const d = clock.next();
  assert.ok(a < b && b < c && c < d);
  assert.equal(parseStamp(d).ms, 1_005_000);
  assert.equal(parseStamp(d).counter, 0);
});

test('the counter rolls over into the next millisecond', () => {
  const clock = new Clock({ now: () => 42 });
  let prev = clock.next();
  for (let i = 0; i < 36 ** 3 + 10; i++) {
    const s = clock.next();
    assert.ok(isStamp(s) && s > prev);
    prev = s;
  }
  assert.equal(parseStamp(prev).ms, 43);
});

test('after observing a stamp from a faster clock, new stamps sort after it', () => {
  const ahead = new Clock({ now: () => 9_000_000 });
  const behind = new Clock({ now: () => 1_000_000 });
  const theirs = ahead.next();
  behind.observe(theirs);
  assert.ok(behind.next() > theirs);
});

test('stamps from different clocks at the same instant are distinct', () => {
  const a = new Clock({ now: () => 5 });
  const b = new Clock({ now: () => 5 });
  assert.notEqual(a.next(), b.next());
});

test('stamps order by time across the width of the format', () => {
  assert.ok(formatStamp(35, 0, 'aaaaaaaa') < formatStamp(36, 0, 'aaaaaaaa'));
  assert.ok(formatStamp(Date.UTC(2026, 0), 0, 'zzzzzzzz') < formatStamp(Date.UTC(2126, 0), 0, '00000000'));
  assert.ok(!isStamp('nope'));
});
