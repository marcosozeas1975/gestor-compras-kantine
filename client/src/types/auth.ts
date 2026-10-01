export type UserRole = 'admin' | 'manager' | 'coordinator';

export interface AppUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  passwordHash: string; // SHA-256 no modo prévia/local; migrável para Supabase Auth
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface AuthSession {
  user: Omit<AppUser, 'passwordHash'>;
  token: string;
  expiresAt: string;
}

export interface SupabaseConfigSettings {
  url: string;
  anonKey: string;
  isConnected: boolean;
  lastTestedAt?: string;
}

export interface AppSettings {
  appName: string;
  logoUrl?: string;
  supabase: SupabaseConfigSettings;
  security: {
    defaultInitialPassword: string;
    enforcePasswordChangeOnFirstLogin: boolean;
  };
}
