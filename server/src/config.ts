import 'dotenv/config';
import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),

  /** Supabase project URL and server-only secret key (sb_secret_... or legacy service_role JWT). */
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SECRET_KEY: z.string().optional(),
  /** Fallback alias for legacy Supabase env name. */
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_PUBLISHABLE_KEY: z.string().optional(),

  /** "dev" trusts x-user-id (UUID). Never allowed in production; use AUTH_MODE=supabase. */
  AUTH_MODE: z.enum(['dev', 'supabase']).default('dev'),
  ADMIN_USER_IDS: z.string().default('').transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),

  TELEGRAM_API_ID: z.coerce.number().optional(),
  TELEGRAM_API_HASH: z.string().optional(),
  TELEGRAM_SESSION: z.string().default(''),
  /** More reader accounts, comma-separated. Channels are shared out and readers cover for each other. */
  TELEGRAM_EXTRA_SESSIONS: z
    .string()
    .default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),
  TELEGRAM_JOIN_PER_RUN: z.coerce.number().default(10),

  SPORTYBET_SHARE_URL: z.string().optional(),
  BET9JA_SHARE_URL: z.string().optional(),
  BETKING_SHARE_URL: z.string().optional(),
  MSPORT_SHARE_URL: z.string().optional(),
  BOOKIE_MIN_INTERVAL_MS: z.coerce.number().default(1500),
  /**
   * Manage Bet Codes API key (managebetcodes.app). When set, codes from every supported bookie are
   * decoded through it; SportyBet still tries its own site first because that's free.
   */
  MBC_API_KEY: z.string().optional(),
  MBC_BASE_URL: z.string().optional(),
  /** Their start times have no timezone; we assume Lagos (UTC+1 = 60). */
  MBC_TIME_OFFSET_MINUTES: z.coerce.number().default(60),
  MBC_MIN_INTERVAL_MS: z.coerce.number().default(1100),
  /** Comma-separated bookies whose resolvers may run. Unverified ones stay off in production. */
  ENABLED_BOOKIES: z
    .string()
    .default('sportybet')
    .transform((s) => s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),

  /** api-sports.io / API-Football key. Without it, settlement stays pending. */
  API_FOOTBALL_KEY: z.string().optional(),
  /**
   * API-Football league ids the match agent covers. Default: Premier League, Championship, La Liga,
   * Serie A, Bundesliga, Ligue 1, Eredivisie, Primeira Liga, Champions League, Europa League, NPFL.
   */
  MATCH_LEAGUES: z
    .string()
    .default('39,40,140,135,78,61,88,94,2,3,399')
    .transform((s) => s.split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0)),

  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),

  SUBSCRIPTIONS_ENABLED: z
    .string()
    .default('false')
    .transform((s) => s === 'true' || s === '1'),
  /** Bets and challenges in naira from the wallet, with deposits and withdrawals. Needs a betting licence. */
  MONEY_PLAY_ENABLED: z
    .string()
    .default('false')
    .transform((s) => s === 'true' || s === '1'),
  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(10_000).default(2000),
  /** Looks picks up again before kickoff to work out CLV. Uses a paid lookup per pick and kickoff. */
  ODDS_SNAPSHOTS_ENABLED: z
    .string()
    .default('false')
    .transform((s) => s === 'true' || s === '1'),
  ANCHORING_ENABLED: z
    .string()
    .default('false')
    .transform((s) => s === 'true' || s === '1'),
  ANCHOR_PRIVATE_KEY: z.string().optional(),
  ANCHOR_RPC_URL: z.string().optional(),
  ANCHOR_CHAIN_ID: z.coerce.number().optional(),

  PAYSTACK_SECRET_KEY: z.string().optional(),
  PAYSTACK_WEBHOOK_SECRET: z.string().optional(),

  ID_VERIFIER: z.enum(['none', 'dojah', 'smile']).default('none'),
  ID_VERIFIER_ALLOW_STUB: z
    .string()
    .default('false')
    .transform((s) => s === 'true' || s === '1'),
  DOJAH_APP_ID: z.string().optional(),
  DOJAH_SECRET_KEY: z.string().optional(),
  SMILE_API_KEY: z.string().optional(),
  SMILE_PARTNER_ID: z.string().optional(),
});

/** Settings a live server can't run safely without. */
function missingInProduction(c: z.infer<typeof Env>): string[] {
  const missing: string[] = [];
  if (!c.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!c.SUPABASE_SECRET_KEY && !c.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SECRET_KEY');
  if (!c.SUPABASE_PUBLISHABLE_KEY) missing.push('SUPABASE_PUBLISHABLE_KEY');
  if (c.AUTH_MODE !== 'supabase') missing.push('AUTH_MODE=supabase');
  if (c.MONEY_PLAY_ENABLED) {
    // Never take money that people couldn't then withdraw.
    if (!c.PAYSTACK_SECRET_KEY) missing.push('PAYSTACK_SECRET_KEY');
    if (c.ID_VERIFIER === 'none') missing.push('ID_VERIFIER');
  }
  return missing;
}

/**
 * Reads settings from environment variables. An empty value counts as not set, so `KEY=` can't stand
 * in for a secret. Refuses to start in production when something essential is missing.
 */
export function parseConfig(env: Record<string, string | undefined>) {
  const parsed = Env.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v?.trim())));
  if (parsed.NODE_ENV === 'production') {
    const missing = missingInProduction(parsed);
    if (missing.length) throw new Error(`Refusing to start in production. Set: ${missing.join(', ')}`);
  }
  return parsed;
}

export const config = parseConfig(process.env);
export type Config = typeof config;

export function supabaseSecretKey(): string | undefined {
  return config.SUPABASE_SECRET_KEY || config.SUPABASE_SERVICE_ROLE_KEY || undefined;
}

/** Test-only override so suites can flip AUTH_MODE without reloading the process. */
let authModeOverride: Config['AUTH_MODE'] | undefined;

export function setAuthModeForTests(mode: Config['AUTH_MODE'] | undefined) {
  authModeOverride = mode;
}

export function authMode(): Config['AUTH_MODE'] {
  return authModeOverride ?? config.AUTH_MODE;
}

/** Test-only override, as above. */
let moneyPlayOverride: boolean | undefined;

export function setMoneyPlayForTests(on: boolean | undefined) {
  moneyPlayOverride = on;
}

/** Whether bets and challenges are in naira (true) or free points. */
export function moneyPlay(): boolean {
  return moneyPlayOverride ?? config.MONEY_PLAY_ENABLED;
}
