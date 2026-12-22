import { completeClaim } from '../services/claim.js';
import { QUEUE, retireEditedCodes, saveFoundCodes } from '../services/codeQueue.js';
import { foundCodes } from '../services/ingest.js';
import { enqueueNotification } from '../services/notifications.js';
import { getSupabase, unwrap } from '../supabase.js';

/** The parts of a Telegram message we use. */
export interface ChannelMessage {
  id: number;
  /** Unix seconds. */
  date: number;
  message?: string;
  editDate?: number;
  /** Set when Telegram only counts reactions or buttons as the edit. */
  editHide?: boolean;
}

export interface MessageReader {
  /** Newest first. */
  iterMessages(channel: string, opts: { limit: number; minId?: number }): AsyncIterable<ChannelMessage>;
}

/** More than any channel posts in a day; only a guard against reading without end. */
const MAX_MESSAGES = 1000;

/**
 * When the text we are looking at was published. An edit counts from the edit, otherwise a channel
 * could swap in a winning code after kickoff and be credited with the original time.
 */
function publishedAt(msg: ChannelMessage): Date {
  return new Date((isEdited(msg) ? msg.editDate! : msg.date) * 1000);
}

function isEdited(msg: ChannelMessage): boolean {
  return Boolean(msg.editDate && !msg.editHide);
}

/** Completes a channel claim if the post holds one, and saves its codes. Handles edits too. Safe to repeat. */
export async function handlePost(username: string, msg: ChannelMessage): Promise<number> {
  const text = msg.message ?? '';
  const found = foundCodes({
    source: 'telegram',
    channel: `@${username}`,
    messageId: String(msg.id),
    url: `https://t.me/${username}/${msg.id}`,
    postedAt: publishedAt(msg),
    text,
  });
  if (isEdited(msg)) {
    await retireEditedCodes(
      { source: 'telegram', channel: `@${username}`, messageId: String(msg.id) },
      found.map((f) => f.code),
      publishedAt(msg),
    );
  }
  if (!text) return 0;

  const claim = await completeClaim(username, text, publishedAt(msg));
  if (claim.claimed && claim.userId) {
    await enqueueNotification({
      userId: claim.userId,
      type: 'channel_claimed',
      title: 'Channel claimed',
      body: `@${username} is now linked to your CodeDrop profile. Spotted history stays labelled and off the leaderboard.`,
      data: { username },
    });
  }

  return saveFoundCodes(found);
}

/**
 * Reads what a channel posted since the last sweep. Live updates are only a fast path: anything they
 * missed (downtime, dropped connection, failed save) is picked up here, because the bookmark moves
 * only after every post before it is saved. With `recheckEdits` it also re-reads the last day's posts
 * for edits made while nothing was listening.
 */
export async function sweepChannel(
  reader: MessageReader,
  channel: { id: string; username: string; lastMessageId: number | null },
  now = new Date(),
  opts: { recheckEdits?: boolean } = {},
): Promise<{ posts: number; codes: number; truncated: boolean }> {
  const since = (now.getTime() - QUEUE.maxAgeMs) / 1000;
  const last = channel.lastMessageId ?? 0;
  const missed: ChannelMessage[] = [];
  let read = 0;
  let newest = last;
  for await (const msg of reader.iterMessages(channel.username, { limit: MAX_MESSAGES, minId: opts.recheckEdits ? 0 : last })) {
    read++;
    newest = Math.max(newest, msg.id);
    if (msg.date < since) break;
    if (msg.id <= last) {
      if (!opts.recheckEdits) break;
      if (!isEdited(msg)) continue;
    }
    missed.push(msg);
  }

  let codes = 0;
  for (const msg of missed.reverse()) codes += await handlePost(channel.username, msg); // oldest first

  if (newest > last) {
    unwrap(await getSupabase().from('channels').update({ last_message_id: newest }).eq('id', channel.id), 'channel bookmark');
  }
  return { posts: missed.length, codes, truncated: read >= MAX_MESSAGES };
}
