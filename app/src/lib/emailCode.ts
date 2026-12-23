/** Supabase lets you set the code length from 6 to 10 digits. */
export const MIN_CODE = 6;
export const MAX_CODE = 10;
export const RESEND_SECONDS = 60;
/** Supabase's own default life for a code. */
const CODE_LIFE_MS = 60 * 60_000;

export interface CodeSent {
  email: string;
  at: number;
}

/** The sign-in code in whatever was copied: the digits alone or the whole email. */
export const readEmailCode = (text: string) => text.match(/(?<!\d)\d{6,10}(?!\d)/)?.[0] ?? null;

/** Phones often close the app while someone reads their email. This is the code they still need to type. */
export const waitingFor = (sent: CodeSent | null, now = Date.now()) => (sent && now - sent.at < CODE_LIFE_MS ? sent.email : null);

export const resendWait = (sent: CodeSent | null, now = Date.now()) =>
  sent ? Math.min(RESEND_SECONDS, Math.max(0, Math.ceil(RESEND_SECONDS - (now - sent.at) / 1000))) : 0;
