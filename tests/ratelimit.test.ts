import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/ratelimit.js';

test('allows up to the limit in a window, then asks to wait', () => {
  const l = new RateLimiter(2, 1000);
  assert.equal(l.take('k', 0), 0);
  assert.equal(l.take('k', 10), 0);
  assert.equal(l.take('k', 20), 980);
  assert.equal(l.take('other', 20), 0, 'keys are separate');
  assert.equal(l.take('k', 1000), 0, 'new window');
});

test('a limit of 0 turns limiting off', () => {
  const l = new RateLimiter(0, 1000);
  for (let i = 0; i < 100; i++) assert.equal(l.take('k'), 0);
});
