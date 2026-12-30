import { BOOKIE_LABELS } from '@codedrop/shared';
import type { ResolverRegistry } from '../core/bookies/registry.js';
import type { Bookie, Slip } from '../core/types.js';
import { HttpError } from '../errors.js';

/** Read a code someone typed in, or say why we can't: only blame the code when we were able to look. */
export async function readSlip(registry: ResolverRegistry, code: string, bookie: Bookie | 'unknown'): Promise<Slip> {
  const slip = await registry.resolve(code, bookie);
  if (slip) return slip;
  if (bookie !== 'unknown' && !registry.supported().includes(bookie)) {
    throw new HttpError(501, `We can't read ${BOOKIE_LABELS[bookie]} codes yet.`);
  }
  throw new HttpError(404, 'Code not found or expired');
}
