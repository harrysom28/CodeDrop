/** Shirt colours for well-known clubs. Club crests need a licence; colours and initials don't. */
const KNOWN: Record<string, string> = {
  arsenal: '#D8202A', 'aston villa': '#7A1F3D', bournemouth: '#C8102E', brentford: '#D20000', brighton: '#1E5BC6',
  chelsea: '#1B4DB1', 'crystal palace': '#1B458F', everton: '#1C3F94', fulham: '#E8E8E8', liverpool: '#C8102E',
  'manchester city': '#7DB7E3', 'manchester united': '#DA291C', newcastle: '#DADADA', 'nottingham forest': '#D71920',
  tottenham: '#E6E9F2', 'west ham': '#7A263A', wolverhampton: '#F2B01E', wolves: '#F2B01E',
  'atletico madrid': '#CB3524', barcelona: '#A50044', 'real madrid': '#F1F1F1', 'real betis': '#0B9A4B', sevilla: '#E03A3E',
  'ac milan': '#C4161C', inter: '#1E5FB4', juventus: '#E6E6E6', napoli: '#199FD6', roma: '#8E1F2F', lazio: '#8CCBEE',
  'bayern munich': '#DC052D', 'borussia dortmund': '#F7DC11', 'bayer leverkusen': '#D9251C', psg: '#1F4E9E',
  enyimba: '#2F6FD0', 'remo stars': '#5CB8E4', 'kano pillars': '#F0C52B', 'rivers united': '#2A7DE1', 'enugu rangers': '#D22730',
  'shooting stars': '#2B59C3', 'plateau united': '#2E9E5B',
};
const FALLBACK = ['#4F7CAC', '#9C6ADE', '#C77D3B', '#3C9D8B', '#B85C7A', '#7E8F3C', '#5B6EE1', '#A8574E'];

const clean = (name: string) =>
  name.toLowerCase().replace(/\b(fc|afc|cf|sc)\b/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

export function teamColor(name: string): string {
  const key = clean(name);
  const known = KNOWN[key];
  if (known) return known;
  let hash = 0;
  for (const c of key) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return FALLBACK[hash % FALLBACK.length]!;
}

/** Black or white, whichever is easier to read on `hex`. */
export function readableOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? '#0C0F0E' : '#FFFFFF';
}

export function teamInitials(name: string): string {
  const words = clean(name).split(' ').filter(Boolean);
  if (words.length === 0) return '?';
  return (words.length === 1 ? words[0]!.slice(0, 3) : words.slice(0, 3).map((w) => w[0]).join('')).toUpperCase();
}
