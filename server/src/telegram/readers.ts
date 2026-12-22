import { createHash } from 'node:crypto';
import { config } from '../config.js';
import type { MessageReader } from './sweep.js';

/** Every reader account we have a session for, the main one first. */
export function readerSessions(c: Pick<typeof config, 'TELEGRAM_SESSION' | 'TELEGRAM_EXTRA_SESSIONS'> = config): string[] {
  const sessions = [...new Set([c.TELEGRAM_SESSION, ...c.TELEGRAM_EXTRA_SESSIONS].filter(Boolean))];
  if (!sessions.length) throw new Error('Set TELEGRAM_SESSION first: npm run telegram:login');
  return sessions;
}

/**
 * Which readers should look after a channel, best first. Stable: adding a reader only moves the
 * channels it takes over, so accounts don't have to rejoin everything.
 */
export function rankReaders(username: string, count: number): number[] {
  const score = (i: number) => createHash('sha256').update(`${username.toLowerCase()}#${i}`).digest('hex');
  return Array.from({ length: count }, (_, i) => ({ i, s: score(i) }))
    .sort((a, b) => (a.s < b.s ? 1 : -1))
    .map((x) => x.i);
}

export interface PooledReader extends MessageReader {
  connected(): boolean;
  /** Milliseconds. Telegram asked this account to wait until then. */
  restUntil: number;
}

export class NoReaderError extends Error {}

/** Runs `fn` with the channel's reader, or the next one if that is offline, resting or fails. */
export async function withReader<R extends PooledReader, T>(
  readers: R[],
  username: string,
  fn: (reader: R) => Promise<T>,
  now = Date.now(),
): Promise<T> {
  let last: unknown;
  for (const i of rankReaders(username, readers.length)) {
    const reader = readers[i]!;
    if (!reader.connected() || reader.restUntil > now) continue;
    try {
      return await fn(reader);
    } catch (err) {
      last = err;
      const seconds = (err as { seconds?: number }).seconds;
      if (typeof seconds === 'number') reader.restUntil = now + seconds * 1000;
    }
  }
  throw last ?? new NoReaderError('every reader is offline or resting');
}
