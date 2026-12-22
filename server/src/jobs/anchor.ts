import { config } from '../config.js';
import { merkleProof, merkleRoot } from '../core/merkle.js';
import { getSupabase, unwrap } from '../supabase.js';

/**
 * Batch unanchored pick commitHashes into a Merkle root.
 * The on-chain write isn't built yet: this stores the root and proofs in our own database only, so
 * anchor_tx stays empty until a real transaction exists. Never put a placeholder there.
 */
export async function runAnchoring(now = new Date()) {
  if (!config.ANCHORING_ENABLED) return { anchored: 0, skipped: true };
  const sb = getSupabase();

  const picks = unwrap(
    await sb
      .from('picks')
      .select('id, commit_hash')
      .is('merkle_root', null)
      .order('locked_at', { ascending: true })
      .limit(256),
    'anchor picks load',
  );
  if (!picks?.length) return { anchored: 0 };

  const leaves = picks.map((p) => String(p.commit_hash));
  const root = merkleRoot(leaves);

  for (let i = 0; i < picks.length; i++) {
    const pick = picks[i]!;
    unwrap(
      await sb
        .from('picks')
        .update({ merkle_root: root, merkle_proof: merkleProof(leaves, i) })
        .eq('id', pick.id),
      'anchor pick update',
    );
  }

  await sb.from('job_runs').insert({
    job: 'anchor',
    finished_at: now.toISOString(),
    ok: true,
    detail: { count: picks.length, root },
  });
  return { anchored: picks.length, root };
}
