import type { Bookie } from './types.js';

/**
 * Finds booking codes in free text from Telegram / X posts.
 *
 * Tipster posts are messy: "SPORTY CODE: 3F8KQ2 🔥 5 odds", "Bet9ja ➡️ 9J4X7TQ",
 * several bookies in one post, emojis, times, odds and phone numbers mixed in.
 * We keep this deliberately conservative: a false code costs a wasted bookie lookup,
 * a missed code costs nothing visible.
 */

export interface ExtractedCode {
  code: string;
  bookie: Bookie | 'unknown';
}

const BOOKIE_PATTERNS: Array<[Bookie, RegExp]> = [
  ['sportybet', /\bsporty(?:\s*bet)?\b/i],
  ['bet9ja', /\b(?:bet\s*9ja|b9ja|9ja)\b/i],
  ['betking', /\bbet\s*king\b/i],
  ['msport', /\bm\s*sport\b/i],
  ['betway', /\bbet\s*way\b/i],
  ['1xbet', /\b1\s*x\s*bet\b/i],
  ['22bet', /\b22\s*bet\b/i],
];

/** Channels named after a bookie, e.g. @sportybetofficialchannel. Only a prefix counts. */
const CHANNEL_BOOKIE = /^@?(sportybet|bet9ja|betking|msport|betway|1xbet|22bet)/i;

/** Betting platforms we can't decode. Their codes would only waste lookups. */
const UNSUPPORTED = /\bstake\.com\b|\bon\s+stake\b|\bdigitain\b/i;

/** Words that look like codes but are not. */
const STOPWORDS = new Set([
  // Market and tipster jargon
  'BTTS', 'OV25', 'UN25', 'H2H', '1X2',
  // Headline words that sit next to "code" in capitals
  'BOOKING', 'BOOKED', 'MONDAY', 'TUESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY', 'WEEKEND',
  'TODAY', 'TONIGHT', 'TOMORROW', 'MORNING', 'EVENING', 'SUNSET', 'SUNRISE', 'LEAGUE', 'LEAGUES',
  'DOUBLE', 'CHANCE', 'MEDIUM', 'SINGLE', 'SPECIAL', 'BANKER', 'BANKERS', 'WINNER', 'WINNERS', 'WINNING',
  'UPDATE', 'UPDATED', 'LOADING', 'EXPIRED', 'REGISTER', 'WELCOME', 'ACCUMULATOR', 'ROLLOVER',
]);

const CODE_KEYWORD = /codes?\b|\b(?:booking|book|bc)\b/i;
/** Sign-up and giveaway codes, not bet slips. */
const PROMO_CODE = /\b(?:promo|gift|welcome|bonus|referral|invite|invitation|coupon|voucher|discount)\s*codes?\b/i;
const BOOKING_CODE = /\bbook(?:ing)?\s*codes?\b/i;

const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|ng|bet|me|ly|net|org|app|co)\/\S*/gi;
const SHARED_CODE = /[?&](?:shareCode|bookingCode)=([A-Za-z0-9]{5,10})\b/i;
const HANDLE = /@\w+/g;

const TOKEN = /(?<![\p{L}\p{N}])[A-Z0-9]{5,10}(?![\p{L}\p{N}])/gu;
/**
 * "Code: YJKPZY", "BOOKING 👉 X16AKF, M2T292", "SportyBet ➡️ B7K2QX": codes introduced by a label
 * and some punctuation or emoji. Not when more capitals follow ("CODE: BIGGEST ODDS").
 */
const LABEL =
  /(?:codes?|\b(?:booking|bc)|sporty(?:\s*bet)?|9ja|bet\s*king|m\s*sport|bet\s*way|xbet|22\s*bet)\s*[^\p{L}\p{N}\s][^\p{L}\p{N}]*/giu;
/** Case-sensitive on purpose, so it is matched separately from the label. */
const CODE_LIST = /^(?:[A-Z0-9]{5,10}[^\p{L}\p{N}]+)*[A-Z0-9]{5,10}(?![\p{L}\p{N}])(?!\s+\p{Lu}{2})/u;
/** A heading such as "Booking code ⬇️" whose code is on the next line. */
const HEADING = /codes?[^\p{L}\p{N}]*$/iu;

function detectBookie(text: string): Bookie | undefined {
  const found = BOOKIE_PATTERNS.filter(([, re]) => re.test(text)).map(([b]) => b);
  return found.length === 1 ? found[0] : undefined;
}

function mentionsBookie(text: string): boolean {
  return BOOKIE_PATTERNS.some(([, re]) => re.test(text));
}

/** Drop links and @handles, keeping the code from a bookie share link. */
function stripLinks(line: string): string {
  return line
    .replace(LINK, (url) => {
      const shared = SHARED_CODE.exec(url)?.[1];
      return shared ? ` code: ${shared.toUpperCase()} ` : ' ';
    })
    .replace(HANDLE, ' ');
}

export function extractCodes(rawText: string, channel?: string): ExtractedCode[] {
  // "#Bet9jaCode" → "Bet9ja Code", so both words are recognised.
  const text = rawText.replace(/(?<=bet|9ja|king|sport|way|sporty)(?=codes?\b)/gi, ' ');
  const foreign = UNSUPPORTED.test(text);
  if (foreign && !mentionsBookie(text)) return [];

  const lines = text
    .split(/\r?\n/)
    .map(stripLinks)
    .filter((l) => /[\p{L}\p{N}]/u.test(l) && (!PROMO_CODE.test(l) || BOOKING_CODE.test(l)));
  const postBookie = detectBookie(text) ?? (CHANNEL_BOOKIE.exec(channel ?? '')?.[1]?.toLowerCase() as Bookie | undefined);
  const postHasKeyword = lines.some((l) => CODE_KEYWORD.test(l));
  const out = new Map<string, ExtractedCode>();

  lines.forEach((line, i) => {
    const lineBookie = detectBookie(line);
    const hasKeyword = CODE_KEYWORD.test(line);
    const words = line.match(/[\p{L}\p{N}]+/gu) ?? [];
    const alone = words.length === 1;
    const underHeading = alone && i > 0 && HEADING.test(lines[i - 1]!);
    const labelled = new Set(
      [...line.matchAll(LABEL)].flatMap(
        (m) => CODE_LIST.exec(line.slice(m.index + m[0].length))?.[0].match(TOKEN) ?? [],
      ),
    );

    // Codes are written in capitals, so TOKEN never matches ordinary words.
    for (const [code] of line.matchAll(TOKEN)) {
      if (STOPWORDS.has(code) || /^\d+ODDS?$/.test(code) || mentionsBookie(code)) continue;
      const hasDigit = /\d/.test(code);
      const hasLetter = /[A-Z]/.test(code);
      const introduced = labelled.has(code) || underHeading;

      let ok: boolean;
      if (hasDigit && hasLetter) {
        // Usernames look like this too, so something must suggest a code.
        ok = introduced || alone || hasKeyword || lineBookie !== undefined || postHasKeyword || /[:👉➡⬇]\s*\S*$/u.test(line.slice(0, line.indexOf(code)));
      } else if (hasDigit) {
        ok = !foreign && (hasKeyword || introduced) && code.length >= 6 && code.length <= 9;
      } else {
        // All letters: only where a code is expected, never merely near the word "code".
        ok = introduced && code.length >= 6 && code.length <= 8;
      }
      if (ok && !out.has(code)) out.set(code, { code, bookie: lineBookie ?? postBookie ?? 'unknown' });
    }
  });
  return [...out.values()];
}
