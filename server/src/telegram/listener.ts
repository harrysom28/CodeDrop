import { Api } from 'telegram';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import pino from 'pino';
import { config } from '../config.js';
import { connectDb } from '../db.js';
import { getSupabase, unwrap } from '../supabase.js';
import { telegramClient } from './client.js';
import { handlePost, sweepChannel, type MessageReader } from './sweep.js';

/** Saves codes from tracked channels. The worker decodes them, so both need to be running. */

const log = pino({ name: 'telegram-listener' });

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

// Heartbeat for /health — inserts/updates a job_runs row every minute.
setInterval(() => {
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

if (!config.TELEGRAM_SESSION) throw new Error('Set TELEGRAM_SESSION first: npm run telegram:login');
const client = telegramClient();
await client.connect();
log.info('connected to Telegram');

const reader: MessageReader = {
  iterMessages: (channel, opts) => client.iterMessages(channel, opts),
};

let sweeping = false;
/** Picks up new channels and every post the live updates missed. */
async function sweepAll() {
  if (sweeping) return;
  sweeping = true;
  try {
    await refreshTracked();
    for (const ch of tracked.values()) {
      try {
        const out = await sweepChannel(reader, ch);
        if (out.codes) log.info({ channel: ch.username, ...out }, 'caught up');
        if (out.truncated) log.warn({ channel: ch.username }, 'too many missed posts, the oldest were skipped');
      } catch (err) {
        log.error({ err, channel: ch.username }, 'sweep failed');
        // Telegram asked us to slow down; the next sweep carries on from each bookmark.
        if (typeof (err as { seconds?: number }).seconds === 'number') break;
      }
    }
  } catch (err) {
    log.error({ err }, 'sweep failed');
  } finally {
    sweeping = false;
  }
}

async function onMessage(event: NewMessageEvent) {
  const msg = event.message;
  if (!msg.message) return;
  const chat = await msg.getChat();
  if (!(chat instanceof Api.Channel) || !chat.username) return;
  const username = chat.username.toLowerCase();
  if (!tracked.has(username)) return;
  const codes = await handlePost(username, msg);
  if (codes) log.info({ channel: username, codes }, 'codes saved');
}

// Catch up before listening, so older posts are credited first.
await sweepAll();
client.addEventHandler((e: NewMessageEvent) => {
  onMessage(e).catch((err) => log.error({ err }, 'saving a post failed; the next sweep retries it'));
}, new NewMessage({}));
setInterval(() => void sweepAll(), 5 * 60_000);
log.info('listening');

process.on('SIGTERM', async () => {
  await client.disconnect();
  process.exit(0);
});
