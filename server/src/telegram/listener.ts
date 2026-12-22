import { Api } from 'telegram';
import type { TelegramClient } from 'telegram';
import { EditedMessage, type EditedMessageEvent } from 'telegram/events/EditedMessage.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import pino from 'pino';
import { connectDb } from '../db.js';
import { getSupabase, unwrap } from '../supabase.js';
import { telegramClient } from './client.js';
import { NoReaderError, readerSessions, withReader, type PooledReader } from './readers.js';
import { handlePost, sweepChannel } from './sweep.js';

/** Saves codes from tracked channels. The worker decodes them, so both need to be running. */

const log = pino({ name: 'telegram-listener' });

type Reader = PooledReader & { client: TelegramClient };

await connectDb();

interface Tracked {
  id: string;
  username: string;
  lastMessageId: number | null;
}
let tracked = new Map<string, Tracked>();
async function refreshTracked() {
  const rows = unwrap(
    await getSupabase()
      .from('channels')
      .select('id, username, last_message_id')
      .eq('source', 'telegram')
      .eq('enabled', true)
      .eq('opted_out', false),
    'tracked channels',
  );
  tracked = new Map(
    (rows ?? []).map((r) => {
      const username = String(r.username).toLowerCase();
      return [username, { id: String(r.id), username, lastMessageId: r.last_message_id === null ? null : Number(r.last_message_id) }];
    }),
  );
}
await refreshTracked();
log.info({ count: tracked.size }, 'tracked channels loaded');

// Heartbeat for /health — inserts/updates a job_runs row every minute, while a reader is connected.
setInterval(() => {
  if (!readers.some((r) => r.connected())) return;
  void (async () => {
    const sb = getSupabase();
    const { data: existing } = await sb
      .from('job_runs')
      .select('id')
      .eq('job', 'telegram_heartbeat')
      .order('finished_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing) {
      await sb.from('job_runs').update({ finished_at: new Date().toISOString(), ok: true }).eq('id', existing.id);
    } else {
      await sb.from('job_runs').insert({ job: 'telegram_heartbeat', finished_at: new Date().toISOString(), ok: true });
    }
  })().catch((err) => log.error({ err }, 'heartbeat failed'));
}, 60_000);

/** One Telegram account. Several can run side by side; see TELEGRAM_EXTRA_SESSIONS. */
const readers: Reader[] = [];
for (const [i, session] of readerSessions().entries()) {
  const client = telegramClient(session);
  try {
    await client.connect();
    if (!(await client.checkAuthorization())) throw new Error('logged out; run npm run telegram:login again');
  } catch (err) {
    log.error({ err, reader: i + 1 }, 'reader could not start');
  }
  // Kept even if it failed, so the other readers' channels don't all change hands.
  readers.push({
    client,
    iterMessages: (channel, opts) => client.iterMessages(channel, opts),
    connected: () => Boolean(client.connected),
    restUntil: 0,
  });
}
if (!readers.some((r) => r.connected())) throw new Error('No Telegram reader could connect');
log.info({ readers: readers.filter((r) => r.connected()).length }, 'connected to Telegram');

let sweeping = false;
/** Picks up new channels and every post the live updates missed. */
async function sweepAll(recheckEdits = false) {
  if (sweeping) return;
  sweeping = true;
  try {
    await refreshTracked();
    for (const ch of tracked.values()) {
      try {
        const out = await withReader(readers, ch.username, (r) => sweepChannel(r, ch, new Date(), { recheckEdits }));
        if (out.codes) log.info({ channel: ch.username, ...out }, 'caught up');
        if (out.truncated) log.warn({ channel: ch.username }, 'too many missed posts, the oldest were skipped');
      } catch (err) {
        log.error({ err, channel: ch.username }, 'sweep failed');
        if (err instanceof NoReaderError) break; // the next sweep carries on from each bookmark
      }
    }
  } catch (err) {
    log.error({ err }, 'sweep failed');
  } finally {
    sweeping = false;
  }
}

/** New posts and edits from any tracked channel. Two readers seeing the same post is harmless. */
async function onMessage(event: NewMessageEvent | EditedMessageEvent) {
  const msg = event.message;
  const chat = await msg.getChat();
  if (!(chat instanceof Api.Channel) || !chat.username) return;
  const username = chat.username.toLowerCase();
  if (!tracked.has(username)) return;
  const codes = await handlePost(username, msg);
  if (codes) log.info({ channel: username, codes }, 'codes saved');
}
const live = (e: NewMessageEvent | EditedMessageEvent) => {
  onMessage(e).catch((err) => log.error({ err }, 'saving a post failed; a later sweep retries it'));
};

// Catch up before listening, so older posts are credited first.
await sweepAll(true);
for (const { client } of readers) {
  client.addEventHandler(live, new NewMessage({}));
  client.addEventHandler(live, new EditedMessage({}));
}
setInterval(() => void sweepAll(), 5 * 60_000);
// Edits missed during a dropped connection. Offset so it doesn't land on a normal sweep.
setInterval(() => void sweepAll(true), 62 * 60_000);
log.info('listening');

process.on('SIGTERM', async () => {
  await Promise.allSettled(readers.map((r) => r.client.disconnect()));
  process.exit(0);
});
