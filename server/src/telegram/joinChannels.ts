import { Api } from 'telegram';
import { config } from '../config.js';
import { connectDb } from '../db.js';
import { getSupabase, unwrap } from '../supabase.js';
import { sleep, telegramClient } from './client.js';

await connectDb();
const sb = getSupabase();
const client = telegramClient();
await client.connect();

const pending = unwrap(
  await sb
    .from('channels')
    .select('id, username')
    .eq('source', 'telegram')
    .eq('enabled', true)
    .eq('opted_out', false)
    .is('joined_at', null)
    .limit(config.TELEGRAM_JOIN_PER_RUN),
  'pending channels load',
) ?? [];

console.log(`Joining ${pending.length} channel(s)`);
for (const ch of pending) {
  try {
    const entity = await client.getEntity(String(ch.username));
    await client.invoke(new Api.channels.JoinChannel({ channel: entity }));
    const title = 'title' in entity ? String(entity.title) : null;
    await sb.from('channels').update({ joined_at: new Date().toISOString(), title }).eq('id', ch.id);
    console.log(`joined @${ch.username}`);
  } catch (err) {
    const e = err as { errorMessage?: string; seconds?: number; message: string };
    if (e.errorMessage === 'FLOOD' || typeof e.seconds === 'number') {
      console.warn(`flood wait ${e.seconds}s, stopping this run`);
      break;
    }
    if (e.errorMessage === 'USERNAME_INVALID' || e.errorMessage === 'USERNAME_NOT_OCCUPIED' || e.errorMessage === 'CHANNEL_PRIVATE') {
      await sb.from('channels').update({ enabled: false }).eq('id', ch.id);
      console.warn(`disabled @${ch.username}: ${e.errorMessage}`);
      continue;
    }
    console.error(`failed @${ch.username}: ${e.message}`);
  }
  await sleep(60_000 + Math.random() * 120_000);
}

await client.disconnect();
process.exit(0);
