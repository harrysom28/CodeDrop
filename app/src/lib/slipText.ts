export interface SlipLeg {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  /** Our own wording, on bets we offer. */
  label?: string;
  odds: number;
}

const HOME = /^(1|home|home win|w1)$/;
const AWAY = /^(2|away|away win|w2)$/;
const DRAW = /^(x|draw)$/;
const TOTAL_SIDE = /^(over|under) ?\(?(\d+(?:\.\d+)?)?\)?(?: goals)?$/;

/**
 * Says the bet in plain words, e.g. "Arsenal to win". Only markets matched in full are reworded;
 * anything else keeps the bookie's own words, so a half-time or corners bet never reads as another bet.
 */
export function betText({ homeTeam, awayTeam, market, selection }: SlipLeg): string {
  const m = market.toLowerCase().replace(/\s+/g, ' ').trim();
  const s = selection.toLowerCase().replace(/\s+/g, ' ').trim();

  if (/^(1x2|match result|full ?time result)$/.test(m)) {
    if (HOME.test(s)) return `${homeTeam} to win`;
    if (AWAY.test(s)) return `${awayTeam} to win`;
    if (DRAW.test(s)) return 'Draw';
  }
  if (m === 'double chance') {
    if (/^(1x|home or draw)$/.test(s)) return `${homeTeam} or draw`;
    if (/^(x2|draw or away)$/.test(s)) return `${awayTeam} or draw`;
    if (/^(12|home or away)$/.test(s)) return `${homeTeam} or ${awayTeam} to win`;
  }
  if (/^(btts|both teams to score|gg ?\/ ?ng)$/.test(m)) {
    if (/^(yes|gg)$/.test(s)) return 'Both teams to score';
    if (/^(no|ng)$/.test(s)) return 'Not both teams to score';
  }
  const total = /^(?:over ?\/ ?under|total goals)(?: \(?(?:total=)?(\d+(?:\.\d+)?)\)?)?$/.exec(m);
  const side = total && TOTAL_SIDE.exec(s);
  if (side) {
    const line = side[2] ?? total[1];
    if (line && (!side[2] || !total[1] || Number(side[2]) === Number(total[1]))) {
      return `${side[1] === 'over' ? 'Over' : 'Under'} ${line} goals`;
    }
  }
  return `${market}: ${selection}`;
}

export function startsIn(kickoff: Date, now = Date.now()): string {
  const mins = Math.round((kickoff.getTime() - now) / 60_000);
  if (mins <= 0) return 'Started';
  if (mins < 60) return `Starts in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Starts in ${hours}h${mins % 60 ? ` ${mins % 60}m` : ''}`;
  const days = Math.floor(hours / 24);
  return `Starts in ${days}d${hours % 24 ? ` ${hours % 24}h` : ''}`;
}
