import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { clearDb, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

test('the rooms list always has the general room, and match rooms only while they are open', async () => {
  await sql(`insert into rooms (kind, key, title, opens_at, closes_at, closed) values
    ('fixture', 'open', 'Open match', now() - interval '1 hour', now() + interval '1 hour', false),
    ('fixture', 'later', 'Later match', now() + interval '1 hour', now() + interval '3 hours', false),
    ('fixture', 'over', 'Finished match', now() - interval '3 hours', now() - interval '1 hour', false),
    ('club', 'enyimba', 'Enyimba', null, null, false),
    ('club', 'shut', 'Closed club', null, null, true)`);
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rooms`;
    for (const visit of ['first', 'second']) {
      const res = await fetch(url);
      assert.equal(res.status, 200, visit);
      const { items } = (await res.json()) as { items: Array<{ title: string }> };
      assert.deepEqual(items.map((r) => r.title), ['Enyimba', 'Open match', 'General banter'], visit);
    }
  } finally {
    server.close();
  }
});
