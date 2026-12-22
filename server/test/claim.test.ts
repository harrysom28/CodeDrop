import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { supabaseSpottedStore } from '../src/db.js';
import { CLAIM_TTL_MS, claimVerifyLine, completeClaim, extractClaimToken, startChannelClaim } from '../src/services/claim.js';
import { saveFoundCodes } from '../src/services/codeQueue.js';
import type { Sighting } from '../src/services/ingest.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const addChannel = (username: string) => sql(`insert into channels (username) values ($1)`, [username]);
const owner = async (username: string) => (await sql('select claimed_by from channels where username = $1', [username]))[0]!.claimed_by;

test('extractClaimToken finds the verify line', () => {
  assert.equal(extractClaimToken('hello\ncodedrop-verify K7Q2ABCD2345\n'), 'K7Q2ABCD2345');
  assert.equal(extractClaimToken('codedrop-verify K7Q2'), undefined, 'guessable short tokens are not accepted');
  assert.equal(extractClaimToken('nope'), undefined);
});

test('claiming links the channel; the token is stored hashed and works once', async () => {
  const user = await createUser({ handle: 'claimer' });
  await addChannel('besttipsng');
  const started = await startChannelClaim('besttipsng', user.id);
  assert.match(started.verifyLine, /^codedrop-verify [A-Z0-9]{12}$/);
  assert.equal(started.verifyLine, claimVerifyLine(started.token));
  const stored = JSON.stringify([await sql('select * from channel_claims'), await sql('select * from channels')]);
  assert.doesNotMatch(stored, new RegExp(started.token, 'i'));

  assert.deepEqual(await completeClaim('besttipsng', `Please verify\n${started.verifyLine}`), { claimed: true, userId: user.id });
  assert.equal(await owner('besttipsng'), user.id);

  // Even if the channel is released, the public line can't be replayed.
  assert.deepEqual(await completeClaim('besttipsng', started.verifyLine), { claimed: false });
  await sql('update channels set claimed_by = null');
  assert.deepEqual(await completeClaim('besttipsng', started.verifyLine), { claimed: false });
  assert.equal(await owner('besttipsng'), null);
});

test('a token expires, judged by when the line was posted', async () => {
  const user = await createUser({});
  await addChannel('tips');
  const t0 = new Date(Date.now() - 3 * CLAIM_TTL_MS);
  const { verifyLine } = await startChannelClaim('tips', user.id, t0);
  const at = (ms: number) => new Date(t0.getTime() + ms);
  assert.equal((await completeClaim('tips', verifyLine, at(CLAIM_TTL_MS + 1000))).claimed, false);
  assert.equal((await completeClaim('tips', verifyLine, at(-3600_000))).claimed, false, 'posted before the claim began');
  assert.equal((await completeClaim('tips', verifyLine, at(CLAIM_TTL_MS - 1000))).claimed, true, 'we were offline, but it was in time');
});

test('a token only works in its own channel, and starting again replaces it', async () => {
  const user = await createUser({});
  await addChannel('one');
  await addChannel('two');
  const first = await startChannelClaim('one', user.id);
  assert.equal((await completeClaim('two', first.verifyLine)).claimed, false);
  const second = await startChannelClaim('one', user.id);
  assert.equal((await completeClaim('one', first.verifyLine)).claimed, false);
  assert.equal((await completeClaim('one', second.verifyLine)).claimed, true);
});

test("someone else starting a claim can't cancel the owner's", async () => {
  const [a, b] = [await createUser({}), await createUser({})];
  await addChannel('tips');
  const mine = await startChannelClaim('tips', a.id);
  const theirs = await startChannelClaim('tips', b.id);
  assert.deepEqual(await completeClaim('tips', mine.verifyLine), { claimed: true, userId: a.id });
  assert.equal((await completeClaim('tips', theirs.verifyLine)).claimed, false);
  await assert.rejects(startChannelClaim('tips', b.id), /already claimed/);
});

