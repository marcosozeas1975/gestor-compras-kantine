import type { AuthSession, AppUser } from '../types/auth';
import { getSupabaseClient } from './supabaseClient';

function profileToUser(profile: Record<string, unknown>, authUser: { id: string; email?: string | null; created_at?: string }): Omit<AppUser, 'passwordHash'> {
  const now = new Date().toISOString();
  const email = String(profile.email || authUser.email || '').toLowerCase();
  return {
    id: String(profile.id || authUser.id),
    name: String(profile.name || email),
    email,
    role: profile.role === 'admin' ? 'admin' : profile.role === 'coordinator' ? 'coordinator' : 'manager',
    isActive: profile.is_active !== false,
    mustChangePassword: profile.must_change_password !== false,
    createdAt: String(profile.created_at || authUser.created_at || now),
    updatedAt: String(profile.updated_at || now),
    lastLoginAt: profile.last_login_at ? String(profile.last_login_at) : undefined
  };
}

async function getApplicationUser(authUser: { id: string; email?: string | null; created_at?: string }): Promise<Omit<AppUser, 'passwordHash'>> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase não está configurado.');
  const { data, error } = await client.from('users').select('*').eq('id', authUser.id).maybeSingle();
  if (!error && data) return profileToUser(data as Record<string, unknown>, authUser);

  // Compatibilidade durante a migração: permite login até public.users ser criada.
  const legacy = await client.from('profiles').select('*').eq('id', authUser.id).maybeSingle();
  if (legacy.error) throw error || legacy.error;
  const legacyData = legacy.data;
  if (legacyData) return profileToUser(legacyData as Record<string, unknown>, authUser);

  if (error) throw error;
  throw new Error('Usuário da aplicação não encontrado. Execute supabase_users_migration.sql no Supabase.');
}

function buildSession(user: Omit<AppUser, 'passwordHash'>, accessToken: string, expiresAt?: number | null): AuthSession {
  return {
    user,
    token: accessToken,
    expiresAt: new Date((expiresAt || Math.floor(Date.now() / 1000) + 3600) * 1000).toISOString()
  };
}

export async function getSupabaseAuthSession(): Promise<AuthSession | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) return null;
  const user = await getApplicationUser(data.session.user);
  if (!user.isActive) {
    await client.auth.signOut();
    return null;
  }
  return buildSession(user, data.session.access_token, data.session.expires_at);
}

export async function authenticateWithSupabase(
  email: string,
  password: string
): Promise<{ success: boolean; error?: string; session?: AuthSession; mustChangePassword?: boolean }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, error: 'Supabase não está configurado.' };
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password
  });
  if (error || !data.session || !data.user) {
    return { success: false, error: error?.message || 'Credenciais inválidas.' };
  }
  try {
    const user = await getApplicationUser(data.user);
    if (!user.isActive) {
      await client.auth.signOut();
      return { success: false, error: 'Usuário inativo. Contate o administrador.' };
    }
    const session = buildSession(user, data.session.access_token, data.session.expires_at);
    return { success: true, session, mustChangePassword: user.mustChangePassword };
  } catch (profileError) {
    await client.auth.signOut();
    return {
      success: false,
      error: profileError instanceof Error ? profileError.message : 'Não foi possível carregar o perfil do usuário.'
    };
  }
}

export async function changeSupabasePassword(newPassword: string): Promise<{ success: boolean; error?: string }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, error: 'Supabase não está configurado.' };
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error) return { success: false, error: error.message };
  const { error: rpcError } = await client.rpc('complete_password_change');
  if (rpcError) return { success: false, error: rpcError.message };
  return { success: true };
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseClient();
  if (client) await client.auth.signOut();
}

export function subscribeToSupabaseAuth(callback: (session: AuthSession | null) => void): (() => void) | null {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = client.auth.onAuthStateChange((event, session) => {
    if (!session?.user) {
      callback(null);
      return;
    }
    // The callback must remain synchronous; profile loading happens afterward.
    void getApplicationUser(session.user)
      .then((user) => callback(buildSession(user, session.access_token, session.expires_at)))
      .catch((error) => console.error('[Supabase] Falha ao atualizar perfil:', error));
  });
  return () => data.subscription.unsubscribe();
}
