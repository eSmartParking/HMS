import { createClient } from '@supabase/supabase-js';

type StaffAuthConfig = { mode: 'password' } | { mode: 'supabase'; url: string; anonKey: string } | { mode: 'invalid' };

function isSecretKey(key: string) {
  if (key.startsWith('sb_secret_')) return true;
  try {
    const payload = key.split('.')[1];
    return !!payload && JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).role === 'service_role';
  } catch { return false; }
}

export function staffAuthConfig(env: ImportMetaEnv): StaffAuthConfig {
  const mode = (env.VITE_AUTH_MODE || '').trim();
  if (!mode || mode === 'password') return { mode: 'password' };
  if (mode !== 'supabase') return { mode: 'invalid' };

  const url = (env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (env.VITE_SUPABASE_ANON_KEY || '').trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password ||
        (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash ||
        (parsed.port && parsed.port !== '443') || !anonKey || /[^\x21-\x7e]/.test(anonKey) || isSecretKey(anonKey)) {
      return { mode: 'invalid' };
    }
  } catch {
    return { mode: 'invalid' };
  }
  return { mode: 'supabase', url, anonKey };
}

export type SupabaseConfig = Extract<StaffAuthConfig, { mode: 'supabase' }>;

/** Supabase settings for email verification, regardless of the login mode. */
export function supabaseConfig(env: ImportMetaEnv): SupabaseConfig | null {
  const config = staffAuthConfig({ ...env, VITE_AUTH_MODE: 'supabase' });
  return config.mode === 'supabase' ? config : null;
}

function clientFor(config: SupabaseConfig) {
  return createClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export async function requestStaffOtp(config: SupabaseConfig, email: string, createUser = false) {
  try {
    const client = clientFor(config);
    const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: createUser } });
    if (error) throw error;
  } catch {
    throw new Error('Unable to request a code. Please try again or contact your administrator.');
  }
}

export async function verifyStaffOtp(config: SupabaseConfig, apiUrl: string, email: string, token: string,
                                     path = '/auth/supabase', extra: Record<string, string> = {}) {
  // Each attempt owns an in-memory client; it is discarded after cleanup, even if logout fails.
  let client: ReturnType<typeof clientFor>;
  try { client = clientFor(config); }
  catch { throw new Error('Sign-in is unavailable. Please contact your administrator.'); }
  try {
    let result: Awaited<ReturnType<typeof client.auth.verifyOtp>>;
    try { result = await client.auth.verifyOtp({ email, token, type: 'email' }); }
    catch { throw new Error('The code could not be verified. Request a new code or try again.'); }
    const { data, error } = result;
    if (error || !data.session?.access_token) throw new Error('The code could not be verified. Request a new code or try again.');

    let response: Response;
    try {
      response = await fetch(apiUrl + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: data.session.access_token, ...extra }),
      });
    } catch {
      throw new Error('Unable to reach the clinic service. Please request a new code and try again.');
    }
    if (!response.ok) {
      // Only the registration endpoint returns messages meant for the person registering.
      const detail = path === '/auth/supabase' ? null : (await response.json().catch(() => null))?.detail;
      throw new Error(typeof detail === 'string' ? detail : 'Clinic sign-in was not accepted. Please contact your administrator or request a new code.');
    }
    const body = await response.json().catch(() => null);
    if (path === '/auth/register-clinic' && body?.status === 'pending_approval') return body;
    if (!body || typeof body.access_token !== 'string' || !body.access_token || !body.user || typeof body.user !== 'object' || Array.isArray(body.user)) {
      throw new Error('The clinic service returned an invalid response. Please request a new code and try again.');
    }
    return body;
  } finally {
    // Supabase local sign-out revokes this session; it must happen only after the exchange.
    // Failure is best-effort: this non-persistent client is still discarded.
    try { await client.auth.signOut({ scope: 'local' }); } catch { /* discard the in-memory client */ }
  }
}
