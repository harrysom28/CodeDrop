import { Api } from 'telegram';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import pino from 'pino';
import { connectDb, supabaseSpottedStore } from '../db.js';
import { completeClaim } from '../services/claim.js';
import { ingestPost } from '../services/ingest.js';
import { enqueueNotification } from '../services/notifications.js';
import { buildRegistry } from '../services/resolvers.js';
import { getSupabase } from '../supabase.js';
import { telegramClient } from './client.js';

const log = pino({ name: 'telegram-listener' });

await connectDb();
const resolver = buildRegistry();
const store = supabaseSpottedStore();

let tracked = new Set<string>();
async function refreshTracked() {
  const { data, error } = await getSupabase()
    .from('channels')
    .select('username')
    .eq('source', 'telegram')
    .eq('enabled', true)
    .eq('opted_out', false);
  if (error) {
    log.error({ err: error }, 'refresh tracked channels failed');
    return;
  }
  tracked = new Set((data ?? []).map((r) => String(r.username).toLowerCase()));
  log.info({ count: tracked.size }, 'tracked channels refreshed');
}
await refreshTracked();
setInterval(() => void refreshTracked(), 5 * 60_000);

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

const client = telegramClient();
await client.connect();
log.info('connected to Telegram');

async function onMessage(event: NewMessageEvent) {
  const msg = event.message;
  const text = msg.message ?? '';
  if (!text) return;
  const chat = await msg.getChat();
  if (!(chat instanceof Api.Channel) || !chat.username) return;
  const username = chat.username.toLowerCase();
  if (!tracked.has(username)) return;

  const claim = await completeClaim(username, text);
  if (claim.claimed && claim.userId) {
    await enqueueNotification({
      userId: claim.userId,
      type: 'channel_claimed',
      title: 'Channel claimed',
      body: `@${username} is now linked to your CodeDrop profile. Spotted history stays labelled and off the leaderboard.`,
      data: { username },
    });
    log.info({ channel: username, userId: claim.userId }, 'channel claimed');
  }

  const outcomes = await ingestPost(
    {
      source: 'telegram',
      channel: `@${username}`,
      messageId: String(msg.id),
      url: `https://t.me/${username}/${msg.id}`,
      postedAt: new Date(msg.date * 1000),
      text,
    },
    { resolver, store },
  );
  if (outcomes.length) log.info({ channel: username, outcomes }, 'post ingested');
}

client.addEventHandler((e: NewMessageEvent) => {
  onMessage(e).catch((err) => log.error({ err }, 'ingest failed'));
}, new NewMessage({}));

process.on('SIGTERM', async () => {
  await client.disconnect();
  process.exit(0);
});
