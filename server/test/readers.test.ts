import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { NoReaderError, rankReaders, readerSessions, withReader, type PooledReader } from '../src/telegram/readers.js';

const reader = (name: string, connected = true) => ({
  name, restUntil: 0, connected: () => connected, async *iterMessages() {},
}) satisfies PooledReader & { name: string };

test('a second reader is added by config alone', () => {
  assert.deepEqual(readerSessions(parseConfig({ TELEGRAM_SESSION: 'one' })), ['one']);
  assert.deepEqual(readerSessions(parseConfig({ TELEGRAM_SESSION: 'one', TELEGRAM_EXTRA_SESSIONS: 'two, three,one,' })), ['one', 'two', 'three']);
  assert.throws(() => readerSessions(parseConfig({})), /TELEGRAM_SESSION/);
});

test('channels are shared out, and adding a reader only moves the ones it takes', () => {
  const names = Array.from({ length: 200 }, (_, i) => `channel${i}`);
  const two = names.map((n) => rankReaders(n, 2)[0]!);
  assert.ok(two.filter((r) => r === 0).length > 60 && two.filter((r) => r === 1).length > 60);
  names.forEach((n, i) => {
    const now = rankReaders(n, 3)[0]!;
    assert.ok(now === two[i] || now === 2);
  });
});

test('another reader covers for one that is offline, rate-limited or failing', async () => {
  const first = rankReaders('tips', 2)[0]!;
  const pool = [reader('a'), reader('b')];
  const used = (now?: number) => withReader(pool, 'tips', async (r) => r.name, now);
  const main = pool[first]!.name;
  const backup = pool[1 - first]!.name;
  assert.equal(await used(), main);

  const limited = await withReader(pool, 'tips', async (r) => {
    if (r.name === main) throw Object.assign(new Error('FLOOD'), { seconds: 60 });
    return r.name;
  }, 1000);
  assert.equal(limited, backup);
  assert.equal(await used(2000), backup, 'still resting');
  assert.equal(await used(62_000), main);

  pool[first] = reader(main, false);
  assert.equal(await used(), backup);
  pool[1 - first] = reader(backup, false);
  await assert.rejects(used(), NoReaderError);
});
