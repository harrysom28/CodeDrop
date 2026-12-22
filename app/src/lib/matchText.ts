/** Quick stakes, the same on every screen. */
export const STAKES = [50, 100, 250, 500];

export const points = (n: number) => `${n.toLocaleString('en-NG')} pts`;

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
