import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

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
      assert.deepEqual(items.map((r) => r.title), ['Enyimba', 'General banter', 'Open match'], visit);
    }
  } finally {
    server.close();
  }
});

type Call = (method: string, path: string, as?: string, body?: unknown) => Promise<{ status: number; body: any }>;
async function withServer(fn: (call: Call) => Promise<void>) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    await fn(async (method, path, as, body) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(as ? { 'x-user-id': as } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    });
  } finally {
    server.close();
  }
}
const newRoom = async () =>
  (await sql<{ id: string }>(`insert into rooms (kind, key, title, slow_mode_ms) values ('club', 'x', 'X', 0) returning id`))[0]!.id;
const newFixture = async (kickoff: string) =>
  (await sql<{ id: string }>(`insert into fixtures (source_id, league, home_team, away_team, kickoff) values ('f' || random(), 'NPFL', 'Enyimba', 'Remo Stars', ${kickoff}) returning id`))[0]!.id;
const person = async (handle: string) => (await createUser({ handle })).id;
const texts = (r: { body: any }) => r.body.items.map((m: any) => m.text);

test('a match gets one chat, made by whoever asks first, and it closes after the game', async () => {
  const [ada, obi] = [await person('ada'), await person('obi')];
  const match = await newFixture(`now() + interval '3 hours'`);
  await withServer(async (call) => {
    assert.deepEqual((await call('GET', '/rooms', ada)).body.suggested.map((m: any) => m.id), [match]);
    assert.equal((await call('POST', `/matches/${match}/room`)).status, 401);
    const made = await Promise.all([ada, obi].map((u) => call('POST', `/matches/${match}/room`, u)));
    assert.equal(made[0]!.body.id, made[1]!.body.id);
    const id = made[0]!.body.id;
    const list = (await call('GET', '/rooms', ada)).body;
    assert.deepEqual([list.items.find((r: any) => r.id === id).match.homeTeam, list.suggested], ['Enyimba', []]);
    const room = (await call('GET', `/rooms/${id}`, ada)).body;
    assert.deepEqual([room.match.awayTeam, room.over, room.needsName, room.canShareSlips], ['Remo Stars', false, false, false]);

    await sql(`update rooms set closes_at = now() - interval '1 minute' where id = $1`, [id]);
    assert.equal((await call('POST', `/rooms/${id}/messages`, ada, { text: 'late' })).body.code, 'room_closed');
    const old = await newFixture(`now() - interval '5 hours'`);
    assert.equal((await call('POST', `/matches/${old}/room`, ada)).body.code, 'room_closed');
  });
});

test('chatting needs a name, so nobody is just "Member"', async () => {
  const id = (await createUser()).id;
  const room = await newRoom();
  await withServer(async (call) => {
    assert.equal((await call('GET', `/rooms/${room}`, id)).body.needsName, true);
    assert.equal((await call('POST', `/rooms/${room}/messages`, id, { text: 'hi' })).body.code, 'name_required');
    assert.equal((await call('PATCH', '/me', id, { handle: 'newbie' })).status, 200);
    assert.equal((await call('POST', `/rooms/${room}/messages`, id, { text: 'hi' })).status, 201);
  });
});

test('replies quote the message, tell its author once, and lose the quote when it is deleted', async () => {
  const [ada, obi] = [await person('ada'), await person('obi')];
  const room = await newRoom();
  await withServer(async (call) => {
    const first = (await call('POST', `/rooms/${room}/messages`, ada, { text: 'Enyimba to win' })).body.id;
    await call('POST', `/rooms/${room}/messages`, obi, { text: 'No chance', replyToId: first });
    const seen = (await call('GET', `/rooms/${room}/messages`, ada)).body.items;
    assert.deepEqual(seen.map((m: any) => [m.author, m.mine]), [['@ada', true], ['@obi', false]]);
    assert.deepEqual(seen[1].replyTo, { author: '@ada', text: 'Enyimba to win' });
    const told = await sql('select user_id, title from notifications');
    assert.deepEqual(told, [{ user_id: ada, title: '@obi replied' }]);

    assert.equal((await call('DELETE', `/rooms/messages/${first}`, obi)).status, 403);
    assert.equal((await call('DELETE', `/rooms/messages/${first}`, ada)).status, 204);
    const after = (await call('GET', `/rooms/${room}/messages`, obi)).body.items;
    assert.deepEqual([after.length, after[0].replyTo], [1, { gone: true }]);
    assert.equal((await sql('select 1 from room_message_removals')).length, 1, 'open screens are told to drop it');
    const other = (await sql<{ id: string }>(`insert into rooms (kind, key, title) values ('club', 'y', 'Y') returning id`))[0]!.id;
    assert.equal((await call('POST', `/rooms/${other}/messages`, ada, { text: 'x', replyToId: after[0].id })).status, 404);
  });
});

