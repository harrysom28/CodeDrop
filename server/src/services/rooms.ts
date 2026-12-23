import { filterRoomMessage, slowModeBlocked } from '../core/moderation.js';
import { HttpError } from '../errors.js';
import { mapRoom, mapRoomMessage } from '../mappers.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';
import { fixtureById, upcomingFixtures } from './matches.js';
import { enqueueNotification } from './notifications.js';
import { challengeById, challengesByIds } from './points.js';

const MATCH_ROOM_CLOSES_MS = 4 * 3600_000;

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(fn, args);
  if (error?.code === 'P0001') throw new HttpError(404, 'Message not found');
  if (error?.code === 'P0014') throw new HttpError(400, "You can't agree with your own message");
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

const lastSent = new Map<string, Date>();

export async function ensureGeneralRoom() {
  const sb = getSupabase();
  const row = unwrap(
    await sb
      .from('rooms')
      .upsert(
        { kind: 'general', key: 'general', title: 'General banter', slow_mode_ms: 3000 },
        { onConflict: 'kind,key', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle(),
    'ensureGeneralRoom',
  );
  if (row) return mapRoom(row as Record<string, unknown>);
  const existing = unwrap(
    await sb.from('rooms').select('*').eq('kind', 'general').eq('key', 'general').single(),
    'ensureGeneralRoom fetch',
  );
  return mapRoom(existing as Record<string, unknown>);
}

export async function listRooms(viewer?: string) {
  await ensureGeneralRoom();
  const rows = await rpc<Array<Record<string, any>>>('room_list', { p_viewer: viewer ?? null });
  return rows.map((r) => ({
    id: r.id,
    _id: r.id,
    kind: r.kind,
    key: String(r.key),
    title: r.title,
    closesAt: r.closes_at,
    match: r.fixture,
    last: r.last_at ? { author: r.last_author, text: r.last_text, at: r.last_at } : null,
    messagesToday: Number(r.today),
  }));
}

/** The next few matches nobody has opened a room for yet. */
export async function matchesToDiscuss(openKeys: Set<string>, now = new Date()) {
  return (await upcomingFixtures(now))
    .filter((f) => !openKeys.has(f.id))
    .slice(0, 5)
    .map((f) => ({ id: f.id, homeTeam: f.homeTeam, awayTeam: f.awayTeam, kickoff: f.kickoff, league: f.league }));
}

/** One room per match, made the first time someone wants to talk about it. It closes four hours after kickoff. */
export async function openMatchRoom(fixtureId: string) {
  const f = await fixtureById(fixtureId);
  const closesAt = new Date(Date.parse(f.kickoff) + MATCH_ROOM_CLOSES_MS);
  if (f.status === 'void' || closesAt <= new Date()) throw new HttpError(409, 'This match is over, so its chat is closed', 'room_closed');
  const sb = getSupabase();
  unwrap(
    await sb.from('rooms').upsert(
      { kind: 'fixture', key: f.id, title: `${f.homeTeam} vs ${f.awayTeam}`, opens_at: new Date().toISOString(), closes_at: closesAt.toISOString() },
      { onConflict: 'kind,key', ignoreDuplicates: true },
    ),
    'openMatchRoom',
  );
  // A kickoff that moved since the room was made moves its closing time too.
  const row = unwrap(
    await sb.from('rooms').update({ closes_at: closesAt.toISOString() }).eq('kind', 'fixture').eq('key', f.id).select('id, closed').single(),
    'openMatchRoom times',
  );
  if (row!.closed) throw new HttpError(409, 'This chat is closed', 'room_closed');
  return { id: String(row!.id) };
}

const isOver = (room: { closed?: unknown; closes_at?: unknown }) =>
  Boolean(room.closed) || (Boolean(room.closes_at) && new Date(String(room.closes_at)) <= new Date());

export async function roomDetail(roomId: string, viewer?: string) {
  const sb = getSupabase();
  const room = isUuid(roomId) ? unwrap(await sb.from('rooms').select('*').eq('id', roomId).maybeSingle(), 'room detail') : null;
  if (!room || room.closed) throw new HttpError(404, 'Room not found');
  const match = room.kind === 'fixture' && isUuid(String(room.key)) ? await fixtureById(String(room.key)).catch(() => null) : null;
  const me = viewer ? unwrap(await sb.from('users').select('handle, role').eq('id', viewer).maybeSingle(), 'room viewer') : null;
  return {
    ...mapRoom(room as Record<string, unknown>),
    over: isOver(room),
    match: match && {
      id: match.id,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      kickoff: match.kickoff,
      league: match.league,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
      pick: match.pick && { label: match.pick.label, chance: match.pick.chance },
    },
    needsName: Boolean(viewer) && !me?.handle,
    canShareSlips: me?.role === 'tipster' || me?.role === 'admin',
  };
}

export async function roomFeed(roomId: string, viewer?: string) {
  if (!isUuid(roomId)) throw new HttpError(404, 'Room not found');
  const rows = await rpc<Array<Record<string, any>>>('room_feed', { p_room_id: roomId, p_viewer: viewer ?? null });
  const posted = rows.some((m) => m.kind === 'challenge')
    ? (unwrap(
        await getSupabase().from('room_messages').select('id, challenge_id').in('id', rows.filter((m) => m.kind === 'challenge').map((m) => m.id)),
        'room challenges',
      ) ?? [])
    : [];
  const challenges = await challengesByIds(posted.flatMap((p) => (p.challenge_id ? [String(p.challenge_id)] : [])), viewer);
  const challengeOf = (id: string) => challenges.find((c) => c.id === posted.find((p) => p.id === id)?.challenge_id) ?? null;
  return rows.reverse().map((m) => ({
    id: m.id,
    _id: m.id,
    kind: m.kind,
    text: m.text ?? undefined,
    author: m.author,
    tipsterId: m.tipster_id,
    mine: m.mine,
    agreed: m.agreed,
    agreeCount: m.agree_count,
    replyTo: m.reply,
    challenge: challengeOf(m.id),
    slip: m.slip && { ...m.slip, odds: Number(m.slip.odds) },
    createdAt: m.created_at,
  }));
}

/** A tipster's own slips that haven't started, for sharing into a chat. */
export async function shareableSlips(userId: string) {
  const rows =
    unwrap(
      await getSupabase()
        .from('picks')
        .select('id, total_odds, legs, first_kickoff')
        .eq('tipster_id', userId)
        .eq('result', 'pending')
        .gt('first_kickoff', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(20),
      'shareable slips',
    ) ?? [];
  return rows.map((r) => ({ id: String(r.id), odds: Number(r.total_odds), legs: r.legs, firstKickoff: r.first_kickoff }));
}

export async function postMessage(input: {
  roomId: string;
  userId: string;
  text?: string;
  pickId?: string;
  challengeId?: string;
  replyToId?: string;
}) {
  if (!isUuid(input.roomId)) throw new HttpError(404, 'Room not found');
  const sb = getSupabase();
  const room = unwrap(
    await sb.from('rooms').select('*').eq('id', input.roomId).maybeSingle(),
    'rooms find',
  );
  if (!room || room.closed) throw new HttpError(404, 'Room not found');
  if (isOver(room)) throw new HttpError(409, 'This match is over, so its chat is closed', 'room_closed');

  const ban = unwrap(
    await sb.from('room_bans').select('banned, muted_until').eq('room_id', room.id).eq('user_id', input.userId).maybeSingle(),
    'room_bans find',
  );
  if (ban?.banned) throw new HttpError(403, 'You are banned from this room');
  if (ban?.muted_until && new Date(String(ban.muted_until)) > new Date()) {
    throw new HttpError(403, 'You are muted in this room');
  }

  const key = `${room.id}:${input.userId}`;
  if (slowModeBlocked(lastSent.get(key), new Date(), Number(room.slow_mode_ms ?? 5000))) {
    throw new HttpError(429, 'Wait a few seconds before sending again');
  }

  const user = unwrap(
    await sb.from('users').select('role, handle').eq('id', input.userId).maybeSingle(),
    'room post user lookup',
  );
  if (!user?.handle) throw new HttpError(409, 'Choose a name before you chat', 'name_required');
  const authorLabel = `@${user.handle}`;
  const replyTo = input.replyToId ? await visibleMessage(input.replyToId) : null;
  if (replyTo && replyTo.room_id !== room.id) throw new HttpError(404, 'Message not found');

  if (input.text) {
    const filtered = filterRoomMessage(input.text);
    if (!filtered.ok) throw new HttpError(400, filtered.reason);
  }

  if (input.pickId) {
    if (!isUuid(input.pickId)) throw new HttpError(404, 'Pick not found');
    if (user?.role !== 'tipster' && user?.role !== 'admin') {
      throw new HttpError(403, 'Only verified tipsters can share slips here');
    }
    const pick = unwrap(
      await sb.from('picks').select('id, tipster_id').eq('id', input.pickId).maybeSingle(),
      'room share pick lookup',
    );
    if (!pick || pick.tipster_id !== input.userId) throw new HttpError(404, 'Pick not found');
    const msg = unwrap(
      await sb
        .from('room_messages')
        .insert({
          room_id: room.id,
          user_id: input.userId,
          author_label: authorLabel,
          reply_to_id: replyTo?.id ?? null,
          kind: 'slip',
          pick_id: pick.id,
          text: input.text?.slice(0, 500) ?? null,
        })
        .select('*')
        .single(),
      'room_messages insert slip',
    );
    lastSent.set(key, new Date());
    await tellAuthor(replyTo, input.userId, authorLabel, 'Shared a slip', String(room.id));
    return mapRoomMessage(msg as Record<string, unknown>);
  }

  const challenge = input.challengeId ? await challengeToPost(input.challengeId, input.userId, room) : null;
  const text = challenge ? `Challenge: ${challenge.label}` : (input.text ?? '');

  const msg = unwrap(
    await sb
      .from('room_messages')
      .insert({
        room_id: room.id,
        user_id: input.userId,
        author_label: authorLabel,
        reply_to_id: replyTo?.id ?? null,
        kind: challenge ? 'challenge' : 'text',
        challenge_id: challenge?.id ?? null,
        text: text.trim(),
      })
      .select('*')
      .single(),
    'room_messages insert text',
  );
  lastSent.set(key, new Date());
  await tellAuthor(replyTo, input.userId, authorLabel, text.trim(), String(room.id));
  return mapRoomMessage(msg as Record<string, unknown>);
}

/** Your own challenge, still open to anyone, posted once in a chat it belongs in. */
async function challengeToPost(id: string, userId: string, room: { id?: unknown; kind?: unknown; key?: unknown }) {
  const c = await challengeById(id, userId);
  if (!c.mine) throw new HttpError(403, 'You can only post your own challenges');
  if (c.invited) throw new HttpError(409, `This challenge is only for ${c.invited}`);
  if (c.status !== 'open' || Date.parse(c.kickoff) <= Date.now()) throw new HttpError(409, 'This challenge is no longer open');
  if (room.kind === 'fixture' && room.key !== c.fixtureId) throw new HttpError(400, 'This chat is about another match');
  const already = unwrap(
    await getSupabase().from('room_messages').select('id').eq('room_id', String(room.id)).eq('challenge_id', id).eq('hidden', false).limit(1),
    'challenge posted check',
  );
  if (already?.length) throw new HttpError(409, 'This challenge is already in the chat', 'already_posted');
  return c;
}

interface Target {
  id: string;
  user_id: string;
  room_id: string;
}

export async function visibleMessage(id: string): Promise<Target> {
  const row = isUuid(id)
    ? unwrap(await getSupabase().from('room_messages').select('id, user_id, room_id').eq('id', id).eq('hidden', false).maybeSingle(), 'room message')
    : null;
  if (!row) throw new HttpError(404, 'Message not found');
  return row as unknown as Target;
}

/** Tells someone they got a reply, unless they are talking to themselves or have blocked the sender. */
async function tellAuthor(to: Target | null, from: string, label: string, text: string, roomId: string) {
  if (!to || to.user_id === from) return;
  const blocked = unwrap(
    await getSupabase().from('user_blocks').select('blocker_id').eq('blocker_id', to.user_id).eq('blocked_id', from).maybeSingle(),
    'reply block check',
  );
  if (blocked) return;
  await enqueueNotification({ userId: to.user_id, type: 'mention', title: `${label} replied`, body: text.slice(0, 140), data: { roomId } }).catch(
    () => undefined,
  );
}

/** Takes down your own message. Its text is kept, out of sight, in case it had been reported. */
export async function deleteMessage(messageId: string, userId: string) {
  const m = await visibleMessage(messageId);
  if (m.user_id !== userId) throw new HttpError(403, 'You can only delete your own messages');
  unwrap(
    await getSupabase().from('room_messages').update({ hidden: true, deleted_at: new Date().toISOString() }).eq('id', m.id),
    'delete message',
  );
}

/** Hides everything this message's author writes, in every room, from the person blocking. */
export async function blockAuthor(messageId: string, userId: string) {
  const m = await visibleMessage(messageId);
  if (m.user_id === userId) throw new HttpError(400, "You can't block yourself");
  unwrap(
    await getSupabase()
      .from('user_blocks')
      .upsert({ blocker_id: userId, blocked_id: m.user_id }, { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true }),
    'block author',
  );
}

export async function unblockEveryone(userId: string) {
  unwrap(await getSupabase().from('user_blocks').delete().eq('blocker_id', userId), 'unblock');
}

export async function reportMessage(messageId: string, reporterId: string) {
  if ((await visibleMessage(messageId)).user_id === reporterId) throw new HttpError(400, "You can't report your own message");
  const { data, error } = await getSupabase().rpc('room_report_message', {
    p_message_id: messageId,
    p_user_id: reporterId,
  });
  if (error) {
    if (error.code === 'P0001') throw new HttpError(404, 'Message not found');
    throw new Error(`room_report_message: ${error.message}`);
  }
  const row = Array.isArray(data) ? data[0] : data;
  return { reportCount: Number(row?.report_count ?? 0), hidden: Boolean(row?.hidden) };
}

export async function setAgree(messageId: string, userId: string, on: boolean) {
  if (!isUuid(messageId)) throw new HttpError(404, 'Message not found');
  return { agreeCount: await rpc<number>('room_set_agree', { p_message_id: messageId, p_user_id: userId, p_on: on }), agreed: on };
}

export async function moderationQueue() {
  const rows = unwrap(
    await getSupabase()
      .from('room_messages')
      .select('*')
      .gte('report_count', 1)
      .order('report_count', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100),
    'moderationQueue',
  );
  return (rows ?? []).map((r) => mapRoomMessage(r as Record<string, unknown>));
}
