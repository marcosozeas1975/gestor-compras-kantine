import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { AppUser, AuthSession, UserRole } from '../types/auth';
import {
  getAuthSession,
  clearAuthSession,
  authenticateUser,
  changeUserPassword
} from '../lib/authService';
import { getSupabaseClient } from '../lib/supabaseClient';
import {
  authenticateWithSupabase,
  changeSupabasePassword,
  getSupabaseAuthSession,
  signOutSupabase,
  subscribeToSupabaseAuth
} from '../lib/supabaseAuthService';
import { enableCloudDatabaseSync, disableCloudDatabaseSync } from '../lib/cloudDatabase';

interface AuthContextType {
  user: Omit<AppUser, 'passwordHash'> | null;
  session: AuthSession | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isLoading: boolean;
  isCloudAuth: boolean;
  login: (email: string, passwordPlain: string) => Promise<{ success: boolean; error?: string; mustChangePassword?: boolean; role?: UserRole }>;
  logout: () => Promise<void>;
  updatePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const isCloudAuth = Boolean(getSupabaseClient());
  const [session, setSession] = useState<AuthSession | null>(() => (isCloudAuth ? null : getAuthSession()));
  const [isLoading, setIsLoading] = useState<boolean>(isCloudAuth);

  const refreshSession = useCallback(async () => {
    if (isCloudAuth) {
      try {
        setSession(await getSupabaseAuthSession());
      } catch (error) {
        console.error('[Supabase Auth] Falha ao recuperar sessão:', error);
        setSession(null);
      }
      return;
    }
    setSession(getAuthSession());
  }, [isCloudAuth]);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    void refreshSession().finally(() => setIsLoading(false));
    if (isCloudAuth) {
      unsubscribe = subscribeToSupabaseAuth((nextSession) => setSession(nextSession));
    }
    return () => unsubscribe?.();
  }, [isCloudAuth, refreshSession]);

  useEffect(() => {
    if (session?.user?.id && isCloudAuth) enableCloudDatabaseSync(session.user.id, session.user.role);
    else disableCloudDatabaseSync();
    return () => disableCloudDatabaseSync();
  }, [isCloudAuth, session?.user?.id]);

  const login = async (email: string, passwordPlain: string) => {
    const result = isCloudAuth
      ? await authenticateWithSupabase(email, passwordPlain)
      : await authenticateUser(email, passwordPlain);
    if (result.success && result.session) setSession(result.session);
    return { success: result.success, error: result.error, mustChangePassword: result.mustChangePassword, role: result.session?.user.role };
  };

  const logout = async () => {
    if (isCloudAuth) {
      await signOutSupabase();
    } else {
      clearAuthSession();
    }
    disableCloudDatabaseSync();
    setSession(null);
  };

  const updatePassword = async (newPassword: string) => {
    if (!session?.user) return { success: false, error: 'Usuário não autenticado.' };
    const result = isCloudAuth
      ? await changeSupabasePassword(newPassword)
      : await changeUserPassword(session.user.id, newPassword);
    if (result.success) await refreshSession();
    return result;
  };

  const user = session?.user || null;
  const isAuthenticated = Boolean(user && user.isActive);
  const isAdmin = Boolean(user && user.role === 'admin');

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isAuthenticated,
        isAdmin,
        isLoading,
        isCloudAuth,
        login,
        logout,
        updatePassword,
        refreshSession
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de AuthProvider');
  return ctx;
}
