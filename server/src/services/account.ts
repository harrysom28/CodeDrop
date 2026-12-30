import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

/** Remove the Supabase Auth login. The foreign key then clears users.auth_uid. */
async function removeLogin(userId: string, authUid: string) {
  const sb = getSupabase();
  const { error } = await sb.auth.admin.deleteUser(authUid);
  if (!error) return;
  if (error.status !== 404) throw new Error(`auth user delete: ${error.message}`);
  unwrap(await sb.from('users').update({ auth_uid: null }).eq('id', userId), 'auth_uid clear');
}

/**
 * Erase someone's personal data and login. Locked picks stay, without a name, so records can't be
 * wiped by deleting an account. Safe to call twice.
 */
export async function deleteAccount(userId: string) {
  const sb = getSupabase();
  const { error } = await sb.rpc('delete_account', { p_user_id: userId });
  if (error) {
    if (error.code === 'P0006') {
      throw new HttpError(409, 'Your wallet still has money in it. Withdraw it before deleting your account.');
    }
    if (error.code === 'P0007') {
      throw new HttpError(409, 'You have a subscription in progress. You can delete your account once it ends.');
    }
    if (error.code === 'P0018') {
      throw new HttpError(409, 'You have naira bets, challenges or withdrawals in progress. You can delete your account once they finish.');
    }
    throw new Error(`delete_account: ${error.message}`);
  }
  const row = unwrap(await sb.from('users').select('auth_uid').eq('id', userId).maybeSingle(), 'deleted user lookup');
  if (!row?.auth_uid) return;
  try {
    await removeLogin(userId, String(row.auth_uid));
  } catch (err) {
    // Their data is already gone and the login is refused; the worker retries this part.
    console.error('login removal will be retried', err);
  }
}

/** Finish deletions whose login couldn't be removed at the time. */
export async function purgeDeletedLogins() {
  const rows =
    unwrap(
      await getSupabase()
        .from('users')
        .select('id, auth_uid')
        .not('deleted_at', 'is', null)
        .not('auth_uid', 'is', null)
        .limit(100),
      'deleted logins load',
    ) ?? [];
  let removed = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await removeLogin(String(row.id), String(row.auth_uid));
      removed++;
    } catch {
      failed++;
    }
  }
  return { removed, failed };
}
