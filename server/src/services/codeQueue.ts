import type { FoundCode } from './ingest.js';
import { decodeFound, type Resolver, type SpottedStore } from './ingest.js';
import type { Bookie } from '../core/types.js';
import { getSupabase, unwrap } from '../supabase.js';

/**
 * Codes are saved the moment they are seen and decoded separately, so neither a decoder outage nor a
 * restart loses one. The Telegram listener saves; the worker runs the decoder. Run one decoder only.
 */
export const QUEUE = {
  /** Waiting codes older than this are given up on, and older posts are not caught up. */
  maxAgeMs: 24 * 3600_000,
  /** Wait after each failed attempt; the last value repeats. */
  retryMs: [2, 5, 15, 30, 60].map((m) => m * 60_000),
  /** This many failures in a row for one bookie means its decoder is down, not one odd code. */
  downAfter: 3,
  /** Then leave that bookie alone, doubling up to the maximum while it stays down. */
  pauseMs: 15 * 60_000,
  maxPauseMs: 60 * 60_000,
  batch: 50,
  /** Finished rows are kept this long so a reposted code is recognised. */
  keepMs: 14 * 24 * 3600_000,
} as const;

/** Saves codes for decoding and returns how many were new. The first post of a code in a channel wins. */
export async function saveFoundCodes(found: FoundCode[]): Promise<number> {
  if (found.length === 0) return 0;
  await restoreWithdrawn(found);
  const rows = unwrap(
    await getSupabase()
      .from('found_codes')
      .upsert(
        found.map((f) => ({
          source: f.source,
          channel: f.channel,
          message_id: f.messageId,
          url: f.url ?? null,
          posted_at: f.postedAt.toISOString(),
          code: f.code,
          bookie: f.bookie,
        })),
        { onConflict: 'source,channel,code', ignoreDuplicates: true },
      )
      .select('id'),
    'found_codes save',
  );
  return rows?.length ?? 0;
}

/** A code the channel took out and has now posted again counts from the new post. */
async function restoreWithdrawn(found: FoundCode[]) {
  const sb = getSupabase();
  const withdrawn = unwrap(
    await sb
      .from('found_codes')
      .select('id, channel, code, withdrawn_at')
      .in('channel', [...new Set(found.map((f) => f.channel))])
      .in('code', found.map((f) => f.code))
      .gt('withdrawn_at', new Date(0).toISOString()),
    'found_codes withdrawn',
  );
  for (const row of withdrawn ?? []) {
    const f = found.find((x) => x.channel === row.channel && x.code === row.code);
    if (!f || f.postedAt <= new Date(String(row.withdrawn_at))) continue;
    unwrap(
      await sb
        .from('found_codes')
        .update({ withdrawn_at: null, posted_at: f.postedAt.toISOString(), message_id: f.messageId, url: f.url ?? null })
        .eq('id', row.id),
      'found_codes restore',
    );
  }
}

/** Call when a post was edited: drops the codes it no longer holds, unless their games had started. */
export async function retireEditedCodes(post: Pick<FoundCode, 'source' | 'channel' | 'messageId'>, keep: string[], editedAt: Date) {
  unwrap(
    await getSupabase().rpc('retire_edited_codes', {
      p_source: post.source,
      p_channel: post.channel,
      p_message_id: post.messageId,
      p_keep: keep,
      p_edited_at: editedAt.toISOString(),
    }),
    'retire_edited_codes',
  );
}

export interface DecoderResolver extends Resolver {
  supported(): Bookie[];
}

export function createDecoder(deps: { resolver: DecoderResolver; store: SpottedStore; now?: () => Date }) {
  const now = deps.now ?? (() => new Date());
  const health = new Map<string, { fails: number; pause: number; until: number }>();

  /** Decodes what is due. Returns a count per outcome; `retry` counts codes put back in the queue. */
  return async function run(): Promise<Record<string, number>> {
    const sb = getSupabase();
    const counts: Record<string, number> = {};
    const count = (k: string, n = 1) => {
      if (n) counts[k] = (counts[k] ?? 0) + n;
    };

    const tooOld = new Date(now().getTime() - QUEUE.maxAgeMs).toISOString();
    const expired = unwrap(
      await sb.from('found_codes').update({ status: 'expired' }).eq('status', 'pending').lt('posted_at', tooOld).select('id'),
      'found_codes expire',
    );
    count('expired', expired?.length ?? 0);

    // Leave out bookies we can't decode or have paused, so their codes don't block the others.
    const usable = [...deps.resolver.supported(), 'unknown'].filter((b) => (health.get(b)?.until ?? 0) <= now().getTime());
    const due = unwrap(
      await sb
        .from('found_codes')
        .select('*')
        .eq('status', 'pending')
        .in('bookie', usable)
        .lte('next_attempt_at', now().toISOString())
        .order('next_attempt_at', { ascending: true })
        .limit(QUEUE.batch),
      'found_codes due',
    );

    for (const row of due ?? []) {
      const bookie = String(row.bookie);
      const h = health.get(bookie) ?? { fails: 0, pause: QUEUE.pauseMs, until: 0 };
      if (h.until > now().getTime()) continue; // paused during this run

      let patch: Record<string, unknown>;
      try {
        const out = await decodeFound(
          {
            source: row.source,
            channel: String(row.channel),
            messageId: String(row.message_id),
            url: row.url ?? undefined,
            postedAt: new Date(String(row.posted_at)),
            code: String(row.code),
            bookie: row.bookie,
            withdrawnAt: row.withdrawn_at ? new Date(String(row.withdrawn_at)) : undefined,
          },
          deps,
        );
        if (out.status === 'resolver_down') {
          patch = retry(Number(row.attempts), out.detail);
          h.fails++;
          if (h.fails >= QUEUE.downAfter) {
            h.until = now().getTime() + h.pause;
            h.pause = Math.min(h.pause * 2, QUEUE.maxPauseMs);
            h.fails = 0;
          }
          health.set(bookie, h);
          count('retry');
        } else if (out.status === 'withdrawn') {
          health.delete(bookie);
          count('withdrawn');
          unwrap(await sb.from('found_codes').delete().eq('id', row.id), 'found_codes withdraw');
          continue;
        } else {
          patch = { status: out.status, attempts: Number(row.attempts) + 1, last_error: out.detail ?? null };
          health.delete(bookie);
          count(out.status);
        }
      } catch (err) {
        // Our side failed (e.g. a database write). Says nothing about the bookie.
        patch = retry(Number(row.attempts), (err as Error).message);
        count('retry');
      }
      unwrap(await sb.from('found_codes').update(patch).eq('id', row.id), 'found_codes update');
    }
    return counts;
  };

  function retry(attempts: number, error?: string) {
    const wait = QUEUE.retryMs[Math.min(attempts, QUEUE.retryMs.length - 1)]!;
    return {
      attempts: attempts + 1,
      next_attempt_at: new Date(now().getTime() + wait).toISOString(),
      last_error: error?.slice(0, 300) ?? null,
    };
  }
}

/** Removes finished rows once they are no longer needed to recognise reposts. */
export async function purgeFoundCodes(now = new Date()): Promise<void> {
  unwrap(
    await getSupabase()
      .from('found_codes')
      .delete()
      .neq('status', 'pending')
      .lt('created_at', new Date(now.getTime() - QUEUE.keepMs).toISOString()),
    'found_codes purge',
  );
}
