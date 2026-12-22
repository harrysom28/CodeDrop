import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

/**
 * ID verification. Never store raw BVN/NIN — only a provider reference and result.
 * Fails closed (501) until a real Dojah / Smile ID HTTP adapter is implemented,
 * unless ID_VERIFIER_ALLOW_STUB=true in a non-production environment.
 */
export interface IdVerifier {
  name: string;
  verify(input: {
    userId: string;
    idType: 'bvn' | 'nin';
    idNumber: string;
    selfieBase64?: string;
  }): Promise<{ providerRef: string; verified: boolean }>;
}

class UnconfiguredVerifier implements IdVerifier {
  name = 'none';
  constructor(private reason: string) {}
  async verify(): Promise<{ providerRef: string; verified: boolean }> {
    throw new HttpError(501, this.reason);
  }
}

class DevStubVerifier implements IdVerifier {
  constructor(public name: 'dojah' | 'smile') {}
  async verify(input: { idType: 'bvn' | 'nin'; idNumber: string }) {
    const digest = createHash('sha256').update(input.idNumber).digest('hex').slice(0, 16);
    return {
      providerRef: `${this.name}_stub_${input.idType}_${digest}_${randomBytes(4).toString('hex')}`,
      verified: true,
    };
  }
}

export function buildIdVerifier(): IdVerifier {
  if (config.ID_VERIFIER === 'none') {
    return new UnconfiguredVerifier('ID verification provider not configured');
  }
  const allowStub = config.ID_VERIFIER_ALLOW_STUB && config.NODE_ENV !== 'production';
  if (config.ID_VERIFIER === 'dojah') {
    if (!config.DOJAH_APP_ID || !config.DOJAH_SECRET_KEY) {
      return new UnconfiguredVerifier('Dojah credentials missing — see TODO_HARRISON.md');
    }
    if (allowStub) return new DevStubVerifier('dojah');
    return new UnconfiguredVerifier('Dojah live HTTP integration is not implemented yet — refusing to auto-approve');
  }
  if (config.ID_VERIFIER === 'smile') {
    if (!config.SMILE_API_KEY || !config.SMILE_PARTNER_ID) {
      return new UnconfiguredVerifier('Smile ID credentials missing — see TODO_HARRISON.md');
    }
    if (allowStub) return new DevStubVerifier('smile');
    return new UnconfiguredVerifier('Smile ID live HTTP integration is not implemented yet — refusing to auto-approve');
  }
  return new UnconfiguredVerifier('ID verification provider not configured');
}

export async function verifyUserId(input: {
  userId: string;
  idType: 'bvn' | 'nin';
  idNumber: string;
  selfieBase64?: string;
}) {
  const verifier = buildIdVerifier();
  const result = await verifier.verify(input);
  if (!result.verified) throw new HttpError(422, 'ID verification failed');
  unwrap(
    await getSupabase()
      .from('users')
      .update({
        id_verified: true,
        id_provider: verifier.name,
        id_provider_ref: result.providerRef,
      })
      .eq('id', input.userId),
    'users verify update',
  );
  return { idVerified: true, provider: verifier.name, providerRef: result.providerRef };
}
