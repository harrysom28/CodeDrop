import { filterRoomMessage, slowModeBlocked } from '../core/moderation.js';
import { HttpError } from '../errors.js';
import { mapRoom, mapRoomMessage } from '../mappers.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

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

export async function listRooms() {
  await ensureGeneralRoom();
  const nowIso = new Date().toISOString();
  const rows = unwrap(
    await getSupabase()
      .from('rooms')
      .select('*')
      .eq('closed', false)
      .or(`kind.in.(general,club,tipster),and(kind.eq.fixture,opens_at.lte.${nowIso},closes_at.gt.${nowIso})`)
      .order('kind', { ascending: true })
      .order('title', { ascending: true })
      .limit(100),
    'listRooms',
  );
  return (rows ?? []).map((r) => mapRoom(r as Record<string, unknown>));
}

export async function postMessage(input: {
  roomId: string;
  userId: string;
  text?: string;
  pickId?: string;
}) {
  if (!isUuid(input.roomId)) throw new HttpError(404, 'Room not found');
  const sb = getSupabase();
  const room = unwrap(
    await sb.from('rooms').select('*').eq('id', input.roomId).maybeSingle(),
    'rooms find',
  );
  if (!room || room.closed) throw new HttpError(404, 'Room not found');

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
    throw new HttpError(429, 'Slow mode — wait a few seconds');
  }

  const user = unwrap(
    await sb.from('users').select('role, handle, display_name').eq('id', input.userId).maybeSingle(),
    'room post user lookup',
  );
  const authorLabel = user?.handle ? `@${user.handle}` : (user?.display_name ?? 'Member');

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
          kind: 'slip',
          pick_id: pick.id,
          text: input.text?.slice(0, 500) ?? null,
        })
        .select('*')
        .single(),
      'room_messages insert slip',
    );
    lastSent.set(key, new Date());
    return mapRoomMessage(msg as Record<string, unknown>);
  }

  const text = input.text ?? '';
  const filtered = filterRoomMessage(text);
  if (!filtered.ok) throw new HttpError(400, filtered.reason);

  const msg = unwrap(
    await sb
      .from('room_messages')
      .insert({
        room_id: room.id,
        user_id: input.userId,
        author_label: authorLabel,
        kind: 'text',
        text: text.trim(),
      })
      .select('*')
      .single(),
    'room_messages insert text',
  );
  lastSent.set(key, new Date());
  return mapRoomMessage(msg as Record<string, unknown>);
}

export async function reportMessage(messageId: string, reporterId: string) {
  if (!isUuid(messageId)) throw new HttpError(404, 'Message not found');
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

export async function agreeMessage(messageId: string, userId: string) {
  if (!isUuid(messageId)) throw new HttpError(404, 'Message not found');
  const { data, error } = await getSupabase().rpc('room_agree_message', {
    p_message_id: messageId,
    p_user_id: userId,
  });
  if (error) {
    if (error.code === 'P0001') throw new HttpError(404, 'Message not found');
    throw new Error(`room_agree_message: ${error.message}`);
  }
  return { agreeCount: Number(data ?? 0) };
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
