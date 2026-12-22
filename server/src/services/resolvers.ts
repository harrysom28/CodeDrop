import { config } from '../config.js';
import { supabaseSlipCache } from '../db.js';
import { ResolverRegistry, type SlipCache } from '../core/bookies/registry.js';
import { sportyBetResolver, DEFAULT_SPORTYBET_SHARE_URL } from '../core/bookies/sportybet.js';
import { stubBookieResolver } from '../core/bookies/stub.js';
import { manageBetCodesResolvers } from '../core/bookies/managebetcodes.js';
import { BOOKIES, type Bookie } from '../core/types.js';
import type { CodeResolver, FetchLike } from '../core/bookies/types.js';

const fetchFn: FetchLike = (url, init) => fetch(url, init);

/**
 * Which bookies we can decode, and how. Order matters: for each bookie the first source is tried
 * first, then the next if it's down or doesn't know the code.
 *
 * - SportyBet's own site (free, unofficial) when listed in ENABLED_BOOKIES.
 * - Unverified direct lookups for other bookies only when ENABLED_BOOKIES lists them AND a URL is set.
 * - Manage Bet Codes for every bookie in BOOKIES when MBC_API_KEY is set (paid, ≈₦1 per new code).
 */
export function buildRegistry(cache: SlipCache = supabaseSlipCache()) {
  const enabled = new Set(config.ENABLED_BOOKIES);
  const resolvers: CodeResolver[] = [];

  if (enabled.has('sportybet')) {
    resolvers.push(sportyBetResolver(fetchFn, config.SPORTYBET_SHARE_URL ?? DEFAULT_SPORTYBET_SHARE_URL));
  }

  const stubs: Array<{ bookie: Bookie; url?: string }> = [
    { bookie: 'bet9ja', url: config.BET9JA_SHARE_URL },
    { bookie: 'betking', url: config.BETKING_SHARE_URL },
    { bookie: 'msport', url: config.MSPORT_SHARE_URL },
  ];
  for (const s of stubs) {
    if (!enabled.has(s.bookie) || !s.url) continue;
    resolvers.push(stubBookieResolver({ bookie: s.bookie, urlTemplate: s.url, fetchFn }));
  }

  if (config.MBC_API_KEY) {
    resolvers.push(
      ...manageBetCodesResolvers(BOOKIES, {
        apiKey: config.MBC_API_KEY,
        fetchFn,
        baseUrl: config.MBC_BASE_URL,
        offsetMinutes: config.MBC_TIME_OFFSET_MINUTES,
        minIntervalMs: config.MBC_MIN_INTERVAL_MS,
      }),
    );
  }

  // The per-resolver interval protects bookie sites; Manage Bet Codes has its own shared throttle.
  return new ResolverRegistry(resolvers, cache, { minIntervalMs: config.BOOKIE_MIN_INTERVAL_MS });
}
