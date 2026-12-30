import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';

/** Finds the booking code in whatever was copied: a bare code, a share link or a whole tip message. */
export function readPastedCode(text: string): { code: string; bookie?: Bookie } | null {
  const trimmed = text.trim();
  const link = /[?&]shareCode=([a-z0-9]{4,16})\b/i.exec(trimmed);
  if (link) return { code: link[1]!.toUpperCase(), bookie: 'sportybet' };
  if (/^[a-z0-9]{4,16}$/i.test(trimmed)) return { code: trimmed.toUpperCase() };

  const words = trimmed.replace(/https?:\/\/\S+/g, ' ');
  const code =
    /\bcode\b[\s:=-]*([A-Z0-9]*\d[A-Z0-9]*)\b/i.exec(words)?.[1] ??
    words.match(/\b[A-Z0-9]{5,12}\b/g)?.find((w) => /\d/.test(w) && /[A-Z]/.test(w));
  if (!code || code.length < 4 || code.length > 16) return null;

  const named = BOOKIES.filter((b) => words.toLowerCase().includes(BOOKIE_LABELS[b].toLowerCase()));
  return { code: code.toUpperCase(), bookie: named.length === 1 ? named[0] : undefined };
}
