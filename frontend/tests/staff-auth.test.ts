import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { requestStaffOtp, staffAuthConfig, verifyStaffOtp } from '../src/staff-auth';

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));

const config = { mode: 'supabase' as const, url: 'https://project.supabase.co', anonKey: 'public-key' };
const email = 'staff@example.com';
const auth = { signInWithOtp: vi.fn(), verifyOtp: vi.fn(), signOut: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createClient).mockReturnValue({ auth } as never);
  auth.signInWithOtp.mockResolvedValue({ error: null });
  auth.verifyOtp.mockResolvedValue({ data: { session: { access_token: 'supabase-token' } }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
});

afterEach(() => vi.unstubAllGlobals());

describe('staff authentication configuration', () => {
  const env = (values: Record<string, string> = {}) => values as ImportMetaEnv;

  it('defaults to the password demo and rejects unsupported modes', () => {
    expect(staffAuthConfig(env())).toEqual({ mode: 'password' });
    expect(staffAuthConfig(env({ VITE_AUTH_MODE: 'password' }))).toEqual({ mode: 'password' });
    expect(staffAuthConfig(env({ VITE_AUTH_MODE: 'typo' }))).toEqual({ mode: 'invalid' });
  });

  it('fails closed for missing, unsafe, or secret configuration', () => {
    const values = { VITE_AUTH_MODE: 'supabase', VITE_SUPABASE_URL: config.url, VITE_SUPABASE_ANON_KEY: config.anonKey };
    expect(staffAuthConfig(env(values))).toEqual(config);
    expect(staffAuthConfig(env({ ...values, VITE_SUPABASE_ANON_KEY: '' })).mode).toBe('invalid');
    expect(staffAuthConfig(env({ ...values, VITE_SUPABASE_URL: 'http://project.supabase.co' })).mode).toBe('invalid');
    expect(staffAuthConfig(env({ ...values, VITE_SUPABASE_ANON_KEY: 'sb_secret_do-not-use' })).mode).toBe('invalid');
    const serviceKey = `header.${btoa(JSON.stringify({ role: 'service_role' }))}.signature`;
    expect(staffAuthConfig(env({ ...values, VITE_SUPABASE_ANON_KEY: serviceKey })).mode).toBe('invalid');
  });
});

describe('staff OTP flow', () => {
  it('requests a code without allowing signup or persistent sessions', async () => {
    await requestStaffOtp(config, email);
    expect(createClient).toHaveBeenCalledWith(config.url, config.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    expect(auth.signInWithOtp).toHaveBeenCalledWith({ email, options: { shouldCreateUser: false } });
  });

  it('does not expose errors from the provider', async () => {
    auth.signInWithOtp.mockResolvedValue({ error: new Error('private upstream details') });
    await expect(requestStaffOtp(config, email)).rejects.toThrow('Unable to request a code');
    auth.verifyOtp.mockRejectedValue(new Error('private upstream details'));
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).rejects.toThrow('could not be verified');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('exchanges the verified token before local logout and returns only the HMS response', async () => {
    const events: string[] = [];
    auth.verifyOtp.mockImplementation(async () => { events.push('verify'); return { data: { session: { access_token: 'supabase-token' } }, error: null }; });
    auth.signOut.mockImplementation(async () => { events.push('signOut'); return { error: null }; });
    const result = { access_token: 'hms-token', token_type: 'bearer', user: { id: 'staff' }, clinic: { id: 'clinic' } };
    const fetchMock = vi.fn(async () => { events.push('exchange'); return { ok: true, json: async () => result }; });
    vi.stubGlobal('fetch', fetchMock);
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).resolves.toEqual(result);
    expect(auth.verifyOtp).toHaveBeenCalledWith({ email, token: '123456', type: 'email' });
    expect(fetchMock).toHaveBeenCalledWith('https://hms.example/api/v1/auth/supabase', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: 'supabase-token' }),
    });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(events).toEqual(['verify', 'exchange', 'signOut']);
  });

  it('cleans up after an exchange rejection without accepting the session', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).rejects.toThrow('not accepted');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('rejects a missing session or malformed HMS response and cleans up', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ user: {} }) }));
    vi.stubGlobal('fetch', fetchMock);
    auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).rejects.toThrow('could not be verified');
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).rejects.toThrow('invalid response');
    expect(auth.signOut).toHaveBeenCalledTimes(2);
  });

  it('discards the nonpersistent client even if local logout fails', async () => {
    auth.signOut.mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ access_token: 'hms-token', user: {} }) })));
    await expect(verifyStaffOtp(config, 'https://hms.example/api/v1', email, '123456')).resolves.toMatchObject({ access_token: 'hms-token' });
  });
});
