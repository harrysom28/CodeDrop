import cron from 'node-cron';
import pino from 'pino';
import { config } from './config.js';
import { connectDb, supabaseSpottedStore } from './db.js';
import { runAnchoring } from './jobs/anchor.js';
import { refreshMatches, settleMatches } from './jobs/matches.js';
import { runSettlement } from './jobs/settle.js';
import { purgeDeletedLogins } from './services/account.js';
import { createDecoder, purgeFoundCodes } from './services/codeQueue.js';
import { snapshotOpenPickOdds } from './services/oddsSnapshots.js';
import { apiFootballFeed } from './services/results/matchFeed.js';
import { buildResultsProvider } from './services/results/index.js';
import { buildRegistry } from './services/resolvers.js';
import { settleEscrowMonth } from './services/subscriptions.js';
import { getSupabase, unwrap } from './supabase.js';

/**
 * Background worker: decodes saved codes continuously, settles every 10 minutes, and takes closing odds if enabled.
 * Includes overlap guards so slow runs never stack concurrently.
 */
const log = pino({ name: 'worker' });

await connectDb();
const provider = buildResultsProvider();
const registry = buildRegistry();
log.info({ auth: config.AUTH_MODE, hasResults: !!config.API_FOOTBALL_KEY, backend: 'supabase' }, 'worker starting');

const running = new Set<string>();
function guarded(name: string, fn: () => Promise<void>) {
  if (running.has(name)) {
    log.warn({ job: name }, 'skipping overlapping run');
    return;
  }
  running.add(name);
  void fn()
    .catch((err) => log.error({ err, job: name }, `${name} failed`))
    .finally(() => running.delete(name));
}

cron.schedule('*/10 * * * *', () =>
  guarded('settlement', async () => {
    const out = await runSettlement(provider);
    if (out.failed) log.error(out, 'settlement finished with failures');
    else log.info(out, 'settlement');
  }),
);

if (config.ODDS_SNAPSHOTS_ENABLED) {
  cron.schedule('*/15 * * * *', () =>
    guarded('odds_snapshots', async () => {
      const snapped = await snapshotOpenPickOdds(registry);
      log.info({ snapped }, 'odds snapshots');
    }),
  );
}

cron.schedule('*/10 * * * *', () =>
  guarded('anchoring', async () => {
    const out = await runAnchoring();
    log.info(out, 'anchoring');
  }),
);

if (config.API_FOOTBALL_KEY) {
  const feed = apiFootballFeed({ apiKey: config.API_FOOTBALL_KEY, leagues: config.MATCH_LEAGUES });
  const refresh = () =>
    guarded('matches', async () => {
      const out = await refreshMatches(feed);
      if (out.failed) log.error(out, 'some leagues could not be refreshed');
      else log.info(out, 'matches refreshed');
    });
  refresh();
  cron.schedule('15 */3 * * *', refresh);
  cron.schedule('5-59/10 * * * *', () =>
    guarded('match_results', async () => {
      const out = await settleMatches(feed);
      if (out.failed) log.error(out, 'match settlement finished with failures');
      else log.info(out, 'match settlement');
    }),
  );
}

cron.schedule('40 * * * *', () => guarded('found_codes_purge', () => purgeFoundCodes()));

cron.schedule('20 * * * *', () =>
  guarded('deleted_logins', async () => {
    const out = await purgeDeletedLogins();
    if (out.failed) log.error(out, 'some deleted logins could not be removed');
    else if (out.removed) log.info(out, 'deleted logins removed');
  }),
);

cron.schedule('5 0 * * *', () =>
  guarded('escrow', async () => {
    const due = unwrap(
      await getSupabase()
        .from('subscriptions')
        .select('id')
        .eq('status', 'escrow')
        .lte('period_end', new Date().toISOString())
        .limit(200),
      'escrow due load',
    );
    for (const sub of due ?? []) {
      try {
        const out = await settleEscrowMonth(String(sub.id));
        log.info({ subId: sub.id, ...out }, 'escrow settled');
      } catch (err) {
        log.error({ err, subId: sub.id }, 'escrow settle failed');
      }
    }
  }),
);

const decode = createDecoder({ resolver: registry, store: supabaseSpottedStore() });
/** Not a cron job: a slow batch simply delays the next one. */
async function decodeLoop() {
  try {
    const out = await decode();
    if (Object.keys(out).length) log.info(out, 'codes decoded');
  } catch (err) {
    log.error({ err }, 'decoding failed');
  }
  setTimeout(() => void decodeLoop(), 15_000);
}
void decodeLoop();

log.info('cron schedules armed');
