export type Quality = {
  tier: 'proven' | 'tracking' | 'new';
  chance: number;
  label: string;
  consistent: boolean;
};

function chanceText(chance: number) {
  const pct = chance * 100;
  if (pct < 1) return 'Under 1% chance';
  return `About ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}% chance`;
}

/** How likely the slip is, and how good its source has been, always with the sample size. */
export function qualityText(q?: Quality): string {
  if (!q) return '';
  return `${chanceText(q.chance)} · ${q.tier === 'new' ? 'No results yet' : q.label.replace(/^(Proven|Tracking) · /, '')}`;
}
