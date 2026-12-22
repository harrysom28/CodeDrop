import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { claimVerifyLine, completeClaim, extractClaimToken, startChannelClaim } from '../src/services/claim.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

test('extractClaimToken finds the verify line', () => {
  assert.equal(extractClaimToken('hello\ncodedrop-verify K7Q2\n'), 'K7Q2');
  assert.equal(extractClaimToken('nope'), undefined);
});

test('claim start issues a one-time token and completeClaim links the user', async () => {
  const user = await createUser({ email: 'claimer@example.com', handle: 'claimer' });
  await sql(`insert into channels (source, username) values ('telegram', 'besttipsng')`);

  const started = await startChannelClaim('besttipsng', user.id);
  assert.match(started.verifyLine, /^codedrop-verify [A-Z0-9]{4}$/);
  assert.equal(started.verifyLine, claimVerifyLine(started.token));

  const [pending] = await sql(`select * from channels where username = 'besttipsng'`);
  assert.equal(pending!.claim_token, started.token);
  assert.equal(pending!.claim_requested_by, user.id);

  const done = await completeClaim('besttipsng', `Please verify\n${started.verifyLine}`);
  assert.deepEqual(done, { claimed: true, userId: user.id });

  const [claimed] = await sql(`select * from channels where username = 'besttipsng'`);
  assert.equal(claimed!.claimed_by, user.id);
  assert.equal(claimed!.claim_token, null);
});
