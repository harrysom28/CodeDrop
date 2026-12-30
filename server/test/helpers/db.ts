import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { setSupabaseForTests } from '../../src/supabase.js';

/**
 * Real Postgres + the real migrations + the real supabase-js client. Only the HTTP layer between
 * them (PostgREST) is replaced, by the small translator below. It covers what these tests use,
 * including one level of embedded selects, and throws on anything else.
 *
 * With TEST_DATABASE_URL set (CI), each test file gets its own database on that server. Otherwise
 * a private cluster is started in a temp folder, which needs Postgres's initdb and pg_ctl on PATH.
 */
const MIGRATIONS = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));

/** The parts of a Supabase project our migrations assume. */
const SUPABASE_BASE = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  exception when duplicate_object or unique_violation then null;
  end $$;
  create schema auth;
  create table auth.users (id uuid primary key);
  grant usage on schema public to anon, authenticated;
  create publication supabase_realtime;
`;

let pool: pg.Pool | undefined;
let cleanup: (() => Promise<void>) | undefined;

export async function startTestDb() {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    const name = `cd_test_${process.pid}_${randomBytes(3).toString('hex')}`;
    const admin = new pg.Client({ connectionString: external });
    await admin.connect();
    await admin.query(`create database ${name}`);
    const url = new URL(external);
    url.pathname = `/${name}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    cleanup = async () => {
      // Not `with (force)`: the pool's connections may still be closing, and cutting them off throws
      // after the tests end. Postgres waits up to 5 seconds for them by itself.
      await admin.query(`drop database ${name}`);
      await admin.end();
    };
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'cdpg-'));
    const data = join(dir, 'data');
    const env = { ...process.env, LC_ALL: 'C' };
    cleanup = async () => rmSync(dir, { recursive: true, force: true });
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '-N'], { env, stdio: 'pipe' });
    execFileSync(
      'pg_ctl',
      ['-D', data, '-w', '-l', join(dir, 'log'), '-o', `-c listen_addresses='' -c fsync=off -k ${dir}`, 'start'],
      { env, stdio: 'ignore' },
    );
    pool = new pg.Pool({ host: dir, user: 'postgres', database: 'postgres' });
    cleanup = async () => {
      execFileSync('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { env, stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    };
  }

  await pool.query(SUPABASE_BASE);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    await pool.query(readFileSync(join(MIGRATIONS, file), 'utf8'));
  }
  setSupabaseForTests(
    createClient('http://db.test', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: postgrest },
    }),
  );
}

export async function stopTestDb() {
  setSupabaseForTests(undefined);
  await pool?.end();
  await cleanup?.();
  pool = cleanup = undefined;
}

export async function clearDb() {
  const { rows } = await db().query<{ t: string }>(
    `select string_agg(format('public.%I', tablename), ', ') as t from pg_tables where schemaname = 'public'`,
  );
  await db().query(`truncate ${rows[0]!.t}, auth.users cascade`);
}

function db(): pg.Pool {
  if (!pool) throw new Error('Call startTestDb() first');
  return pool;
}

/** Direct SQL as the database owner, for seeding and assertions. */
export async function sql<T extends pg.QueryResultRow = Record<string, any>>(text: string, params: unknown[] = []) {
  return (await db().query<T>(text, params)).rows;
}

/** Run a query with the permissions of a public client. */
export async function sqlAs(role: 'anon' | 'authenticated', text: string) {
  return asRole(role, async (c) => (await c.query(text)).rows);
}

/** Create a user; Supabase Auth identities need a matching auth.users row. */
/** An onboarded adult unless told otherwise. */
export async function createUser(overrides: Record<string, unknown> = {}): Promise<{ id: string }> {
  const fields: Record<string, unknown> = { over18_confirmed: true, ...overrides };
  const keys = Object.keys(fields);
  const [row] = await sql<{ id: string }>(
    `insert into public.users (${keys.map(ident)}) values (${keys.map((_, i) => `$${i + 1}`)}) returning id`,
    Object.values(fields),
  );
  return row!;
}

export async function createAuthUser(): Promise<string> {
  const [row] = await sql<{ id: string }>('insert into auth.users values (gen_random_uuid()) returning id');
  return row!.id;
}

let authOutage = false;
/** Make Supabase Auth's admin API fail, as in an outage. */
export function setAuthOutage(down: boolean) {
  authOutage = down;
}

