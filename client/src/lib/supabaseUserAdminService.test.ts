import { beforeEach, describe, expect, it, vi } from 'vitest';

const supabaseMocks = vi.hoisted(() => {
  const state = {
    invokeResult: {
      data: {
        user: {
          id: 'user-1',
          name: 'Coordenadora Teste',
          email: 'coord@kantine.com.br',
          role: 'manager',
          isActive: true,
          mustChangePassword: false,
          createdAt: '2026-10-01T00:00:00.000Z',
          updatedAt: '2026-10-01T00:00:00.000Z'
        }
      },
      error: null as string | null
    },
    persistedUser: {
      id: 'user-1',
      name: 'Coordenadora Teste',
      email: 'coord@kantine.com.br',
      role: 'manager',
      is_active: true,
      must_change_password: false,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z'
    },
    fallbackUser: {
      id: 'user-1',
      name: 'Coordenadora Teste',
      email: 'coord@kantine.com.br',
      role: 'coordinator',
      is_active: true,
      must_change_password: false,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z'
    }
  };

  const client = {
    functions: {
      invoke: vi.fn(async () => state.invokeResult)
    },
    from: vi.fn((table: string) => {
      if (table === 'users') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({ data: state.persistedUser, error: null }))
            }))
          })),
          update: vi.fn(() => ({
            eq: vi.fn(() => ({
              select: vi.fn(() => ({
                maybeSingle: vi.fn(async () => ({ data: state.fallbackUser, error: null }))
              }))
            }))
          }))
        };
      }
      return {
        update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }))
      };
    })
  };

  return { state, client };
});

vi.mock('./supabaseClient', () => ({
  getSupabaseClient: () => supabaseMocks.client
}));

import { updateSupabaseUser } from './supabaseUserAdminService';

describe('gestão online de usuários', () => {
  beforeEach(() => {
    supabaseMocks.state.invokeResult.error = null;
    supabaseMocks.client.functions.invoke.mockClear();
    supabaseMocks.client.from.mockClear();
  });

  it('corrige pelo banco via RLS quando a Edge Function publicada devolve a role antiga', async () => {
    const result = await updateSupabaseUser('user-1', {
      name: 'Coordenadora Teste',
      role: 'coordinator'
    });

    expect(result.success).toBe(true);
    expect(result.user?.role).toBe('coordinator');
    expect(supabaseMocks.client.from).toHaveBeenCalledWith('profiles');
  });
});
