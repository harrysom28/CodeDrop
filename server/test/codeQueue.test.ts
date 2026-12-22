import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ResolverUnavailableError, SlipUnreadableError } from '../src/core/bookies/types.js';
import type { Bookie, Slip } from '../src/core/types.js';
import { supabaseSpottedStore } from '../src/db.js';
import { claimVerifyLine } from '../src/services/claim.js';
import { createDecoder, purgeFoundCodes, QUEUE, saveFoundCodes, type DecoderResolver } from '../src/services/codeQueue.js';
import type { FoundCode } from '../src/services/ingest.js';
import { sweepChannel, type ChannelMessage, type MessageReader } from '../src/telegram/sweep.js';
import { clearDb, createUser, sql, sqlAs, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const MIN = 60_000;
const HOUR = 60 * MIN;

function found(code: string, over: Partial<FoundCode> = {}): FoundCode {
  return { source: 'telegram', channel: '@tips', messageId: '1', postedAt: new Date(), code, bookie: 'sportybet', ...over };
}

function slip(code: string, kickoff = new Date(Date.now() + 5 * HOUR)): Slip {
  return {
    bookie: 'sportybet',
    code,
    legs: [{ eventId: `fx:${code}`, homeTeam: code, awayTeam: 'B', market: '1X2', selection: 'Home', odds: 2, kickoff }],
  };
}

/** A decoder whose bookie can be switched off, with a clock the test moves. */
function setup(supported: Bookie[] = ['sportybet']) {
  const state = { down: false, at: Date.now() + 1000, asked: [] as string[], answer: (code: string): Slip | null => slip(code) };
  const resolver: DecoderResolver = {
    supported: () => supported,
    async resolve(code) {
      state.asked.push(code);
      if (state.down) throw new ResolverUnavailableError('sportybet', 'HTTP 403');
      return state.answer(code);
    },
  };
  const run = createDecoder({ resolver, store: supabaseSpottedStore(), now: () => new Date(state.at) });
  return { state, run };
}

const row = async (code: string) => (await sql('select * from found_codes where code = $1', [code]))[0]!;

test('a code saved during an outage is decoded once the bookie is back', async () => {
  const { state, run } = setup();
  await saveFoundCodes([found('AAA111')]);
  state.down = true;
  assert.deepEqual(await run(), { retry: 1 });
  assert.equal((await row('AAA111')).status, 'pending');
  assert.match((await row('AAA111')).last_error, /403/);

  assert.deepEqual(await run(), {}, 'waits before asking again');
  state.down = false;
  state.at += 3 * MIN;
  assert.deepEqual(await run(), { new: 1 });
  assert.equal((await sql('select code from spotted_slips'))[0]!.code, 'AAA111');
  assert.equal((await row('AAA111')).last_error, null);
});

test('stops asking a bookie that is down instead of hammering it', async () => {
  const { state, run } = setup();
  await saveFoundCodes(Array.from({ length: 10 }, (_, i) => found(`DOWN0${i}`)));
  state.down = true;
  await run();
  assert.equal(state.asked.length, QUEUE.downAfter);
  state.at += 10 * MIN;
  await run();
  assert.equal(state.asked.length, QUEUE.downAfter, 'still paused');

  state.down = false;
  state.at += 10 * MIN;
  assert.deepEqual(await run(), { new: 10 }, 'nothing was lost');
});

test('codes for a bookie we cannot decode yet wait for support, without blocking others', async () => {
  await saveFoundCodes([found('66KF7XZ', { bookie: 'bet9ja' }), found('AAA111')]);
  assert.deepEqual(await setup().run(), { new: 1 });
  assert.equal((await row('66KF7XZ')).status, 'pending');
  assert.deepEqual(await setup(['sportybet', 'bet9ja']).run(), { new: 1 });
});

test('gives up on old codes, and never pays twice for a slip it cannot read', async () => {
  const { state, run } = setup();
  await saveFoundCodes([found('OLD111', { postedAt: new Date(Date.now() - 25 * HOUR) }), found('ODD111'), found('GONE11')]);
  state.answer = (code) => {
    if (code === 'ODD111') throw new SlipUnreadableError('sportybet', 'unusable selection');
    return null;
  };
  assert.deepEqual(await run(), { expired: 1, unreadable: 1, not_found: 1 });
  state.at += 2 * HOUR;
  assert.deepEqual(await run(), {});
  assert.deepEqual(state.asked.sort(), ['GONE11', 'ODD111']);
});

test('decoding late still judges the code by when it was posted', async () => {
  const { state, run } = setup();
  const kickoff = new Date(Date.now() - HOUR);
  await saveFoundCodes([
    found('EARLY1', { postedAt: new Date(kickoff.getTime() - HOUR) }),
    found('LATE11', { postedAt: new Date(kickoff.getTime() + MIN) }),
  ]);
  state.answer = (code) => slip(code, kickoff);
  assert.deepEqual(await run(), { new: 1, late: 1 });
});

test('a repost keeps the first sighting; old finished rows are purged, waiting ones are not', async () => {
  assert.equal(await saveFoundCodes([found('AAA111', { messageId: '1' })]), 1);
  assert.equal(await saveFoundCodes([found('AAA111', { messageId: '2' }), found('BBB222')]), 1);
  assert.equal((await row('AAA111')).message_id, '1');

  await sql(`update found_codes set created_at = now() - interval '15 days'`);
  await sql(`update found_codes set status = 'new' where code = 'AAA111'`);
  await purgeFoundCodes();
  assert.deepEqual((await sql('select code from found_codes')).map((r) => r.code), ['BBB222']);
});

test('public clients cannot read waiting codes', async () => {
  await assert.rejects(sqlAs('anon', 'select * from found_codes'), /permission denied/);
});

// ── Catching up ──────────────────────────────────────────────────────

function channelOf(messages: ChannelMessage[]): MessageReader {
  return {
    async *iterMessages(_channel, { limit, minId = 0 }) {
      yield* [...messages].sort((a, b) => b.id - a.id).filter((m) => m.id > minId).slice(0, limit);
    },
  };
}
const ago = (ms: number) => Math.floor((Date.now() - ms) / 1000);
async function addChannel(last: number | null = null) {
  const [c] = await sql(`insert into channels (username, last_message_id) values ('tips', $1) returning id`, [last]);
  return { id: String(c!.id), username: 'tips', lastMessageId: last };
}
const bookmark = async () => Number((await sql('select last_message_id from channels'))[0]!.last_message_id);

test('after downtime, reads every missed post once and moves the bookmark', async () => {
  const ch = await addChannel(10);
  const reader = channelOf([
    { id: 10, date: ago(5 * HOUR), message: 'Code: SEEN10' },
    { id: 11, date: ago(4 * HOUR), message: 'Sportybet code: AAA111' },
    { id: 12, date: ago(3 * HOUR) },
    { id: 13, date: ago(2 * HOUR), message: 'Again! Sportybet code: AAA111\nBet9ja code: 66KF7XZ' },
  ]);
  assert.deepEqual(await sweepChannel(reader, ch), { posts: 3, codes: 2, truncated: false });
  assert.equal((await row('AAA111')).message_id, '11', 'first post gets the credit');
  assert.equal(await bookmark(), 13);
  assert.deepEqual(await sweepChannel(reader, { ...ch, lastMessageId: 13 }), { posts: 0, codes: 0, truncated: false });
});

test('a new channel starts with the last day only', async () => {
  const reader = channelOf([
    { id: 1, date: ago(30 * HOUR), message: 'Code: OLD111' },
    { id: 2, date: ago(HOUR), message: 'Code: AAA111' },
  ]);
  assert.equal((await sweepChannel(reader, await addChannel())).codes, 1);
  assert.equal(await bookmark(), 2);
});

test('the bookmark stays put when saving fails, so nothing is skipped', async () => {
  const ch = await addChannel(1);
  const reader = channelOf([{ id: 2, date: ago(HOUR), message: 'Code: AAA111' }]);
  await sql('alter table found_codes rename to found_codes_x');
  await assert.rejects(sweepChannel(reader, ch));
  await sql('alter table found_codes_x rename to found_codes');
  assert.equal(await bookmark(), 1);
  assert.equal((await sweepChannel(reader, ch)).codes, 1);
});

test('an edited post counts from the edit, but a reaction is not an edit', async () => {
  const posted = ago(3 * HOUR);
  const edited = ago(HOUR);
  await sweepChannel(
    channelOf([
      { id: 1, date: posted, editDate: edited, message: 'Code: EDIT11' },
      { id: 2, date: posted, editDate: edited, editHide: true, message: 'Code: REACT1' },
    ]),
    await addChannel(),
  );
  assert.equal(new Date((await row('EDIT11')).posted_at).getTime(), edited * 1000);
  assert.equal(new Date((await row('REACT1')).posted_at).getTime(), posted * 1000);
});

test('a claim posted while the listener was offline still completes', async () => {
  const user = await createUser();
  const ch = await addChannel();
  const token = 'A1B2C3D4';
  await sql('update channels set claim_requested_by = $1, claim_token = $2', [user.id, token]);
  await sweepChannel(channelOf([{ id: 1, date: ago(HOUR), message: claimVerifyLine(token) }]), ch);
  assert.equal((await sql('select claimed_by from channels'))[0]!.claimed_by, user.id);
  assert.equal((await sql('select 1 from notifications')).length, 1);
});