// ── PostgREST stand-in ───────────────────────────────────────────────────────

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Test db: unsupported identifier "${name}"`);
  return `"${name}"`;
};
const OPS: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'like' };
/** Supabase's default cap on rows per response, which it applies silently. */
const MAX_ROWS = 1000;
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

async function asRole<T>(role: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (err) {
    await c.query('rollback');
    throw err;
  } finally {
    c.release();
  }
}

/** One condition, e.g. column `kind` with `eq.general` or `in.(a,b)`. */
function condition(col: string, raw: string, params: unknown[]): string {
  const negate = raw.startsWith('not.');
  const [, op, value] = /^([a-z]+)\.(.*)$/s.exec(negate ? raw.slice(4) : raw) ?? [];
  let clause: string;
  if (op === 'is' && value === 'null') clause = `${ident(col)} is null`;
  else if (op === 'in') {
    params.push(value!.slice(1, -1).split(',').map((v) => v.replace(/^"|"$/g, '')));
    clause = `${ident(col)}::text = any($${params.length})`;
  } else if (op && OPS[op]) {
    params.push(op === 'like' ? value!.replaceAll('*', '%') : value);
    clause = `${ident(col)} ${OPS[op]} $${params.length}`;
  } else throw new Error(`Test db: unsupported filter ${col}=${raw}`);
  return negate ? `not (${clause})` : clause;
}

/** A group such as `(kind.eq.a,and(x.gt.1,y.lt.2))`, split on the commas outside inner brackets. */
function group(joiner: 'or' | 'and', raw: string, params: unknown[]): string {
  const parts: string[] = [''];
  let depth = 0;
  for (const c of raw.slice(1, -1)) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += c;
  }
  const clauses = parts.map((part) => {
    const [, inner, body] = /^(or|and)(\(.*\))$/s.exec(part) ?? [];
    if (inner) return group(inner as 'or' | 'and', body!, params);
    const dot = part.indexOf('.');
    return condition(part.slice(0, dot), part.slice(dot + 1), params);
  });
  return `(${clauses.join(` ${joiner} `)})`;
}

function where(query: URLSearchParams, params: unknown[]): string {
  const clauses: string[] = [];
  for (const [col, raw] of query) {
    if (RESERVED.has(col)) continue;
    clauses.push(col === 'or' || col === 'and' ? group(col, raw, params) : condition(col, raw, params));
  }
  return clauses.length ? ` where ${clauses.join(' and ')}` : '';
}

function columns(select: string | null): string {
  if (!select || select === '*') return '*';
  return select.split(',').map((c) => (c.trim() === '*' ? '*' : ident(c.trim()))).join(', ');
}

/** Like `columns`, plus embeds such as `users!picks_tipster_id_fkey(handle)`, found by foreign key. */
async function columnsWithEmbeds(select: string | null, table: string): Promise<string> {
  const plain: string[] = [];
  const embeds: string[] = [];
  for (const part of (select ?? '*').match(/[^,(]+(?:\([^)]*\))?/g) ?? []) {
    const [, alias, other, fk, cols] = /^\s*(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/s.exec(part) ?? [];
    if (!other) {
      plain.push(part);
      continue;
    }
    const links = await sql<{ own: boolean; col: string }>(
      `select c.conrelid = $1::regclass as own, a.attname as col
       from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and ($3::text is null or c.conname = $3)
         and ((c.conrelid = $1::regclass and c.confrelid = $2::regclass) or (c.conrelid = $2::regclass and c.confrelid = $1::regclass))`,
      [`public.${table}`, `public.${other}`, fk ?? null],
    );
    if (links.length !== 1) throw new Error(`Test db: ambiguous or unknown embed "${part}"`);
    const { own, col } = links[0]!;
    const row = `select ${columns(cols!)} from public.${ident(other)} e where ${own ? `e.id = t.${ident(col)}` : `e.${ident(col)} = t.id`}`;
    embeds.push(
      own ? `(select to_json(r) from (${row}) r) as ${ident(alias ?? other)}` : `(select coalesce(json_agg(r), '[]') from (${row}) r) as ${ident(alias ?? other)}`,
    );
  }
  return [columns(plain.join(',')), ...embeds].join(', ');
}

const postgrest: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  const prefer = headers.get('prefer') ?? '';
  const q = url.searchParams;
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const reply = (status: number, json?: unknown, extra: Record<string, string> = {}) =>
    new Response(json === undefined ? null : JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json', ...extra },
    });

  const authUser = /^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/.exec(url.pathname)?.[1];
  if (authUser && (method === 'GET' || method === 'DELETE')) {
    if (authOutage) return reply(500, { code: 'unexpected_failure', msg: 'outage' });
    const action = method === 'GET' ? 'select id from auth.users where id = $1' : 'delete from auth.users where id = $1 returning id';
    const [user] = await sql(action, [authUser]);
    return user ? reply(200, user) : reply(404, { code: 'user_not_found', msg: 'User not found' });
  }

  const path = url.pathname.replace('/rest/v1/', '');
  try {
    if (path.startsWith('rpc/')) {
      const fn = path.slice(4);
      const args = Object.entries(body ?? {});
      const call = `public.${ident(fn)}(${args.map(([k], i) => `${ident(k)} => $${i + 1}`)})`;
      // A list of objects is a jsonb argument; pg would send any array as a Postgres array.
      const values = args.map(([, v]) => (Array.isArray(v) && v.some((x) => typeof x === 'object') ? JSON.stringify(v) : v));
      const [meta] = await sql<{ proretset: boolean }>(
        `select proretset from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace`,
        [fn],
      );
      const out = await asRole('service_role', async (c) =>
        meta?.proretset
          ? (await c.query(`select coalesce(json_agg(r), '[]') as out from (select * from ${call} limit ${MAX_ROWS}) r`, values)).rows[0].out
          : (await c.query(`select to_json(${call}) as out`, values)).rows[0].out,
      );
      return reply(200, out);
    }

    const table = `public.${ident(path)}`;
    const params: unknown[] = [];
    let text: string;
    if (method === 'GET' || method === 'HEAD') {
      const order = (q.get('order') ?? '')
        .split(',')
        .filter(Boolean)
        .map((o) => `${ident(o.split('.')[0]!)} ${o.includes('.desc') ? 'desc' : 'asc'}`);
      text = `select ${await columnsWithEmbeds(q.get('select'), path)} from ${table} t${where(q, params)}`;
      if (order.length) text += ` order by ${order}`;
      if (method === 'GET') text += ` limit ${Math.min(Number(q.get('limit') ?? MAX_ROWS), MAX_ROWS)}`;
      if (q.get('offset')) text += ` offset ${Number(q.get('offset'))}`;
    } else if (method === 'POST') {
      const rows = Array.isArray(body) ? body : [body];
      const cols = [...new Set(rows.flatMap((r: object) => Object.keys(r)))].map(ident);
      params.push(JSON.stringify(rows));
      text = `insert into ${table} (${cols}) select ${cols} from json_populate_recordset(null::${table}, $1)`;
      const conflict = q.get('on_conflict');
      if (conflict) {
        const target = `(${conflict.split(',').map(ident)})`;
        text += prefer.includes('ignore-duplicates')
          ? ` on conflict ${target} do nothing`
          : ` on conflict ${target} do update set ${cols.map((c) => `${c} = excluded.${c}`)}`;
      }
      text += ` returning ${columns(q.get('select'))}`;
    } else if (method === 'PATCH') {
      params.push(JSON.stringify(body));
      const cols = Object.keys(body).map(ident);
      const from = `json_populate_record(null::${table}, $1)`;
      text = `update ${table} set ${cols.map((c) => `${c} = (select ${c} from ${from})`)}${where(q, params)} returning ${columns(q.get('select'))}`;
    } else if (method === 'DELETE') {
      text = `delete from ${table}${where(q, params)} returning ${columns(q.get('select'))}`;
    } else throw new Error(`Test db: unsupported method ${method}`);

    const rows: unknown[] = await asRole('service_role', async (c) =>
      (await c.query(`with r as (${text}) select coalesce(json_agg(r), '[]') as out from r`, params)).rows[0].out,
    );
    const range = { 'content-range': `0-${rows.length}/${rows.length}` };
    if (method === 'HEAD') return reply(200, undefined, range);
    if (method !== 'GET' && !prefer.includes('return=representation')) return reply(204);
    if (headers.get('accept')?.includes('vnd.pgrst.object')) {
      if (rows.length !== 1) {
        return reply(406, {
          code: 'PGRST116',
          message: 'JSON object requested, multiple (or no) rows returned',
          details: `The result contains ${rows.length} rows`,
          hint: null,
        });
      }
      return reply(200, rows[0]);
    }
    return reply(200, rows, range);
  } catch (err) {
    const e = err as { code?: string; message: string; detail?: string };
    if (!e.code) throw err;
    return reply(e.code === '23505' ? 409 : 400, { code: e.code, message: e.message, details: e.detail ?? null, hint: null });
  }
};
