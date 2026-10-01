import { beforeEach, describe, expect, it } from 'vitest';
import {
  INITIAL_ADMIN_USER,
  INITIAL_PASSWORD_HASH,
  authenticateUser,
  changeUserPassword,
  createUser,
  deleteUser,
  getUsers,
  resetUserPasswordToDefault,
  sha256,
  updateUser
} from './authService';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

const storage = new MemoryStorage();

beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage
  });
});

describe('authService local adapter', () => {
  it('cria o administrador inicial com senha padrão e troca obrigatória', async () => {
    expect(await sha256('123456')).toBe(INITIAL_PASSWORD_HASH);
    expect(getUsers()).toEqual([INITIAL_ADMIN_USER]);

    const login = await authenticateUser('CONTATO@MOGSIS.COM.BR', '123456');
    expect(login.success).toBe(true);
    expect(login.mustChangePassword).toBe(true);
    expect(login.session?.user.email).toBe('contato@mogsis.com.br');
  });

  it('permite trocar a senha e bloqueia o uso da senha antiga', async () => {
    await authenticateUser(INITIAL_ADMIN_USER.email, '123456');
    const changed = await changeUserPassword(INITIAL_ADMIN_USER.id, 'Kantine2026!');

    expect(changed).toEqual({ success: true });
    expect((await authenticateUser(INITIAL_ADMIN_USER.email, '123456')).success).toBe(false);

    const login = await authenticateUser(INITIAL_ADMIN_USER.email, 'Kantine2026!');
    expect(login.success).toBe(true);
    expect(login.mustChangePassword).toBe(false);
  });

  it('cadastra usuários sempre com 123456 e permite resetar para a senha inicial', async () => {
    const created = createUser({
      name: 'Mariana Silva',
      email: 'mariana@kantine.com.br',
      role: 'manager'
    });

    expect(created.success).toBe(true);
    expect(created.user?.mustChangePassword).toBe(true);
    expect((await authenticateUser('mariana@kantine.com.br', '123456')).success).toBe(true);

    const changed = await changeUserPassword(created.user!.id, 'SenhaSegura9');
    expect(changed.success).toBe(true);
    expect((await authenticateUser('mariana@kantine.com.br', 'SenhaSegura9')).mustChangePassword).toBe(false);

    const reset = await resetUserPasswordToDefault(created.user!.id);
    expect(reset.success).toBe(true);
    expect((await authenticateUser('mariana@kantine.com.br', '123456')).mustChangePassword).toBe(true);
  });

  it('cadastra coordenador com os mesmos requisitos de acesso operacional', () => {
    const created = createUser({
      name: 'Coordenador Teste',
      email: 'coordenador@kantine.com.br',
      role: 'coordinator'
    });

    expect(created.success).toBe(true);
    expect(created.user).toMatchObject({ role: 'coordinator', mustChangePassword: true });
  });

  it('permite gerir status e perfil, mas protege o administrador principal', () => {
    const created = createUser({
      name: 'João Compras',
      email: 'joao@kantine.com.br',
      role: 'manager'
    });

    expect(created.user).toBeDefined();
    expect(updateUser(created.user!.id, { role: 'admin', isActive: false })).toEqual({ success: true });
    expect(getUsers().find((u) => u.id === created.user!.id)).toMatchObject({
      role: 'admin',
      isActive: false
    });

    expect(updateUser(created.user!.id, { name: 'João Coordenador', role: 'coordinator', isActive: true })).toEqual({ success: true });
    expect(getUsers().find((u) => u.id === created.user!.id)).toMatchObject({
      name: 'João Coordenador',
      role: 'coordinator',
      isActive: true
    });

    expect(deleteUser(created.user!.id)).toEqual({ success: true });
    expect(deleteUser(INITIAL_ADMIN_USER.id).success).toBe(false);
  });
});
