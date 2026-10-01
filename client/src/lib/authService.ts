import { AppSettings, AppUser, AuthSession, UserRole } from '../types/auth';

const USERS_STORAGE_KEY = 'kantine_app_users_v1';
const SESSION_STORAGE_KEY = 'kantine_auth_session_v1';
const SETTINGS_STORAGE_KEY = 'kantine_app_settings_v1';
export const DEFAULT_LOGO_URL = '/manus-storage/logo-kantine_f9c50c7c.png';

// Senha inicial padrão solicitada: 123456
export const INITIAL_DEFAULT_PASSWORD = '123456';
// SHA-256 de "123456"
export const INITIAL_PASSWORD_HASH = '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92';

export async function sha256(message: string): Promise<string> {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const INITIAL_ADMIN_USER: AppUser = {
  id: 'usr_admin_mogsis',
  name: 'Administrador / Gerente de Compras',
  email: 'contato@mogsis.com.br',
  role: 'admin',
  isActive: true,
  mustChangePassword: true,
  passwordHash: INITIAL_PASSWORD_HASH,
  createdAt: '2026-09-30T00:00:00.000Z',
  updatedAt: '2026-09-30T00:00:00.000Z'
};

export const INITIAL_SETTINGS: AppSettings = {
  appName: 'Gestor de Compras Kantine',
  logoUrl: DEFAULT_LOGO_URL,
  supabase: {
    url: '',
    anonKey: '',
    isConnected: false
  },
  security: {
    defaultInitialPassword: INITIAL_DEFAULT_PASSWORD,
    enforcePasswordChangeOnFirstLogin: true
  }
};

export function getAppSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return INITIAL_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...INITIAL_SETTINGS,
      ...parsed,
      logoUrl: parsed.logoUrl || DEFAULT_LOGO_URL,
      supabase: {
        ...INITIAL_SETTINGS.supabase,
        ...(parsed.supabase || {})
      },
      security: {
        ...INITIAL_SETTINGS.security,
        ...(parsed.security || {})
      }
    };
  } catch (error) {
    console.error('Erro ao ler configurações:', error);
    return INITIAL_SETTINGS;
  }
}

export function saveAppSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

export function getUsers(): AppUser[] {
  try {
    const raw = localStorage.getItem(USERS_STORAGE_KEY);
    if (!raw) {
      const initialList = [INITIAL_ADMIN_USER];
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(initialList));
      return initialList;
    }
    const parsed = JSON.parse(raw) as AppUser[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      const initialList = [INITIAL_ADMIN_USER];
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(initialList));
      return initialList;
    }
    // Garante que o contato@mogsis.com.br exista sempre como admin
    const hasAdmin = parsed.some((u) => u.email.toLowerCase() === INITIAL_ADMIN_USER.email.toLowerCase());
    if (!hasAdmin) {
      const merged = [INITIAL_ADMIN_USER, ...parsed];
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(merged));
      return merged;
    }
    return parsed;
  } catch (error) {
    console.error('Erro ao carregar usuários:', error);
    return [INITIAL_ADMIN_USER];
  }
}

export function saveUsers(users: AppUser[]): void {
  localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
}

export function getAuthSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as AuthSession;
    if (!session || !session.user || !session.expiresAt) return null;
    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      clearAuthSession();
      return null;
    }
    return session;
  } catch (error) {
    console.error('Erro ao ler sessão:', error);
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

export function clearAuthSession(): void {
  localStorage.removeItem(SESSION_STORAGE_KEY);
}

export async function authenticateUser(email: string, passwordPlain: string): Promise<{ success: boolean; error?: string; session?: AuthSession; mustChangePassword?: boolean }> {
  const cleanEmail = email.trim().toLowerCase();
  const users = getUsers();
  const user = users.find((u) => u.email.toLowerCase() === cleanEmail);

  if (!user) {
    return { success: false, error: 'Usuário não encontrado.' };
  }

  if (!user.isActive) {
    return { success: false, error: 'Usuário inativo. Contate o administrador.' };
  }

  const hash = await sha256(passwordPlain);
  if (hash !== user.passwordHash) {
    return { success: false, error: 'Senha incorreta.' };
  }

  const now = new Date();
  const updatedUser: AppUser = {
    ...user,
    lastLoginAt: now.toISOString(),
    updatedAt: now.toISOString()
  };

  const updatedUsers = users.map((u) => (u.id === user.id ? updatedUser : u));
  saveUsers(updatedUsers);

  const expires = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7); // 7 dias
  const session: AuthSession = {
    user: {
      id: updatedUser.id,
      name: updatedUser.name,
      email: updatedUser.email,
      role: updatedUser.role,
      isActive: updatedUser.isActive,
      mustChangePassword: updatedUser.mustChangePassword,
      createdAt: updatedUser.createdAt,
      updatedAt: updatedUser.updatedAt,
      lastLoginAt: updatedUser.lastLoginAt
    },
    token: `token_${updatedUser.id}_${Date.now()}`,
    expiresAt: expires.toISOString()
  };

  saveAuthSession(session);
  return {
    success: true,
    session,
    mustChangePassword: updatedUser.mustChangePassword
  };
}

