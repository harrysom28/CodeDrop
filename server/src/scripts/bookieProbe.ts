#!/usr/bin/env node
/**
 * Fetch one booking code from a bookie and save the raw JSON under server/fixtures/.
 *
 * Usage: npm run bookie:probe -- sportybet 3F8KQ2
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { BOOKIES, type Bookie } from '../core/types.js';
import { DEFAULT_SPORTYBET_SHARE_URL } from '../core/bookies/sportybet.js';
import { DEFAULT_MBC_BASE_URL, MBC_KEYS, parseMbcView } from '../core/bookies/managebetcodes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(ROOT, 'fixtures');

const URLS: Partial<Record<Bookie, string>> = {
  sportybet: config.SPORTYBET_SHARE_URL ?? DEFAULT_SPORTYBET_SHARE_URL,
  bet9ja: config.BET9JA_SHARE_URL ?? 'https://EXAMPLE-unverified/bet9ja/{code}',
  betking: config.BETKING_SHARE_URL ?? 'https://EXAMPLE-unverified/betking/{code}',
  msport: config.MSPORT_SHARE_URL ?? 'https://EXAMPLE-unverified/msport/{code}',
};

async function main() {
  const bookie = process.argv[2]?.toLowerCase() as Bookie | undefined;
  const code = process.argv[3]?.toUpperCase();
  if (!bookie || !code || !(BOOKIES as readonly string[]).includes(bookie)) {
    console.error('Usage: npm run bookie:probe -- <bookie> <CODE>');
    console.error(`Bookies: ${BOOKIES.join(', ')}`);
    process.exit(1);
  }
  // Through Manage Bet Codes: every bookie except SportyBet by default, or SportyBet too with --mbc.
  if (config.MBC_API_KEY && (bookie !== 'sportybet' || process.argv.includes('--mbc'))) {
    const base = (config.MBC_BASE_URL ?? DEFAULT_MBC_BASE_URL).replace(/\/$/, '');
    const url = `${base}/view?code=${encodeURIComponent(code)}&bookmaker=${MBC_KEYS[bookie]}`;
    console.log(`GET ${url}`);
    const res = await fetch(url, { headers: { 'X-API-Key': config.MBC_API_KEY, accept: 'application/json' } });
    const body: unknown = await res.json().catch(() => null);
    await mkdir(FIXTURES, { recursive: true });
    const out = path.join(FIXTURES, `mbc-${bookie}-${code}.json`);
    await writeFile(out, JSON.stringify({ url, status: res.status, fetchedAt: new Date().toISOString(), body }, null, 2));
    console.log(`saved ${out} (HTTP ${res.status})`);
    if (!res.ok) {
      console.log(JSON.stringify(body, null, 2));
      process.exit(3);
    }
    try {
      const slip = parseMbcView(bookie, code, body, new Date(), config.MBC_TIME_OFFSET_MINUTES);
      console.log(`Parsed ${slip.legs.length} legs. Check the kickoff times below match the bookie's site (Lagos time):`);
      for (const l of slip.legs) {
        const wat = new Date(l.kickoff.getTime() + 3600_000).toISOString().replace('T', ' ').slice(0, 16);
        console.log(`  ${wat} WAT  ${l.homeTeam} vs ${l.awayTeam}  ${l.market}: ${l.selection} @ ${l.odds}`);
      }
    } catch (err) {
      console.error(`Saved, but our parser couldn't read it: ${(err as Error).message}`);
      console.error('Send the saved file to whoever maintains src/core/bookies/managebetcodes.ts.');
      process.exit(4);
    }
    return;
  }

  const template = URLS[bookie];
  if (!template || template.includes('EXAMPLE-unverified')) {
    console.error(
      `No verified share URL for ${bookie}. Set the env URL or capture a browser Network response into fixtures/${bookie}-${code}.json and add the item to TODO_HARRISON.md.`,
    );
    process.exit(2);
  }
  const url = template.replace('{code}', encodeURIComponent(code));
  console.log(`GET ${url}`);
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' } });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  await mkdir(FIXTURES, { recursive: true });
  const out = path.join(FIXTURES, `${bookie}-${code}.json`);
  await writeFile(out, JSON.stringify({ url, status: res.status, fetchedAt: new Date().toISOString(), body }, null, 2));
  console.log(`saved ${out} (HTTP ${res.status})`);
  if (!res.ok) process.exit(3);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
