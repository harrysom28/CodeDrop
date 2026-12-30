/** Quick stakes, the same on every screen. */
export const STAKES = { points: [50, 100, 250, 500], naira: [100, 200, 500, 1000] };

/** Points are free and can't be cashed out. Naira is real money. Never show one as the other. */
export type Currency = 'points' | 'naira';
export const amount = (n: number, currency: Currency) => (currency === 'naira' ? `₦${n.toLocaleString('en-NG')}` : `${n.toLocaleString('en-NG')} pts`);

/** What the other side puts in so both sides are fair: the likelier side risks more. The server decides; this is a preview. */
export const opponentStake = (stake: number, chance: number) => Math.max(1, Math.round((stake * (1 - chance)) / chance));

/** "About 6 times in 10" or "about 1 time in 8": easier to feel than a percentage. */
export function chanceInWords(chance: number): string {
  if (chance >= 0.95) return 'more than 9 times in 10';
  if (chance >= 0.45) return `about ${Math.round(chance * 10)} times in 10`;
  return `about 1 time in ${Math.max(2, Math.round(1 / chance))}`;
}

export function kickoffDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

export const kickoffTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const kickoffText = (iso: string) => `${kickoffDay(iso)}, ${kickoffTime(iso)}`;
