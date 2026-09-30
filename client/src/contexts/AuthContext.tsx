import React, { createContext, useContext, useState, useEffect } from 'react';
import { AppUser, AuthSession } from '../types/auth';
import {
  getAuthSession,
  clearAuthSession,
  authenticateUser,
  changeUserPassword
} from '../lib/authService';

interface AuthContextType {
  user: Omit<AppUser, 'passwordHash'> | null;
  session: AuthSession | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isLoading: boolean;
  login: (email: string, passwordPlain: string) => Promise<{ success: boolean; error?: string; mustChangePassword?: boolean }>;
  logout: () => void;
  updatePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  refreshSession: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(() => getAuthSession());
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const refreshSession = () => {
    const active = getAuthSession();
    setSession(active);
  };

  useEffect(() => {
    refreshSession();
    setIsLoading(false);
  }, []);

  const login = async (email: string, passwordPlain: string) => {
    const result = await authenticateUser(email, passwordPlain);
    if (result.success && result.session) {
      setSession(result.session);
    }
    return result;
  };

  const logout = () => {
    clearAuthSession();
    setSession(null);
  };

  const updatePassword = async (newPassword: string) => {
    if (!session?.user) return { success: false, error: 'Usuário não autenticado.' };
    const res = await changeUserPassword(session.user.id, newPassword);
    if (res.success) {
      refreshSession();
    }
    return res;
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
  if (!ctx) {
    throw new Error('useAuth deve ser usado dentro de AuthProvider');
  }
  return ctx;
}
