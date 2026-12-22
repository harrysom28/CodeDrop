import type { Bookie } from '../types.js';

/**
 * When a post doesn't say which bookie a code is for, try the likeliest first.
 * Shapes seen in the wild:
 *   Bet9ja   7 chars, starts with a digit        3KV6LN7, 62CPYHQ
 *   SportyBet 6 chars, or 8 hex chars             3F8KQ2, 073AAA3E
 *   MSport   7 chars starting with a letter      B2QXT66
 *   BetKing  5–6 chars                            DPK3Q, H62W15
 *   Betway   BW + 8 hex                           BW843B5861
 *   1xBet / 22Bet  5 chars                        7UD9F
 * It only changes the ORDER of attempts; every enabled bookie is still tried.
 */
export function likelyBookies(code: string, enabled: readonly Bookie[]): Bookie[] {
  const c = code.toUpperCase();
  const first: Bookie[] = [];
  if (/^BW[0-9A-F]{8}$/.test(c)) first.push('betway');
  if (c.length === 7 && /^\d/.test(c)) first.push('bet9ja');
  if (c.length === 6 || /^[0-9A-F]{8}$/.test(c)) first.push('sportybet');
  if (c.length === 7 && /^[A-Z]/.test(c)) first.push('msport', 'bet9ja');
  if (c.length === 5) first.push('betking', '1xbet', '22bet');
  if (c.length === 6) first.push('betking');
  const order = [...new Set([...first, 'sportybet', 'bet9ja', 'betking', 'msport', '1xbet', '22bet', 'betway'] as Bookie[])];
  return order.filter((b) => enabled.includes(b));
}
