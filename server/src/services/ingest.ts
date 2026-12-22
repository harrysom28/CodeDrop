import { slipKey } from '../core/commit.js';
import { extractCodes } from '../core/extractCodes.js';
import { lockedBeforeKickoff, totalOdds } from '../core/settlement.js';
import type { Slip } from '../core/types.js';
import { ResolverUnavailableError, SlipUnreadableError } from '../core/bookies/types.js';

/**
 * Turns a public post (Telegram channel, X) into "Spotted" slips for the feed.
 *
 * Rules:
 * - every code is resolved through the bookie registry (cached + rate-limited)
 * - a code only counts if it was posted BEFORE the first leg kicks off
 * - identical slips posted in many channels merge into one, credited to whoever posted first
 *   (by post time, worked out in the database, since codes can be decoded out of order);
 *   every channel that posted it before kickoff still gets it on its private record
 */

export type PostSource = 'telegram' | 'x';

export interface IncomingPost {
  source: PostSource;
  channel: string; // @username
  messageId: string;
  url?: string;
  postedAt: Date;
  text: string;
}

export interface Sighting {
  source: PostSource;
  channel: string;
  messageId: string;
  url?: string;
  postedAt: Date;
  bookie: Slip['bookie'];
  code: string;
}

export interface SpottedRecord {
  slipKey: string;
  slip: Slip;
  totalOdds: number;
  firstKickoff: Date;
  firstSighting: Sighting;
  sightings: Sighting[];
}

export interface SpottedStore {
  findBySlipKey(key: string): Promise<SpottedRecord | null>;
  create(rec: SpottedRecord): Promise<void>;
  addSighting(key: string, s: Sighting): Promise<void>;
}

export interface Resolver {
  resolve(code: string, bookie: Slip['bookie'] | 'unknown'): Promise<Slip | null>;
}

export type DecodeOutcome =
  | { status: 'new' | 'duplicate'; detail?: undefined }
  /** `withdrawn`: edited out of the post before the games started. */
  | { status: 'late' | 'not_found' | 'withdrawn'; detail?: undefined }
  /** `unreadable`: the bookie answered but we can't track the slip, so asking again won't help. */
  | { status: 'unreadable' | 'resolver_down'; detail: string };

/** One code seen in one post, ready to be saved and decoded. */
export interface FoundCode extends Omit<IncomingPost, 'text'> {
  code: string;
  bookie: Slip['bookie'] | 'unknown';
  /** When the channel edited the code out of its post, if it did. */
  withdrawnAt?: Date;
}

export function foundCodes(post: IncomingPost): FoundCode[] {
  const { text, ...where } = post;
  return extractCodes(text, post.channel).map(({ code, bookie }) => ({ ...where, code, bookie }));
}

/** Decodes one saved code and adds it to the Spotted slips. Safe to repeat. */
export async function decodeFound(
  found: FoundCode,
  deps: { resolver: Resolver; store: SpottedStore },
): Promise<DecodeOutcome> {
  let slip: Slip | null;
  try {
    slip = await deps.resolver.resolve(found.code, found.bookie);
  } catch (err) {
    if (err instanceof SlipUnreadableError) return { status: 'unreadable', detail: err.message };
    if (err instanceof ResolverUnavailableError) return { status: 'resolver_down', detail: err.message };
    throw err;
  }
  if (!slip || slip.legs.length === 0) return { status: 'not_found' };
  if (!lockedBeforeKickoff(found.postedAt, slip.legs)) return { status: 'late' };
  if (found.withdrawnAt && lockedBeforeKickoff(found.withdrawnAt, slip.legs)) return { status: 'withdrawn' };

  const key = slipKey(slip.legs);
  const { withdrawnAt: _withdrawnAt, ...seen } = found;
  const sighting: Sighting = { ...seen, bookie: slip.bookie };

  const existing = await deps.store.findBySlipKey(key);
  if (existing) {
    const alreadyFromChannel = existing.sightings.some((s) => s.channel === found.channel);
    if (!alreadyFromChannel) await deps.store.addSighting(key, sighting);
    return { status: 'duplicate' };
  }

  await deps.store.create({
    slipKey: key,
    slip,
    totalOdds: totalOdds(slip.legs),
    firstKickoff: new Date(Math.min(...slip.legs.map((l) => l.kickoff.getTime()))),
    firstSighting: sighting,
    sightings: [sighting],
  });
  return { status: 'new' };
}

/** In-memory store, used by tests and local dry runs. */
export function memorySpottedStore(): SpottedStore & { all(): SpottedRecord[] } {
  const m = new Map<string, SpottedRecord>();
  return {
    async findBySlipKey(k) {
      return m.get(k) ?? null;
    },
    async create(r) {
      m.set(r.slipKey, r);
    },
    async addSighting(k, s) {
      m.get(k)?.sightings.push(s);
    },
    all: () => [...m.values()],
  };
}
