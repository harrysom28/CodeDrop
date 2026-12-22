import { Api } from 'telegram';
import { config } from '../config.js';
import { connectDb } from '../db.js';
import { fetchAll, getSupabase } from '../supabase.js';
import { sleep, telegramClient } from './client.js';
import { rankReaders, readerSessions } from './readers.js';

await connectDb();
const sb = getSupabase();
const pending = await fetchAll(
  (from, to) =>
    sb
      .from('channels')
      .select('id, username')
      .eq('source', 'telegram')
      .eq('enabled', true)
      .eq('opted_out', false)
      .is('joined_at', null)
      .order('created_at')
      .order('id')
      .range(from, to),
  'pending channels load',
);

/** Each account joins its own share, at Telegram's pace. */
async function joinShare(session: string, reader: number, readers: number) {
  const mine = pending.filter((ch) => rankReaders(String(ch.username), readers)[0] === reader).slice(0, config.TELEGRAM_JOIN_PER_RUN);
  console.log(`Reader ${reader + 1}: joining ${mine.length} channel(s)`);
  if (!mine.length) return;
  const client = telegramClient(session);
  await client.connect();
  for (const ch of mine) {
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
}

const sessions = readerSessions();
const results = await Promise.allSettled(sessions.map((s, i) => joinShare(s, i, sessions.length)));
const failed = results.filter((r) => r.status === 'rejected');
for (const f of failed) console.error(`reader failed: ${(f.reason as Error).message}`);
process.exit(failed.length ? 1 : 0);