test('an agree can be taken back, counts once, and never comes from the author', async () => {
  const [ada, obi] = [await person('ada'), await person('obi')];
  const room = await newRoom();
  await withServer(async (call) => {
    const id = (await call('POST', `/rooms/${room}/messages`, ada, { text: 'Over 2.5' })).body.id;
    const agree = async (as: string, on: boolean) => (await call('POST', `/rooms/messages/${id}/agree`, as, { on })).body.agreeCount;
    assert.equal((await call('POST', `/rooms/messages/${id}/agree`, ada, { on: true })).status, 400);
    assert.deepEqual([await agree(obi, true), await agree(obi, true)], [1, 1]);
    assert.equal((await call('GET', `/rooms/${room}/messages`, obi)).body.items[0].agreed, true);
    assert.equal(await agree(obi, false), 0);
  });
});

test('blocking hides someone everywhere for the blocker only, and reporting hides that message', async () => {
  const [ada, obi, kc] = [await person('ada'), await person('obi'), await person('kachi')];
  const room = await newRoom();
  await withServer(async (call) => {
    const rude = (await call('POST', `/rooms/${room}/messages`, obi, { text: 'rude' })).body.id;
    const fine = (await call('POST', `/rooms/${room}/messages`, ada, { text: 'fine' })).body.id;
    const spam = (await call('POST', `/rooms/${room}/messages`, kc, { text: 'spam' })).body.id;
    assert.equal((await call('POST', `/rooms/messages/${fine}/block`, ada)).status, 400);
    assert.equal((await call('POST', `/rooms/messages/${fine}/report`, ada)).status, 400);
    await call('POST', `/rooms/messages/${rude}/block`, ada);
    await call('POST', `/rooms/messages/${spam}/report`, ada);
    assert.deepEqual(texts(await call('GET', `/rooms/${room}/messages`, ada)), ['fine']);
    assert.deepEqual(texts(await call('GET', `/rooms/${room}/messages`, kc)), ['rude', 'fine', 'spam']);
    await call('POST', `/rooms/${room}/messages`, obi, { text: 'reply', replyToId: fine });
    assert.equal((await sql('select 1 from notifications where user_id = $1', [ada])).length, 0, 'blocked people cannot ping you');
    await call('DELETE', '/me/blocks', ada);
    assert.deepEqual(texts(await call('GET', `/rooms/${room}/messages`, ada)), ['rude', 'fine', 'reply']);
  });
});

test('shared slips show the bet, except subscriber-only ones, and their note follows the room rules', async () => {
  const tipster = (await createUser({ handle: 'tips', role: 'tipster', id_verified: true })).id;
  const fan = await person('fan');
  const room = await newRoom();
  const legs = JSON.stringify([{ homeTeam: 'A', awayTeam: 'B', market: '1X2', selection: 'Home', odds: 2 }]);
  const pick = async (visibility: string) =>
    (await sql<{ id: string }>(
      `insert into picks (tipster_id, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt, visibility)
       values ($1, $2, 2, 1, now(), now() + interval '5 hours', $3, 's', $3) returning id`, [tipster, legs, visibility]))[0]!.id;
  const [open, vip] = [await pick('public'), await pick('vip')];
  await withServer(async (call) => {
    assert.equal((await call('GET', '/rooms/shareable-slips', tipster)).body.items.length, 2);
    assert.equal((await call('POST', `/rooms/${room}/messages`, fan, { pickId: open })).status, 403);
    assert.equal((await call('POST', `/rooms/${room}/messages`, tipster, { pickId: open, text: 'call 08012345678 now' })).status, 400);
    for (const pickId of [open, vip]) assert.equal((await call('POST', `/rooms/${room}/messages`, tipster, { pickId })).status, 201);
    const [a, b] = (await call('GET', `/rooms/${room}/messages`, fan)).body.items;
    assert.deepEqual([a.slip.firstLeg.homeTeam, a.slip.odds, a.slip.locked, a.tipsterId], ['A', 2, false, tipster]);
    assert.deepEqual([b.slip.firstLeg, b.slip.locked], [null, true]);
  });
});
