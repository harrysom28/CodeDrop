import type { Bookie, Slip } from '../types.js';
import { CodeNotFoundError, ResolverUnavailableError, type CodeResolver } from './types.js';
import { likelyBookies } from './guessBookie.js';

/**
 * Wraps the per-bookie resolvers with:
 * - a cache (a code's games never change, so each code is looked up once; its prices do, see `fresh`)
 * - a minimum interval between requests per resolver, so we don't hammer anyone and get blocked
 * - several sources per bookie (e.g. SportyBet's own site first, Manage Bet Codes as fallback)
 * - "unknown bookie" handling: try bookies in order of how likely the code shape is
 */

export interface SlipCache {
  get(bookie: Bookie, code: string): Promise<Slip | null | undefined>; // null = known-missing
  set(bookie: Bookie, code: string, slip: Slip | null): Promise<void>;
}

export function memoryCache(): SlipCache {
  const m = new Map<string, Slip | null>();
  return {
    async get(b, c) {
      return m.get(`${b}:${c}`);
    },
    async set(b, c, s) {
      m.set(`${b}:${c}`, s);
    },
  };
}

export interface RegistryOptions {
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class ResolverRegistry {
  private last = new Map<CodeResolver, number>();
  private chains = new Map<CodeResolver, Promise<unknown>>();
  private minInterval: number;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(
    private resolvers: CodeResolver[],
    private cache: SlipCache,
    opts: RegistryOptions = {},
  ) {
    this.minInterval = opts.minIntervalMs ?? 1500;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  supported(): Bookie[] {
    return [...new Set(this.resolvers.map((r) => r.bookie))];
  }

  /** `fresh` skips the cache to get today's prices. Each call may use up a paid lookup. */
  async resolve(code: string, bookie: Bookie | 'unknown', opts: { fresh?: boolean } = {}): Promise<Slip | null> {
    const bookies = bookie === 'unknown' ? likelyBookies(code, this.supported()) : [bookie];
    let lastError: unknown;

    for (const b of bookies) {
      const cached = opts.fresh ? undefined : await this.cache.get(b, code);
      if (cached) return cached;
      if (cached === null) continue; // already known not to exist on this bookie

      let notFound = 0;
      const sources = this.resolvers.filter((r) => r.bookie === b);
      for (const r of sources) {
        try {
          const slip = await this.run(r, code);
          if (!opts.fresh) await this.cache.set(b, code, slip);
          return slip;
        } catch (err) {
          if (err instanceof CodeNotFoundError) {
            notFound++;
            continue;
          }
          // One source down shouldn't stop us trying the next source or bookie.
          lastError = err instanceof ResolverUnavailableError ? err : new ResolverUnavailableError(b, (err as Error).message);
        }
      }
      // Only remember "missing" when every source for this bookie agreed.
      if (!opts.fresh && sources.length && notFound === sources.length) await this.cache.set(b, code, null);
    }
    if (lastError) throw lastError;
    return null;
  }

  /** Serialises requests per resolver so its rate limit holds under concurrency. */
  private run(r: CodeResolver, code: string): Promise<Slip> {
    const prev = this.chains.get(r) ?? Promise.resolve();
    const job = prev.then(async () => {
      const last = this.last.get(r);
      const wait = last === undefined ? 0 : last + this.minInterval - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last.set(r, this.now());
      return r.resolve(code);
    });
    this.chains.set(r, job.catch(() => undefined));
    return job;
  }
}
