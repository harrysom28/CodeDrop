import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkedStorage } from '../src/lib/chunkedStorage.ts';
import { readPastedCode } from '../src/lib/pastedCode.ts';
import { bookieLink } from '@codedrop/shared';

function fakeKeychain() {
  const map = new Map();
  const store = {
    map,
    failAfter: Infinity,
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => {
      if (store.failAfter-- <= 0) throw new Error('killed');
      assert.ok(Buffer.byteLength(v) <= 2048, 'fits in one keychain entry');
      assert.match(k, /^[\w.-]+$/, 'a key SecureStore accepts');
      map.set(k, v);
    },
    removeItem: async (k) => void map.delete(k),
  };
  return store;
}

test('long values round-trip, and nothing is left behind', async () => {
  const kc = fakeKeychain();
  const s = chunkedStorage(kc);
  assert.equal(await s.getItem('sb-x-auth-token'), null);
  for (const value of ['', 'short', 'x'.repeat(5000), '₦é😀'.repeat(900), 'y'.repeat(10)]) {
    await s.setItem('sb-x-auth-token', value);
    assert.equal(await s.getItem('sb-x-auth-token'), value);
  }
  assert.equal(kc.map.size, 2);
  await s.removeItem('sb-x-auth-token');
  assert.equal(kc.map.size, 0);
});

test('a write cut off half-way keeps the previous session', async () => {
  const kc = fakeKeychain();
  const s = chunkedStorage(kc);
  await s.setItem('k', 'old'.repeat(700));
  kc.failAfter = 2;
  await assert.rejects(s.setItem('k', 'new'.repeat(700)));
  assert.equal(await s.getItem('k'), 'old'.repeat(700));
});

test('SportyBet links load the slip; other bookies open their site', () => {
  assert.equal(bookieLink('sportybet', 'ABC123'), 'https://www.sportybet.com/ng/?shareCode=ABC123&c=ng');
  assert.equal(bookieLink('bet9ja', 'ABC123'), 'https://www.bet9ja.com/');
});

test('a booking code is found in whatever was copied', () => {
  assert.deepEqual(readPastedCode(' abc123 \n'), { code: 'ABC123' });
  assert.deepEqual(readPastedCode('Load it https://www.sportybet.com/ng/?shareCode=bc77xy&c=ng'), { code: 'BC77XY', bookie: 'sportybet' });
  assert.deepEqual(readPastedCode('🔥 2 ODDS BANKER 🔥\nBet9ja code: 66KF7XZ\nhttps://t.me/tips/12'), { code: '66KF7XZ', bookie: 'bet9ja' });
  assert.deepEqual(readPastedCode('SportyBet or Bet9ja: B4NK3R'), { code: 'B4NK3R', bookie: undefined });
  assert.equal(readPastedCode('Good morning everyone, big games today'), null);
  assert.equal(readPastedCode(''), null);
});

test('a code is never put in a link for the wrong bookie', () => {
  assert.equal(bookieLink('sportybet'), 'https://www.sportybet.com/ng/');
});
