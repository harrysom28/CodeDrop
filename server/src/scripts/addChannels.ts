import { connectDb } from '../db.js';
import { getSupabase, unwrap } from '../supabase.js';

const names = process.argv
  .slice(2)
  .flatMap((a) => a.split(/[\s,]+/))
  .map((a) => a.trim().replace(/^https?:\/\//, '').replace(/^t\.me\//, '').replace(/^@/, '').toLowerCase())
  .filter(Boolean);

const valid = names.filter((n) => /^[a-z0-9_]{4,32}$/.test(n));
const invalid = names.filter((n) => !valid.includes(n));

if (!valid.length) {
  console.log('Usage: npx tsx src/scripts/addChannels.ts @channel1 @channel2 ...');
  process.exit(1);
}

await connectDb();
const sb = getSupabase();
const rows = valid.map((username) => ({ source: 'telegram', username, enabled: true }));
const inserted = unwrap(
  await sb.from('channels').upsert(rows, { onConflict: 'source,username', ignoreDuplicates: true }).select('id'),
  'addChannels upsert',
);
const added = inserted?.length ?? 0;

const [totalRes, joinedRes] = await Promise.all([
  sb.from('channels').select('id', { count: 'exact', head: true }).eq('source', 'telegram').eq('enabled', true).eq('opted_out', false),
  sb.from('channels').select('id', { count: 'exact', head: true }).eq('source', 'telegram').eq('enabled', true).eq('opted_out', false).not('joined_at', 'is', null),
]);
console.log(`Added ${added} new, ${valid.length - added} already tracked.`);
if (invalid.length) console.log(`Skipped (not valid usernames): ${invalid.join(', ')}`);
console.log(`Tracking ${totalRes.count ?? 0} channels, ${joinedRes.count ?? 0} joined. Next: npm run telegram:join`);
process.exit(0);
