import { parseLegs } from './db.js';
import type { Leg } from './core/types.js';

export interface MappedPick {
  id: string;
  _id: string;
  tipsterId: string;
  tipsterHandle?: string | null;
  bookie: string | null;
  code: string | null;
  legs: Leg[];
  totalOdds: number;
  stakeUnits: number;
  note?: string | null;
  visibility: string;
  verification: string;
  sourceVerified: boolean;
  lockedAt: string;
  firstKickoff: string;
  commitHash: string;
  salt?: string;
  revealed: boolean;
  anchorTx: string | null;
  merkleRoot: string | null;
  merkleProof: string[];
  result: string;
  profitUnits: number;
  clv?: number;
  settledAt: string | null;
  copyCount: number;
  createdAt: string;
  updatedAt: string;
}

export function mapPick(row: Record<string, unknown>, includeSalt = false): MappedPick {
  const id = String(row.id);
  const out: MappedPick = {
    id,
    _id: id,
    tipsterId: String(row.tipster_id),
    bookie: (row.bookie as string | null) ?? null,
    code: (row.code as string | null) ?? null,
    legs: parseLegs(row.legs),
    totalOdds: Number(row.total_odds),
    stakeUnits: Number(row.stake_units),
    note: (row.note as string | null) ?? undefined,
    visibility: String(row.visibility),
    verification: String(row.verification),
    sourceVerified: Boolean(row.source_verified),
    lockedAt: String(row.locked_at),
    firstKickoff: String(row.first_kickoff),
    commitHash: String(row.commit_hash),
    revealed: Boolean(row.revealed),
    anchorTx: (row.anchor_tx as string | null) ?? null,
    merkleRoot: (row.merkle_root as string | null) ?? null,
    merkleProof: Array.isArray(row.merkle_proof) ? (row.merkle_proof as string[]) : [],
    result: String(row.result),
    profitUnits: Number(row.profit_units ?? 0),
    clv: row.clv != null ? Number(row.clv) : undefined,
    settledAt: (row.settled_at as string | null) ?? null,
    copyCount: Number(row.copy_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  if (includeSalt && typeof row.salt === 'string') out.salt = row.salt;
  return out;
}

export function mapUserBet(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    userId: String(row.user_id),
    bookie: String(row.bookie),
    code: (row.code as string | null) ?? null,
    legs: parseLegs(row.legs),
    stakeNaira: Number(row.stake_naira),
    source: String(row.source),
    pickId: (row.pick_id as string | null) ?? null,
    result: String(row.result),
    returnNaira: Number(row.return_naira ?? 0),
    firstKickoff: String(row.first_kickoff),
    settledAt: (row.settled_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapRoom(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    kind: String(row.kind),
    key: String(row.key),
    title: String(row.title),
    slowModeMs: Number(row.slow_mode_ms ?? 5000),
    opensAt: (row.opens_at as string | null) ?? null,
    closesAt: (row.closes_at as string | null) ?? null,
    closed: Boolean(row.closed),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapRoomMessage(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    roomId: String(row.room_id),
    userId: row.user_id ? String(row.user_id) : undefined,
    authorLabel: (row.author_label as string | null) ?? null,
    kind: String(row.kind),
    text: (row.text as string | null) ?? undefined,
    pickId: (row.pick_id as string | null) ?? null,
    poll: row.poll ?? null,
    agreeCount: Number(row.agree_count ?? 0),
    reportCount: Number(row.report_count ?? 0),
    hidden: Boolean(row.hidden),
    createdAt: String(row.created_at),
  };
}

export function mapNotification(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    userId: String(row.user_id),
    type: String(row.type),
    title: String(row.title),
    body: String(row.body),
    data: row.data ?? null,
    readAt: (row.read_at as string | null) ?? null,
    pushedAt: (row.pushed_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

export function mapLedgerEntry(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    account: String(row.account),
    debit: Number(row.debit ?? 0),
    credit: Number(row.credit ?? 0),
    ref: String(row.ref),
    memo: (row.memo as string | null) ?? null,
    idempotencyKey: (row.idempotency_key as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

export function mapSubscription(row: Record<string, unknown>) {
  const id = String(row.id);
  return {
    id,
    _id: id,
    subscriberId: String(row.subscriber_id),
    tipsterId: String(row.tipster_id),
    amountNaira: Number(row.amount_naira),
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    status: String(row.status),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapSpendLimit(row: Record<string, unknown>) {
  return {
    userId: String(row.user_id),
    weeklyLimitNaira: Number(row.weekly_limit_naira ?? 50_000),
    pendingLimitNaira: row.pending_limit_naira != null ? Number(row.pending_limit_naira) : null,
    pendingLimitEffectiveAt: (row.pending_limit_effective_at as string | null) ?? null,
    updatedAt: String(row.updated_at),
  };
}
