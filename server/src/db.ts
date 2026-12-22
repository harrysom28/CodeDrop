import { checkDbHealth, getSupabase, unwrap, unwrapOne } from './supabase.js';
import type { SlipCache } from './core/bookies/registry.js';
import type { Leg, Slip } from './core/types.js';
import type { Sighting, SpottedRecord, SpottedStore } from './services/ingest.js';

export async function connectDb(): Promise<void> {
  const ok = await checkDbHealth();
  if (!ok) {
    throw new Error('Could not connect to Supabase Postgres. Check SUPABASE_URL and SUPABASE_SECRET_KEY.');
  }
}

function reviveSlip(raw: unknown): Slip | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Slip;
  if (!Array.isArray(s.legs)) return null;
  return {
    ...s,
    legs: s.legs.map((l) => ({
      ...l,
      odds: Number(l.odds),
      kickoff: new Date(l.kickoff),
      closingOdds: l.closingOdds !== undefined ? Number(l.closingOdds) : undefined,
    })),
  };
}

export function serializeLegs(legs: Leg[]): Array<Record<string, unknown>> {
  return legs.map((l) => ({
    eventId: l.eventId,
    homeTeam: l.homeTeam,
    awayTeam: l.awayTeam,
    league: l.league,
    market: l.market,
    selection: l.selection,
    odds: Number(l.odds),
    kickoff: l.kickoff instanceof Date ? l.kickoff.toISOString() : new Date(l.kickoff).toISOString(),
    result: l.result ?? 'pending',
    closingOdds: l.closingOdds !== undefined ? Number(l.closingOdds) : undefined,
  }));
}

export function parseLegs(raw: unknown): Leg[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const l = item as Record<string, unknown>;
    return {
      eventId: String(l.eventId ?? ''),
      homeTeam: String(l.homeTeam ?? ''),
      awayTeam: String(l.awayTeam ?? ''),
      league: typeof l.league === 'string' ? l.league : undefined,
      market: String(l.market ?? ''),
      selection: String(l.selection ?? ''),
      odds: Number(l.odds),
      kickoff: new Date(String(l.kickoff)),
      result: (l.result as Leg['result']) ?? 'pending',
      closingOdds: l.closingOdds != null ? Number(l.closingOdds) : undefined,
    };
  });
}

export function supabaseSlipCache(): SlipCache {
  return {
    async get(bookie, code) {
      const sb = getSupabase();
      const { data, error } = await sb
        .from('code_cache')
        .select('slip, created_at')
        .eq('bookie', bookie)
        .eq('code', code)
        .maybeSingle();
      if (error) throw new Error(`code_cache get: ${error.message}`);
      if (!data) return undefined;
      // 7-day soft TTL matching previous Mongo index
      const ageMs = Date.now() - new Date(data.created_at as string).getTime();
      if (ageMs > 7 * 24 * 3600_000) return undefined;
      return reviveSlip(data.slip);
    },
    async set(bookie, code, slip) {
      const sb = getSupabase();
      const payload = slip ? { ...slip, legs: serializeLegs(slip.legs) } : null;
      const { error } = await sb
        .from('code_cache')
        .upsert({ bookie, code, slip: payload, created_at: new Date().toISOString() }, { onConflict: 'bookie,code' });
      if (error) throw new Error(`code_cache set: ${error.message}`);
    },
  };
}

function rowToSighting(r: Record<string, unknown>): Sighting {
  return {
    source: r.source as Sighting['source'],
    channel: String(r.channel),
    messageId: String(r.message_id),
    url: typeof r.url === 'string' ? r.url : undefined,
    postedAt: new Date(String(r.posted_at)),
    bookie: r.bookie as Sighting['bookie'],
    code: String(r.code),
  };
}

export function supabaseSpottedStore(): SpottedStore {
  return {
    async findBySlipKey(slipKey) {
      const sb = getSupabase();
      const { data, error } = await sb
        .from('spotted_slips')
        .select('id, slip_key, bookie, code, legs, total_odds, first_kickoff, first_sighting')
        .eq('slip_key', slipKey)
        .maybeSingle();
      if (error) throw new Error(`spotted_slips find: ${error.message}`);
      if (!data) return null;

      const sightingsRows = unwrap(
        await sb.from('spotted_sightings').select('*').eq('spotted_slip_id', data.id),
        'spotted_sightings load',
      );
      const fs = data.first_sighting as Record<string, unknown>;
      return {
        slipKey: data.slip_key as string,
        slip: {
          bookie: data.bookie as Slip['bookie'],
          code: data.code as string,
          legs: parseLegs(data.legs),
        },
        totalOdds: Number(data.total_odds),
        firstKickoff: new Date(String(data.first_kickoff)),
        firstSighting: {
          source: fs.source as Sighting['source'],
          channel: String(fs.channel),
          messageId: String(fs.messageId),
          url: typeof fs.url === 'string' ? fs.url : undefined,
          postedAt: new Date(String(fs.postedAt)),
          bookie: fs.bookie as Sighting['bookie'],
          code: String(fs.code),
        },
        sightings: (sightingsRows ?? []).map((r) => rowToSighting(r as Record<string, unknown>)),
      } satisfies SpottedRecord;
    },

    async create(rec) {
      const sb = getSupabase();
      const { data, error } = await sb
        .from('spotted_slips')
        .insert({
          slip_key: rec.slipKey,
          bookie: rec.slip.bookie,
          code: rec.slip.code,
          legs: serializeLegs(rec.slip.legs),
          total_odds: rec.totalOdds,
          first_kickoff: rec.firstKickoff.toISOString(),
          first_sighting: {
            ...rec.firstSighting,
            postedAt: rec.firstSighting.postedAt.toISOString(),
          },
        })
        .select('id')
        .single();

      let slipId: string;
      if (error) {
        if (error.code !== '23505') throw new Error(`spotted_slips create: ${error.message}`);
        const existing = unwrapOne(
          await sb.from('spotted_slips').select('id').eq('slip_key', rec.slipKey).single(),
          'spotted_slips lookup after conflict',
        );
        slipId = existing.id as string;
      } else {
        slipId = data.id as string;
      }

      const { error: sightErr } = await sb.from('spotted_sightings').upsert(
        {
          spotted_slip_id: slipId,
          source: rec.firstSighting.source,
          channel: rec.firstSighting.channel,
          message_id: rec.firstSighting.messageId,
          url: rec.firstSighting.url ?? null,
          posted_at: rec.firstSighting.postedAt.toISOString(),
          bookie: rec.firstSighting.bookie,
          code: rec.firstSighting.code,
        },
        { onConflict: 'spotted_slip_id,channel', ignoreDuplicates: true },
      );
      if (sightErr) throw new Error(`spotted_sightings insert: ${sightErr.message}`);
    },

    async addSighting(slipKey, s) {
      const sb = getSupabase();
      const existing = unwrap(
        await sb.from('spotted_slips').select('id').eq('slip_key', slipKey).maybeSingle(),
        'spotted_slips addSighting lookup',
      );
      if (!existing) return;
      const { error } = await sb.from('spotted_sightings').upsert(
        {
          spotted_slip_id: existing.id,
          source: s.source,
          channel: s.channel,
          message_id: s.messageId,
          url: s.url ?? null,
          posted_at: s.postedAt.toISOString(),
          bookie: s.bookie,
          code: s.code,
        },
        { onConflict: 'spotted_slip_id,channel', ignoreDuplicates: true },
      );
      if (error) throw new Error(`spotted_sightings add: ${error.message}`);
    },
  };
}