export async function changeUserPassword(userId: string, newPasswordPlain: string): Promise<{ success: boolean; error?: string }> {
  if (!newPasswordPlain || newPasswordPlain.length < 6) {
    return { success: false, error: 'A nova senha deve ter no mínimo 6 caracteres.' };
  }

  const users = getUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) {
    return { success: false, error: 'Usuário não encontrado.' };
  }

  const newHash = await sha256(newPasswordPlain);
  const updatedUsers = users.map((u) => {
    if (u.id === userId) {
      return {
        ...u,
        passwordHash: newHash,
        mustChangePassword: false,
        updatedAt: new Date().toISOString()
      };
    }
    return u;
  });

  saveUsers(updatedUsers);

  // Atualiza sessão ativa se for o próprio usuário
  const currentSession = getAuthSession();
  if (currentSession && currentSession.user.id === userId) {
    saveAuthSession({
      ...currentSession,
      user: {
        ...currentSession.user,
        mustChangePassword: false
      }
    });
  }

  return { success: true };
}

export async function resetUserPasswordToDefault(userId: string): Promise<{ success: boolean; error?: string }> {
  const users = getUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) {
    return { success: false, error: 'Usuário não encontrado.' };
  }

  const updatedUsers = users.map((u) => {
    if (u.id === userId) {
      return {
        ...u,
        passwordHash: INITIAL_PASSWORD_HASH,
        mustChangePassword: true,
        updatedAt: new Date().toISOString()
      };
    }
    return u;
  });

  saveUsers(updatedUsers);
  return { success: true };
}

export function createUser(payload: { name: string; email: string; role: UserRole }): { success: boolean; error?: string; user?: AppUser } {
  const cleanEmail = payload.email.trim().toLowerCase();
  const cleanName = payload.name.trim();

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { success: false, error: 'Informe um e-mail válido.' };
  }
  if (!cleanName) {
    return { success: false, error: 'Informe o nome do usuário.' };
  }

  const users = getUsers();
  if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
    return { success: false, error: 'Já existe um usuário com este e-mail.' };
  }

  const newUser: AppUser = {
    id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    name: cleanName,
    email: cleanEmail,
    role: payload.role,
    isActive: true,
    mustChangePassword: true,
    passwordHash: INITIAL_PASSWORD_HASH,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  saveUsers([...users, newUser]);
  return { success: true, user: newUser };
}

export function updateUser(userId: string, payload: Partial<Pick<AppUser, 'name' | 'role' | 'isActive'>>): { success: boolean; error?: string } {
  const users = getUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) {
    return { success: false, error: 'Usuário não encontrado.' };
  }

  const updatedUsers = users.map((u) => {
    if (u.id === userId) {
      return {
        ...u,
        name: payload.name !== undefined ? payload.name.trim() : u.name,
        role: payload.role !== undefined ? payload.role : u.role,
        isActive: payload.isActive !== undefined ? payload.isActive : u.isActive,
        updatedAt: new Date().toISOString()
      };
    }
    return u;
  });

  saveUsers(updatedUsers);
  return { success: true };
}

export function deleteUser(userId: string): { success: boolean; error?: string } {
  const users = getUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) {
    return { success: false, error: 'Usuário não encontrado.' };
  }
  if (target.email.toLowerCase() === INITIAL_ADMIN_USER.email.toLowerCase()) {
    return { success: false, error: 'O usuário administrador principal não pode ser excluído.' };
  }

  saveUsers(users.filter((u) => u.id !== userId));
  return { success: true };
}
