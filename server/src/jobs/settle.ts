import { connectDb, parseLegs, serializeLegs } from '../db.js';
import { computeBetReturn } from '../services/bets.js';
import { enqueueNotification } from '../services/notifications.js';
import { applyClosingOddsFromSnapshots } from '../services/oddsSnapshots.js';
import { buildResultsProvider } from '../services/results/index.js';
import { settleOne, type ResultsProvider } from '../services/settle.js';
import { fetchAll, getSupabase, unwrap } from '../supabase.js';

/**
 * Settles everything whose first game kicked off more than 2 hours ago. Run every 10 minutes (worker).
 * Loads every pending row, newest first: ones that need a person must never crowd out the rest.
 * One bad row or failed query never stops the rest, but it is counted: a run with failures is
 * recorded as ok=false, so /health's lastSettlement only moves on clean runs.
 */
export async function runSettlement(provider: ResultsProvider, now = new Date()) {
  const sb = getSupabase();
  const cutoffIso = new Date(now.getTime() - 2 * 3600_000).toISOString();
  const nowIso = now.toISOString();
  let settled = 0;
  let pendingManual = 0;
  const errors: string[] = [];

  async function attempt(what: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      errors.push(`${what}: ${(err as Error).message}`);
    }
  }

  await attempt('picks', async () => {
    const picks = await fetchAll(
      (from, to) =>
        sb
          .from('picks')
          .select('id, legs, stake_units')
          .eq('result', 'pending')
          .lt('first_kickoff', cutoffIso)
          .order('first_kickoff', { ascending: false })
          .order('id')
          .range(from, to),
      'load',
    );
    for (const pick of picks) {
      await attempt(`pick ${pick.id}`, async () => {
        const legs = await applyClosingOddsFromSnapshots(String(pick.id), parseLegs(pick.legs));
        const out = await settleOne({ legs, stakeUnits: Number(pick.stake_units) }, provider);
        if (out.result === 'pending') {
          if (out.legs.some((l) => l.result === 'pending')) pendingManual++;
          return;
        }
        const patch: Record<string, unknown> = {
          legs: serializeLegs(out.legs),
          result: out.result,
          profit_units: out.profitUnits,
          settled_at: nowIso,
          revealed: true,
        };
        if (typeof out.clv === 'number' && Number.isFinite(out.clv)) patch.clv = out.clv;
        // Still pending? An admin may have settled it while we were fetching results.
        const updated = unwrap(
          await sb.from('picks').update(patch).eq('id', pick.id).eq('result', 'pending').select('id'),
          'update',
        );
        settled += updated?.length ?? 0;
      });
    }
  });

  await attempt('spotted_slips', async () => {
    const spotted = await fetchAll(
      (from, to) =>
        sb
          .from('spotted_slips')
          .select('id, legs')
          .eq('result', 'pending')
          .lt('first_kickoff', cutoffIso)
          .order('first_kickoff', { ascending: false })
          .order('id')
          .range(from, to),
      'load',
    );
    for (const s of spotted) {
      await attempt(`spotted ${s.id}`, async () => {
        const out = await settleOne({ legs: parseLegs(s.legs), stakeUnits: 1 }, provider);
        if (out.result === 'pending') return;
        const updated = unwrap(
          await sb
            .from('spotted_slips')
            .update({ legs: serializeLegs(out.legs), result: out.result, settled_at: nowIso })
            .eq('id', s.id)
            .eq('result', 'pending')
            .select('id'),
          'update',
        );
        settled += updated?.length ?? 0;
      });
    }
  });

  await attempt('user_bets', async () => {
    const bets = await fetchAll(
      (from, to) =>
        sb
          .from('user_bets')
          .select('id, user_id, code, legs, stake_naira')
          .eq('result', 'pending')
          .lt('first_kickoff', cutoffIso)
          .order('first_kickoff', { ascending: false })
          .order('id')
          .range(from, to),
      'load',
    );
    for (const bet of bets) {
      await attempt(`bet ${bet.id}`, async () => {
        const out = await settleOne({ legs: parseLegs(bet.legs), stakeUnits: 1 }, provider);
        if (out.result === 'pending') return;
        const stakeNaira = Number(bet.stake_naira);
        const returnNaira = computeBetReturn(out.legs, stakeNaira, out.result);
        const updated = unwrap(
          await sb
            .from('user_bets')
            .update({
              legs: serializeLegs(out.legs),
              result: out.result,
              return_naira: returnNaira,
              settled_at: nowIso,
            })
            .eq('id', bet.id)
            .eq('result', 'pending')
            .select('id'),
          'update',
        );
        if (!updated?.length) return;
        settled++;

        const label = bet.code ? String(bet.code) : 'Tracked bet';
        const body =
          out.result === 'won'
            ? `${label} won · return ₦${Math.round(returnNaira).toLocaleString('en-NG')}`
            : out.result === 'void'
              ? `${label} voided · stake returned`
              : `${label} lost · -₦${Math.round(stakeNaira).toLocaleString('en-NG')}`;
        await enqueueNotification({
          userId: String(bet.user_id),
          type: 'bet_settled',
          title: `Bet ${out.result}`,
          body,
          data: { betId: String(bet.id), result: out.result },
        }).catch(() => undefined);
      });
    }
  });

  const failed = errors.length;
  unwrap(
    await sb.from('job_runs').insert({
      job: 'settle',
      finished_at: nowIso,
      ok: failed === 0,
      detail: { settled, pendingManual, failed, errors: errors.slice(0, 20) },
    }),
    'settle job_runs insert',
  );
  return { settled, pendingManual, failed, errors: errors.slice(0, 20) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await connectDb();
  const out = await runSettlement(buildResultsProvider());
  console.log(out);
  process.exit(out.failed ? 1 : 0);
}
