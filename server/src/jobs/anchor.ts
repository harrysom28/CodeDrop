import { config } from '../config.js';
import { merkleProof, merkleRoot } from '../core/merkle.js';
import { getSupabase, unwrap } from '../supabase.js';

/**
 * Batch unanchored pick commitHashes into a Merkle root.
 * When ANCHORING_ENABLED and keys are present, a future viem write goes here.
 * Without network, we still store the root + proofs locally for GET /picks/:id/proof.
 */
export async function runAnchoring(now = new Date()) {
  if (!config.ANCHORING_ENABLED) return { anchored: 0, skipped: true };
  const sb = getSupabase();

  const picks = unwrap(
    await sb
      .from('picks')
      .select('id, commit_hash')
      .is('anchor_tx', null)
      .order('locked_at', { ascending: true })
      .limit(256),
    'anchor picks load',
  );
  if (!picks?.length) return { anchored: 0 };

  const leaves = picks.map((p) => String(p.commit_hash));
  const root = merkleRoot(leaves);
  const anchorTx =
    config.ANCHOR_PRIVATE_KEY && config.ANCHOR_RPC_URL
      ? `pending:${root.slice(0, 16)}`
      : `local:${root.slice(0, 16)}`;

  for (let i = 0; i < picks.length; i++) {
    const pick = picks[i]!;
    unwrap(
      await sb
        .from('picks')
        .update({ anchor_tx: anchorTx, merkle_root: root, merkle_proof: merkleProof(leaves, i) })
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
  return { anchored: picks.length, root, anchorTx };
}
