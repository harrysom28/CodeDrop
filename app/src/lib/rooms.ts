import type { Challenge } from './matches';
import type { SlipLeg } from './slipText';

export interface RoomMatch {
  id: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  league: string;
}
export interface RoomRow {
  id: string;
  kind: string;
  title: string;
  match: Omit<RoomMatch, 'id'> | null;
  last: { author: string; text: string; at: string } | null;
  messagesToday: number;
}
export interface RoomDetail {
  id: string;
  kind: string;
  title: string;
  over: boolean;
  match: (RoomMatch & { homeGoals: number | null; awayGoals: number | null; pick: { label: string; chance: number } | null }) | null;
  needsName: boolean;
  canShareSlips: boolean;
}
export interface RoomSlip {
  id: string;
  odds: number;
  result: string;
  firstKickoff: string;
  games: number;
  locked: boolean;
  firstLeg: SlipLeg | null;
}
export interface RoomMessage {
  id: string;
  text?: string;
  author: string;
  tipsterId: string | null;
  mine: boolean;
  agreed: boolean;
  agreeCount: number;
  replyTo: { author: string; text: string; gone?: undefined } | { gone: true } | null;
  slip: RoomSlip | null;
  challenge: Challenge | null;
  createdAt: string;
}

const GROUP_MS = 5 * 60_000;

/** A name and time are shown once for a run of messages one person sends close together. */
export function startsRun(m: Pick<RoomMessage, 'author' | 'createdAt'>, before?: Pick<RoomMessage, 'author' | 'createdAt'>): boolean {
  return !before || before.author !== m.author || Date.parse(m.createdAt) - Date.parse(before.createdAt) > GROUP_MS;
}

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.floor((now - Date.parse(iso)) / 60_000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)}h`;
  return `${Math.floor(mins / (24 * 60))}d`;
}
