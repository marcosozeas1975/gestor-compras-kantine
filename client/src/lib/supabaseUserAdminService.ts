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
  return {
    id: String(row.id),
    name: String(row.name || ''),
    email: String(row.email || '').toLowerCase(),
    role: row.role === 'admin' ? 'admin' : row.role === 'coordinator' ? 'coordinator' : 'manager',
    isActive: row.isActive !== false,
    mustChangePassword: row.mustChangePassword !== false,
    createdAt: String(row.createdAt || new Date().toISOString()),
    updatedAt: String(row.updatedAt || new Date().toISOString()),
    lastLoginAt: row.lastLoginAt ? String(row.lastLoginAt) : undefined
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

export async function listSupabaseUsers(): Promise<{ success: boolean; users?: PublicUser[]; error?: string }> {
  const result = await invoke({ action: 'list' });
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
  if (result.error) return { success: false, error: result.error };
  return { success: true, user: result.data?.user ? toAppUser(result.data.user as Record<string, unknown>) : undefined };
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
      ? (data as Array<Record<string, unknown>>).map((row) => ({
          id: String(row.id),
          name: String(row.name || ''),
          email: String(row.email || '').toLowerCase(),
          role: row.role === 'admin' ? 'admin' : row.role === 'coordinator' ? 'coordinator' : 'manager'
        }))
      : []
  };
}
