import type { AppUser, UserRole } from '../types/auth';
import { getSupabaseClient } from './supabaseClient';

type PublicUser = Omit<AppUser, 'passwordHash'>;
export type BuyerOption = Pick<PublicUser, 'id' | 'name' | 'email' | 'role'>;
type UserAction = 'list' | 'create' | 'update' | 'reset_password' | 'delete';

type InvokePayload = {
  action: UserAction;
  userId?: string;
  name?: string;
  email?: string;
  role?: UserRole;
  isActive?: boolean;
};

function toAppUser(row: Record<string, unknown>): PublicUser {
  const isActive = row.isActive !== undefined ? row.isActive : row.is_active;
  const mustChangePassword = row.mustChangePassword !== undefined ? row.mustChangePassword : row.must_change_password;
  const email = String(row.email || '').toLowerCase();
  return {
    id: String(row.id),
    name: String(row.name || email),
    email,
    role: row.role === 'admin' ? 'admin' : row.role === 'coordinator' ? 'coordinator' : 'manager',
    isActive: isActive !== false,
    mustChangePassword: mustChangePassword !== false,
    createdAt: String(row.createdAt || row.created_at || new Date().toISOString()),
    updatedAt: String(row.updatedAt || row.updated_at || new Date().toISOString()),
    lastLoginAt: row.lastLoginAt || row.last_login_at ? String(row.lastLoginAt || row.last_login_at) : undefined
  };
}

async function invoke(payload: InvokePayload): Promise<{ data?: Record<string, unknown>; error?: string }> {
  const client = getSupabaseClient();
  if (!client) return { error: 'Supabase não está configurado.' };
  const { data, error } = await client.functions.invoke('admin-users', { body: payload });
  if (error) return { error: error.message || 'Não foi possível acessar a gestão online de usuários.' };
  if (data?.error) return { error: String(data.error) };
  return { data: data as Record<string, unknown> };
}

async function updateUserThroughRls(
  userId: string,
  payload: Partial<Pick<PublicUser, 'name' | 'role' | 'isActive'>>
): Promise<{ success: boolean; user?: PublicUser; error?: string }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, error: 'Supabase não está configurado.' };
  const patch: Record<string, unknown> = {};
  if (payload.name !== undefined) patch.name = payload.name.trim();
  if (payload.role !== undefined) patch.role = payload.role;
  if (payload.isActive !== undefined) patch.is_active = payload.isActive;

  const { data, error } = await client.from('users').update(patch).eq('id', userId).select('*').maybeSingle();
  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: 'O usuário não foi encontrado para atualização.' };

  const { error: legacyError } = await client.from('profiles').update(patch).eq('id', userId);
  if (legacyError) return { success: false, error: `public.users foi atualizado, mas public.profiles falhou: ${legacyError.message}` };

  return { success: true, user: toAppUser(data as Record<string, unknown>) };
}

export async function listSupabaseUsers(): Promise<{ success: boolean; users?: PublicUser[]; error?: string }> {
  const result = await invoke({ action: 'list' });
  const client = getSupabaseClient();
  // public.users é a fonte autoritativa. Isso também corrige a visualização
  // quando a Edge Function publicada ainda devolve uma versão antiga do perfil.
  if (client) {
    const { data: rows, error: directError } = await client
      .from('users')
      .select('*')
      .order('created_at', { ascending: true });
    if (!directError && Array.isArray(rows)) {
      return { success: true, users: (rows as Array<Record<string, unknown>>).map(toAppUser) };
    }
  }
  if (result.error) return { success: false, error: result.error };
  return {
    success: true,
    users: Array.isArray(result.data?.users)
      ? (result.data.users as Array<Record<string, unknown>>).map(toAppUser)
      : []
  };
}

export async function createSupabaseUser(payload: { name: string; email: string; role: UserRole }): Promise<{ success: boolean; user?: PublicUser; error?: string }> {
  const result = await invoke({ action: 'create', ...payload });
  if (result.error) return { success: false, error: result.error };
  return { success: true, user: result.data?.user ? toAppUser(result.data.user as Record<string, unknown>) : undefined };
}

export async function updateSupabaseUser(userId: string, payload: Partial<Pick<PublicUser, 'name' | 'role' | 'isActive'>>): Promise<{ success: boolean; user?: PublicUser; error?: string }> {
  const result = await invoke({ action: 'update', userId, ...payload });
  if (result.error) {
    const fallback = await updateUserThroughRls(userId, payload);
    return fallback.success
      ? fallback
      : { success: false, error: `${result.error} Fallback direto no banco também falhou: ${fallback.error || 'erro desconhecido'}` };
  }
  const returnedUser = result.data?.user ? toAppUser(result.data.user as Record<string, unknown>) : undefined;
  const client = getSupabaseClient();
  if (client) {
    const { data: persistedRow, error: persistedError } = await client
      .from('users')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (persistedError) return { success: false, error: `A alteração foi enviada, mas não foi possível confirmá-la no banco: ${persistedError.message}` };
    if (!persistedRow) return { success: false, error: 'A alteração foi enviada, mas o usuário não foi encontrado para confirmação.' };
    const persistedUser = toAppUser(persistedRow as Record<string, unknown>);
    if (payload.role !== undefined && persistedUser.role !== payload.role) {
      const fallback = await updateUserThroughRls(userId, payload);
      return fallback.success
        ? fallback
        : { success: false, error: `O banco ainda retornou o perfil \"${persistedUser.role}\". Fallback direto no banco também falhou: ${fallback.error || 'erro desconhecido'}. Execute a migração de usuários para aceitar coordinator e publique a Edge Function atualizada.` };
    }
    if (payload.name !== undefined && persistedUser.name !== payload.name.trim()) {
      const fallback = await updateUserThroughRls(userId, payload);
      return fallback.success
        ? fallback
        : { success: false, error: `O banco não confirmou o novo nome do usuário. Fallback direto no banco também falhou: ${fallback.error || 'erro desconhecido'}. Publique a Edge Function atualizada e tente novamente.` };
    }
    return { success: true, user: persistedUser };
  }
  return { success: true, user: returnedUser };
}

export async function resetSupabaseUserPassword(userId: string): Promise<{ success: boolean; error?: string }> {
  const result = await invoke({ action: 'reset_password', userId });
  return result.error ? { success: false, error: result.error } : { success: true };
}

export async function deleteSupabaseUser(userId: string): Promise<{ success: boolean; error?: string }> {
  const result = await invoke({ action: 'delete', userId });
  return result.error ? { success: false, error: result.error } : { success: true };
}

export async function listActiveSupabaseBuyers(): Promise<{ success: boolean; buyers?: BuyerOption[]; error?: string }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, error: 'Supabase não está configurado.' };
  const { data, error } = await client.rpc('list_active_buyers');
  if (error) return { success: false, error: error.message || 'Não foi possível carregar os compradores.' };
  return {
      success: true,
      buyers: Array.isArray(data)
      ? (data as Array<Record<string, unknown>>).map((row) => {
          const email = String(row.email || '').toLowerCase();
          return {
            id: String(row.id),
            name: String(row.name || email),
            email,
            role: row.role === 'admin' ? 'admin' : row.role === 'coordinator' ? 'coordinator' : 'manager'
          };
        })
      : []
  };
}