// ── Opt-out ──────────────────────────────────────────────────────────

const kickoff = new Date(Date.now() + 5 * 3600_000);
const sighting = (channel: string, code: string, minsAgo: number): Sighting => ({
  source: 'telegram', channel, messageId: '1', postedAt: new Date(Date.now() - minsAgo * 60_000), bookie: 'sportybet', code,
});
async function spot(slipKey: string, first: Sighting, ...others: Sighting[]) {
  const store = supabaseSpottedStore();
  await store.create({
    slipKey,
    slip: {
      bookie: first.bookie,
      code: first.code,
      legs: [{ eventId: slipKey, homeTeam: 'A', awayTeam: 'B', market: '1X2', selection: 'Home', odds: 2, kickoff }],
    },
    totalOdds: 2,
    firstKickoff: kickoff,
    firstSighting: first,
    sightings: [first],
  });
  for (const o of others) await store.addSighting(slipKey, o);
}

async function call(method: string, path: string, userId?: string) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: userId ? { 'x-user-id': userId } : {},
    });
    const text = await res.text();
    return { status: res.status, text };
  } finally {
    server.close();
  }
}

test('only the proven owner can opt a channel out; starting a claim is not enough', async () => {
  const [real, attacker] = [await createUser({}), await createUser({})];
  await addChannel('tips');
  await startChannelClaim('tips', attacker.id);
  assert.equal((await call('POST', '/channels/tips/opt-out')).status, 401);
  assert.equal((await call('POST', '/channels/tips/opt-out', attacker.id)).status, 403);
  await completeClaim('tips', (await startChannelClaim('tips', real.id)).verifyLine);
  assert.equal((await call('POST', '/channels/tips/opt-out', attacker.id)).status, 403);
  assert.equal((await call('POST', '/channels/tips/opt-out', real.id)).status, 204);
});

test('an opt-out removes the channel from the feed, winners and records, and keeps it out', async () => {
  await addChannel('gone');
  await addChannel('stays');
  await spot('only-gone', sighting('@gone', 'GONE11', 60));
  await spot('shared', sighting('@gone', 'GONE22', 60), sighting('@stays', 'STAY22', 30));
  await spot('won', sighting('@gone', 'GONE33', 60), sighting('@stays', 'STAY33', 30));
  await sql(`update spotted_slips set result = 'won', settled_at = now() where slip_key = 'won'`);
  await saveFoundCodes([sighting('@gone', 'GONE44', 5), sighting('@stays', 'STAY44', 5)]);

  // Set straight in the database, as support might: the rule still holds.
  await sql(`update channels set opted_out = true where username = 'gone'`);

  const slips = await sql('select slip_key, code, first_sighting from spotted_slips order by slip_key');
  assert.deepEqual(slips.map((s) => [s.slip_key, s.code, s.first_sighting.channel]), [['shared', 'STAY22', '@stays'], ['won', 'STAY33', '@stays']]);
  const winners = await call('GET', '/feed/winners');
  assert.match(winners.text, /STAY33/);
  assert.doesNotMatch(winners.text, /gone/i);
  assert.doesNotMatch(JSON.stringify([slips, await sql('select * from spotted_sightings')]), /gone/i);
  assert.equal(Number((await sql(`select settled from channel_totals('@gone')`))[0]!.settled), 0);

  // Anything still in flight from the channel is refused.
  await saveFoundCodes([sighting('@gone', 'GONE55', 1)]);
  await assert.rejects(spot('late', sighting('@gone', 'GONE66', 1)));
  await supabaseSpottedStore().addSighting('shared', sighting('@gone', 'GONE77', 1));
  assert.deepEqual((await sql('select code from found_codes')).map((r) => r.code), ['STAY44']);
  assert.doesNotMatch(JSON.stringify([await sql('select * from spotted_sightings'), await sql('select * from spotted_slips')]), /gone/i);
  await assert.rejects(startChannelClaim('gone', (await createUser({})).id), /opted out/);
});
